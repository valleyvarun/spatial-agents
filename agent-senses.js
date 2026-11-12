// Environment adapter: hidden world data stays here. The agent receives only
// nearby, unobstructed objects and the immediately available road segments.
import { ROAD_GRAPH, WORLD } from './game-core.js';

const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
export function visible(from, to, buildings, range) {
  if (distance(from, to) > range) return false;
  return !buildings.some(b => {
    let near = 0, far = 1;
    for (const axis of ['x', 'z']) {
      const delta = to[axis] - from[axis];
      const min = b[axis] - b.size / 2, max = b[axis] + b.size / 2;
      if (Math.abs(delta) < 1e-9) { if (from[axis] <= min || from[axis] >= max) return false; }
      else {
        const a = (min - from[axis]) / delta, c = (max - from[axis]) / delta;
        near = Math.max(near, Math.min(a, c)); far = Math.min(far, Math.max(a, c));
      }
    }
    return near < far && far > 0 && near < 1;
  });
}

export function observe(game) {
  const position = { x: game.player.x, z: game.player.z };
  const sight = 8 + 16 * game.battery;
  const seen = (object, range = sight) => visible(position, object, game.layout.buildings, range);
  const node = ROAD_GRAPH.nodes.find(n => distance(n, position) < 0.001);
  const exits = node ? Object.values(node.neighbors).map(id => {
    const n = ROAD_GRAPH.nodes[id];
    return { x: n.x, z: n.z };
  }).filter(n => seen(n)) : [];
  return {
    position, heading: game.player.heading, exits,
    monsters: game.npcs.filter(n => seen(n)).map(n => ({ x: n.x, z: n.z })),
    lights: [
      ...game.pickups.filter(p => !p.collected && seen(p, 18)).map(p => ({ x: p.x, z: p.z, kind: 'recharge' })),
      ...(seen(game.layout.beacon, 32) ? [{ x: game.layout.beacon.x, z: game.layout.beacon.z, kind: 'beacon' }] : []),
    ],
  };
}

export class AgentDriver {
  constructor(agent) { this.agent = agent; this.target = null; this.origin = null; }

  update(game, dt) {
    if (game.controlMode !== 'agent') return;
    let remaining = dt;
    while (remaining > 1e-8 && game.state === 'playing') {
      const view = observe(game);
      if (!this.target) {
        this.target = this.agent.choose(view);
        this.origin = view.position;
        this.retreating = false;
      }
      if (!this.target) { game.update(remaining, { move: 0 }, 'agent'); break; }
      // Reassess threats during a segment, not only when reaching a crossing.
      const danger = view.monsters.some(m => distance(m, view.position) < 3.2
        && (m.x - view.position.x) * (this.target.x - view.position.x)
          + (m.z - view.position.z) * (this.target.z - view.position.z) > 0);
      if (danger && !this.retreating && distance(this.origin, view.position) > 0.1) {
        this.agent.remember(this.origin, view.position);
        [this.target, this.origin] = [this.origin, view.position];
        this.retreating = true;
        this.agent.status = 'Backing away from a monster';
      }
      const dx = this.target.x - game.player.x, dz = this.target.z - game.player.z;
      const gap = Math.hypot(dx, dz);
      if (gap < 1e-6) {
        this.agent.remember(this.origin, this.target);
        this.target = null;
        continue;
      }
      const desired = Math.atan2(dx, -dz);
      const turn = Math.atan2(Math.sin(desired - game.player.heading), Math.cos(desired - game.player.heading));
      let move = 1;
      if (Math.abs(turn) > Math.PI * 0.75) move = -1;
      else if (Math.abs(turn) > 0.1) game.turn(Math.sign(turn), 'agent');
      const step = Math.min(remaining, 0.05, gap / WORLD.playerSpeed);
      game.update(step, { move }, 'agent');
      remaining -= step;
    }
  }
}
