// Game range: two number boxes at the top left of the left frame, the first and the last game (by folder number) that Train model learns from and Clear game data deletes; they are about the games the agent played while the mode is Training and Agent is chosen, and about the games a human played otherwise.
import { FIRST_GAME, askServer } from './training-capture.js';
import { hosted, newestGame, user, notifyCloud } from './cloud-store.js';

// The two boxes, the mode and the Agent button (which decide whose games the boxes are about), the newest game that has data as the capture server last reported it (null if none, or if the server is not running), and whether the user typed their own last game.
const fromBox = document.getElementById('game-from');
const toBox = document.getElementById('game-to');
const modeSelect = document.getElementById('mode-select');
const agentButton = document.getElementById('agent-button');
let newest = null;
let typedLast = false;
// Milliseconds to wait before asking the capture server again when it did not answer, and the timer for that.
const RETRY_MS = 3000;
let retry = 0;

// Whose recorded games the boxes are about: 'agent' while the mode is Training and Agent is chosen, otherwise 'human'.
export function rangePlayer() {
  return modeSelect.value === 'training' && agentButton.getAttribute('aria-pressed') === 'true' ? 'agent' : 'human';
}
// The player whose games the boxes show right now.
let shown = rangePlayer();

// The whole number of 0 or more that a box holds, or the fallback if it holds anything else.
function numberIn(box, fallback) {
  const value = Number(box.value);
  return box.value.trim() !== '' && Number.isInteger(value) && value >= 0 ? value : fallback;
}

// The range as the boxes are set right now: { from, to }, both game numbers, the last never below the first.
export function gameRange() {
  const from = numberIn(fromBox, FIRST_GAME);
  return { from, to: Math.max(from, numberIn(toBox, newest ?? from)) };
}

// Ask the capture server for the player's newest game with data, then show it as the last game unless the user typed their own; with `defaults`, both boxes go back to their defaults (the first game set in config.json, which leaves game-0 out, and the newest game).
export async function refreshGames({ defaults = false } = {}) {
  clearTimeout(retry);
  const player = rangePlayer();
  try {
    let last = null;
    if (hosted) {
      if (user()) last = await newestGame(player);
    } else {
      const response = await askServer(`/training/${player}/games`);
      if (!response.ok) throw new Error(`No answer about the games (${response.status})`);
      last = (await response.json()).last;
    }
    // An answer about the other player's games (the choice changed while it was on its way) is dropped.
    if (player !== rangePlayer()) return;
    newest = last;
  } catch (error) {
    // The capture server did not answer (it may not be running yet): ask again shortly, so that the last game shows as soon as it does.
    if (hosted) notifyCloud(`Could not load the game range: ${error.message}`);
    else retry = setTimeout(refreshGames, RETRY_MS);
  }
  if (defaults) {
    fromBox.value = FIRST_GAME;
    typedLast = false;
  }
  if (!typedLast) toBox.value = newest === null ? '' : Math.max(numberIn(fromBox, FIRST_GAME), newest);
}

// When the mode or the Human / Agent choice changes whose games the boxes are about, the boxes start over at their defaults for that player's games.
function follow() {
  if (shown === rangePlayer()) return;
  shown = rangePlayer();
  newest = null;
  toBox.value = '';
  refreshGames({ defaults: true });
}
modeSelect.addEventListener('change', follow);
document.addEventListener('playerchange', follow);

// A typed first game is tidied up when its box is left: a whole number of 0 or more; a last game below it is brought up to it.
fromBox.addEventListener('change', () => {
  const from = numberIn(fromBox, FIRST_GAME);
  fromBox.value = from;
  if (numberIn(toBox, from) < from) toBox.value = from;
});
// The same for a typed last game, which brings a first game above it down to it; an emptied box goes back to following the newest game.
toBox.addEventListener('change', () => {
  typedLast = toBox.value.trim() !== '';
  const from = numberIn(fromBox, FIRST_GAME);
  const to = numberIn(toBox, Math.max(from, newest ?? from));
  toBox.value = to;
  if (to < from) fromBox.value = to;
});
// Enter finishes typing and hands the keyboard back to the game.
for (const box of [fromBox, toBox]) {
  box.addEventListener('keydown', (event) => { if (event.key === 'Enter') box.blur(); });
}

// The last recorded game is looked up again whenever the window comes back to the front.
window.addEventListener('focus', () => refreshGames());
if (hosted) window.addEventListener('cloudauth', () => refreshGames({ defaults: true }));

// Start at the defaults.
fromBox.value = FIRST_GAME;
refreshGames();
