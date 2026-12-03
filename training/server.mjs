// Capture server for Afterlight: saves training captures into training/data (the games a human played under human, the games the agent played under agent), scores every game and each of its heartbeats, runs the training, and can also serve the site.
// Run "node training/server.mjs" and keep it running, then play as usual (for example through Live Server).
import http from 'node:http';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { promises as fs, mkdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Project root, the data folder (one folder per player, each holding the inputs and the outputs of that player's games), and the address to listen on (this computer only).
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.join(ROOT, 'training', 'data');
const HOST = '127.0.0.1';
// The two players whose games are recorded, each into its own folder of the data folder.
const PLAYERS = Object.freeze(['human', 'agent']);
// The settings shared with the page and the trainer: config.json at the top of the project.
const CONFIG = JSON.parse(readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
// The first game that is recorded into (game-0 is left out), set once in config.json.
const FIRST_GAME = Number(CONFIG.first_game);
// The game sends its captures to this port; js/training-capture.js must use the same number.
const PORT = 8000;
// Content types of the files the site uses.
const TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml',
});
// Largest image accepted, and the bytes every PNG file starts with.
const MAX_BYTES = 256 * 1024;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
// What the server remembers of each player's games since it started: the games claimed (so two runs never share a folder), and each claimed game's recorded keys and battery levels, one per heartbeat.
const records = Object.freeze(Object.fromEntries(PLAYERS.map((player) => [player, { claimed: new Set(), keys: new Map(), battery: new Map() }])));
// The keys a heartbeat can record: forward, lane right, turn right, none, turn left, lane left, back, and I (inertia) for a heartbeat without a key press.
const KEYS = new Set(['W', 'D', '>', '0', '<', 'A', 'S', 'I']);
// Game scores (0 to 100): a win starts at 100 and loses up to 25 for taking long, a loss earns up to 50 for lasting long; a game counts as fully long at 180 seconds.
const SCORE = Object.freeze({ win: 100, slowWinLoses: 25, longLossEarns: 50, longGame: 180 });
// Heartbeat scores: the points a heartbeat scores while the battery changes as usual (the steady drain), set once in config.json; a change within this many battery percent of the usual one counts as usual.
const NEUTRAL_SCORE = Number(CONFIG.heartbeat_scores.neutral);
const NORMAL_WITHIN = 1;
// The training started by the Train model button: whether it is running, how far it is (0 to 1), and why it failed if it did.
const training = { state: 'idle', progress: 0, message: '' };
let trainer = null;

// Every change to the training folders runs one at a time, in the order it arrived, so nothing can interleave.
let queue = Promise.resolve();
function inOrder(task) {
  const result = queue.then(task);
  queue = result.catch(() => {});
  return result;
}

// One player's folders for inputs and for outputs, then one game's folders in them (its inputs, the vision images inside them, and its outputs) and the file holding its keys.
const inputsOf = (player) => path.join(DATA, player, 'inputs');
const outputsOf = (player) => path.join(DATA, player, 'outputs');
const inputsFolder = (player, game) => path.join(inputsOf(player), `game-${game}`);
const visionFolder = (player, game) => path.join(inputsFolder(player, game), 'vision');
const outputsFolder = (player, game) => path.join(outputsOf(player), `game-${game}`);
const keysFile = (player, game) => path.join(inputsFolder(player, game), 'memory', 'keys.csv');
const scoresFile = (player, game) => path.join(inputsFolder(player, game), 'scores.csv');

// Create a game's folders in the standard format: game-N/vision and game-N/memory in the player's inputs, and game-N in the player's outputs.
async function createGameFolders(player, game) {
  await fs.mkdir(visionFolder(player, game), { recursive: true });
  await fs.mkdir(path.join(inputsFolder(player, game), 'memory'), { recursive: true });
  await fs.mkdir(outputsFolder(player, game), { recursive: true });
}

// Send a short response.
function send(response, status, body = '', type = 'text/plain; charset=utf-8') {
  response.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  response.end(body);
}

// True for a page served from this computer on any port, such as Live Server at http://127.0.0.1:5500.
function localOrigin(origin) {
  try {
    const { protocol, hostname } = new URL(origin);
    return protocol === 'http:' && ['localhost', '127.0.0.1'].includes(hostname);
  } catch {
    return false;
  }
}

// Only pages on this computer may talk to the server (blocks other websites and DNS tricks).
function trusted(request) {
  const hosts = [`localhost:${PORT}`, `127.0.0.1:${PORT}`];
  const { host, origin } = request.headers;
  return hosts.includes(host) && (!origin || localOrigin(origin));
}

// Read a request body, refusing anything larger than a capture should be.
function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BYTES) {
        reject(new Error('too large'));
        request.destroy();
      } else {
        chunks.push(chunk);
      }
    });
    request.on('end', () => resolve(Buffer.concat(chunks)));
    request.on('error', reject);
  });
}

// Claim the player's first game, from FIRST_GAME on, whose vision folder is missing or empty, creating it if needed.
async function claimGame(player) {
  const { claimed } = records[player];
  for (let game = FIRST_GAME; ; game += 1) {
    if (claimed.has(game)) continue;
    const files = await fs.readdir(visionFolder(player, game)).catch(() => []);
    if (files.length) continue;
    await createGameFolders(player, game);
    claimed.add(game);
    console.log(`Recording the ${player}'s game-${game}`);
    return game;
  }
}

// A game's score: a quick win is the best (100), a slow win a little lower, a long loss still worth something, a quick loss the worst (0).
function scoreGame(win, duration) {
  const long = Math.min(duration, SCORE.longGame) / SCORE.longGame;
  return Math.round((win ? SCORE.win - SCORE.slowWinLoses * long : SCORE.longLossEarns * long) * 10) / 10;
}

// A game's heartbeat scores from its battery levels (0 to 100, one per heartbeat): a heartbeat scores NEUTRAL_SCORE points while the battery changes as usual (the steady drain); where it rose (a recharge light) or dropped faster (a monster hit), it gains or loses that many points for every usual heartbeat's worth of battery gained or lost; one more score follows for the end of the game, where a lost game's battery goes to 0.
function heartbeatScores(levels, lost) {
  if (!levels.length) return [];
  const changes = levels.slice(1).map((level, beat) => level - levels[beat]);
  // The usual change from one heartbeat to the next: the average of the changes close to the middle one of all the game's changes.
  const middle = changes.length ? [...changes].sort((a, b) => a - b)[Math.floor(changes.length / 2)] : 0;
  const steady = changes.filter((change) => Math.abs(change - middle) < NORMAL_WITHIN);
  const usual = steady.length ? steady.reduce((sum, change) => sum + change, 0) / steady.length : 0;
  const score = (change) => (Math.abs(change - usual) < NORMAL_WITHIN || !usual ? NEUTRAL_SCORE : Math.round(NEUTRAL_SCORE * (1 + (change - usual) / Math.abs(usual))));
  return [NEUTRAL_SCORE, ...changes.map(score), score(lost ? -levels.at(-1) : usual)];
}

// Write a finished game's heartbeat scores into game-N/scores.csv, worked out from its battery.csv: one score per row, row K for heartbeat K, then one more row for the end of the game.
async function writeScores(player, game, lost) {
  const text = await fs.readFile(path.join(inputsFolder(player, game), 'battery.csv'), 'utf8').catch(() => '');
  const levels = [];
  for (const row of text.split(/\r?\n/)) {
    if (row === '') break;
    levels.push(Number(row));
  }
  await fs.writeFile(scoresFile(player, game), `${heartbeatScores(levels, lost).join('\n')}\n`);
}

// Every finished game gets its scores.csv written again, so that all games are scored with the settings of now.
async function scoreFinishedGames() {
  for (const player of PLAYERS) {
    for (const entry of await fs.readdir(inputsOf(player), { withFileTypes: true }).catch(() => [])) {
      const game = entry.isDirectory() && entry.name.match(/^game-(\d+)$/);
      if (!game) continue;
      const result = await fs.readFile(path.join(inputsOf(player), entry.name, 'results.json'), 'utf8').then(JSON.parse).catch(() => null);
      if (result) await writeScores(player, Number(game[1]), result.win === false);
    }
  }
}

// True if a folder holds at least one file, however deep.
async function holdsFiles(folder) {
  const entries = await fs.readdir(folder, { recursive: true, withFileTypes: true }).catch(() => []);
  return entries.some((entry) => entry.isFile());
}

// A game ended: save its result and its heartbeat scores, copy its keys into its outputs folder, then create the folders for the player's game after it.
async function endGame(request, response, player, game) {
  if (!records[player].claimed.has(game)) return send(response, 404, 'Unknown game');
  let result;
  try {
    result = JSON.parse((await readBody(request)).toString('utf8'));
  } catch {
    return send(response, 400, 'Expected a JSON result');
  }
  if (typeof result?.win !== 'boolean' || !Number.isFinite(result.duration) || result.duration < 0) {
    return send(response, 400, 'Expected { win: true or false, duration: seconds }');
  }
  // Whether the beacon was reached, how long the game lasted in game seconds (to two decimals), and the game's score.
  const saved = { win: result.win, duration: Math.round(result.duration * 100) / 100, score: scoreGame(result.win, result.duration) };
  await fs.writeFile(path.join(inputsFolder(player, game), 'results.json'), `${JSON.stringify(saved, null, 2)}\n`);
  await writeScores(player, game, !saved.win);
  await fs.copyFile(keysFile(player, game), path.join(outputsFolder(player, game), 'keys.csv'));
  await createGameFolders(player, game + 1);
  console.log(`Finished the ${player}'s game-${game} (${saved.win ? 'won' : 'lost'} after ${saved.duration}s, score ${saved.score}); folders for game-${game + 1} are ready`);
  return send(response, 204);
}

// The player's highest-numbered game that has data (at least one image), or null if no game has any.
async function newestGame(player) {
  let newest = null;
  for (const entry of await fs.readdir(inputsOf(player), { withFileTypes: true }).catch(() => [])) {
    const game = entry.isDirectory() && entry.name.match(/^game-(\d+)$/);
    if (!game || (newest !== null && Number(game[1]) < newest)) continue;
    const images = await fs.readdir(visionFolder(player, Number(game[1]))).catch(() => []);
    if (images.length) newest = Number(game[1]);
  }
  return newest;
}

// Clear game data: in the player's inputs and outputs, delete the games numbered from the first to the last given, and with them every game folder that holds no file (the folders made ready for a next game); game-0 always keeps its folders, emptied if it was among the games given.
async function clearGames(request, response, player) {
  let range;
  try {
    range = JSON.parse((await readBody(request)).toString('utf8'));
  } catch {
    return send(response, 400, 'Expected a JSON range');
  }
  const { from, to } = range ?? {};
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from) return send(response, 400, 'Expected { from, to }: two game numbers, the first not above the second');
  const cleared = (game) => game >= from && game <= to;
  const { claimed, keys, battery } = records[player];
  for (const folder of [inputsOf(player), outputsOf(player)]) {
    for (const entry of await fs.readdir(folder, { withFileTypes: true }).catch(() => [])) {
      const game = entry.isDirectory() && entry.name.match(/^game-(\d+)$/);
      if (!game) continue;
      // An empty folder goes too, unless a game that has just started is about to save into it.
      const empty = !claimed.has(Number(game[1])) && !(await holdsFiles(path.join(folder, entry.name)));
      if (cleared(Number(game[1])) || empty) await fs.rm(path.join(folder, entry.name), { recursive: true, force: true });
    }
  }
  await createGameFolders(player, 0);
  // What the server remembers of the cleared games goes too, so that their numbers can be recorded into again.
  for (const game of [...claimed].filter(cleared)) claimed.delete(game);
  for (const recorded of [keys, battery]) {
    for (const game of [...recorded.keys()].filter(cleared)) recorded.delete(game);
  }
  console.log(`Cleared the ${player}'s game-${from} to game-${to}`);
  return send(response, 204);
}

// Save one heartbeat's vision image as game-N/vision/0000.png, 0001.png, ...
async function saveVision(request, response, player, game, frame) {
  if (!records[player].claimed.has(game) || frame > 99999) return send(response, 404, 'Unknown game or frame');
  const image = await readBody(request).catch(() => null);
  if (!image || !image.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) return send(response, 400, 'Expected a PNG image');
  await fs.writeFile(path.join(visionFolder(player, game), `${String(frame).padStart(4, '0')}.png`), image);
  return send(response, 204);
}

// Note one heartbeat's value for a game, then rewrite its CSV file: one value per row, row K for heartbeat K.
async function saveRow(recorded, game, beat, value, file) {
  if (!recorded.has(game)) recorded.set(game, []);
  const values = recorded.get(game);
  values[beat] = value;
  await fs.writeFile(file, `${Array.from(values, (entry) => entry ?? '').join('\n')}\n`);
}

// Save the key pressed at one heartbeat (I when none was) into game-N/memory/keys.csv.
async function saveKey(request, response, player, game, beat) {
  if (!records[player].claimed.has(game) || beat > 99999) return send(response, 404, 'Unknown game or heartbeat');
  const key = (await readBody(request).catch(() => null))?.toString('utf8');
  if (!KEYS.has(key)) return send(response, 400, 'Expected one of W D > 0 < A S I');
  await saveRow(records[player].keys, game, beat, key, keysFile(player, game));
  return send(response, 204);
}

// Save the battery level at one heartbeat (0 to 100 percent) into game-N/battery.csv.
async function saveBattery(request, response, player, game, beat) {
  if (!records[player].claimed.has(game) || beat > 99999) return send(response, 404, 'Unknown game or heartbeat');
  const battery = (await readBody(request).catch(() => null))?.toString('utf8') ?? '';
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(battery) || Number(battery) > 100) return send(response, 400, 'Expected a battery level from 0 to 100');
  await saveRow(records[player].battery, game, beat, battery, path.join(inputsFolder(player, game), 'battery.csv'));
  return send(response, 204);
}

// What a training request asks for, as the trainer's arguments: the percent (0 to 100) of each key's heartbeats to learn from, in the order of KEYS, the first and last game to learn from, and whose games they are; whatever the request leaves out or gets wrong is left out here too, and the trainer then uses the values in config.json and the human's games.
async function trainingArguments(request) {
  let asked;
  try {
    asked = JSON.parse((await readBody(request)).toString('utf8'));
  } catch {
    return [];
  }
  const shares = [...KEYS].map((key) => Number(asked?.shares?.[key]));
  const { from, to } = asked?.games ?? {};
  return [
    ...(shares.every((value) => value >= 0 && value <= 100) ? shares.map(String) : []),
    ...(Number.isInteger(from) && Number.isInteger(to) && from >= 0 && to >= from ? ['--games', String(from), String(to)] : []),
    ...(PLAYERS.includes(asked?.player) ? ['--player', asked.player] : []),
  ];
}

// Train model button: run training/train.py with what the request asked for (unless it is already running) and follow the "progress N%" lines it prints.
function startTraining(asked) {
  if (trainer) return;
  Object.assign(training, { state: 'running', progress: 0, message: '' });
  const run = spawn('py', ['-B', path.join(ROOT, 'training', 'train.py'), ...asked], { cwd: ROOT, windowsHide: true });
  trainer = run;
  let errors = '';
  readline.createInterface({ input: run.stdout }).on('line', (line) => {
    const percent = line.match(/^progress (\d+)%$/);
    if (percent) training.progress = Number(percent[1]) / 100;
    else console.log(`Training: ${line}`);
  });
  run.stderr.on('data', (text) => { errors = (errors + text).slice(-4000); });
  // The training is over: it finished, or it failed and the last line Python printed says why.
  const finish = (failure) => {
    if (trainer !== run) return;
    trainer = null;
    Object.assign(training, failure ? { state: 'failed', progress: 0, message: failure } : { state: 'done', progress: 1 });
    console.log(failure ? `Training failed: ${failure}` : 'Training finished');
  };
  run.on('error', () => finish('Python (the "py" command) was not found'));
  run.on('close', (code) => finish(code === 0 ? '' : errors.trim().split(/\r?\n/).pop() || `Training stopped (code ${code})`));
}

// Serve a file of the site; hidden files and anything outside the project are refused.
async function serveFile(response, pathname) {
  let relative;
  try {
    relative = decodeURIComponent(pathname === '/' ? '/index.html' : pathname);
  } catch {
    return send(response, 400, 'Bad path');
  }
  const file = path.join(ROOT, relative);
  if (!file.startsWith(ROOT + path.sep) || relative.split('/').some((part) => part.startsWith('.'))) return send(response, 403, 'Forbidden');
  try {
    return send(response, 200, await fs.readFile(file), TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream');
  } catch {
    return send(response, 404, 'Not found');
  }
}

// Route each request: start, end or clear a player's games, save a heartbeat's image, key or battery, start or follow the training, or serve a site file.
const server = http.createServer(async (request, response) => {
  try {
    if (!trusted(request)) return send(response, 403, 'Forbidden');
    // A page on another local address (Live Server) may read the replies and send images; browsers ask first with OPTIONS.
    if (request.headers.origin) {
      response.setHeader('Access-Control-Allow-Origin', request.headers.origin);
      response.setHeader('Vary', 'Origin');
    }
    if (request.method === 'OPTIONS') {
      response.setHeader('Access-Control-Allow-Methods', 'POST, PUT');
      response.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      response.setHeader('Access-Control-Max-Age', '600');
      return send(response, 204);
    }
    const { pathname } = new URL(request.url, `http://${request.headers.host}`);
    // Training: POST starts it, and both POST and GET answer with how far it is.
    if (pathname === '/training/train' && ['GET', 'POST'].includes(request.method)) {
      if (request.method === 'POST') startTraining(await trainingArguments(request));
      return send(response, 200, JSON.stringify(training), TYPES['.json']);
    }
    // Everything about recorded games names the player first: /training/human/... or /training/agent/...
    const [, player, rest] = pathname.match(/^\/training\/(human|agent)\/(.+)$/) ?? [];
    if (player && request.method === 'POST' && rest === 'games') {
      return await inOrder(async () => send(response, 201, JSON.stringify({ game: await claimGame(player) }), TYPES['.json']));
    }
    if (player && request.method === 'POST' && rest === 'reset') return await inOrder(() => clearGames(request, response, player));
    // The player's newest game that has data, for the page's game range.
    if (player && request.method === 'GET' && rest === 'games') return send(response, 200, JSON.stringify({ last: await newestGame(player) }), TYPES['.json']);
    const ended = player && rest.match(/^games\/(\d{1,6})\/end$/);
    if (request.method === 'POST' && ended) return await inOrder(() => endGame(request, response, player, Number(ended[1])));
    const saved = player && rest.match(/^games\/(\d{1,6})\/(vision|memory|battery)\/(\d{1,6})$/);
    if (request.method === 'PUT' && saved) {
      const save = { vision: saveVision, memory: saveKey, battery: saveBattery }[saved[2]];
      return await inOrder(() => save(request, response, player, Number(saved[1]), Number(saved[3])));
    }
    if (request.method === 'GET') return await serveFile(response, pathname);
    return send(response, 405, 'Method not allowed');
  } catch (error) {
    console.error(error);
    return send(response, 500, 'Server error');
  }
});

// Both players' folders are there from the start: training/data/human and training/data/agent, each with inputs and outputs and, in them, the folders of game-0.
for (const player of PLAYERS) {
  mkdirSync(visionFolder(player, 0), { recursive: true });
  mkdirSync(path.join(inputsFolder(player, 0), 'memory'), { recursive: true });
  mkdirSync(outputsFolder(player, 0), { recursive: true });
}
// The finished games are scored again with the settings of now, before anything else is saved.
await inOrder(scoreFinishedGames);

// Start listening, with a clear message if the port is taken.
server.on('error', (error) => {
  console.error(error.code === 'EADDRINUSE' ? `Port ${PORT} is already in use. Is the capture server already running?` : error);
  process.exit(1);
});
server.listen(PORT, HOST, () => console.log(`Capture server is running on port ${PORT}. Keep it open while you play.\nTraining captures are saved in ${DATA}`));
