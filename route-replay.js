import { WORLD } from './game-core.js';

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
  return { x: a.x + (b.x - a.x) * mix, z: a.z + (b.z - a.z) * mix, heading: a.heading + angle * mix, index: low };
}

const clock = (seconds) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

export class RouteReplay {
  constructor(canvas, controls, { reducedMotion = false } = {}) {
    this.canvas = canvas;
    this.context = canvas.getContext('2d');
    this.base = canvas.ownerDocument.createElement('canvas');
    this.baseContext = this.base.getContext('2d');
    this.controls = controls;
    this.reducedMotion = reducedMotion;
    this.frames = [];
    this.playing = false;
    this.time = 0;
    this.speed = 2;
    controls.toggle.addEventListener('click', () => { this.playing = !this.playing; this.syncControls(); });
    controls.rewind.addEventListener('click', () => { this.time = 0; this.playing = this.duration > 0; this.draw(); });
    controls.speed.addEventListener('click', () => { this.speed = this.speed === 4 ? 1 : this.speed * 2; this.syncControls(); });
    controls.scrubber.addEventListener('input', () => { this.time = Number(controls.scrubber.value); this.playing = false; this.draw(); });
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(canvas);
  }

  setRun(layout, frames, outcome) {
    this.layout = layout;
    this.frames = frames.map((frame) => ({ ...frame }));
    this.outcome = outcome;
    this.duration = this.frames.at(-1)?.time ?? 0;
    this.time = 0;
    this.speed = 2;
    this.playing = !this.reducedMotion && this.duration > 0;
    this.controls.scrubber.max = String(this.duration);
    this.controls.toggle.disabled = this.duration === 0;
    this.controls.scrubber.disabled = this.duration === 0;
    this.canvas.setAttribute('aria-label', `Angled overhead replay of your route through ${layout.name}. ${outcome === 'won' ? 'Beacon reached' : 'Run ended'}.`);
    this.resize();
  }

  clear() {
    this.frames = [];
    this.playing = false;
    this.layout = null;
  }

  resize() {
    if (!this.layout) return;
    const { width, height } = this.canvas.getBoundingClientRect();
    if (!width || !height) return;
    this.width = width;
    this.height = height;
    this.ratio = Math.min(window.devicePixelRatio || 1, 2);
    for (const canvas of [this.canvas, this.base]) {
      canvas.width = Math.round(width * this.ratio);
      canvas.height = Math.round(height * this.ratio);
    }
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
    this.drawCity();
    this.draw();
  }

  point(x, y, z) {
    const point = projectPoint(x, y, z);
    return [this.originX + point.x * this.scale, this.originY + point.y * this.scale];
  }

  polygon(context, points, fill) {
    context.beginPath();
    points.forEach((point, index) => { const p = this.point(...point); index ? context.lineTo(...p) : context.moveTo(...p); });
    context.closePath();
    context.fillStyle = fill;
    context.fill();
  }

  drawCity() {
    const ctx = this.baseContext;
    ctx.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);
    this.polygon(ctx, [[-54, 0, -54], [54, 0, -54], [54, 0, 54], [-54, 0, 54]], '#1b102b');
    ctx.strokeStyle = '#49345e';
    ctx.lineWidth = 0.6;
    for (const street of WORLD.streetCenters) for (const divider of [-2.5, 0, 2.5]) {
      ctx.beginPath();
      ctx.moveTo(...this.point(street + divider, 0, -53));
      ctx.lineTo(...this.point(street + divider, 0, 53));
      ctx.moveTo(...this.point(-53, 0, street + divider));
      ctx.lineTo(...this.point(53, 0, street + divider));
      ctx.stroke();
    }
    // Back-to-front cuboids preserve the actual city's positions and heights.
    const cuboid = (x, z, width, depth, bottom, h) => {
      const a = x - width / 2, b = x + width / 2, c = z - depth / 2, d = z + depth / 2;
      this.polygon(ctx, [[b, bottom, c], [b, bottom, d], [b, h, d], [b, h, c]], '#492c61');
      this.polygon(ctx, [[a, bottom, d], [b, bottom, d], [b, h, d], [a, h, d]], '#624079');
      this.polygon(ctx, [[a, h, c], [b, h, c], [b, h, d], [a, h, d]], '#9366ad');
    };
    for (const building of [...this.layout.buildings].sort((a, b) => a.x + a.z - b.x - b.z)) {
      const { x, z, size, height, width = size, depth = size, baseHeight = height } = building;
      cuboid(x, z, size, size, 0, baseHeight);
      if (height > baseHeight) cuboid(x, z, width, depth, baseHeight, height);
    }
    const beacon = this.layout.beacon;
    ctx.strokeStyle = '#fcf6ff';
    ctx.lineWidth = Math.max(3, this.scale * 2.5);
    ctx.beginPath();
    ctx.moveTo(...this.point(beacon.x, 0, beacon.z));
    ctx.lineTo(...this.point(beacon.x, 9, beacon.z));
    ctx.stroke();
  }

  update(dt) {
    if (!this.frames.length || !this.width) return;
    if (this.playing && !document.hidden) {
      this.time += dt * this.speed;
      if (this.time > this.duration + 2) this.time = 0;
      this.draw();
    }
  }

  syncControls() {
    this.controls.toggle.textContent = this.playing ? 'Pause' : 'Play';
    this.controls.toggle.setAttribute('aria-label', this.playing ? 'Pause route replay' : 'Play route replay');
    this.controls.speed.textContent = `${this.speed}×`;
    this.controls.scrubber.value = String(Math.min(this.time, this.duration));
    this.controls.clock.textContent = `${clock(Math.min(this.time, this.duration))} / ${clock(this.duration)}`;
  }

  draw() {
    if (!this.frames.length || !this.width) return;
    const ctx = this.context;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.drawImage(this.base, 0, 0);
    ctx.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
    const cursor = sampleRoute(this.frames, this.time);
    // The route is a map overlay, so tall buildings cannot obscure it.
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.beginPath();
    this.frames.forEach((frame, index) => { const p = this.point(frame.x, 0.25, frame.z); index ? ctx.lineTo(...p) : ctx.moveTo(...p); });
    ctx.strokeStyle = '#c6a1e060';
    ctx.lineWidth = 1.6;
    ctx.stroke();
    ctx.beginPath();
    for (let i = 0; i <= cursor.index; i++) {
      const p = this.point(this.frames[i].x, 0.3, this.frames[i].z);
      i ? ctx.lineTo(...p) : ctx.moveTo(...p);
    }
    ctx.lineTo(...this.point(cursor.x, 0.3, cursor.z));
    ctx.strokeStyle = '#fff6ff';
    ctx.lineWidth = 2.3;
    ctx.stroke();
    const start = this.frames[0], finish = this.frames.at(-1);
    for (const [frame, fill] of [[start, '#bca0dd'], [finish, this.outcome === 'won' ? '#fff' : '#a978ca']]) {
      ctx.beginPath();
      ctx.arc(...this.point(frame.x, 0.3, frame.z), 3.5, 0, Math.PI * 2);
      ctx.fillStyle = fill;
      ctx.fill();
    }
    const markerScale = Math.max(2, 7 / this.scale);
    const sine = Math.sin(cursor.heading), cosine = Math.cos(cursor.heading);
    const arrow = [[0, -1.15], [-0.7, 0.75], [0, 0.35], [0.7, 0.75]].map(([x, z]) => [
      cursor.x + (x * cosine - z * sine) * markerScale, 0.4,
      cursor.z + (x * sine + z * cosine) * markerScale,
    ]);
    this.polygon(ctx, arrow, '#fff');
    ctx.strokeStyle = '#32134e';
    ctx.lineWidth = 1;
    ctx.stroke();
    this.syncControls();
  }
}
