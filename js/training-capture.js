// Training capture: on every heartbeat of a game played in training mode, by a human or by the agent, saves what the agent sees (a small image), the key pressed or the move made, and the battery level.
import * as THREE from '../vendor/three.module.js';
import { HEARTBEAT, VISION } from './training-config.js';
import { hosted, user, notifyCloud } from './cloud-store.js';
import { BrowserRecording, clearRecordings } from './cloud-recordings.js';
export { HEARTBEAT, VISION, FIRST_GAME, KEY_MEMORY, SHORT_TERM, TRAINING_SHARES } from './training-config.js';

// Live Server and the local site send captures to the existing Node/Python service.
const SERVER = 'http://127.0.0.1:8000';
// Live Server reloads the page when any project file changes; a reload this soon after a save is caused by our own files.
const RELOAD_GUARD_MS = 3000;
let lastSaveAt = -Infinity;

// Ignore the automatic reloads that our own saved files trigger, so saving never restarts the game.
if (window.navigation) {
  window.navigation.addEventListener('navigate', (event) => {
    const ownSave = performance.now() - lastSaveAt < RELOAD_GUARD_MS;
    if (ownSave && event.navigationType === 'reload' && !event.userInitiated && event.cancelable) event.preventDefault();
  });
}

// Send a request to the capture server, noting when, so the reload it causes can be recognised.
export function capture(pathname, options) {
  lastSaveAt = performance.now();
  return fetch(`${SERVER}${pathname}`, options).finally(() => { lastSaveAt = performance.now(); });
}

// Ask the capture server something that saves nothing, so it is not noted as one of our own saves.
export function askServer(pathname) {
  return fetch(`${SERVER}${pathname}`);
}

export class TrainingCapture {
  // Sets up a small offscreen renderer that draws the game's scene with the same lighting and tone as the game view, from the game camera's own place; `hidden` lists what is left out of its picture (the cursor).
  constructor(scene, gameRenderer, gameCamera, { enabled = () => true, hidden = [] } = {}) {
    this.scene = scene;
    this.view = gameCamera;
    this.hidden = hidden;
    this.enabled = enabled;
    this.beat = 0;
    this.folder = null;
    this.browserRun = null;
    this.failed = false;
    // Whether the current run is a recorded one (every heartbeat takes its image, key and battery level), whether those are still being saved, and how many resets there have been (work from before a reset is dropped).
    this.recording = false;
    this.saving = false;
    this.resets = 0;
    // Who plays the current run ('human' or 'agent': the server keeps each player's games in its own folders), and the agent's latest move, which is saved as the key of its next heartbeat.
    this.player = 'human';
    this.pending = null;
    // The lane-change or turn key tapped since the last heartbeat, if any.
    this.tapped = null;
    // The movement the keys recorded so far add up to: 1 forward (W), -1 backward (S), 0 none.
    this.held = 0;
    const width = VISION.width * VISION.supersample;
    const height = VISION.height * VISION.supersample;
    this.renderer = new THREE.WebGLRenderer({ canvas: document.createElement('canvas'), antialias: false, alpha: false });
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(width, height, false);
    this.renderer.shadowMap.enabled = gameRenderer.shadowMap.enabled;
    this.renderer.shadowMap.type = gameRenderer.shadowMap.type;
    this.renderer.toneMapping = gameRenderer.toneMapping;
    this.renderer.toneMappingExposure = gameRenderer.toneMappingExposure;
    // The capture's own camera: before every picture it is made an exact copy of the game camera (its place, its direction and its lens).
    this.camera = new THREE.PerspectiveCamera();
    // Raw pixels of the large view, and the small image they are averaged into.
    this.pixels = new Uint8Array(width * height * 4);
    this.canvas = document.createElement('canvas');
    this.canvas.width = VISION.width;
    this.canvas.height = VISION.height;
    this.context = this.canvas.getContext('2d');
    this.image = this.context.createImageData(VISION.width, VISION.height);
  }

  // A new run starts counting heartbeats from zero and saves into a new game folder of its player ('human' or 'agent'); it is recorded if it starts with Training chosen.
  startRun(player) {
    this.browserRun?.discard();
    this.beat = 0;
    this.folder = null;
    this.tapped = null;
    this.held = 0;
    this.player = player;
    this.pending = null;
    this.recording = this.enabled() && (!hosted || Boolean(user()));
    this.saving = this.recording;
    this.browserRun = hosted && this.recording ? new BrowserRecording(player, user().id) : null;
  }

  // The game is over: save its result (win, duration in seconds) and have the server create the next game's folders; gives back what the game's results.json then holds (null if the game was not recorded).
  endRun(result) {
    if (hosted) {
      const run = this.browserRun;
      this.browserRun = null;
      if (!run) return Promise.resolve(null);
      return run.finish(result, this.pending).catch((error) => {
        notifyCloud(error.message || 'The recording could not be saved.');
        return null;
      });
    }
    if (!this.folder || this.failed) return Promise.resolve(null);
    const { resets, player, beat, pending } = this;
    const saved = this.folder
      .then(async (game) => {
        if (resets !== this.resets) return null;
        // The agent's last move has no heartbeat after it: it is saved as one more key before the result.
        if (pending) {
          const last = await capture(`/training/${player}/games/${game}/memory/${beat}`, { method: 'PUT', headers: { 'Content-Type': 'text/plain' }, body: pending });
          if (!last.ok) throw new Error(`Saving failed (${last.status})`);
        }
        return this._saveResult(player, game, result);
      })
      .catch((error) => {
        if (resets === this.resets) this._fail(error);
        return null;
      });
    this.folder = null;
    return saved;
  }

  // Send a game's result to the server, then read back the results.json it wrote (win, duration and score).
  async _saveResult(player, game, result) {
    const ended = await capture(`/training/${player}/games/${game}/end`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(result) });
    if (!ended.ok) throw new Error(`Saving the result failed (${ended.status})`);
    const file = await capture(`/training/data/${player}/inputs/game-${game}/results.json`);
    return file.ok ? file.json() : null;
  }

  // Give up the current run (the Stop button of an agent's training run): nothing more of it is saved, and what was saved of it is deleted, so that its game number is free again.
  dropRun() {
    const { folder, player } = this;
    this.recording = false;
    if (hosted) {
      this.browserRun?.discard();
      this.browserRun = null;
      this.saving = false;
      return Promise.resolve();
    }
    if (!folder) return Promise.resolve();
    return folder.then((game) => this.resetTraining(player, { from: game, to: game })).catch(() => {});
  }

  // Clear game data button: delete the player's recorded games in the given range ({ from, to }, both game numbers); game-0 keeps its emptied folders.
  resetTraining(player, range) {
    if (hosted) return clearRecordings(player, range, this.browserRun);
    const claiming = this.folder ?? Promise.resolve(null);
    return claiming
      .catch(() => null)
      .then((game) => {
        // A run that is being saved into one of the cleared games is no longer saved (its heartbeats carry on unsaved); any other run carries on.
        if (game !== null && player === this.player && game >= range.from && game <= range.to) {
          this.resets += 1;
          this.folder = null;
          this.saving = false;
        }
        return capture(`/training/${player}/reset`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(range) });
      })
      .then((response) => {
        if (!response.ok) throw new Error(`Reset failed (${response.status})`);
        this.failed = false;
      });
  }

  // Draw once ahead of time so the first capture of a game does not stutter.
  warmUp() {
    this._render();
  }

  // What the agent sees right now: draws its view and gives back the small image's pixels (red, green, blue and alpha for each, row by row from the top left).
  look() {
    this._render();
    return this.image.data;
  }

  // A lane-change or turn key (A, D, < or >) was pressed: it is the key recorded at the next heartbeat.
  noteKey(key) {
    if (this.recording) this.tapped = key;
  }

  // The key to record for a heartbeat, which is a key only when it changes something: a lane change or turn tapped since the last beat, otherwise the movement key when the movement changes (W, S, or 0 for letting go); otherwise I (inertia).
  _keyPressed(move) {
    const tapped = this.tapped;
    this.tapped = null;
    if (tapped) return tapped;
    if (move === this.held) return 'I';
    this.held = move;
    return move > 0 ? 'W' : move < 0 ? 'S' : '0';
  }

  // Call every frame: on each heartbeat of a recorded run that a human plays, takes the agent's view, the key pressed (I when none was) and the battery level, saves them, and gives them back (null when it is not a heartbeat).
  update(game, move) {
    if (!this.recording || this.player !== 'human' || game.state !== 'playing') return null;
    if (game.elapsed + 1e-6 < this.beat * HEARTBEAT) return null;
    const beat = this.beat;
    // The first beat is the start itself, so its key is always I; a key pressed before it is recorded on the next beat.
    const key = beat > 0 ? this._keyPressed(move) : 'I';
    const battery = game.battery * 100;
    this._render();
    // The live diagram still receives the heartbeat if saving has stopped.
    this._saveHeartbeat(beat, key, battery);
    this.beat += 1;
    return { beat, pixels: this.image.data, key, battery };
  }

  // Call on each heartbeat of a recorded run that the agent plays, right after it looked and decided: saves what it saw and the battery level, and as this heartbeat's key the move it made at the heartbeat before (I at the first); the move just made waits for the next heartbeat.
  keep(game, move) {
    if (!this.recording || this.player !== 'agent') return;
    this._saveHeartbeat(this.beat, this.pending ?? 'I', game.battery * 100);
    this.pending = move;
    this.beat += 1;
  }

  // The run a heartbeat's saves belong to: its player, its game folder (claimed from the server at the first heartbeat), and the resets so far.
  _run() {
    return { player: this.player, folder: (this.folder ??= this._claimGame()), resets: this.resets };
  }

  _saveHeartbeat(beat, key, battery) {
    if (!this.saving || this.failed) return;
    if (hosted) {
      if (!this.browserRun || this.browserRun.discarded) return;
      this.context.putImageData(this.image, 0, 0);
      this.browserRun.add(this.canvas, key, battery);
      return;
    }
    const run = this._run();
    this._saveVision(run, beat);
    this._saveKey(run, beat, key);
    this._saveBattery(run, beat, battery);
  }

  // Render exactly what the player sees right now, only without the cursor, then average each block of pixels down into the small image.
  _render() {
    // The capture's camera takes the game camera's place, direction and lens; what is hidden is switched off just for this picture.
    this.camera.position.copy(this.view.position);
    this.camera.quaternion.copy(this.view.quaternion);
    this.camera.projectionMatrix.copy(this.view.projectionMatrix);
    this.camera.projectionMatrixInverse.copy(this.view.projectionMatrixInverse);
    for (const object of this.hidden) object.visible = false;
    this.renderer.render(this.scene, this.camera);
    for (const object of this.hidden) object.visible = true;
    const { width, height, supersample } = VISION;
    const gl = this.renderer.getContext();
    gl.readPixels(0, 0, width * supersample, height * supersample, gl.RGBA, gl.UNSIGNED_BYTE, this.pixels);
    // The pixels read back start at the bottom row, so rows are flipped while averaging.
    const source = this.pixels;
    const target = this.image.data;
    const stride = width * supersample * 4;
    const samples = supersample * supersample;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        let red = 0;
        let green = 0;
        let blue = 0;
        for (let row = 0; row < supersample; row += 1) {
          let i = ((height - 1 - y) * supersample + row) * stride + x * supersample * 4;
          for (let column = 0; column < supersample; column += 1, i += 4) {
            red += source[i];
            green += source[i + 1];
            blue += source[i + 2];
          }
        }
        const o = (y * width + x) * 4;
        target[o] = red / samples;
        target[o + 1] = green / samples;
        target[o + 2] = blue / samples;
        target[o + 3] = 255;
      }
    }
  }

  // Save the small image as a PNG numbered by heartbeat: game-N/vision/0000.png, 0001.png, ...
  _saveVision(run, beat) {
    this.context.putImageData(this.image, 0, 0);
    this.canvas.toBlob((blob) => {
      this._put(run, (game) => `/training/${run.player}/games/${game}/vision/${beat}`, { headers: { 'Content-Type': 'image/png' }, body: blob });
    }, 'image/png');
  }

  // Save the key for this heartbeat (I when none was pressed): row number `beat` of game-N/memory/keys.csv.
  _saveKey(run, beat, key) {
    this._put(run, (game) => `/training/${run.player}/games/${game}/memory/${beat}`, { headers: { 'Content-Type': 'text/plain' }, body: key });
  }

  // Save the battery level for this heartbeat (0 to 100 percent): row number `beat` of game-N/battery.csv.
  _saveBattery(run, beat, battery) {
    this._put(run, (game) => `/training/${run.player}/games/${game}/battery/${beat}`, { headers: { 'Content-Type': 'text/plain' }, body: battery.toFixed(2) });
  }

  // Send one piece of a run's data into its game folder, unless a reset has discarded that run meanwhile.
  _put(run, pathFor, options) {
    run.folder
      .then((game) => (run.resets === this.resets ? capture(pathFor(game), { method: 'PUT', ...options }) : null))
      .then((response) => { if (response && !response.ok) throw new Error(`Saving failed (${response.status})`); })
      .catch((error) => { if (run.resets === this.resets) this._fail(error); });
  }

  // Ask the server for the player's next empty game folder.
  _claimGame() {
    return capture(`/training/${this.player}/games`, { method: 'POST' })
      .then((response) => {
        if (!response.ok) throw new Error(`No capture server (${response.status})`);
        return response.json();
      })
      .then(({ game }) => game);
  }

  // Saving needs the capture server to be running; stop trying and say why, once.
  _fail(error) {
    if (this.failed) return;
    this.failed = true;
    console.warn('Training capture is off: start the capture server with "node training/server.mjs", then reload this page.', error);
  }
}
