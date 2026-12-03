// The neural network for the game: the same network as nn.py, written for the browser and run on the same weights.json.
import { HEARTBEAT, KEY_MEMORY, SHORT_TERM, VISION } from '../js/training-capture.js';

// Vision input: the image the agent sees now, one brightness value per pixel (0 is black, 100 is white), row by row from the top left.
const VISION_INPUTS = VISION.width * VISION.height;
// Short-term memory input (visual): the images seen at the heartbeats just before this one, oldest first, each as a smaller copy; black where there is no earlier image yet.
const SHORT_TERM_PIXELS = SHORT_TERM.width * SHORT_TERM.height;
const SHORT_TERM_INPUTS = SHORT_TERM.images * SHORT_TERM_PIXELS;
// Key memory input (visual): smaller copies of the first images of the game that showed the beacon, in the order they were seen; once it is full it never changes, and it is black where nothing is kept yet.
const KEY_MEMORY_PIXELS = KEY_MEMORY.width * KEY_MEMORY.height;
const KEY_MEMORY_INPUTS = KEY_MEMORY.images * KEY_MEMORY_PIXELS;
// A smaller copy is made by averaging blocks of pixels, so the vision size has to be a whole multiple of both smaller sizes.
if (![SHORT_TERM, KEY_MEMORY].every((size) => Number.isInteger(VISION.width / size.width) && Number.isInteger(VISION.height / size.height))) throw new Error('config.json: the vision size has to be a whole multiple of the short-term memory size and of the key memory size');
// Movement memory input: the keys pressed so far in the game, one place per key press in the order they were pressed (a heartbeat without a key press, I, is not remembered); each place holds its key's code, or 0 while it is not used yet.
const MOVEMENT_CODES = Object.freeze({ S: 1, A: 2, '<': 3, '0': 4, '>': 5, D: 6, W: 7 });
// The 8 outputs in the diagram's order: forward, lane right, turn right, stand still, turn left, lane left, back, and inertia (press nothing and carry on as before).
export const MOVES = Object.freeze(['W', 'D', '>', '0', '<', 'A', 'S', 'I']);
// The largest value each kind of input can take; dividing by it brings every input into the range 0 to 1.
const VISION_MAX = 100;
const MOVEMENT_MAX = 7;
const BATTERY_MAX = 100;
// How much red, green and blue count towards a pixel's brightness: the same greyscale weights nn.py uses on the saved images.
const GREY_WEIGHTS = Object.freeze([0.299, 0.587, 0.114]);

// Hidden-layer activation (ReLU): a negative sum becomes 0, a positive sum passes through unchanged.
const relu = (x) => (x > 0 ? x : 0);

// Output activation (sigmoid): squashes any sum into the range 0 to 1.
function sigmoid(x) {
  if (x >= 0) return 1 / (1 + Math.exp(-x));
  const e = Math.exp(x);
  return e / (1 + e);
}

// One layer: every node adds up each input times its weight, adds its bias, then applies the activation.
function layerValues(inputs, layer, activation) {
  return layer.weights.map((nodeWeights, node) => {
    let sum = 0;
    for (let i = 0; i < inputs.length; i += 1) sum += nodeWeights[i] * inputs[i];
    return activation(sum + layer.biases[node]);
  });
}

// The move the network decides on: the one with the highest output.
export function decide(outputs) {
  return MOVES[outputs.indexOf(Math.max(...outputs))];
}

// The brightness of every pixel of an image, from 0 (black) to 100 (white), the way nn.py reads the saved images; `pixels` holds red, green, blue and alpha for each pixel, row by row from the top left.
export function brightness(pixels) {
  const [red, green, blue] = GREY_WEIGHTS;
  return Array.from({ length: pixels.length / 4 }, (_, i) => (red * pixels[i * 4] + green * pixels[i * 4 + 1] + blue * pixels[i * 4 + 2]) * VISION_MAX / 255);
}

// A smaller copy of an image, of the given size: each of its pixels is the average of the block of pixels it covers.
export function shrink(vision, size) {
  const across = VISION.width / size.width;
  const down = VISION.height / size.height;
  const small = [];
  for (let top = 0; top < VISION.height; top += down) {
    for (let left = 0; left < VISION.width; left += across) {
      let sum = 0;
      for (let row = 0; row < down; row += 1) {
        for (let column = 0; column < across; column += 1) sum += vision[(top + row) * VISION.width + left + column];
      }
      small.push(sum / (across * down));
    }
  }
  return small;
}

// Whether an image shows the beacon: it does when enough of the pixels in its top rows are white enough.
export function showsBeacon(vision) {
  let white = 0;
  for (let i = 0; i < KEY_MEMORY.beacon.rows * VISION.width; i += 1) white += vision[i] >= KEY_MEMORY.beacon.brightness;
  return white >= KEY_MEMORY.beacon.pixels;
}

// The two visual memories after one more image was seen, as [short-term memory, key memory]: its smaller copy joins the short-term memory, which keeps only as many images as the network is given; if it shows the beacon it also joins the key memory until that is full (what the key memory holds is never replaced).
export function remember(seen, kept, vision) {
  return [
    [...seen, shrink(vision, SHORT_TERM)].slice(-SHORT_TERM.images),
    kept.length < KEY_MEMORY.images && showsBeacon(vision) ? [...kept, shrink(vision, KEY_MEMORY)] : kept,
  ];
}

// Short-term memory input: the latest of the smaller copies given (oldest first), with black in front for the earlier images that do not exist yet.
function encodeShortTerm(images) {
  const recent = images.slice(-SHORT_TERM.images);
  return [...new Array((SHORT_TERM.images - recent.length) * SHORT_TERM_PIXELS).fill(0), ...recent.flat()];
}

// Key memory input: the smaller copies kept so far, in the order they were kept, then black for the places still empty.
function encodeKeyMemory(images) {
  const kept = images.slice(0, KEY_MEMORY.images);
  return [...kept.flat(), ...new Array((KEY_MEMORY.images - kept.length) * KEY_MEMORY_PIXELS).fill(0)];
}

// Movement memory input: the keys among the moves made so far, in the order they were pressed (the latest ones if there are more than its `places`), then 0 for the places not used yet; a move of I leaves no trace.
function encodeMovement(moves, places) {
  const codes = moves.filter((move) => move !== 'I').slice(-places).map((move) => MOVEMENT_CODES[move]);
  return [...codes, ...new Array(places - codes.length).fill(0)];
}

// All the inputs in the diagram's order (vision, short-term memory, key memory, movement memory, battery, time), each scaled into the range 0 to 1; `places` is how many key presses the movement memory holds, and the time is divided by the seconds that as many heartbeats take.
export function buildInputs(vision, shortTerm, keyMemory, moves, battery, time, places) {
  if (vision.length !== VISION_INPUTS) throw new Error(`Vision needs ${VISION_INPUTS} pixel values (${VISION.width} x ${VISION.height}), got ${vision.length}`);
  return [
    ...Array.from(vision, (pixel) => pixel / VISION_MAX),
    ...encodeShortTerm(shortTerm).map((pixel) => pixel / VISION_MAX),
    ...encodeKeyMemory(keyMemory).map((pixel) => pixel / VISION_MAX),
    ...encodeMovement(moves, places).map((code) => code / MOVEMENT_MAX),
    battery / BATTERY_MAX, time / (places * HEARTBEAT),
  ];
}

// The network holding its weights; run it once every heartbeat with the newest inputs.
export class NeuralNetwork {
  // Keeps the given weights after checking that they fit the inputs and the 8 moves.
  constructor(layers) {
    const sizes = [layers[0].weights[0].length, ...layers.map((layer) => layer.biases.length)];
    // The movement memory has as many places as the weights have inputs left after vision, the two visual memories, battery and time.
    this.movementInputs = sizes[0] - VISION_INPUTS - SHORT_TERM_INPUTS - KEY_MEMORY_INPUTS - 2;
    const fits = layers.every((layer, i) => layer.weights.length === sizes[i + 1] && layer.weights.every((row) => row.length === sizes[i]));
    if (this.movementInputs < 1 || sizes.at(-1) !== MOVES.length || !fits) throw new Error(`The weights are for layers ${sizes.join(', ')}, which do not fit the network`);
    this.layers = layers;
  }

  // Loads the stored weights (weights.json, next to this file), fresh every time so that a new training is picked up.
  static async load() {
    const response = await fetch(new URL('./weights.json', import.meta.url), { cache: 'no-store' });
    if (!response.ok) throw new Error(`No weights file (${response.status})`);
    return new NeuralNetwork((await response.json()).layers);
  }

  // One run of the whole network: every layer's values, from the inputs (the movement memory has as many places as these weights have room for) through the hidden layers (ReLU) to the 8 outputs (sigmoid).
  run(vision, shortTerm, keyMemory, moves, battery, time) {
    const values = [buildInputs(vision, shortTerm, keyMemory, moves, battery, time, this.movementInputs)];
    this.layers.forEach((layer, i) => values.push(layerValues(values[i], layer, i === this.layers.length - 1 ? sigmoid : relu)));
    return values;
  }
}
