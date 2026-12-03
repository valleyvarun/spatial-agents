// Agent training: in Training mode with Agent chosen, the agent plays the number of games set next to the play button on its own, one after the other, each of them recorded; with "Train after every game" ticked the network is trained after each game before the next one starts; Pause / Resume and Stop at the top right hold or end the run.
import { rangePlayer } from './game-range.js';
import { train } from './train-model.js';
import { hosted } from './cloud-store.js';

// The controls: the left frame (which gets tighter when they are shown), the number of games next to the play button, the tick box beside the game range, and the two buttons at the top right.
const frame = document.getElementById('panel-left');
const gamesBox = document.getElementById('agent-games-box');
const gamesInput = document.getElementById('agent-games');
const gamesProgress = document.getElementById('agent-games-progress');
const setupActions = gamesBox.parentElement;
const eachBox = document.getElementById('train-each-box');
const eachInput = document.getElementById('train-each');
const pauseButton = document.getElementById('run-pause');
const stopButton = document.getElementById('run-stop');
// Milliseconds a game's end screen stays up before the next game of a run starts.
const NEXT_GAME_MS = 1500;

// The number of games the box asks for: a whole number of 1 or more.
function gamesAsked() {
  return Math.max(1, Math.floor(Number(gamesInput.value)) || 1);
}

export class AgentTraining {
  // `game` is what a run needs from the game: play() starts the next game, pause() holds or resumes the running one, stop() gives up the running one, and state() tells the game's state.
  constructor(game) {
    this.game = game;
    // The requested total is fixed when a run starts. Only a finished game advances the counter.
    this.running = false;
    this.total = 0;
    this.completed = 0;
    this.held = false;
    // How many games have started and how many times Stop was pressed: a step that waited (for a save, a training or a hold) does nothing more if either changed meanwhile.
    this.games = 0;
    this.stops = 0;
    // Lets a held run carry on (set while a step waits for Resume).
    this.release = null;
    // The two buttons let go of the keyboard once clicked, so that the space bar and Enter do not press them again by accident.
    pauseButton.addEventListener('click', () => { pauseButton.blur(); this.toggle(); });
    stopButton.addEventListener('click', () => { stopButton.blur(); this.stop(); });
    // The number of games is tidied up when its box is left; Enter and a tick hand the keyboard back to the game.
    gamesInput.addEventListener('change', () => { gamesInput.value = gamesAsked(); });
    gamesInput.addEventListener('keydown', (event) => { if (event.key === 'Enter') gamesInput.blur(); });
    eachInput.addEventListener('change', () => eachInput.blur());
    // The controls follow the mode and the Human / Agent choice.
    document.getElementById('mode-select').addEventListener('change', () => this.sync());
    document.addEventListener('playerchange', () => this.sync());
    this.sync();
  }

  // A game has started; `recorded` says whether it is the agent's in Training mode. The first such game starts a run of as many games as the box asks for; a game of any other kind ends the run.
  started(recorded) {
    this.games += 1;
    this.held = false;
    if (!recorded) this.running = false;
    else if (!this.running || this.completed === this.total) {
      this.running = true;
      this.total = gamesAsked();
      this.completed = 0;
    }
    this.sync();
  }

  // A game is over; `saved` is the promise of its saved result. In a run, once the result is saved (and the network trained, if the box is ticked) the next game starts, until the run has played its number of games.
  async ended(saved) {
    if (!this.running) return;
    this.completed += 1;
    this.sync();
    // This step goes on only while no other game has started, Stop was not pressed and the run is still on.
    const { games, stops } = this;
    const current = () => games === this.games && stops === this.stops && this.running;
    const showUntil = performance.now() + NEXT_GAME_MS;
    const result = await saved;
    if (hosted && current() && !result) { this.stop(); return; }
    if (current() && eachInput.checked) {
      const state = await train();
      if (hosted && current() && state === 'failed') { this.stop(); return; }
    }
    await new Promise((resolve) => { setTimeout(resolve, Math.max(0, showUntil - performance.now())); });
    // Held with Pause: wait here for Resume.
    while (current() && this.held) await new Promise((resolve) => { this.release = resolve; });
    if (!current()) return;
    // The run is over when its games are played, or when Training with Agent is no longer what is chosen.
    if (this.completed >= this.total || rangePlayer() !== 'agent') {
      this.running = false;
      this.sync();
      return;
    }
    this.game.play();
  }

  // Pause / Resume: holds or resumes the running game; between two games it holds or releases the start of the next one.
  toggle() {
    if (['playing', 'paused'].includes(this.game.state())) this.game.pause();
    else {
      this.held = !this.held;
      if (!this.held) this.release?.();
    }
    this.sync();
  }

  // Stop: ends the run; a game that is running or paused is given up.
  stop() {
    this.stops += 1;
    this.running = false;
    this.held = false;
    this.release?.();
    if (['playing', 'paused'].includes(this.game.state())) this.game.stop();
    this.sync();
  }

  // Show the controls only while Training with Agent is chosen (the two buttons also for as long as a run is on), and keep the buttons in step with the run: they work only during a run, and Pause reads Resume while the game or the run is held.
  sync() {
    const chosen = rangePlayer() === 'agent';
    frame.classList.toggle('agent-run', chosen || this.running);
    // The overlay disappears during play. Move the same Games box beside Pause
    // for the duration of the session, then return the editable input to Play.
    if (this.running && gamesBox.parentElement === setupActions) pauseButton.before(gamesBox);
    if (!this.running && gamesBox.parentElement !== setupActions) setupActions.append(gamesBox);
    gamesBox.hidden = !(chosen || this.running);
    gamesInput.hidden = this.running;
    gamesProgress.hidden = !this.running;
    if (this.running) gamesProgress.value = `${this.completed}/${this.total}`;
    eachBox.hidden = !chosen;
    pauseButton.hidden = !(chosen || this.running);
    stopButton.hidden = pauseButton.hidden;
    pauseButton.disabled = !this.running;
    stopButton.disabled = !this.running;
    pauseButton.textContent = this.running && (this.game.state() === 'paused' || this.held) ? 'Resume' : 'Pause';
  }
}
