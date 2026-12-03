// Train model button: starts the training on the capture server and shows its progress in the bar beside the button.
import { capture } from './training-capture.js';
import { gameRange, rangePlayer, refreshGames } from './game-range.js';
import { trainingShares } from './training-shares.js';
import { hosted, user } from './cloud-store.js';

// The button, the progress bar, the part of the bar that fills up, and the text on the bar.
const button = document.getElementById('train-button');
const bar = document.getElementById('training-progress');
const fill = document.getElementById('training-fill');
const label = document.getElementById('training-label');
// Milliseconds between two looks at how far the training is.
const POLL_MS = 500;

// Ask the capture server to start the training on the games in the range at the top left (the agent's games or a human's, whichever the range is about), with the shares the sliders are set to (POST), or just how far it is (GET); it answers { state, progress, message }.
function ask(method) {
  const options = method === 'POST' ? { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ shares: trainingShares(), games: gameRange(), player: rangePlayer() }) } : { method };
  return capture('/training/train', options).then((response) => {
    if (!response.ok) throw new Error(`Training request failed (${response.status})`);
    return response.json();
  });
}

// Show the training's status: fill the bar, write the percentage (or why it failed), and lock the button while it runs.
function show({ state, progress, message }) {
  const percent = Math.round(progress * 100);
  fill.style.width = `${percent}%`;
  bar.setAttribute('aria-valuenow', String(percent));
  label.textContent = message && (hosted || state === 'failed') ? message : `${percent}%`;
  // A long failure message may not fit on the bar; pointing at the bar shows all of it.
  bar.title = message || '';
  button.disabled = state === 'running';
}

// Keep looking at the training until it is over, updating the bar each time; gives back (a promise of) how it ended: 'done' or 'failed'.
function follow(status) {
  show(status);
  if (status.state !== 'running') return status.state;
  return new Promise((resolve) => { setTimeout(resolve, POLL_MS); }).then(() => ask('GET')).then(follow, offline);
}

// Without the capture server nothing can be trained; say so on the bar.
function offline() {
  show({ state: 'failed', progress: 0, message: 'Capture server is not running' });
  return 'failed';
}

// Start the training and follow it to its end, as a click on the button does: the bar is emptied, the last recorded game looked up once more (for a range that follows it), and the promise given back says how the training ended ('done' or 'failed').
let trainingInBrowser;
export function train() {
  if (hosted && !user()) {
    window.dispatchEvent(new Event('requestsignin'));
    return Promise.resolve('failed');
  }
  if (trainingInBrowser) return trainingInBrowser;
  show({ state: 'running', progress: 0 });
  if (hosted) {
    const player = rangePlayer();
    const shares = trainingShares();
    trainingInBrowser = (async () => {
      try {
        await refreshGames();
        const games = gameRange();
        const { trainInBrowser } = await import('./browser-trainer.js');
        return await trainInBrowser({ player, games, shares }, show);
      } catch (error) {
        show({ state: 'failed', progress: 0, message: error.message });
        return 'failed';
      } finally {
        trainingInBrowser = null;
      }
    })();
    return trainingInBrowser;
  }
  return refreshGames().then(() => ask('POST')).then(follow, offline);
}

// Clicking the button starts the training.
button.addEventListener('click', () => {
  button.blur();
  train();
});

// A training that is running (or has finished) when the page opens is shown straight away.
if (!hosted) ask('GET').then((status) => { if (status.state === 'running' || status.state === 'done') follow(status); }, () => {});
