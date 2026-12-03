// Browser entry point: builds the 3D scene, HUD and input handling around the game simulation.
// Local dependencies keep the prototype playable without a CDN connection.
import * as THREE from './vendor/three.module.js';
import { Game } from './js/game-core.js';
import { ChaseCamera } from './js/camera-rig.js';
import { CityView } from './js/city-view.js';
import { RouteReplay } from './js/route-replay.js';
import { TrainingCapture } from './js/training-capture.js';
import { Agent } from './js/agent.js';
import { Human } from './js/human.js';
import { AgentTraining } from './js/agent-training.js';
import { showActivity, showCircles } from './js/network-diagram.js';
import { gameRange, rangePlayer, refreshGames } from './js/game-range.js';
import { hosted, user, ensureTrainingUser, notifyCloud } from './js/cloud-store.js';

// Shorthand for querySelector, plus the main game canvas.
const $ = (selector) => document.querySelector(selector);
const canvas = $('#scene');

// Start the game (skipped while its frame is hidden), or show an error screen if WebGL fails.
if (!canvas.closest('[hidden]')) {
  try {
    createGame();
  } catch (error) {
    showError(error);
  }
}

// Show a reload message in the overlay when the game cannot start.
function showError(error) {
  console.error(error);
  document.body.dataset.state = 'error';
  $('#overlay').hidden = false;
  $('#overlay-title').textContent = 'The city could not wake up.';
  $('#overlay-description').textContent = 'This game needs WebGL 2. Try a current browser with graphics acceleration enabled, then reload.';
  $('#intro-details').hidden = true;
  $('#play-label').textContent = 'Reload the city';
  $('#play-button').disabled = false;
  $('#play-button').onclick = () => location.reload();
}

// Create the game, scene, HUD wiring, input handlers and render loop.
function createGame() {
  // Restore the city counter from local storage; every city itself is freshly generated.
  let savedCity = 1;
  try { savedCity = Math.max(1, Math.floor(Number(localStorage.getItem('afterlight.city-number')) || 1)); } catch { /* Numbering restarts without storage. */ }
  const game = new Game({ cityNumber: savedCity });
  // Respect reduced-motion settings and set up the route replay.
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const replay = new RouteReplay($('#replay-canvas'), {
    toggle: $('#replay-toggle'), rewind: $('#replay-rewind'), speed: $('#replay-speed'),
    scrubber: $('#replay-scrubber'), clock: $('#replay-clock'),
  }, { reducedMotion });
  // Scene, fog, camera and pixelated renderer settings.
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x000000);
  scene.fog = new THREE.FogExp2(0x000000, 0.022);
  const camera = new THREE.PerspectiveCamera(65, 1, 0.1, 400);
  let chaseCamera = new ChaseCamera(game.layout.masses, game.layout.bounds);
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, powerPreference: 'high-performance' });
  renderer.setPixelRatio(1);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.BasicShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;

  // One shared violet material for every city's ground, roads and buildings.
  const violet = new THREE.Color('#55258c');
  const material = new THREE.MeshStandardMaterial({ color: violet, roughness: 1, metalness: 0, flatShading: true });

  // The generated city: ground, roads, buildings, doors, beacon and recharge lights.
  const cityView = new CityView(scene, material);
  let visibleLayout = null;

  // Arrow-shaped player cursor mesh.
  const cursorShape = new THREE.Shape();
  cursorShape.moveTo(0, 1.15);
  cursorShape.lineTo(-0.7, -0.75);
  cursorShape.lineTo(0, -0.35);
  cursorShape.lineTo(0.7, -0.75);
  cursorShape.closePath();
  const cursorGeometry = new THREE.ExtrudeGeometry(cursorShape, { depth: 0.33, bevelEnabled: false });
  cursorGeometry.rotateX(-Math.PI / 2);
  const cursorMaterial = material.clone();
  cursorMaterial.color.set('#eee8fa');
  cursorMaterial.emissive.set('#fbf8ff');
  cursorMaterial.emissiveIntensity = 0.65;
  const cursor = new THREE.Mesh(cursorGeometry, cursorMaterial);
  cursor.castShadow = true;
  cursor.receiveShadow = true;
  scene.add(cursor);

  // The player, beacon, and collectible lights illuminate the otherwise black city.
  const playerLight = new THREE.PointLight(0xffffff, 145, 38, 1.55);
  playerLight.castShadow = true;
  playerLight.shadow.mapSize.set(512, 512);
  playerLight.shadow.camera.near = 0.3;
  playerLight.shadow.camera.far = 40;
  playerLight.shadow.bias = -0.001;
  playerLight.shadow.normalBias = 0.025;
  scene.add(playerLight);

  // Monsters: pitch-black unlit material (double-sided, so the agent's eye sees black when inside one), cylinder geometry and live mesh lookup.
  const npcMaterial = new THREE.MeshBasicMaterial({ color: 0x000000, side: THREE.DoubleSide });
  const npcGeometry = new THREE.CylinderGeometry(0.58, 0.58, 1.15, 16);
  const npcViews = new Map();
  // Held movement keys and key-to-action maps.
  const pressed = new Map();
  const keyMoves = { KeyW: 1, ArrowUp: 1, KeyS: -1, ArrowDown: -1 };
  const keyLanes = { KeyA: -1, KeyD: 1 };
  const keyTurns = { ArrowLeft: -1, Comma: -1, ArrowRight: 1, Period: 1 };
  // Cached DOM elements for the overlay and HUD.
  const overlay = $('#overlay');
  const playButton = $('#play-button');
  // The start screen's own title and description, shown again when a run is given up.
  const intro = { title: $('#overlay-title').innerHTML, description: $('#overlay-description').textContent };
  const powerValue = $('#power-value');
  const powerMeter = $('#power-meter');
  // Battery meter segments and change-tracking state for HUD updates.
  const batterySegments = Array.from({ length: 20 }, () => powerMeter.appendChild(document.createElement('span')));
  let previousState = '';
  let lastPercent = -1;
  let previousTime;
  let lastLowWarning = false;
  let lastRechargeCount = 0;
  let lastHitAt = -1;

  // Training capture: in a game played with Training chosen, by the human or by the agent, what the player sees (the game camera's view, without the cursor), the key pressed or the move made, and the battery are saved on every heartbeat.
  const capture = new TrainingCapture(scene, renderer, camera, {
    enabled: () => $('#mode-select').value === 'training',
    hidden: [cursor],
  });

  // Agent mode: a game that starts with Agent chosen is played by the neural network, which sees what the training capture sees.
  const agent = new Agent(capture);
  const agentChosen = () => $('#agent-button').getAttribute('aria-pressed') === 'true';
  // Human mode in training: no network runs in a game the training capture records, so this works out what the diagram's input and output circles show for it.
  const human = new Human();
  // Agent training: in Training mode with Agent chosen the agent plays several games in a row on its own; this starts each next game, and its Pause / Resume and Stop buttons hold or end the run.
  const run = new AgentTraining({ play: startGame, pause, stop: abandon, state: () => game.state });
  // True while a game is running that the human plays; the movement keys and touch buttons only work then.
  const humanPlaying = () => game.state === 'playing' && !agent.playing;

  // Clear game data button: looks up the last recorded game once more (for a range that follows it), clears the recorded games in the range at the top left, then shows for a moment whether it worked and puts the range back to its defaults.
  const resetButton = $('#reset-button');
  resetButton.addEventListener('click', () => {
    resetButton.blur();
    if (hosted && !user()) {
      notifyCloud('There are no recordings in this browser session to clear.');
      return;
    }
    refreshGames()
      .then(() => capture.resetTraining(rangePlayer(), gameRange()))
      .then(() => 'Done', (error) => {
        if (hosted) notifyCloud(`Could not clear games: ${error.message}`);
        return 'Failed';
      })
      .then((label) => {
        resetButton.textContent = label;
        if (label === 'Done') refreshGames({ defaults: true });
        setTimeout(() => { resetButton.textContent = 'Clear game data'; }, 1500);
      });
  });

  // End-screen results: fill in what a finished game's results.json holds (win, duration in seconds, score out of 100) and show them.
  let resultStamp = 0;
  function showResults(saved) {
    $('#result-win').textContent = saved.win ? 'Yes' : 'No';
    $('#result-duration').textContent = Number(saved.duration).toFixed(2);
    $('#result-score').textContent = Number(saved.score).toFixed(1);
    $('#run-results').hidden = false;
  }

  // Save the next city number so a reload continues the count.
  function rememberNextLayout() {
    try { localStorage.setItem('afterlight.city-number', String(game.cityNumber + 1)); } catch { /* Storage is optional. */ }
  }
  // Reset HUD tracking at the start of a run.
  function prepareRun() {
    lastHitAt = -1;
    lastLowWarning = false;
    lastRechargeCount = 0;
    lastPercent = -1;
    $('#charge-notice').hidden = true;
    rememberNextLayout();
    updateWorld(0, true);
    capture.startRun(agentChosen() ? 'agent' : 'human');
    agent.startRun(agentChosen());
    human.startRun();
    run.started(agent.playing && capture.recording);
  }

  // Focus the canvas so keys go to the game.
  function focusGame() { canvas.focus({ preventScroll: true }); }
  // Forget any held movement keys.
  function clearInput() {
    pressed.clear();
  }
  // Starting a hosted recording needs a visitor identity before the first frame.
  let latestStart = 0;
  async function startGame(forceRestart = false) {
    const request = ++latestStart;
    const resuming = !forceRestart && game.state === 'paused';
    if (!resuming && hosted && $('#mode-select').value === 'training' && !user()) {
      notifyCloud('Preparing training…');
      try {
        await ensureTrainingUser();
      } catch (error) {
        if (request === latestStart) notifyCloud(error.message);
        return;
      }
      if (request !== latestStart) return;
      notifyCloud('');
      if ($('#mode-select').value !== 'training') return;
    }
    clearInput();
    if (resuming) game.resume();
    else if (!forceRestart && game.state === 'ready') game.start();
    else game.restart();
    previousTime = undefined;
    if (forceRestart) previousState = '';
    if (!resuming) prepareRun();
    syncState();
    focusGame();
  }

  // Toggle pause.
  function pause() {
    clearInput();
    if (game.state === 'playing') game.pause();
    else if (game.state === 'paused') game.resume();
    syncState();
    if (game.state === 'playing') focusGame();
  }
  // Give up the running game (the Stop button of an agent's training run): what was recorded of it is deleted, the agent lets go, and the next city waits at the start screen.
  function abandon() {
    clearInput();
    capture.dropRun();
    agent.startRun(false);
    game.abandon();
    previousTime = undefined;
    $('#overlay-title').innerHTML = intro.title;
    $('#overlay-description').textContent = intro.description;
    $('#play-label').textContent = 'Enter the dark';
    updateWorld(0, true);
    syncState();
    playButton.focus({ preventScroll: true });
  }
  // Update body state, overlay text and replay when the game state changes.
  function syncState() {
    if (game.state === previousState) return;
    previousState = game.state;
    document.body.dataset.state = game.state;
    // The Pause / Resume and Stop buttons of an agent's training run follow the game's state.
    run.sync();
    $('#power').classList.toggle('low', game.battery <= 0.25 && game.state === 'playing');
    overlay.hidden = game.state === 'playing';
    // While the overlay is up, the touch pad and the canvas stay out of the tab order.
    $('.touch-controls').inert = !overlay.hidden;
    canvas.tabIndex = overlay.hidden ? 0 : -1;
    $('#intro-details').hidden = game.state !== 'ready';
    const ended = game.state === 'won' || game.state === 'lost';
    $('#route-replay').hidden = !ended;
    if (ended) replay.setRun(game.layout, game.route, game.state, game.pickups);
    else replay.clear();
    // A finished game saves its result and prepares the next game's training folders; what its results.json then holds is shown on the end screen.
    const stamp = (resultStamp += 1);
    $('#run-results').hidden = true;
    if (ended) {
      const result = capture.endRun({ win: game.state === 'won', duration: game.elapsed });
      result.then((saved) => {
        // A game that was recorded is now the newest one: the range's last game follows it.
        if (saved) refreshGames();
        if (saved && stamp === resultStamp) showResults(saved);
      });
      // An agent's training run goes on from here: once the result is saved it trains if asked to, then starts its next game.
      run.ended(result);
    }
    // The network diagram shows values only during a game the agent plays or one a human plays in training mode (they stay up while it is paused); otherwise it is the still drawing.
    if (!(agent.playing || capture.recording) || ended) showActivity(null);
    // Overlay title, description and button label for the paused, won and lost screens.
    const copy = {
      paused: ['A moment of stillness.', 'Your light is safe while you pause. Take your time, then continue toward the beacon.', 'Keep going'],
      won: ['You found the light.', `${Math.ceil(game.battery * 100)}% battery remaining · ${game.rechargeCount} recharge ${game.rechargeCount === 1 ? 'light' : 'lights'} collected.`, 'Explore the next city'],
      lost: game.lossReason === 'monster'
        ? ['The dark caught you.', 'A monster hit drained your remaining battery. Each hit costs 30%. Pass through small glowing lights to recharge.', 'Try the next city']
        : ['Even small lights fade.', 'Your battery ran out before you reached the beacon. Collect the small glowing cylinders to keep your light alive.', 'Light up again'],
    }[game.state];
    if (copy) {
      $('#overlay-title').textContent = copy[0];
      $('#overlay-description').textContent = copy[1];
      $('#play-label').textContent = copy[2];
      $('#announcer').textContent = `${copy[0]} ${copy[1]}`;
      playButton.focus({ preventScroll: true });
    }
    if (game.state === 'playing') {
      $('#announcer').textContent = `${game.layout.name}. Find the beacon. Small glowing cylinders restore 25 percent battery; monster hits remove 30 percent battery. W and S move. A and D change lanes. Left and right arrows turn anywhere on the road.`;
    }
  }
  // Refresh the battery meter and recharge/hit notices.
  function updateHUD() {
    const percent = Math.ceil(game.battery * 100);
    if (percent !== lastPercent) {
      lastPercent = percent;
      powerValue.textContent = percent;
      powerMeter.setAttribute('aria-valuenow', String(percent));
      batterySegments.forEach((segment, index) => segment.classList.toggle('empty', index >= Math.ceil(game.battery * 20)));
      $('#power').classList.toggle('low', percent <= 25 && game.state === 'playing');
    }
    if (game.rechargeCount > lastRechargeCount) {
      lastRechargeCount = game.rechargeCount;
      const restored = Math.round(game.lastRecharge.amount * 100);
      $('#charge-notice').textContent = restored > 0 ? `+${restored}% POWER · LIGHT COLLECTED` : 'POWER FULL · LIGHT COLLECTED';
      $('#announcer').textContent = `Recharge light collected. Battery at ${percent} percent.`;
    }
    const recharged = game.state === 'playing' && game.lastRecharge && game.elapsed - game.lastRecharge.at < 1.8;
    const hit = game.state === 'playing' && game.lastHit && game.elapsed - game.lastHit.at < 1.5;
    if (game.lastHit && game.lastHit.at !== lastHitAt) {
      lastHitAt = game.lastHit.at;
      $('#announcer').textContent = `Monster hit. Lost 30 percent battery. ${percent} percent remaining.`;
    }
    if (hit) $('#charge-notice').textContent = '-30% POWER · MONSTER HIT';
    else if (recharged) {
      const restored = Math.round(game.lastRecharge.amount * 100);
      $('#charge-notice').textContent = restored > 0 ? `+${restored}% POWER · LIGHT COLLECTED` : 'POWER FULL · LIGHT COLLECTED';
    }
    $('#charge-notice').hidden = !recharged && !hit;
    $('#power').classList.toggle('recharging', Boolean(recharged));
    if (percent > 25) lastLowWarning = false;
    if (percent <= 25 && !lastLowWarning && game.state === 'playing') {
      lastLowWarning = true;
      $('#announcer').textContent = 'Low battery. Your light is fading.';
    }
  }

  // Sync the 3D scene with the game: layout, cursor, lights, monsters and camera.
  function updateWorld(dt, snapCamera = false) {
    if (visibleLayout !== game.layout.id) {
      cityView.setLayout(game.layout);
      chaseCamera = new ChaseCamera(game.layout.masses, game.layout.bounds);
      scene.fog.density = game.layout.fogDensity;
      visibleLayout = game.layout.id;
      for (const mesh of npcViews.values()) scene.remove(mesh);
      npcViews.clear();
    }
    const { x, z, heading } = game.player;
    cursor.position.set(x, 0.23, z);
    // The cursor and its close chase camera share one smoothed facing direction.
    const targetRotation = -heading;
    const difference = Math.atan2(Math.sin(targetRotation - cursor.rotation.y), Math.cos(targetRotation - cursor.rotation.y));
    cursor.rotation.y += difference * (snapCamera || reducedMotion ? 1 : Math.min(1, dt * 16));
    playerLight.position.set(x + Math.sin(heading) * 0.25, 2.9, z - Math.cos(heading) * 0.25);
    playerLight.intensity = 145 * game.battery;
    playerLight.distance = 18 + 20 * game.battery;
    cursorMaterial.emissiveIntensity = 0.65 * game.battery;

    // Add, move and remove monster meshes to match the game.
    cityView.update(game);
    const liveIds = new Set();
    for (const npc of game.npcs) {
      liveIds.add(npc.id);
      let mesh = npcViews.get(npc.id);
      if (!mesh) {
        mesh = new THREE.Mesh(npcGeometry, npcMaterial);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        npcViews.set(npc.id, mesh);
        scene.add(mesh);
      }
      mesh.position.set(npc.x, 0.575, npc.z);
    }
    for (const [id, mesh] of npcViews) if (!liveIds.has(id)) {
      scene.remove(mesh);
      npcViews.delete(id);
    }
    chaseCamera.update(camera, game.player, -cursor.rotation.y);
  }

  // Enable the play button.
  playButton.disabled = false;
  $('#play-label').textContent = 'Enter the dark';
  playButton.addEventListener('click', () => startGame());
  canvas.addEventListener('pointerdown', focusGame);
  // Keyboard: movement, lanes, turns, pause and restart (dropdowns and text fields keep their own keys); while the agent plays, only pause and restart work.
  window.addEventListener('keydown', (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.target.matches?.('select, textarea, input[type="number"]')) return;
    if (event.target.matches?.('input') && event.code.startsWith('Arrow')) return;
    if (event.target === $('#replay-scrubber') && event.code.startsWith('Arrow')) return;
    if (keyMoves[event.code]) {
      event.preventDefault();
      if (humanPlaying()) pressed.set(event.code, keyMoves[event.code]);
    } else if (keyLanes[event.code]) {
      event.preventDefault();
      if (humanPlaying() && !event.repeat) {
        game.changeLane(keyLanes[event.code]);
        capture.noteKey(keyLanes[event.code] < 0 ? 'A' : 'D');
      }
    } else if (keyTurns[event.code]) {
      event.preventDefault();
      if (humanPlaying() && !event.repeat) {
        game.turn(keyTurns[event.code]);
        capture.noteKey(keyTurns[event.code] < 0 ? '<' : '>');
      }
    } else if (event.code === 'Escape' && !event.repeat) {
      event.preventDefault();
      pause();
    } else if (event.code === 'KeyR' && !event.repeat) {
      event.preventDefault();
      startGame(true);
    } else if (event.code === 'Enter' && !event.repeat && event.target === canvas && game.state !== 'playing') {
      startGame();
    }
  });
  // Stop moving when a key is released.
  window.addEventListener('keyup', (event) => {
    pressed.delete(event.code);
  });
  // Auto-pause when the window loses focus or the tab is hidden; an agent's training run plays on its own, so it is left alone: it carries on without the focus, stands still while the tab is hidden (the browser stops drawing it then) and goes on by itself when the tab is shown again.
  const unattended = () => agent.playing && capture.recording;
  window.addEventListener('blur', () => { clearInput(); if (game.state === 'playing' && !unattended()) pause(); });
  document.addEventListener('visibilitychange', () => {
    clearInput();
    if (document.hidden && game.state === 'playing' && !unattended()) pause();
  });
  // On-screen touch buttons for movement, lanes and turns.
  for (const button of document.querySelectorAll('.touch-controls button')) {
    const key = `touch-move-${button.dataset.move}`;
    button.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      if (!humanPlaying()) return;
      button.setPointerCapture(event.pointerId);
      if (button.dataset.move) pressed.set(key, Number(button.dataset.move));
      else if (button.dataset.lane) {
        game.changeLane(Number(button.dataset.lane));
        capture.noteKey(Number(button.dataset.lane) < 0 ? 'A' : 'D');
      } else if (button.dataset.turn) {
        game.turn(Number(button.dataset.turn));
        capture.noteKey(Number(button.dataset.turn) < 0 ? '<' : '>');
      }
    });
    for (const eventName of ['pointerup', 'pointercancel', 'lostpointercapture']) button.addEventListener(eventName, () => {
      pressed.delete(key);
    });
  }

  // Resize the pixelated renderer and camera to fit the canvas.
  function resizeScene() {
    const { width, height } = canvas.getBoundingClientRect();
    if (!width || !height) return;
    // A low-resolution framebuffer, enlarged with nearest-neighbor square pixels.
    const pixelSize = width < 700 ? 3 : 4;
    renderer.setSize(Math.ceil(width / pixelSize), Math.ceil(height / pixelSize), false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  }
  // Keep the renderer sized with the frame and window.
  new ResizeObserver(resizeScene).observe(canvas);
  window.addEventListener('resize', resizeScene);
  // Stop and show the error screen if the GPU context is lost.
  canvas.addEventListener('webglcontextlost', (event) => {
    event.preventDefault();
    if (game.state === 'playing') game.pause();
    renderer.setAnimationLoop(null);
    showError(new Error('WebGL context lost'));
  });
  // Initial draw, then the per-frame loop: update game, scene, training capture, agent, HUD and replay.
  updateWorld(0, true);
  capture.warmUp();
  resizeScene();
  syncState();
  updateHUD();
  playButton.focus({ preventScroll: true });
  renderer.setAnimationLoop((time) => {
    const delta = previousTime === undefined ? 0 : Math.min((time - previousTime) / 1000, 0.1);
    // An agent's game waits until the network's weights are loaded: time stands still until then, so that the agent's first heartbeat is the start itself.
    previousTime = agent.loading ? undefined : time;
    // The movement comes from the agent in a game it plays, otherwise from the keys the human holds.
    const movement = [...pressed.values()];
    const move = agent.playing ? agent.move : Number(movement.includes(1)) - Number(movement.includes(-1));
    game.update(delta, { move });
    updateWorld(delta);
    // On a heartbeat of a game a human plays in training mode, the diagram's input and output circles show what the network would have been given and the key the human pressed.
    const recorded = capture.update(game, move);
    const example = recorded && human.update(recorded);
    if (example) showCircles(example.inputs, example.outputs);
    // On a heartbeat of a game the agent plays, the network runs and the diagram shows its values.
    const values = agent.update(game);
    if (values) showActivity(values);
    syncState();
    updateHUD();
    replay.update(delta);
    renderer.render(scene, camera);
  });

  // Optional local debugging, never required for ordinary play.
  if (new URLSearchParams(location.search).has('debug')) window.afterlight = { game, scene, camera, renderer, cityView, agent, human };
}
