// The settings shared with the Python network and trainer: config.json at the top of the project.
export const config = await (await fetch(new URL('../config.json', import.meta.url))).json();

// Heartbeat in game seconds, set once in config.json: one image, one key and the battery level are recorded per beat.
export const HEARTBEAT = Number(config.heartbeat);
if (!(HEARTBEAT > 0)) throw new Error('config.json needs a "heartbeat" in seconds, such as 0.5');
// Vision image size, set once in config.json, and how many times larger the view is rendered before being averaged down.
export const VISION = Object.freeze({ width: Number(config.vision?.width), height: Number(config.vision?.height), supersample: 4 });
// Short-term memory (visual), set once in config.json: how many earlier images the network is given, and the smaller size it is given them at.
export const SHORT_TERM = Object.freeze({ images: Number(config.short_term_memory?.images), width: Number(config.short_term_memory?.width), height: Number(config.short_term_memory?.height) });
// Key memory (visual), set once in config.json: how many images that show the beacon the network keeps, the smaller size it keeps them at, and what counts as showing the beacon (in the image's top rows, enough pixels that are bright enough, on the scale from 0 for black to 100 for white).
export const KEY_MEMORY = Object.freeze({
  images: Number(config.key_memory?.images), width: Number(config.key_memory?.width), height: Number(config.key_memory?.height),
  beacon: Object.freeze({ rows: Number(config.key_memory?.beacon?.rows), brightness: Number(config.key_memory?.beacon?.brightness), pixels: Number(config.key_memory?.beacon?.pixels) }),
});
const wholeNumbers = [VISION.width, VISION.height, ...Object.values(SHORT_TERM), KEY_MEMORY.images, KEY_MEMORY.width, KEY_MEMORY.height, KEY_MEMORY.beacon.rows, KEY_MEMORY.beacon.pixels];
if (!wholeNumbers.every((value) => Number.isInteger(value) && value > 0) || !(KEY_MEMORY.beacon.brightness > 0)) throw new Error('config.json needs whole numbers for the "vision" size, for the sizes and numbers of images of "short_term_memory" and "key_memory", and for the beacon\'s "rows" and "pixels", and a beacon "brightness"');
// The first game that is recorded into, trained on and cleared unless the page's first number box says otherwise, set once in config.json: game-0 is left out by default.
export const FIRST_GAME = Number(config.first_game);
if (!(Number.isInteger(FIRST_GAME) && FIRST_GAME >= 0)) throw new Error('config.json needs a "first_game": a whole number of 0 or more');
// Training shares, set once in config.json: what percent of each key's recorded heartbeats (and of those without a key press, I) the training learns from; the sliders under the controls bar start at these.
export const TRAINING_SHARES = Object.freeze({ ...config.training_shares });
