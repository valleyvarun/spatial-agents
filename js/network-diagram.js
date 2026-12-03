// Neural-network diagram in the right frame: vision, short-term memory, key memory, movement memory, battery and time inputs, four hidden layers of 64, 8 outputs; a still drawing until a game is played: in a game the agent plays it shows the network's values on every heartbeat, in a game a human plays in training mode its input and output circles show what the network would have been given and the key pressed.
import { LiveLines } from './network-lines.js';
import { HEARTBEAT, KEY_MEMORY, SHORT_TERM, VISION } from './training-capture.js';

const canvas = document.getElementById('network-diagram');

// The movement memory strip: one small circle for each key press the memory holds.
const MOVEMENT_GROUP = Object.freeze({ label: 'movement\nmemory', columns: 60, rows: 6, grids: 1, size: 1, spacing: 1 });
// How many key presses the movement memory holds: a game a human plays takes it from here, as it has no network weights to count them from.
export const MOVEMENT_PLACES = MOVEMENT_GROUP.columns * MOVEMENT_GROUP.rows;
// Input groups, stacked top-left with a label on their left: vision (a grid of larger circles standing for the image the agent sees), short-term memory and key memory (one small grid for each image they hold, side by side), the movement memory strip, then single battery and time inputs.
const INPUT_GROUPS = Object.freeze([
  Object.freeze({ label: 'vision', columns: 16, rows: 9, grids: 1, size: 1.6, spacing: 2, image: VISION }),
  Object.freeze({ label: 'short term\nmemory\n(visual)', columns: 4, rows: 3, grids: SHORT_TERM.images, size: 1.6, spacing: 2, image: SHORT_TERM }),
  Object.freeze({ label: 'key memory\n(visual)', columns: 4, rows: 3, grids: KEY_MEMORY.images, size: 1.6, spacing: 2, image: KEY_MEMORY }),
  MOVEMENT_GROUP,
  Object.freeze({ label: 'battery', columns: 1, rows: 1, grids: 1, size: 1.6, spacing: 1 }),
  Object.freeze({ label: 'time', columns: 1, rows: 1, grids: 1, size: 1.6, spacing: 1 }),
]);
// Empty columns between two grids of the same group.
const GRID_GAP = 1;
// A group's width and height, counted in the spacing of plain circles (a group's `spacing` stretches the distance between its circles, its `size` the circles themselves).
const groupWidth = (group) => group.spacing * (group.grids * (group.columns - 1) + (group.grids - 1) * (GRID_GAP + 1));
const groupHeight = (group) => group.spacing * (group.rows - 1);
// Share of the width between the labels given to the widest input group; the rest holds the equal layer gaps.
const INPUT_AREA = 0.42;
const HIDDEN_LAYERS = [64, 64, 64, 64];
// Each hidden layer zigzags between two columns this far apart (in row spacings), halving its height.
const STAGGER = 0.9;
// Vertical distance between consecutive hidden nodes, in row spacings, used only when the game stage is not beside the diagram.
const NODE_STEP = 0.635;
// The game stage the diagram lines up with: bracket lines level with its top edge, bottom circles level with its bottom edge.
const stage = document.querySelector('.game-frame');
// Output nodes from top to bottom, each labelled on its right with its key and the action it stands for.
const OUTPUT_LABELS = Object.freeze([
  Object.freeze({ key: 'W', action: 'move forward' }),
  Object.freeze({ key: 'D', action: 'move right' }),
  Object.freeze({ key: '>', action: 'turn right' }),
  Object.freeze({ key: '0', action: 'stand still' }),
  Object.freeze({ key: '<', action: 'turn left' }),
  Object.freeze({ key: 'A', action: 'move left' }),
  Object.freeze({ key: 'S', action: 'move back' }),
  Object.freeze({ key: 'I', action: 'inertia' }),
]);
// Bracketed sections across the top, left to right: inputs, hidden layers, outputs.
const SECTIONS = Object.freeze(['perception', 'brain', 'body']);
// Bracket geometry: distance above the diagram, end-tick length, and the space between neighbouring brackets.
const BRACKET = Object.freeze({ offset: 42, tick: 8, gap: 12, title: 8 });
// Caption under the diagram, as far below it as the bracket lines are above: the time between two runs of the network (the heartbeat set in config.json), in milliseconds.
const CAPTION = `pulse = ${Math.round(HEARTBEAT * 1000)}ms`;
// Circle, label, bracket and connection-line colors of the still drawing (every connection line uses the same color).
const COLORS = Object.freeze({
  input: '#55258c', hidden: '#8f8a99', output: '#ffffff',
  link: 'rgba(185, 153, 225, 0.18)', label: '#ffffff', bracket: '#ffffff',
});
// Live colors, from the violet of the inputs for a value of 0 to the white of the outputs for a value of 1, in 256 even steps.
const channels = (hex) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
const VIOLET = channels(COLORS.input);
const WHITE = channels(COLORS.output);
const SHADES = Array.from({ length: 256 }, (_, step) => `rgb(${VIOLET.map((low, c) => Math.round(low + (WHITE[c] - low) * step / 255)).join(', ')})`);
const FONT = 'Consolas, "Courier New", monospace';
// Space between a label and the circles it names, and the height of one line of a label that has several, in font sizes.
const LABEL_GAP = 10;
const LABEL_LINE = 1.35;
// The live connection lines have their own canvas underneath, drawn with WebGL (js/network-lines.js).
const liveLines = new LiveLines(document.getElementById('network-lines'), VIOLET, WHITE);
// What the canvas size decides (fonts, positions and each node's lines), worked out again whenever the frame changes size.
let geometry = null;
// The values on show, one list per layer from the input circles to the outputs (the hidden layers have none in a game a human plays); null while the diagram is a still drawing.
let activity = null;
// Whether the connection lines show values too: they do when the network ran, and stay as in the still drawing when a human plays.
let liveLinks = false;

// The live color step for a value: 0 and below is the first step (violet), 1 and above is the last (white).
function shadeOf(value) {
  return Math.round((value > 0 ? Math.min(value, 1) : 0) * (SHADES.length - 1));
}

// The value each input circle shows: a circle of an image grid stands for a block of that image's pixels and shows their average; every other circle shows its own input.
function circleValues(inputs) {
  const shown = [];
  let first = 0;
  for (const { columns, rows, grids, image } of INPUT_GROUPS) {
    const width = image?.width ?? columns;
    const height = image?.height ?? rows;
    for (let grid = 0; grid < grids; grid += 1) {
      for (let r = 0; r < rows; r += 1) {
        for (let c = 0; c < columns; c += 1) {
          // The block under this circle reaches from its own share of the image's width and height to the next circle's.
          const [fromX, toX] = [Math.floor(c * width / columns), Math.floor((c + 1) * width / columns)];
          const [fromY, toY] = [Math.floor(r * height / rows), Math.floor((r + 1) * height / rows)];
          let sum = 0;
          for (let y = fromY; y < toY; y += 1) {
            for (let x = fromX; x < toX; x += 1) sum += inputs[first + y * width + x];
          }
          shown.push(sum / ((toX - fromX) * (toY - fromY)));
        }
      }
      first += width * height;
    }
  }
  return shown;
}

// Node, label, bracket and caption positions for the current canvas size, leaving room for labels on both sides, titles on top and the caption underneath.
// `span` is the game stage's top and bottom in canvas coordinates, or null when the stage is not beside the diagram.
function layout(width, height, leftLabelWidth, rightLabelWidth, labelLine, headingSpace, footSpace, span) {
  const pad = Math.max(14, Math.min(width, height) * 0.06);
  const left = pad + leftLabelWidth + LABEL_GAP;
  const right = width - pad - rightLabelWidth - LABEL_GAP;
  const usable = right - left;
  // Equal gaps: end of the input area -> hidden 1 -> hidden 2 -> hidden 3 -> hidden 4 -> outputs.
  const steps = HIDDEN_LAYERS.length + 1;
  const minimumGap = 4;
  const rows = HIDDEN_LAYERS[0];
  // Row spacing (as if each layer were one column filling the height), unless the layer gaps would get too narrow.
  const pitch = Math.min((height - pad * 2) / (rows - 1), usable * (1 - INPUT_AREA) / (steps * minimumGap));
  const radius = Math.max(0.6, pitch * 0.32);
  // Input spacing: the widest group fills the input area, never larger than 0.62 of the hidden spacing.
  const widest = Math.max(...INPUT_GROUPS.map(groupWidth));
  const inputPitch = Math.min(usable * INPUT_AREA / widest, pitch * 0.62);
  const inputRadius = Math.max(0.5, inputPitch * 0.36);
  // Layers after the input area, all the same distance apart.
  const inputRight = left + widest * inputPitch;
  const step = (right - inputRight) / steps;
  const layerX = Array.from({ length: steps }, (_, i) => inputRight + step * (i + 1));
  // Input groups are one layer gap apart; closer where they would otherwise reach below the hidden layers, but never so close that a label of several lines runs into the next label.
  const groupsHeight = INPUT_GROUPS.reduce((sum, group) => sum + groupHeight(group) * inputPitch, 0);
  const gaps = INPUT_GROUPS.length - 1;
  const closest = labelLine * 2.5;

  // Vertical: match the game stage beside it (bracket lines at its top edge, titles just above, bottom circles at its bottom edge);
  // otherwise use the fixed stagger height, at the top of the frame with the titles above and the caption below.
  let top;
  let nodeStep;
  let groupGap;
  if (span) {
    top = span.top + BRACKET.offset;
    nodeStep = (span.bottom - radius * 1.6 - top) / (rows - 1);
    groupGap = Math.max(closest, Math.min(step, ((rows - 1) * nodeStep - groupsHeight) / gaps));
  } else {
    groupGap = Math.max(closest, step);
    nodeStep = Math.min(pitch * NODE_STEP, (height - pad * 2 - headingSpace - footSpace) / (rows - 1));
    top = pad + headingSpace;
  }
  const hiddenHeight = (rows - 1) * nodeStep;
  const inputsHeight = groupsHeight + gaps * groupGap;

  // Inputs: groups stacked on the left, vertically centered on the hidden layers; each records where its label goes.
  const inputs = [];
  const labels = [];
  let y = top + Math.max(0, (hiddenHeight - inputsHeight) / 2);
  for (const group of INPUT_GROUPS) {
    const size = inputRadius * group.size;
    const gap = inputPitch * group.spacing;
    // A group's grids sit side by side, each filled row by row.
    for (let grid = 0; grid < group.grids; grid += 1) {
      const x = left + grid * (group.columns + GRID_GAP) * gap;
      for (let r = 0; r < group.rows; r += 1) {
        for (let c = 0; c < group.columns; c += 1) inputs.push({ x: x + c * gap, y: y + r * gap, size });
      }
    }
    labels.push({ text: group.label, y: y + groupHeight(group) * inputPitch / 2 });
    y += groupHeight(group) * inputPitch + groupGap;
  }

  // Hidden layers: consecutive nodes alternate between a left and a right column, half a row apart.
  const offset = pitch * STAGGER / 2;
  const hidden = HIDDEN_LAYERS.map((count, layer) => Array.from({ length: count }, (_, i) => ({
    x: layerX[layer] + (i % 2 ? offset : -offset), y: top + i * nodeStep,
  })));
  // Outputs: spread over the same height as the hidden layers.
  const outputGap = hiddenHeight / (OUTPUT_LABELS.length - 1);
  const outputs = OUTPUT_LABELS.map((_, i) => ({ x: layerX.at(-1), y: top + i * outputGap }));

  // Brackets: perception over the inputs and their fan, brain over the hidden layers, body over the outputs and their labels.
  const brainFrom = layerX[0] - offset - radius;
  const brainTo = layerX[HIDDEN_LAYERS.length - 1] + offset + radius;
  const bracketY = top - BRACKET.offset;
  const labelsEnd = right + radius * 1.6 + LABEL_GAP + rightLabelWidth;
  const spans = [[pad, brainFrom - BRACKET.gap], [brainFrom, brainTo], [brainTo + BRACKET.gap, labelsEnd]];
  const brackets = SECTIONS.map((text, i) => ({ text, from: spans[i][0], to: spans[i][1], y: bracketY }));
  // Caption: centered under the whole diagram, below its lowest circles (and never off the bottom of the frame).
  const caption = { x: (pad + labelsEnd) / 2, y: Math.min(top + Math.max(hiddenHeight, inputsHeight) + BRACKET.offset, height - footSpace + BRACKET.offset) };

  return { radius, labelX: left - LABEL_GAP, labels, brackets, caption, layers: [inputs, ...hidden, outputs] };
}

// Size the canvas to its frame and work out what only depends on that size: the fonts, the label widths, the positions and every node's lines.
function measure() {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (!width || !height) return null;
  const ratio = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  const context = canvas.getContext('2d');

  // Labels are drawn in capitals so every word has the same visual height; measure them first so the layout can make room (a label with several lines needs the room of its longest).
  const labelSize = Math.round(Math.min(13, Math.max(9, height * 0.016)));
  const keySize = Math.round(Math.min(15, Math.max(10, height * 0.019)));
  const labelFont = `${labelSize}px ${FONT}`;
  const keyFont = `${keySize}px ${FONT}`;
  const headingFont = `${keySize}px ${FONT}`;
  const widest = (texts) => Math.max(...texts.map((text) => context.measureText(text.toUpperCase()).width));
  context.font = labelFont;
  const leftLabelWidth = widest(INPUT_GROUPS.flatMap((group) => group.label.split('\n')));
  const actionWidth = widest(OUTPUT_LABELS.map((label) => `(${label.action})`));
  context.font = keyFont;
  const keyWidth = widest(OUTPUT_LABELS.map((label) => label.key));
  const rightLabelWidth = keyWidth + LABEL_GAP + actionWidth;
  // Room above the diagram for the section titles (from the top of their capitals down to the circles), and below it for the caption (from the circles down to its lower edge).
  context.font = headingFont;
  const capHeight = context.measureText('PERCEPTION').actualBoundingBoxAscent || keySize * 0.75;
  const headingSpace = capHeight + BRACKET.title + BRACKET.offset;
  const footSpace = BRACKET.offset + labelSize;
  // Line up with the game stage when it sits beside the diagram (not when the frames are stacked).
  let span = null;
  if (stage) {
    const frame = canvas.getBoundingClientRect();
    const box = stage.getBoundingClientRect();
    const stageTop = box.top - frame.top;
    const stageBottom = box.bottom - frame.top;
    const titleRoom = headingSpace - BRACKET.offset;
    if (stageTop >= titleRoom && stageBottom <= height && stageBottom - stageTop > headingSpace * 3) span = { top: stageTop, bottom: stageBottom };
  }
  const labelLine = labelSize * LABEL_LINE;
  const plan = layout(width, height, leftLabelWidth, rightLabelWidth, labelLine, headingSpace, footSpace, span);

  // Every node's connection lines to the next layer: one path per node for the still drawing, and the same lines for the live canvas.
  const links = [];
  for (let i = 0; i < plan.layers.length - 1; i += 1) {
    for (const source of plan.layers[i]) {
      const path = new Path2D();
      for (const target of plan.layers[i + 1]) {
        path.moveTo(source.x, source.y);
        path.lineTo(target.x, target.y);
      }
      links.push(path);
    }
  }
  liveLines.setLines(plan.layers, canvas.width, canvas.height, ratio);
  // `still` will hold the picture of the still connection lines, made the first time it is needed at this size.
  return { width, height, ratio, labelFont, labelLine, keyFont, headingFont, keyWidth, links, still: null, ...plan };
}

// A picture of the still connection lines, the size of the canvas: every line a crisp one-device-pixel line with plain ends, all in the same color.
function stillLines({ ratio, links }) {
  const picture = document.createElement('canvas');
  picture.width = canvas.width;
  picture.height = canvas.height;
  const context = picture.getContext('2d');
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.lineWidth = 1 / ratio;
  context.lineCap = 'butt';
  context.lineJoin = 'miter';
  context.strokeStyle = COLORS.link;
  for (const path of links) context.stroke(path);
  return picture;
}

// Draw the connection lines, then the circles, then the labels, the section brackets and the caption.
function draw() {
  if (!geometry) return;
  const { width, height, ratio, labelFont, labelLine, keyFont, headingFont, keyWidth, radius, labelX, labels, brackets, caption, layers } = geometry;
  const context = canvas.getContext('2d');
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.clearRect(0, 0, width, height);

  if (activity && liveLinks && liveLines.ready) {
    // Live connection lines, on the canvas underneath: each line has the color of the value it carries away from its node, and where lines cross the brightest shows.
    liveLines.draw(Uint8Array.from(layers.slice(0, -1).flatMap((layer, i) => layer.map((_, node) => shadeOf(activity[i]?.[node])))));
  } else {
    // Still connection lines, on this canvas: their picture, made once for this size, is copied on pixel for pixel (there are too many lines to draw again on every heartbeat of a human's game).
    liveLines.clear();
    geometry.still ??= stillLines(geometry);
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.drawImage(geometry.still, 0, 0);
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
  }

  // Circles: violet inputs (those of the image grids, the battery and the time slightly larger), grey hidden nodes, larger white outputs; live, each input and output circle has the color of its own value.
  const outputRadius = radius * 1.6;
  const circle = (point, size) => {
    const r = point.size ?? size;
    context.moveTo(point.x + r, point.y);
    context.arc(point.x, point.y, r, 0, Math.PI * 2);
  };
  layers.forEach((layer, i) => {
    const size = i === layers.length - 1 ? outputRadius : radius;
    if (activity && (i === 0 || i === layers.length - 1)) {
      layer.forEach((point, node) => {
        context.fillStyle = SHADES[shadeOf(activity[i]?.[node])];
        context.beginPath();
        circle(point, size);
        context.fill();
      });
    } else {
      context.fillStyle = i === 0 ? COLORS.input : i === layers.length - 1 ? COLORS.output : COLORS.hidden;
      context.beginPath();
      for (const point of layer) circle(point, size);
      context.fill();
    }
  });

  // Labels, all white: input group names on the left (the lines of a longer name stacked around its group's middle), then a key column and an action column right of the outputs.
  context.textBaseline = 'middle';
  context.fillStyle = COLORS.label;
  context.font = labelFont;
  context.textAlign = 'right';
  for (const label of labels) {
    const lines = label.text.toUpperCase().split('\n');
    lines.forEach((line, i) => context.fillText(line, labelX, label.y + (i - (lines.length - 1) / 2) * labelLine));
  }
  context.textAlign = 'left';
  layers.at(-1).forEach((node, i) => {
    const keyX = node.x + outputRadius + LABEL_GAP;
    context.font = keyFont;
    context.fillText(OUTPUT_LABELS[i].key.toUpperCase(), keyX, node.y);
    context.font = labelFont;
    context.fillText(`(${OUTPUT_LABELS[i].action.toUpperCase()})`, keyX + keyWidth + LABEL_GAP, node.y);
  });
  // Caption under the diagram, written as it is.
  context.textAlign = 'center';
  context.fillText(CAPTION, caption.x, caption.y);

  // Section brackets: a white line with downward end ticks, its title centered above.
  context.strokeStyle = COLORS.bracket;
  context.lineWidth = 1.5;
  context.lineCap = 'round';
  context.lineJoin = 'round';
  context.font = headingFont;
  context.textAlign = 'center';
  context.textBaseline = 'alphabetic';
  for (const bracket of brackets) {
    context.beginPath();
    context.moveTo(bracket.from, bracket.y + BRACKET.tick);
    context.lineTo(bracket.from, bracket.y);
    context.lineTo(bracket.to, bracket.y);
    context.lineTo(bracket.to, bracket.y + BRACKET.tick);
    context.stroke();
    context.fillText(bracket.text.toUpperCase(), (bracket.from + bracket.to) / 2, bracket.y - BRACKET.title);
  }
}

// Show the network's values of one heartbeat (one list per layer, from all its inputs to the outputs), or go back to the still drawing with null.
export function showActivity(values) {
  if (!values && !activity) return;
  activity = values && [circleValues(values[0]), ...values.slice(1)];
  liveLinks = Boolean(values);
  draw();
}

// Show one heartbeat of a game a human plays, on the input and output circles only: `inputs` is everything the network would have been given, `outputs` one value per output (no network ran, so the lines and the hidden layers stay as in the still drawing).
export function showCircles(inputs, outputs) {
  activity = [circleValues(inputs), ...HIDDEN_LAYERS.map(() => null), outputs];
  liveLinks = false;
  draw();
}

// Measure and redraw whenever the frame or the game stage changes size, or the window resizes (which can move the stage).
function resize() {
  geometry = measure();
  draw();
}
if (canvas) {
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  if (stage) observer.observe(stage);
  window.addEventListener('resize', resize);
}
