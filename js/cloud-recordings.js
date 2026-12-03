import { config, FIRST_GAME } from './training-config.js';
import { user, newestGame, saveRecording, deleteRecordings } from './cloud-store.js';
import { heartbeatScores, scoreGame } from '../training/scoring.mjs';

// Assign the display number while publishing. Separate tabs share the lock;
// the UUID identifies the recording even if two devices pick the same number.
let pendingMutation = Promise.resolve();
function changeGames(ownerId, player, work) {
  const execute = () => {
    if (user()?.id !== ownerId) throw new Error('Sign in to the account that recorded this game.');
    return work();
  };
  if (navigator.locks) return navigator.locks.request(`afterlight-games-${ownerId}-${player}`, execute);
  const next = pendingMutation.then(execute);
  pendingMutation = next.catch(() => {});
  return next;
}

async function nextNumber(player) {
  return Math.max(FIRST_GAME, ((await newestGame(player)) ?? -1) + 1);
}

// PNG encoding runs asynchronously. Each promise stays at its original beat index.
export class BrowserRecording {
  constructor(player, ownerId) {
    this.player = player;
    this.ownerId = ownerId;
    this.id = crypto.randomUUID();
    this.frames = [];
    this.keys = [];
    this.battery = [];
    this.discarded = false;
  }

  add(canvas, key, battery) {
    if (this.discarded) return;
    this.frames.push(new Promise((resolve) => canvas.toBlob(resolve, 'image/png')));
    this.keys.push(key);
    this.battery.push(battery.toFixed(2));
  }

  discard() {
    this.discarded = true;
    this.frames.length = 0;
    this.keys.length = 0;
    this.battery.length = 0;
  }

  finish(result, terminalKey) {
    if (this.discarded || !this.frames.length) return Promise.resolve(null);
    if (terminalKey) this.keys.push(terminalKey);
    return changeGames(this.ownerId, this.player, async () => {
      if (this.discarded) return null;
      const game = await nextNumber(this.player);
      const saved = {
        win: result.win,
        duration: Math.round(result.duration * 100) / 100,
        score: scoreGame(result.win, result.duration),
      };
      const { zipSync, strToU8 } = await import('../vendor/fflate-0.8.3.js');
      const inputs = `${this.player}/inputs/game-${game}`;
      const outputs = `${this.player}/outputs/game-${game}`;
      const column = (values) => strToU8(values.join('\n') + '\n');
      const keys = column(this.keys);
      const scores = heartbeatScores(this.battery.map(Number), !saved.win, Number(config.heartbeat_scores.neutral));
      const files = {
        [`${inputs}/memory/keys.csv`]: keys,
        [`${outputs}/keys.csv`]: keys,
        [`${inputs}/battery.csv`]: column(this.battery),
        [`${inputs}/scores.csv`]: column(scores),
        [`${inputs}/results.json`]: strToU8(JSON.stringify(saved, null, 2) + '\n'),
      };
      await Promise.all(this.frames.map(async (encoded, beat) => {
        const frame = await encoded;
        if (!frame) throw new Error(`The browser could not encode frame ${beat}.`);
        const name = String(beat).padStart(4, '0');
        files[`${inputs}/vision/${name}.png`] = new Uint8Array(await frame.arrayBuffer());
      }));
      const row = {
        id: this.id, owner_id: this.ownerId, player: this.player, game_number: game,
        win: saved.win, duration_seconds: saved.duration, score: saved.score, frame_count: this.frames.length,
      };
      // The PNGs are already compressed. Storing them as-is keeps the game responsive.
      await saveRecording(row, new Blob([zipSync(files, { level: 0 })], { type: 'application/zip' }));
      return saved;
    });
  }
}

export function clearRecordings(player, range, active) {
  const ownerId = user()?.id;
  if (!ownerId) return Promise.reject(new Error('Sign in to clear your recordings.'));
  return changeGames(ownerId, player, async () => {
    const number = active?.ownerId === ownerId && active.player === player ? await nextNumber(player) : null;
    await deleteRecordings(player, range);
    if (number !== null && number >= range.from && number <= range.to) active.discard();
  });
}
