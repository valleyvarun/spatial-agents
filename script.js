// Local dependencies keep the prototype playable without a CDN connection.
import * as THREE from './vendor/three.module.js';
import { Game, WORLD, LAYOUTS } from './game-core.js';
import { ChaseCamera } from './camera-rig.js';
import { CityView } from './city-view.js';
import { RouteReplay } from './route-replay.js';
import { ExplorerAgent } from './explorer-agent.js';
import { AgentDriver } from './agent-senses.js';

const $ = (selector) => document.querySelector(selector);
const canvas = $('#scene');

try {
  createGame();
} catch (error) {
  showError(error);
}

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
  $('#overlay-note').textContent = 'Serve this folder with a local web server.';
}

function createGame() {
  let savedLayout = 0;
  try { savedLayout = Number(localStorage.getItem('afterlight.next-layout')) || 0; } catch { /* In-page cycling still works without storage. */ }
  const game = new Game({ layoutIndex: savedLayout });
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const replay = new RouteReplay($('#replay-canvas'), {
    toggle: $('#replay-toggle'), rewind: $('#replay-rewind'), speed: $('#replay-speed'),
    scrubber: $('#replay-scrubber'), clock: $('#replay-clock'),
  }, { reducedMotion });
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x000000);
  scene.fog = new THREE.FogExp2(0x000000, 0.022);
  const camera = new THREE.PerspectiveCamera(65, 1, 0.1, 180);
  let chaseCamera = new ChaseCamera(game.layout.buildings);
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, powerPreference: 'high-performance' });
  renderer.setPixelRatio(1);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.BasicShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;

  // Buildings and roads stay violet; lights and monsters have distinct values.
  const violet = new THREE.Color('#55258c');
  const material = new THREE.MeshStandardMaterial({ color: violet, roughness: 1, metalness: 0, flatShading: true });
  const boxGeometry = new THREE.BoxGeometry(1, 1, 1);
  function box(width, height, depth, x, y, z, parent = scene) {
    const mesh = new THREE.Mesh(boxGeometry, material);
    mesh.scale.set(width, height, depth);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  }

  const floor = box(112, 0.22, 112, 0, -0.15, 0);
  floor.castShadow = false;
  const cityView = new CityView(scene, material);
  let visibleLayout = null;

  // Four lanes per road, separated by three rows of small raised violet dashes.
  const markings = [];
  for (const street of WORLD.streetCenters) {
    for (let position = -52; position <= 52; position += 2) {
      if (WORLD.streetCenters.some((cross) => Math.abs(position - cross) < 5.5)) continue;
      for (const divider of [-2.5, 0, 2.5]) {
        markings.push([street + divider, position, 0.075, 0.85]);
        markings.push([position, street + divider, 0.85, 0.075]);
      }
    }
  }
  const roadDashes = new THREE.InstancedMesh(boxGeometry, material, markings.length);
  const dummy = new THREE.Object3D();
  markings.forEach(([x, z, width, depth], index) => {
    dummy.position.set(x, 0.025, z);
    dummy.scale.set(width, 0.07, depth);
    dummy.updateMatrix();
    roadDashes.setMatrixAt(index, dummy.matrix);
  });
  roadDashes.receiveShadow = true;
  scene.add(roadDashes);
  // Low perimeter blocks make the limit of the small city visible.
  for (const sign of [-1, 1]) {
    box(108, 0.6, 0.6, 0, 0.2, sign * 54);
    box(0.6, 0.6, 108, sign * 54, 0.2, 0);
  }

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

  const npcMaterial = new THREE.MeshStandardMaterial({
    color: '#0c0812', roughness: 1, metalness: 0, flatShading: true,
  });
  const npcGeometry = new THREE.CylinderGeometry(0.58, 0.58, 1.15, 16);
  const npcViews = new Map();
  const pressed = new Map();
  const steering = new Map();
  const keyMoves = { KeyW: 1, ArrowUp: 1, KeyS: -1, ArrowDown: -1 };
  const keySteers = { KeyA: -1, ArrowLeft: -1, KeyD: 1, ArrowRight: 1 };
  const keyTurns = { KeyQ: -1, KeyE: 1 };
  const overlay = $('#overlay');
  const playButton = $('#play-button');
  const pauseButton = $('#pause-button');
  const restartButton = $('#restart-button');
  const powerValue = $('#power-value');
  const powerMeter = $('#power-meter');
  const powerStatus = $('#power-status');
  const timeLeft = $('#time-left');
  const beaconDistance = $('#beacon-distance');
  const bearingArrow = $('#bearing-arrow');
  const batterySegments = Array.from({ length: 20 }, () => powerMeter.appendChild(document.createElement('span')));
  let previousState = '';
  let lastPercent = -1;
  let lastSecond = -1;
  let previousTime;
  let lastLowWarning = false;
  let lastRechargeCount = 0;
  let lastHitAt = -1;
  let controlMode = 'user';
  let agentDriver = null;
  document.body.dataset.mode = 'user';
  $('input[name="control-mode"][value="user"]').checked = true;
  for (const radio of document.querySelectorAll('input[name="control-mode"]')) {
    radio.addEventListener('change', () => {
      $('#mode-description').textContent = radio.value === 'agent'
        ? 'Watch the agent explore, avoid monsters, and follow lights it can see. It only remembers its own route.'
        : 'You steer the cursor with WASD.';
    });
  }

  function rememberNextLayout() {
    try { localStorage.setItem('afterlight.next-layout', String((game.layoutIndex + 1) % LAYOUTS.length)); } catch { /* Storage is optional. */ }
  }
  function prepareRun() {
    lastHitAt = -1;
    controlMode = $('input[name="control-mode"]:checked').value;
    game.setControlMode(controlMode);
    agentDriver = controlMode === 'agent' ? new AgentDriver(new ExplorerAgent()) : null;
    document.body.dataset.mode = controlMode;
    lastLowWarning = false;
    lastRechargeCount = 0;
    lastPercent = -1;
    lastSecond = -1;
    $('#charge-notice').hidden = true;
    rememberNextLayout();
    updateWorld(0, true);
  }

  function focusGame() { canvas.focus({ preventScroll: true }); }
  function clearInput() {
    pressed.clear(); steering.clear();
    if (controlMode === 'user') game.cancelSteering();
  }
  function begin() {
    clearInput();
    const resuming = game.state === 'paused';
    if (game.state === 'paused') game.resume();
    else if (game.state === 'ready') game.start();
    else game.restart();
    previousTime = undefined;
    if (!resuming) prepareRun();
    syncState();
    focusGame();
  }
  function restart() {
    clearInput();
    game.restart();
    previousTime = undefined;
    previousState = '';
    prepareRun();
    syncState();
    focusGame();
  }
  function pause() {
    clearInput();
    if (game.state === 'playing') game.pause();
    else if (game.state === 'paused') game.resume();
    syncState();
    if (game.state === 'playing') focusGame();
  }
  function syncState() {
    if (game.state === previousState) return;
    previousState = game.state;
    document.body.dataset.state = game.state;
    $('#power').classList.toggle('low', game.battery <= 0.25 && game.state === 'playing');
    overlay.hidden = game.state === 'playing';
    pauseButton.disabled = game.state !== 'playing';
    restartButton.disabled = game.state === 'ready';
    // Keep the modal's keyboard focus separate from the game controls.
    $('.footer').inert = !overlay.hidden;
    $('.touch-controls').inert = !overlay.hidden;
    canvas.tabIndex = overlay.hidden ? 0 : -1;
    $('#intro-details').hidden = game.state !== 'ready';
    $('#mode-picker').hidden = game.state === 'paused' || game.state === 'playing';
    const ended = game.state === 'won' || game.state === 'lost';
    $('#route-replay').hidden = !ended;
    if (ended) replay.setRun(game.layout, game.route, game.state, game.pickups);
    else replay.clear();
    const nextCity = LAYOUTS[(game.layoutIndex + 1) % LAYOUTS.length].name;
    const copy = {
      paused: ['THE CITY CAN WAIT', 'A moment of stillness.', 'Your light is safe while you pause. Take your time, then continue toward the beacon.', 'Keep going', 'Escape to resume · R to start over'],
      won: ['CONNECTION RESTORED', 'You found the light.', `${Math.ceil(game.battery * 100)}% power remaining · ${game.rechargeCount} recharge ${game.rechargeCount === 1 ? 'light' : 'lights'} collected.`, 'Explore the next city', `NEXT CITY · ${nextCity}`],
      lost: game.lossReason === 'monster'
        ? ['CONTACT LOST', 'The dark caught you.', 'A monster hit drained your remaining power. Each hit costs 30% battery. Pass through small glowing lights to recharge.', 'Try the next city', `NEXT CITY · ${nextCity}`]
        : ['SIGNAL LOST', 'Even small lights fade.', 'Your battery ran out before you reached the beacon. Collect the small glowing cylinders to keep your light alive.', 'Light up again', `NEXT CITY · ${nextCity}`],
    }[game.state];
    if (copy) {
      $('#overlay-eyebrow').textContent = copy[0];
      $('#overlay-title').textContent = copy[1];
      $('#overlay-description').textContent = copy[2];
      $('#play-label').textContent = copy[3];
      $('#overlay-note').textContent = copy[4];
      $('#announcer').textContent = `${copy[1]} ${copy[2]}`;
      playButton.focus({ preventScroll: true });
    }
    if (game.state === 'playing') {
      $('#objective-text').textContent = 'Reach the light. Before yours goes out.';
      $('#announcer').textContent = `${game.layout.name}. Find the beacon. Small glowing cylinders restore 25 percent battery; monster hits remove 30 percent battery. W and S move. A and D change lanes and turn at intersections.`;
    }
  }
  function updateHUD() {
    const percent = Math.ceil(game.battery * 100);
    if (percent !== lastPercent) {
      lastPercent = percent;
      powerValue.textContent = percent;
      powerMeter.setAttribute('aria-valuenow', String(percent));
      batterySegments.forEach((segment, index) => segment.classList.toggle('empty', index >= Math.ceil(game.battery * 20)));
      $('#power').classList.toggle('low', percent <= 25 && game.state === 'playing');
      powerStatus.textContent = percent === 0 ? 'LIGHT EXHAUSTED' : percent <= 25 ? 'LIGHT FADING' : percent <= 55 ? 'POWER FALLING' : 'LIGHT STABLE';
    }
    const seconds = Math.ceil(game.remainingSeconds);
    if (seconds !== lastSecond) {
      lastSecond = seconds;
      timeLeft.textContent = `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
    }
    beaconDistance.textContent = Math.round(game.distance);
    // Keep the compass relative to the direction the camera is actually facing.
    const beacon = game.layout.beacon;
    const angle = Math.atan2(beacon.x - game.player.x, game.player.z - beacon.z) + cursor.rotation.y;
    bearingArrow.style.transform = `rotate(${angle}rad)`;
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
      $('#announcer').textContent = 'Low power. Your light is fading.';
    }
    if (game.state === 'playing') {
      $('#objective-text').textContent = game.pendingTurn
        ? `${game.pendingTurn < 0 ? 'Left' : 'Right'} turn queued. Move to the intersection.`
        : percent <= 25 ? 'Power low. Find a small recharge light.' : 'Collect small lights. Keep clear of monsters.';
    }
  }

  function updateWorld(dt, snapCamera = false) {
    if (visibleLayout !== game.layout.id) {
      cityView.setLayout(game.layout);
      chaseCamera = new ChaseCamera(game.layout.buildings);
      visibleLayout = game.layout.id;
      for (const mesh of npcViews.values()) scene.remove(mesh);
      npcViews.clear();
      const cityLabel = `CITY ${String(game.layoutIndex + 1).padStart(2, '0')}/${String(LAYOUTS.length).padStart(2, '0')} · ${game.layout.name.toUpperCase()}`;
      $('#city-label').textContent = cityLabel;
      if (game.state === 'ready') $('#overlay-eyebrow').textContent = cityLabel;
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

  playButton.disabled = false;
  $('#play-label').textContent = 'Enter the dark';
  playButton.addEventListener('click', begin);
  pauseButton.addEventListener('click', pause);
  restartButton.addEventListener('click', restart);
  canvas.addEventListener('pointerdown', focusGame);
  window.addEventListener('keydown', (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.target.matches('input') && event.code.startsWith('Arrow')) return;
    if (controlMode === 'agent' && (keyMoves[event.code] || keySteers[event.code] || keyTurns[event.code])) {
      event.preventDefault();
      return;
    }
    if (event.target === $('#replay-scrubber') && event.code.startsWith('Arrow')) return;
    if (keyMoves[event.code]) {
      event.preventDefault();
      if (game.state === 'playing') pressed.set(event.code, keyMoves[event.code]);
    } else if (keySteers[event.code]) {
      event.preventDefault();
      if (game.state === 'playing' && !event.repeat) {
        steering.set(event.code, keySteers[event.code]);
        game.steer(keySteers[event.code]);
      }
    } else if (keyTurns[event.code]) {
      event.preventDefault();
      if (game.state === 'playing' && !event.repeat) game.turn(keyTurns[event.code]);
    } else if (event.code === 'Escape' && !event.repeat) {
      event.preventDefault();
      pause();
    } else if (event.code === 'KeyR' && !event.repeat) {
      event.preventDefault();
      restart();
    } else if (event.code === 'Enter' && !event.repeat && event.target === canvas && game.state !== 'playing') {
      begin();
    } else if (event.code === 'Tab' && !overlay.hidden) {
      event.preventDefault();
      const focusable = [...overlay.querySelectorAll('button:not(:disabled), input:not(:disabled)')]
        .filter((element) => element.getClientRects().length);
      const index = focusable.indexOf(document.activeElement);
      focusable[(index + (event.shiftKey ? -1 : 1) + focusable.length) % focusable.length]?.focus();
    }
  });
  window.addEventListener('keyup', (event) => {
    pressed.delete(event.code);
    steering.delete(event.code);
    if (controlMode === 'user' && (keySteers[event.code] || keyTurns[event.code]) && !steering.size) game.cancelSteering();
  });
  window.addEventListener('blur', () => { clearInput(); if (game.state === 'playing') pause(); });
  document.addEventListener('visibilitychange', () => {
    clearInput();
    if (document.hidden && game.state === 'playing') pause();
  });
  for (const button of document.querySelectorAll('.touch-controls button')) {
    const key = button.dataset.move ? `touch-move-${button.dataset.move}` : `touch-steer-${button.dataset.steer}`;
    button.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      if (game.state !== 'playing' || controlMode === 'agent') return;
      button.setPointerCapture(event.pointerId);
      if (button.dataset.move) pressed.set(key, Number(button.dataset.move));
      else if (button.dataset.steer) {
        const side = Number(button.dataset.steer);
        steering.set(key, side);
        game.steer(side);
      }
    });
    for (const eventName of ['pointerup', 'pointercancel', 'lostpointercapture']) button.addEventListener(eventName, () => {
      pressed.delete(key);
      steering.delete(key);
      if (controlMode === 'user' && button.dataset.steer && !steering.size) game.cancelSteering();
    });
  }

  function resizeScene() {
    const { width, height } = canvas.getBoundingClientRect();
    if (!width || !height) return;
    // A low-resolution framebuffer, enlarged with nearest-neighbor square pixels.
    const pixelSize = width < 700 ? 3 : 4;
    renderer.setSize(Math.ceil(width / pixelSize), Math.ceil(height / pixelSize), false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  }
  new ResizeObserver(resizeScene).observe(canvas);
  window.addEventListener('resize', resizeScene);
  canvas.addEventListener('webglcontextlost', (event) => {
    event.preventDefault();
    if (game.state === 'playing') game.pause();
    renderer.setAnimationLoop(null);
    showError(new Error('WebGL context lost'));
  });
  updateWorld(0, true);
  resizeScene();
  syncState();
  updateHUD();
  playButton.focus({ preventScroll: true });
  renderer.setAnimationLoop((time) => {
    const delta = previousTime === undefined ? 0 : Math.min((time - previousTime) / 1000, 0.1);
    previousTime = time;
    const movement = [...pressed.values()];
    if (controlMode === 'agent') agentDriver?.update(game, delta);
    else if (controlMode === 'user') game.update(delta, {
      move: Number(movement.includes(1)) - Number(movement.includes(-1)),
      steer: [...steering.values()].at(-1) ?? 0,
    });
    updateWorld(delta);
    syncState();
    updateHUD();
    if (controlMode === 'agent' && game.state === 'playing') {
      $('#objective-text').textContent = `AGENT · ${agentDriver.agent.status}`;
    }
    replay.update(delta);
    renderer.render(scene, camera);
  });

  // Optional local debugging, never required for ordinary play.
  if (new URLSearchParams(location.search).has('debug')) window.afterlight = { game, scene, camera, renderer, cityView };
}
