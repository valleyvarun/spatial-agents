// Agent mode: on every heartbeat of a game the agent plays, the neural network gets what the agent sees, remembers and knows, and the agent makes the move it decides.
import { HEARTBEAT } from './training-capture.js';
import { NeuralNetwork, brightness, decide, remember } from '../neural-network/nn.js';
import { hosted, loadWeights, notifyCloud } from './cloud-store.js';

export class Agent {
  // `eye` is the training capture: its view (what the player sees, without the cursor) is exactly what the recorded games saved.
  constructor(eye) {
    this.eye = eye;
    // The network for the current run (null until its weights are in), and the last network that loaded (kept in case the weights cannot be read once).
    this.network = null;
    this.loaded = null;
    // Whether the agent plays the current run, and how many runs there have been (weights that arrive for an earlier run are not used for a later one).
    this.playing = false;
    this.runs = 0;
    // True while the weights for the current run are being loaded: the game waits for them, so that the agent's first heartbeat is the start itself.
    this.loading = false;
    // The heartbeats played so far in this run, and the move made at each of them (the keys among them are the network's movement memory).
    this.beat = 0;
    this.moves = [];
    // Smaller copies of the latest images seen (the short-term memory), and of the first images that showed the beacon (the key memory).
    this.seen = [];
    this.kept = [];
    // The movement the agent is holding: 1 forward (W), -1 backward (S), 0 none.
    this.move = 0;
  }

  // A new run starts from heartbeat zero with empty memories; if the agent plays it, the network's current weights are loaded first (a training may have changed them).
  startRun(plays) {
    this.playing = plays;
    this.beat = 0;
    this.moves = [];
    this.seen = [];
    this.kept = [];
    this.move = 0;
    const run = (this.runs += 1);
    this.network = null;
    this.loading = plays;
    if (!plays) return;
    const weights = hosted ? loadWeights().then(({ layers }) => new NeuralNetwork(layers)) : NeuralNetwork.load();
    weights
      .then((network) => { if (run === this.runs) this.loaded = network; })
      .catch((error) => {
        if (run !== this.runs) return;
        const message = this.loaded ? 'Using the last loaded weights.' : 'Could not load agent weights.';
        if (hosted) notifyCloud(`${message} ${error.message}`);
        console.warn(message, error);
      })
      .then(() => {
        if (run !== this.runs) return;
        this.network = this.loaded;
        this.loading = false;
      });
  }

  // Call every frame: on each heartbeat of a game the agent plays, it looks, runs the network and makes the move decided; gives back the network's values on a heartbeat, otherwise null.
  update(game) {
    if (!this.playing || !this.network || game.state !== 'playing') return null;
    if (game.elapsed + 1e-6 < this.beat * HEARTBEAT) return null;
    const vision = this._see();
    const values = this.network.run(vision, this.seen, this.kept, this.moves, game.battery * 100, this.beat * HEARTBEAT);
    const move = decide(values.at(-1));
    this._make(game, move);
    // In a recorded game (one played in Training mode) the capture saves this heartbeat: what was just seen, the battery level and the move made.
    this.eye.keep(game, move);
    this.moves.push(move);
    // The image just seen joins the short-term memory and, if it shows the beacon and there is still room, the key memory.
    [this.seen, this.kept] = remember(this.seen, this.kept, vision);
    this.beat += 1;
    return values;
  }

  // What the agent sees: the player's view without the cursor, as one brightness value per pixel (0 is black, 100 is white), the way the trainer reads the saved images.
  _see() {
    return brightness(this.eye.look());
  }

  // Make a move in the game: W and S are held until the next W, S or 0; A and D change lanes and < and > turn, as single taps that keep whatever is held; I changes nothing.
  _make(game, move) {
    if (move === 'W') this.move = 1;
    else if (move === 'S') this.move = -1;
    else if (move === '0') this.move = 0;
    else if (move === 'A' || move === 'D') game.changeLane(move === 'A' ? -1 : 1);
    else if (move === '<' || move === '>') game.turn(move === '<' ? -1 : 1);
  }
}
