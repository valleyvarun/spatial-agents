import { WORLD } from './game-core.js';
import * as THREE from './vendor/three.module.js';
import { CityView } from './city-view.js';

// Orthographic projection: 45-degree yaw, 55-degree elevation. Height remains
// visible, while the entire street network can be read from above.
export function projectPoint(x, y, z) {
  return { x: (x - z) * Math.SQRT1_2, y: (x + z) * Math.SQRT1_2 * Math.sin(55 * Math.PI / 180) - y * Math.cos(55 * Math.PI / 180) };
}

export function sampleRoute(frames, time) {
  if (!frames.length) return null;
  let low = 0;
  let high = frames.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (frames[middle].time <= time) low = middle;
    else high = middle - 1;
  }
  const a = frames[low];
  const b = frames[Math.min(low + 1, frames.length - 1)];
  const mix = b.time > a.time ? Math.max(0, Math.min(1, (time - a.time) / (b.time - a.time))) : 0;
  const angle = Math.atan2(Math.sin(b.heading - a.heading), Math.cos(b.heading - a.heading));
  return { x: a.x + (b.x - a.x) * mix, z: a.z + (b.z - a.z) * mix, heading: a.heading + angle * mix,
    battery: (a.battery ?? 1) + ((b.battery ?? 1) - (a.battery ?? 1)) * mix, index: low };
}

const clock = (seconds) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

export class RouteReplay {
  constructor(canvas, controls, { reducedMotion = false } = {}) {
    this.canvas = canvas;
    this.controls = controls;
    this.reducedMotion = reducedMotion;
    this.frames = [];
    this.playing = false;
    this.time = 0;
    this.speed = 4;
    controls.toggle.addEventListener('click', () => {
      if (this.time >= this.duration) this.time = 0;
      this.playing = !this.playing && this.duration > 0;
      this.draw();
    });
    controls.rewind.addEventListener('click', () => { this.time = 0; this.playing = this.duration > 0; this.draw(); });
    controls.speed.addEventListener('click', () => { this.speed = this.speed === 4 ? 1 : this.speed * 2; this.syncControls(); });
    controls.scrubber.addEventListener('input', () => { this.time = Number(controls.scrubber.value); this.playing = false; this.draw(); });
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(canvas);
  }

  setRun(layout, frames, outcome, pickups = []) {
    if (!this.renderer) this.createScene();
    this.layout = layout;
    this.pickups = pickups.map(p => ({ ...p }));
    this.frames = frames.map((frame) => ({ ...frame }));
    this.outcome = outcome;
    this.duration = this.frames.at(-1)?.time ?? 0;
    this.time = 0;
    this.speed = 4;
    this.playing = !this.reducedMotion && this.duration > 0;
    this.controls.scrubber.max = String(this.duration);
    this.controls.toggle.disabled = this.duration === 0;
    this.controls.scrubber.disabled = this.duration === 0;
    this.canvas.setAttribute('aria-label', `Angled overhead replay of your route through ${layout.name}. ${outcome === 'won' ? 'Beacon reached' : 'Run ended'}.`);
    this.city.setLayout(layout);
    this.trail.geometry.dispose();
    this.trail.geometry = new THREE.BufferGeometry().setFromPoints(this.frames.map(f => new THREE.Vector3(f.x, 0.15, f.z)));
    this.resize();
  }

  clear() {
    this.frames = [];
    this.playing = false;
    this.layout = null;
    if (this.overviewLight) this.overviewLight.intensity = 0;
    if (this.overviewFill) this.overviewFill.intensity = 0;
    if (this.city) this.city.dispose();
    if (this.trail) {
      this.trail.geometry.dispose();
      this.trail.geometry = new THREE.BufferGeometry();
    }
  }

  resize() {
    if (!this.layout) return;
    const { width, height } = this.canvas.getBoundingClientRect();
    if (!width || !height) return;
    this.width = width;
    this.height = height;
    this.renderer.setSize(Math.ceil(width / 2), Math.ceil(height / 2), false);
    const bounds = [];
    for (const x of [-54, 54]) for (const z of [-54, 54]) bounds.push(projectPoint(x, 0, z));
    for (const building of this.layout.buildings) {
      for (const dx of [-1, 1]) for (const dz of [-1, 1]) bounds.push(projectPoint(building.x + dx * building.size / 2, building.height, building.z + dz * building.size / 2));
    }
    const minX = Math.min(...bounds.map((point) => point.x));
    const maxX = Math.max(...bounds.map((point) => point.x));
    const minY = Math.min(...bounds.map((point) => point.y));
    const maxY = Math.max(...bounds.map((point) => point.y));
    this.scale = Math.min((width - 36) / (maxX - minX), (height - 32) / (maxY - minY));
    this.originX = (width - (maxX + minX) * this.scale) / 2;
    this.originY = (height - (maxY + minY) * this.scale) / 2;
    this.camera.left = -this.originX / this.scale;
    this.camera.right = (width - this.originX) / this.scale;
    this.camera.top = this.originY / this.scale;
    this.camera.bottom = (this.originY - height) / this.scale;
    this.camera.updateProjectionMatrix();
    this.draw();
  }

  createScene() {
    this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: false, alpha: false });
    this.renderer.setPixelRatio(1);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.BasicShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.15;
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#000');
    // Overview lights stay off during playback, then reveal the whole city
    // once the recorded route ends. Gameplay lighting is unaffected.
    this.overviewLight = new THREE.AmbientLight(0xffffff, 0);
    this.overviewFill = new THREE.DirectionalLight(0xeadcff, 0);
    this.overviewFill.position.set(40, 100, 60);
    this.scene.add(this.overviewLight, this.overviewFill);
    this.material = new THREE.MeshStandardMaterial({ color: '#55258c', roughness: 1, metalness: 0, flatShading: true });
    this.city = new CityView(this.scene, this.material);
    this.camera = new THREE.OrthographicCamera(-70, 70, 60, -60, 0.1, 500);
    this.camera.position.set(100, Math.tan(55 * Math.PI / 180) * Math.SQRT2 * 100, 100);
    this.camera.lookAt(0, 0, 0);
    const box = (w, h, d, x, y, z) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), this.material);
      mesh.position.set(x, y, z);
      mesh.receiveShadow = true;
      this.scene.add(mesh);
    };
    box(108, 0.22, 108, 0, -0.15, 0);
    for (const street of WORLD.streetCenters) for (const divider of [-2.5, 0, 2.5]) {
      box(0.06, 0.025, 106, street + divider, 0, 0);
      box(106, 0.025, 0.06, 0, 0, street + divider);
    }
    const shape = new THREE.Shape();
    shape.moveTo(0, 1.15);
    shape.lineTo(-0.7, -0.75);
    shape.lineTo(0, -0.35);
    shape.lineTo(0.7, -0.75);
    shape.closePath();
    const geometry = new THREE.ExtrudeGeometry(shape, { depth: 0.33, bevelEnabled: false });
    geometry.rotateX(-Math.PI / 2);
    this.cursorMaterial = new THREE.MeshStandardMaterial({ color: '#eee8fa', emissive: '#fbf8ff', emissiveIntensity: 0.65, roughness: 1 });
    this.cursor = new THREE.Mesh(geometry, this.cursorMaterial);
    this.cursor.castShadow = true;
    this.cursor.receiveShadow = true;
    this.scene.add(this.cursor);
    this.playerLight = new THREE.PointLight(0xffffff, 145, 38, 1.55);
    this.playerLight.castShadow = true;
    this.playerLight.shadow.mapSize.set(512, 512);
    this.playerLight.shadow.camera.near = 0.3;
    this.playerLight.shadow.camera.far = 40;
    this.playerLight.shadow.bias = -0.001;
    this.playerLight.shadow.normalBias = 0.025;
    this.scene.add(this.playerLight);
    // A subdued route annotation remains readable without illuminating the city.
    // Only the traveled portion is shown, never the future route.
    this.trail = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({
      color: '#80559c', transparent: true, opacity: 0.4, depthTest: false, depthWrite: false,
    }));
    this.trail.renderOrder = 1;
    this.scene.add(this.trail);
  }

  update(dt) {
    if (!this.frames.length || !this.width) return;
    if (this.playing && !document.hidden) {
      this.time = Math.min(this.duration, this.time + dt * this.speed);
      if (this.time >= this.duration) this.playing = false;
      this.draw();
    }
  }

  syncControls() {
    const finished = this.time >= this.duration;
    this.controls.toggle.textContent = this.playing ? 'Pause' : finished ? 'Replay' : 'Play';
    this.controls.toggle.setAttribute('aria-label', this.playing ? 'Pause route replay' : finished ? 'Replay route from the beginning' : 'Play route replay');
    this.controls.speed.textContent = `${this.speed}×`;
    this.controls.scrubber.value = String(Math.min(this.time, this.duration));
    this.controls.clock.textContent = `${clock(Math.min(this.time, this.duration))} / ${clock(this.duration)}`;
  }

  draw() {
    if (!this.frames.length || !this.width) return;
    const finished = this.time >= this.duration;
    this.overviewLight.intensity = finished ? 2 : 0;
    this.overviewFill.intensity = finished ? 1.2 : 0;
    this.trail.material.color.set(finished ? '#fff6ff' : '#80559c');
    this.trail.material.opacity = finished ? 0.9 : 0.4;
    const cursor = sampleRoute(this.frames, this.time);
    this.cursor.position.set(cursor.x, 0.4, cursor.z);
    this.cursor.rotation.y = cursor.heading;
    this.cursorMaterial.emissiveIntensity = 0.65 * cursor.battery;
    this.playerLight.position.set(cursor.x + Math.sin(cursor.heading) * 0.25, 2.9, cursor.z - Math.cos(cursor.heading) * 0.25);
    this.playerLight.intensity = 145 * cursor.battery;
    this.playerLight.distance = 18 + 20 * cursor.battery;
    this.city.update({ doors: [], pickups: this.pickups.map(p => ({
      id: p.id, collected: p.collectedAt !== undefined && p.collectedAt <= this.time,
    })) });
    this.trail.geometry.setDrawRange(0, cursor.index + 1);
    this.renderer.render(this.scene, this.camera);
    this.syncControls();
  }
}
