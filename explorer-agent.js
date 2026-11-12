// The policy receives local observations only. It never imports the city,
// road graph, goal coordinates, or simulation. Memory is its own traveled route.
const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const key = (p) => `${p.x.toFixed(2)},${p.z.toFixed(2)}`;
const edgeKey = (a, b) => [key(a), key(b)].sort().join('|');

export class ExplorerAgent {
  constructor({ random = Math.random } = {}) {
    this.random = random;
    this.route = [];
    this.edges = new Map();
    this.cells = new Map();
    this.status = 'Exploring unfamiliar roads';
  }

  remember(from, to) {
    if (!this.route.length) this.route.push({ ...from });
    this.route.push({ ...to });
    const edge = edgeKey(from, to);
    this.edges.set(edge, (this.edges.get(edge) || 0) + 1);
    const cell = `${Math.round(to.x / 6)},${Math.round(to.z / 6)}`;
    this.cells.set(cell, (this.cells.get(cell) || 0) + 1);
  }

  choose(observation) {
    const { position, exits, lights, monsters, heading } = observation;
    if (!exits.length) return null;
    const wander = this.random() < 0.16;
    let best, bestScore = -Infinity;
    for (const exit of exits) {
      const cell = `${Math.round(exit.x / 6)},${Math.round(exit.z / 6)}`;
      let score = -5 * (this.edges.get(edgeKey(position, exit)) || 0)
        - 0.7 * (this.cells.get(cell) || 0);
      const length = distance(position, exit);
      const forward = Math.sin(heading) * (exit.x - position.x) - Math.cos(heading) * (exit.z - position.z);
      score += forward > 0.01 ? 2.5 : forward < -0.01 ? -2 : 0;
      score += this.random() * (wander ? 6 : 0.6);
      for (const light of lights) {
        const progress = (distance(position, light) - distance(exit, light)) / length;
        score += progress * (light.kind === 'beacon' ? 16 : 9);
        if (distance(exit, light) < 1) score += 8;
      }
      for (const monster of monsters) {
        const dx = exit.x - position.x, dz = exit.z - position.z;
        const t = Math.max(0, Math.min(1, ((monster.x - position.x) * dx + (monster.z - position.z) * dz) / (length * length)));
        const clearance = distance(monster, { x: position.x + t * dx, z: position.z + t * dz });
        if (clearance < 3) score -= (3 - clearance) * 45;
        score += Math.min(6, distance(exit, monster)) - Math.min(6, distance(position, monster));
      }
      if (score > bestScore) { best = exit; bestScore = score; }
    }
    this.status = monsters.some(m => distance(m, position) < 6) ? 'Keeping clear of a monster'
      : lights.some(l => l.kind === 'beacon') ? 'Following the beacon in sight'
      : lights.length ? 'Following a nearby recharge light'
      : wander ? 'Trying a different direction' : 'Exploring unfamiliar roads';
    return best;
  }
}
