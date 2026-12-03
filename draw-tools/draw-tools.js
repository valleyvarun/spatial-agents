// Draw & Clear tools: two header buttons and a page-wide drawing layer.
// Self-contained: delete this folder and its two lines in index.html to remove it.

// Pen color and stroke width (CSS pixels).
const PEN = Object.freeze({ color: '#b798ed', width: 6 });

// Header buttons: Draw toggles drawing on and off, Clear wipes the drawing.
const header = document.querySelector('.site-header');
const tools = document.createElement('div');
tools.className = 'draw-tools';
tools.setAttribute('role', 'group');
tools.setAttribute('aria-label', 'Drawing tools');
const makeButton = (label, title) => {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'draw-tool';
  button.textContent = label;
  button.title = title;
  tools.append(button);
  return button;
};
const drawButton = makeButton('Draw', 'Draw on the page (click again to stop)');
const clearButton = makeButton('Clear', 'Clear the drawing');
drawButton.setAttribute('aria-pressed', 'false');
header?.append(tools);

// Drawing layer: a transparent canvas over the whole page that only catches the pointer while drawing.
const layer = document.createElement('canvas');
layer.className = 'draw-layer';
layer.setAttribute('aria-hidden', 'true');
document.body.append(layer);
const context = layer.getContext('2d');

// Match the window size and screen density, keeping whatever has already been drawn.
function resizeLayer() {
  const ratio = window.devicePixelRatio || 1;
  const copy = document.createElement('canvas');
  copy.width = layer.width;
  copy.height = layer.height;
  if (copy.width && copy.height) copy.getContext('2d').drawImage(layer, 0, 0);
  layer.width = Math.round(window.innerWidth * ratio);
  layer.height = Math.round(window.innerHeight * ratio);
  context.setTransform(1, 0, 0, 1, 0, 0);
  if (copy.width && copy.height) context.drawImage(copy, 0, 0);
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.lineWidth = PEN.width;
  context.lineCap = 'round';
  context.lineJoin = 'round';
  context.strokeStyle = PEN.color;
}
resizeLayer();
window.addEventListener('resize', resizeLayer);

// Turn drawing on or off.
let drawing = false;
function setDrawing(on) {
  drawing = on;
  drawButton.setAttribute('aria-pressed', String(on));
  layer.classList.toggle('is-drawing', on);
}
drawButton.addEventListener('click', () => setDrawing(!drawing));
clearButton.addEventListener('click', () => context.clearRect(0, 0, window.innerWidth, window.innerHeight));

// Freehand strokes with mouse, pen or touch: each move draws a round-capped segment from the last point.
let last = null;
layer.addEventListener('pointerdown', (event) => {
  if (!drawing) return;
  layer.setPointerCapture(event.pointerId);
  last = { x: event.clientX, y: event.clientY };
  context.beginPath();
  context.moveTo(last.x, last.y);
  context.lineTo(last.x, last.y);
  context.stroke();
});
layer.addEventListener('pointermove', (event) => {
  if (!last) return;
  context.beginPath();
  context.moveTo(last.x, last.y);
  context.lineTo(event.clientX, event.clientY);
  context.stroke();
  last = { x: event.clientX, y: event.clientY };
});
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) layer.addEventListener(type, () => { last = null; });
