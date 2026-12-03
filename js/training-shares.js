// Training shares: one slider per key and one for I (inertia), under the controls bar in Training mode; each sets what percent of that key's recorded heartbeats the training learns from.
import { TRAINING_SHARES } from './training-capture.js';
import { MOVES } from '../neural-network/nn.js';

// The row that holds the sliders, and the mode dropdown's value.
const box = document.getElementById('training-shares');
const modeSelect = document.getElementById('mode-select');

// One slider per move, in the order of the network's outputs: the key on the left, its percentage on the right, the slider underneath; each starts at the share set in config.json.
const sliders = new Map();
for (const move of MOVES) {
  const cell = document.createElement('label');
  cell.className = 'share';
  const key = document.createElement('span');
  key.className = 'share-key';
  key.textContent = move;
  const value = document.createElement('output');
  value.className = 'share-value';
  const slider = document.createElement('input');
  Object.assign(slider, { type: 'range', min: 0, max: 100, step: 1, value: Number(TRAINING_SHARES[move] ?? 100) });
  slider.setAttribute('aria-label', `Percent of the ${move} heartbeats used in the training`);
  // Moving a slider updates its percentage and how far its track is filled.
  const show = () => {
    value.textContent = `${slider.value}%`;
    slider.style.setProperty('--share', `${slider.value}%`);
  };
  slider.addEventListener('input', show);
  // After a drag the slider lets go of the keyboard, so the arrow keys turn the cursor again instead of moving the slider.
  slider.addEventListener('pointerup', () => slider.blur());
  show();
  cell.append(key, value, slider);
  box.append(cell);
  sliders.set(move, slider);
}

// The shares as the sliders are set right now: the percent for each move, such as { W: 100, I: 25 }.
export function trainingShares() {
  return Object.fromEntries([...sliders].map(([move, slider]) => [move, Number(slider.value)]));
}

// The sliders are only shown while the mode is Training.
function showForMode() {
  box.hidden = modeSelect.value !== 'training';
}
modeSelect.addEventListener('change', showForMode);
showForMode();
