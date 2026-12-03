import '../vendor/tf-4.22.0.min.js';
import { unzipSync, strFromU8 } from '../vendor/fflate-0.8.3.js';
import { config, HEARTBEAT, VISION } from './training-config.js';
import { MOVES, NeuralNetwork, brightness, buildInputs, remember } from '../neural-network/nn.js';

const tf = globalThis.tf;
const agentSettings = config.agent_training;
const batchSize = 256;
const tell = (progress, message) => self.postMessage({ progress, message });

function column(bytes) {
  if (!bytes) return [];
  const rows = strFromU8(bytes).split(/\r?\n/);
  const end = rows.indexOf('');
  return end === -1 ? rows : rows.slice(0, end);
}

// Match train.py's alignment: an image at heartbeat n predicts the key at n+1.
async function openRecording({ player, game, archive }) {
  const files = unzipSync(new Uint8Array(await archive.arrayBuffer()));
  const folder = `${player}/inputs/game-${game}/`;
  const resultFile = files[folder + 'results.json'];
  if (!resultFile) return null;
  const result = JSON.parse(strFromU8(resultFile));
  const keys = column(files[folder + 'memory/keys.csv']);
  const targets = column(files[`${player}/outputs/game-${game}/keys.csv`]);
  if (!Number.isFinite(result.score) || targets.some((key, i) => key !== keys[i] || !MOVES.includes(key))) return null;
  const battery = column(files[folder + 'battery.csv']).map(Number);
  const scores = column(files[folder + 'scores.csv']).map(Number);
  const frames = [];
  for (let beat = 0; beat < Math.min(battery.length, targets.length - 1); beat++) {
    const png = files[`${folder}vision/${String(beat).padStart(4, '0')}.png`];
    if (!png) break;
    // Skip games with an older input resolution before counting their lessons.
    if (png.byteLength < 24) return null;
    const header = new DataView(png.buffer, png.byteOffset, png.byteLength);
    if (header.getUint32(16) !== VISION.width || header.getUint32(20) !== VISION.height) return null;
    frames.push(png);
  }
  if (!frames.length || !battery.every(Number.isFinite) || !scores.every(Number.isFinite)) return null;
  return { player, result, keys: targets, battery, scores, frames };
}

// The final two seconds of a human loss teach avoidance. Agent games use the
// surrounding heartbeat scores and normalize across all selected agent games.
function teach(game, beat, met, shares) {
  const move = game.keys[beat + 1];
  const scoreWeight = Math.min(game.result.score / 100, 1);
  let judgement = 0;
  let minimum = 0;
  let avoid;
  if (game.player === 'human') {
    avoid = !game.result.win && beat >= game.frames.length - Math.round(2 / HEARTBEAT);
    minimum = avoid ? 1 : scoreWeight;
    if (minimum <= 0) return null;
    const index = ++met[move];
    if (Math.floor(index * shares[move] / 100) <= Math.floor((index - 1) * shares[move] / 100)) return null;
  } else {
    const start = Math.max(0, beat - agentSettings.heartbeats_before);
    const end = Math.min(game.scores.length, beat + agentSettings.heartbeats_after + 1);
    for (let i = start; i < end; i++) judgement += game.scores[i];
    avoid = judgement < 0;
    if (!avoid && game.result.score >= agentSettings.good_score) minimum = scoreWeight;
    if (!minimum && !judgement) return null;
  }
  return { move: MOVES.indexOf(move), avoid, judgement: Math.abs(judgement), minimum };
}

async function prepareExamples(recordings, player, shares, places) {
  const canvas = new OffscreenCanvas(VISION.width, VISION.height);
  const context = canvas.getContext('2d', { willReadFrequently: true });
  const examples = [];
  const met = Object.fromEntries(MOVES.map((key) => [key, 0]));
  let strongest = 0;
  let selectedGames = 0;
  for (let i = 0; i < recordings.length; i++) {
    const row = recordings[i];
    tell(0.2 * i / recordings.length, `Reading ${row.player} game ${row.game}…`);
    if (player === 'agent' && row.player === 'human' && selectedGames === 0) break;
    const game = await openRecording(row);
    if (!game) continue;
    if (row.player === player) selectedGames++;
    let seen = [], kept = [];
    const moves = [];
    for (let beat = 0; beat < game.frames.length; beat++) {
      const bitmap = await createImageBitmap(new Blob([game.frames[beat]], { type: 'image/png' }), { colorSpaceConversion: 'none' });
      context.drawImage(bitmap, 0, 0);
      bitmap.close();
      const vision = brightness(context.getImageData(0, 0, VISION.width, VISION.height).data);
      if (beat > 0 && game.keys[beat] !== 'I') moves.push(game.keys[beat]);
      const lesson = teach(game, beat, met, shares);
      if (lesson) {
        strongest = Math.max(strongest, lesson.judgement);
        // Store examples as float32 on the CPU. Only the current training batch
        // is copied to the GPU, independent of the number of recorded games.
        lesson.inputs = Float32Array.from(buildInputs(vision, seen, kept, moves, game.battery[beat], beat * HEARTBEAT, places));
        examples.push(lesson);
      }
      [seen, kept] = remember(seen, kept, vision);
    }
  }
  if (!examples.length) throw new Error('No usable heartbeats in the selected games and training shares.');
  for (const example of examples) example.weight = Math.max(example.minimum, strongest ? example.judgement / strongest : 0);
  return examples;
}

function trainBatch(layers, optimizer, examples, order) {
  const width = examples[0].inputs.length;
  const inputs = new Float32Array(order.length * width);
  const targets = new Float32Array(order.length * MOVES.length);
  const masks = new Float32Array(targets.length);
  let totalWeight = 0;
  for (let row = 0; row < order.length; row++) {
    const sample = examples[order[row]];
    const offset = row * MOVES.length;
    inputs.set(sample.inputs, row * width);
    totalWeight += sample.weight;
    if (sample.avoid) masks[offset + sample.move] = sample.weight;
    else {
      targets[offset + sample.move] = 1;
      masks.fill(sample.weight, offset, offset + MOVES.length);
    }
  }
  return tf.tidy(() => optimizer.minimize(() => {
    let values = tf.tensor2d(inputs, [order.length, width]);
    for (const [index, layer] of layers.entries()) {
      values = values.matMul(layer.kernel).add(layer.bias);
      if (index + 1 < layers.length) values = values.relu();
    }
    // BCE with logits, with the selected output mask and game/heartbeat weight.
    const wanted = tf.tensor2d(targets, values.shape);
    const counted = tf.tensor2d(masks, values.shape);
    return tf.softplus(values).sub(values.mul(wanted)).mul(counted).sum().div(totalWeight);
  }, true));
}

function roundWeight(value) {
  if (!Number.isFinite(value)) throw new Error('Training produced a non-finite weight.');
  return Math.round(value * 1e6) / 1e6;
}

async function train({ player, recordings, shares, weights }) {
  const network = new NeuralNetwork(weights.layers);
  const examples = await prepareExamples(recordings, player, shares, network.movementInputs);
  await tf.ready();
  if (tf.getBackend() === 'webgl' && !tf.env().getBool('WEBGL_RENDER_FLOAT32_ENABLED')) {
    await tf.setBackend('cpu');
  }
  const layers = weights.layers.map((layer) => tf.tidy(() => ({
    kernel: tf.variable(tf.tensor2d(layer.weights).transpose()),
    bias: tf.variable(tf.tensor1d(layer.biases)),
  })));
  const optimizer = tf.train.adam(0.001, 0.9, 0.999, 1e-8);
  const passes = player === 'agent' ? agentSettings.passes : 100;
  const batches = Math.ceil(examples.length / batchSize);
  let steps = 0;
  for (let pass = 0; pass < passes; pass++) {
    const order = tf.util.createShuffledIndices(examples.length);
    for (let start = 0; start < order.length; start += batchSize) {
      const loss = trainBatch(layers, optimizer, examples, order.subarray(start, start + batchSize));
      const [value] = await loss.data();  // Wait for the device before scheduling the next batch.
      loss.dispose();
      if (!Number.isFinite(value)) throw new Error('Training loss is not finite.');
      steps++;
      tell(0.2 + 0.8 * steps / (passes * batches), `Training on this device · Pass ${pass + 1}/${passes}`);
    }
  }
  for (const [i, layer] of layers.entries()) {
    const kernel = layer.kernel.transpose();
    const rows = await kernel.array();
    weights.layers[i].weights = rows.map((row) => row.map(roundWeight));
    weights.layers[i].biases = Array.from(await layer.bias.data(), roundWeight);
    kernel.dispose();
  }
  return weights;
}

self.onmessage = async ({ data }) => {
  try { self.postMessage({ weights: await train(data) }); }
  catch (error) { self.postMessage({ error: error.message || String(error) }); }
};
self.postMessage({ ready: true });
