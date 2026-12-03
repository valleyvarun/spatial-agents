// Site interactions outside the game: the play-button reminder, the mode dropdown, the Human / Agent toggle and the pointer light.

// Reminder: a violet ring blinks three times around the play button, then stops.
const playButton = document.getElementById('play-button');
const BEEP_COUNT = 3;
const BEEP_SECONDS = 0.7;
let beepStart = 0;
let beepStop = 0;
function beep(delay = 0) {
  clearTimeout(beepStart);
  clearTimeout(beepStop);
  playButton.classList.remove('beeping');
  beepStart = setTimeout(() => {
    void playButton.offsetWidth; // Restart the animation even if it just ran.
    playButton.classList.add('beeping');
    beepStop = setTimeout(() => playButton.classList.remove('beeping'), BEEP_COUNT * BEEP_SECONDS * 1000);
  }, delay);
}
// Once the player clicks the button, the reminder has done its job.
playButton.addEventListener('click', () => {
  clearTimeout(beepStart);
  clearTimeout(beepStop);
  playButton.classList.remove('beeping');
});
// First reminder about three seconds after the page has loaded.
window.addEventListener('load', () => beep(3000));
// Changing the mode reminds again.
document.getElementById('mode-select').addEventListener('change', () => beep());

// Mode dropdown: a site-styled list in place of the browser's own; the hidden select keeps the value and fires "change".
const modeSelect = document.getElementById('mode-select');
const modeBox = document.getElementById('mode-dropdown');
const modeToggle = document.getElementById('mode-toggle');
const modeValue = document.getElementById('mode-value');
const modeList = document.getElementById('mode-list');
const modeOptions = [...modeList.querySelectorAll('[role="option"]')];
let activeOption = 0;
// Highlight one option (keyboard or pointer) without choosing it yet.
function highlightMode(index) {
  activeOption = (index + modeOptions.length) % modeOptions.length;
  modeOptions.forEach((option, i) => option.classList.toggle('is-active', i === activeOption));
  modeList.setAttribute('aria-activedescendant', modeOptions[activeOption].id);
}
// Open the list below the button (above it only if the window has no room below), with the current choice highlighted.
function openModes() {
  modeList.hidden = false;
  const roomBelow = window.innerHeight - modeBox.getBoundingClientRect().bottom;
  modeBox.classList.toggle('opens-up', roomBelow < modeList.offsetHeight + 12);
  modeBox.classList.add('is-open');
  modeToggle.setAttribute('aria-expanded', 'true');
  highlightMode(modeOptions.findIndex((option) => option.dataset.value === modeSelect.value));
  modeList.focus();
}
// Close the list, optionally returning focus to the dropdown button.
function closeModes(refocus = true) {
  if (modeList.hidden) return;
  modeList.hidden = true;
  modeBox.classList.remove('is-open');
  modeToggle.setAttribute('aria-expanded', 'false');
  if (refocus) modeToggle.focus();
}
// Choose an option: update the button, the hidden select and, if it changed, announce it with a "change" event.
function chooseMode(index) {
  const option = modeOptions[index];
  const changed = modeSelect.value !== option.dataset.value;
  modeSelect.value = option.dataset.value;
  modeValue.textContent = option.textContent;
  modeToggle.setAttribute('aria-label', `Mode: ${option.textContent}`);
  modeOptions.forEach((other) => other.setAttribute('aria-selected', String(other === option)));
  closeModes();
  if (changed) modeSelect.dispatchEvent(new Event('change'));
}
modeToggle.addEventListener('click', () => (modeList.hidden ? openModes() : closeModes()));
// Arrow keys open the list; they stop here so the game does not also react to them.
modeToggle.addEventListener('keydown', (event) => {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
  event.preventDefault();
  event.stopPropagation();
  openModes();
});
// Keyboard inside the open list: move, choose, or close.
modeList.addEventListener('keydown', (event) => {
  const actions = {
    ArrowDown: () => highlightMode(activeOption + 1),
    ArrowUp: () => highlightMode(activeOption - 1),
    Home: () => highlightMode(0),
    End: () => highlightMode(modeOptions.length - 1),
    Enter: () => chooseMode(activeOption),
    ' ': () => chooseMode(activeOption),
    Escape: () => closeModes(),
    Tab: () => closeModes(false),
  };
  const action = actions[event.key];
  if (!action) return;
  if (event.key !== 'Tab') event.preventDefault();
  event.stopPropagation();
  action();
});
modeOptions.forEach((option, i) => {
  option.addEventListener('click', () => chooseMode(i));
  option.addEventListener('pointermove', () => highlightMode(i));
});
// Clicking or tabbing anywhere else closes the list.
document.addEventListener('pointerdown', (event) => { if (!modeBox.contains(event.target)) closeModes(false); });
modeBox.addEventListener('focusout', (event) => { if (!modeBox.contains(event.relatedTarget)) closeModes(false); });

// Human / Agent toggle: clicking one makes it the only active button; both can be chosen in either mode.
const players = [...document.querySelectorAll('[data-player]')];
// Make one of the two the active button; a change of player reminds about the play button again and is announced with a "playerchange" event on the document.
function choosePlayer(button) {
  const changed = button.getAttribute('aria-pressed') !== 'true';
  for (const other of players) other.setAttribute('aria-pressed', String(other === button));
  if (!changed) return;
  beep();
  document.dispatchEvent(new Event('playerchange'));
}
for (const button of players) button.addEventListener('click', () => choosePlayer(button));

// Soft light that follows the pointer inside the header and both frames.
for (const panel of document.querySelectorAll('.panel-glow')) {
  // Store the pointer position relative to the frame so the CSS light can follow it.
  panel.addEventListener('pointermove', (event) => {
    const box = panel.getBoundingClientRect();
    panel.style.setProperty('--glow-x', `${event.clientX - box.left}px`);
    panel.style.setProperty('--glow-y', `${event.clientY - box.top}px`);
  });
}
