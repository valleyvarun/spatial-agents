// Human mode in training: no network runs while a human plays, so on every heartbeat of such a game this works out what the network would have been given and which key the human pressed, for the diagram's input and output circles.
import { HEARTBEAT } from './training-capture.js';
import { MOVEMENT_PLACES } from './network-diagram.js';
import { MOVES, brightness, buildInputs, remember } from '../neural-network/nn.js';

export class Human {
  // Starts as a new run does.
  constructor() {
    this.startRun();
  }

  // A new run starts with empty memories and nothing to show yet.
  startRun() {
    // The key recorded at each heartbeat so far (the keys among them are the movement memory), and smaller copies of the latest images seen (the short-term memory) and of the first images that showed the beacon (the key memory).
    this.keys = [];
    this.seen = [];
    this.kept = [];
    // The inputs of the latest heartbeat, which wait for the key that answers them.
    this.inputs = null;
  }

  // Call with what the training capture took on a heartbeat (its number, the image's pixels, the key and the battery level): gives back the inputs of the heartbeat before and, as the outputs, 1 for the key pressed since then and 0 for the others; null on a run's first heartbeat, which has none before it.
  update({ beat, pixels, key, battery }) {
    // The key recorded now answers what was seen at the heartbeat before: the same pair the training learns from.
    const shown = this.inputs && { inputs: this.inputs, outputs: MOVES.map((move) => Number(move === key)) };
    // This heartbeat's inputs, as the network would be given them: the image, the visual memories from before it, the keys pressed up to now, the battery and the time.
    const vision = brightness(pixels);
    this.keys.push(key);
    this.inputs = buildInputs(vision, this.seen, this.kept, this.keys, battery, beat * HEARTBEAT, MOVEMENT_PLACES);
    // The image just seen joins the short-term memory and, if it shows the beacon and there is still room, the key memory.
    [this.seen, this.kept] = remember(this.seen, this.kept, vision);
    return shown;
  }
}
