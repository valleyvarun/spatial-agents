// Pure game simulation (no rendering): player movement, battery, monsters, doors and pickups on a generated city.
import { generateCity, cityName } from './city-generator.js';
import { HEADINGS, LANE_OFFSETS, ROAD_WIDTH, crossAxis } from './road-network.js';

// Road layout, battery length and player speed.
export const WORLD = Object.freeze({
  roadWidth: ROAD_WIDTH,
  laneOffsets: LANE_OFFSETS,
  batterySeconds: 50,
  playerSpeed: 5.5,
});

// Placement rules: road distance from start to beacon, and spacing for recharge lights.
const ROUTE = Object.freeze({ minPath: 70, maxPath: 150, minStraight: 35 });
const PICKUP_SPACING = 12;

// Monster, collision and recharge tuning values.
export const GAMEPLAY = Object.freeze({
  playerRadius: 0.7,
  monsterRadius: 0.58,
  monsterDamage: 0.30,
  hitCooldown: 1.5,
  monsterSpeed: 2.8,
  chaseSpeed: 3.8,
  chaseRadius: 22,
  chaseChance: 0.85,
  chaseRefresh: 0.2,
  spawnInterval: 1.1,
  pickupRadius: 0.32,
  rechargeAmount: 0.25,
});

// Float tolerance and how long one lane change takes.
const EPSILON = 1e-8;
const LANE_SHIFT_SECONDS = 0.2;
// Compass directions with their headings and opposites, used by monsters on the road graph.
const DIRECTIONS = Object.freeze({
  north: { heading: 0, opposite: 'south' },
  east: { heading: Math.PI / 2, opposite: 'west' },
  south: { heading: Math.PI, opposite: 'north' },
  west: { heading: -Math.PI / 2, opposite: 'east' },
});

// True if two moving circles touch at any point during one step (swept collision).
function sweptContact(aStart, aEnd, bStart, bEnd, radius) {
  const x = aStart.x - bStart.x;
  const z = aStart.z - bStart.z;
  const dx = (aEnd.x - aStart.x) - (bEnd.x - bStart.x);
  const dz = (aEnd.z - aStart.z) - (bEnd.z - bStart.z);
  const lengthSquared = dx * dx + dz * dz;
  const time = lengthSquared > EPSILON
    ? Math.max(0, Math.min(1, -(x * dx + z * dz) / lengthSquared)) : 0;
  return (x + dx * time) ** 2 + (z + dz * time) ** 2 <= radius ** 2;
}

// Start a monster's road-graph motion from a node position.
function motionAt(network, x, z) {
  const nodeId = network.nodeAt(x, z);
  if (nodeId === undefined) throw new Error('An actor must start on a lane node.');
  return { nodeId, segment: null, lastDirection: null };
}

// Move a monster along the road graph, choosing a new direction at each node.
function moveAlongGraph(network, actor, motion, distance, chooseDirection) {
  while (distance > EPSILON) {
    if (!motion.segment) {
      const node = network.nodes[motion.nodeId];
      const direction = chooseDirection(node, motion.lastDirection);
      if (!direction || node.neighbors[direction] === undefined) return;
      motion.segment = { targetId: node.neighbors[direction], direction };
      motion.lastDirection = direction;
      actor.heading = DIRECTIONS[direction].heading;
    }
    const target = network.nodes[motion.segment.targetId];
    const remaining = Math.hypot(target.x - actor.x, target.z - actor.z);
    if (remaining <= distance + EPSILON) {
      actor.x = target.x;
      actor.z = target.z;
      distance = Math.max(0, distance - remaining);
      motion.nodeId = target.id;
      motion.segment = null;
    } else {
      actor.x += (target.x - actor.x) * distance / remaining;
      actor.z += (target.z - actor.z) * distance / remaining;
      distance = 0;
    }
  }
}

// The game: state, generated city, player, battery, monsters, doors and the per-frame update.
export class Game {
  // Takes an optional random source, the number of the first city, and an optional fixed city seed.
  constructor({ random = Math.random, cityNumber = 1, seed } = {}) {
    this.random = random;
    this.cityNumber = Number.isInteger(cityNumber) && cityNumber > 0 ? cityNumber : 1;
    this._seed = Number.isInteger(seed) ? seed >>> 0 : this._randomSeed();
    this._reset();
  }

  // Generate the current city and reset everything for a new run in it.
  _reset() {
    this.state = 'ready';
    const city = generateCity(this._seed);
    this.network = city.network;
    const { start, beacon, pickups } = this._placeRun(city);
    // A unique id per run tells the renderer to rebuild.
    this._runCount = (this._runCount ?? 0) + 1;
    this.layout = Object.freeze({ ...city, id: `${city.id}#${this._runCount}`, start, beacon, pickups });
    this._nextSeed = this._randomSeed();
    this.monsterLimit = Math.max(14, Math.min(40, Math.round(this.network.totalLength / 34)));
    this.player = { x: start.x, z: start.z, heading: start.heading };
    this.battery = 1;
    this.elapsed = 0;
    this.route = [{ time: 0, x: this.player.x, z: this.player.z, heading: this.player.heading, battery: this.battery }];
    this.lossReason = null;
    this.lastHit = null;
    this.pickups = this.layout.pickups.map((pickup) => ({ ...pickup, collected: false }));
    this.rechargeCount = 0;
    this.lastRecharge = null;
    this.npcs = [];
    this.doors = this.layout.doors.map(({ id }) => ({ id, openness: 0, phase: 'closed' }));
    this._laneShift = null;
    this._npcMotions = new Map();
    this._doorOccupants = new Map();
    this._doorHoldTimes = new Map();
    this._chaseField = null;
    this._chaseFieldAt = -Infinity;
    this._nextSpawn = 1.5;
    this._nextNpcId = 1;
  }

  // Random number clamped to [0, 1).
  _unit() {
    const value = this.random();
    return Number.isFinite(value) ? Math.min(0.999999999, Math.max(0, value)) : 0.5;
  }

  // Random 32-bit city seed.
  _randomSeed() {
    return Math.floor(this._unit() * 2 ** 32) >>> 0;
  }

  // Name of the city the next run will generate.
  get nextCityName() {
    return cityName(this._nextSeed);
  }

  // Pick a beacon, a start a reachable road distance away facing open road, and spaced recharge lights.
  _placeRun(city) {
    const network = city.network;
    const rand = () => this._unit();
    let best = null;
    for (let attempt = 0; attempt < 30 && !best?.fits; attempt += 1) {
      const beacon = network.randomPoint(rand);
      const field = network.distancesFrom(network.nearestNode(beacon));
      for (let tries = 0; tries < 40; tries += 1) {
        const start = network.randomPoint(rand);
        const path = network.pathDistance(field, start);
        const straight = Math.hypot(start.x - beacon.x, start.z - beacon.z);
        const fits = path >= ROUTE.minPath && path <= ROUTE.maxPath && straight >= ROUTE.minStraight;
        const miss = fits ? 0 : Math.max(ROUTE.minPath - path, path - ROUTE.maxPath, ROUTE.minStraight - straight, 0);
        if (!best || miss < best.miss) best = { beacon, start, fits, miss };
        if (fits) break;
      }
    }
    const { beacon, start } = best;
    // Face whichever way along the start road has more room, at random when both are long.
    const [low, high] = network.travelRange(start.axis, start);
    const ahead = high - start[start.axis];
    const behind = start[start.axis] - low;
    const sign = ahead > 12 && behind > 12 ? (this._unit() < 0.5 ? 1 : -1) : ahead >= behind ? 1 : -1;
    const headingIndex = HEADINGS.findIndex((heading) => heading.axis === start.axis && heading.sign === sign);
    const pickups = [];
    const count = Math.max(5, Math.min(9, Math.round(network.totalLength / 110)));
    for (let tries = 0; tries < 400 && pickups.length < count; tries += 1) {
      const point = network.randomPoint(rand);
      const clear = [...pickups, start, beacon].every((other, index) =>
        Math.hypot(point.x - other.x, point.z - other.z) >= (index < pickups.length ? PICKUP_SPACING : 6));
      if (clear) pickups.push(Object.freeze({ id: `${city.id}-charge-${pickups.length}`, x: point.x, z: point.z }));
    }
    return {
      start: Object.freeze({ x: start.x, z: start.z, heading: headingIndex * Math.PI / 2 }),
      beacon: Object.freeze({ x: beacon.x, z: beacon.z }),
      pickups: Object.freeze(pickups),
    };
  }

  // Straight-line distance from the player to the beacon.
  get distance() {
    return Math.hypot(this.player.x - this.layout.beacon.x, this.player.z - this.layout.beacon.z);
  }

  // Seconds of battery left.
  get remainingSeconds() {
    return this.battery * WORLD.batterySeconds;
  }

  // A/D: shift one lane left/right relative to facing, staying on pavement; never turns.
  changeLane(side) {
    if (this.state !== 'playing' || !Number.isFinite(side) || !side) return false;
    const headingIndex = this._headingIndex();
    const facing = HEADINGS[headingIndex].axis;
    const axis = crossAxis(facing);
    const direction = Math.sign(side) * (headingIndex < 2 ? 1 : -1);
    const laneWidth = ROAD_WIDTH / LANE_OFFSETS.length;
    const target = this._laneShift?.target ?? this.player[axis];
    let destination;
    if (this.network.onRoadAlong(facing, target)) {
      // Facing along a road: step to the neighboring one of its four lanes.
      const street = this.network.nearestStreet(axis, target);
      const currentLane = LANE_OFFSETS.reduce((best, offset, index) =>
        Math.abs(street + offset - target) < Math.abs(street + LANE_OFFSETS[best] - target) ? index : best, 0);
      const nextLane = currentLane + direction;
      if (nextLane < 0 || nextLane >= LANE_OFFSETS.length) return false;
      destination = street + LANE_OFFSETS[nextLane];
    } else {
      // Facing across a road: sidestep one lane width, lining up with a lane if that lands on a road running this way.
      destination = target + direction * laneWidth;
      if (this.network.onRoadAlong(facing, destination)) destination = this.network.nearestLane(axis, destination);
    }
    if (!this.network.isPaved({ ...this.player, [axis]: destination })) return false;
    const distance = Math.abs(destination - this.player[axis]);
    if (distance <= EPSILON) {
      this.player[axis] = destination;
      this._laneShift = null;
    } else {
      this._laneShift = {
        axis, start: this.player[axis], target: destination, elapsed: 0,
        duration: LANE_SHIFT_SECONDS * distance / laneWidth,
      };
    }
    return true;
  }

  // Arrow keys: turn 90 degrees anywhere on the pavement, lining up with lanes when standing on a road that runs the new way.
  turn(side) {
    if (this.state !== 'playing' || !Number.isFinite(side) || !side) return false;
    if (this._laneShift) {
      this.player[this._laneShift.axis] = this._laneShift.target;
      this._laneShift = null;
    }
    const next = (this._headingIndex() + Math.sign(side) + 4) % 4;
    const facing = HEADINGS[next].axis;
    const lateral = crossAxis(facing);
    if (this.network.onRoadAlong(facing, this.player[lateral])) {
      const snapped = this.network.nearestLane(lateral, this.player[lateral]);
      if (this.network.isPaved({ ...this.player, [lateral]: snapped })) this.player[lateral] = snapped;
    }
    this.player.heading = next * Math.PI / 2;
    return true;
  }

  // Current facing as 0-3 (north, east, south, west).
  _headingIndex() {
    return ((Math.round(this.player.heading / (Math.PI / 2)) % 4) + 4) % 4;
  }

  // Slide the player forward/backward in its facing direction, stopping where the pavement ends.
  _advancePlayer(distance, move) {
    const { axis, sign: facing } = HEADINGS[this._headingIndex()];
    const sign = facing * move;
    let [low, high] = this.network.travelRange(axis, this.player);
    // While changing lanes, stay where both the current and the target lateral positions are paved.
    if (this._laneShift) {
      const [targetLow, targetHigh] = this.network.travelRange(axis, { ...this.player, [this._laneShift.axis]: this._laneShift.target });
      low = Math.max(low, Math.min(targetLow, this.player[axis]));
      high = Math.min(high, Math.max(targetHigh, this.player[axis]));
    }
    const current = this.player[axis];
    const limit = sign < 0 ? low : high;
    this.player[axis] = current + sign * Math.min(distance, Math.max(0, (limit - current) * sign));
  }

  // Move the player for one step and animate any lane change in progress.
  _updatePlayer(dt, move) {
    let remaining = dt;
    while (remaining > EPSILON) {
      const shift = this._laneShift;
      const step = shift ? Math.min(remaining, shift.duration - shift.elapsed) : remaining;
      if (move) this._advancePlayer(WORLD.playerSpeed * step, move);
      if (shift) {
        shift.elapsed = Math.min(shift.duration, shift.elapsed + step);
        const progress = shift.elapsed / shift.duration;
        const eased = progress * progress * (3 - 2 * progress);
        this.player[shift.axis] = shift.start + (shift.target - shift.start) * eased;
        if (shift.elapsed >= shift.duration - EPSILON) {
          this.player[shift.axis] = shift.target;
          this._laneShift = null;
        }
      }
      remaining -= step;
    }
  }

  // Begin play: place the first monsters and switch to playing.
  start() {
    if (this.state === 'ready') {
      this._seedMonsters();
      this.state = 'playing';
    }
  }

  // Spread the starting monsters across the city, away from the player and recharge lights.
  _seedMonsters() {
    const candidates = this.layout.doors.map((door) => ({ x: door.laneX, z: door.laneZ }))
      .filter((p) => Math.hypot(p.x - this.player.x, p.z - this.player.z) >= 14
        && this.pickups.every((l) => Math.hypot(p.x - l.x, p.z - l.z) >= 5));
    const target = Math.round(this.monsterLimit * 0.6);
    for (let i = 0; i < target; i += 1) {
      const clearance = (p) => this.npcs.length
        ? Math.min(...this.npcs.map((n) => Math.hypot(p.x - n.x, p.z - n.z)))
        : -Math.hypot(p.x - this.player.x, p.z - this.player.z);
      const ranked = [...candidates].sort((a, b) => clearance(b) - clearance(a));
      const p = ranked[0];
      if (!p || (this.npcs.length && clearance(p) < 10)) break;
      const npc = { id: this._nextNpcId++, ...p, heading: 0, emerging: false, speed: GAMEPLAY.monsterSpeed };
      this.npcs.push(npc);
      this._npcMotions.set(npc.id, motionAt(this.network, p.x, p.z));
    }
  }

  // Pause a running game.
  pause() {
    if (this.state === 'playing') this.state = 'paused';
  }

  // Resume a paused game.
  resume() {
    if (this.state === 'paused') this.state = 'playing';
  }

  // Move on to a newly generated city and start a fresh run.
  restart() {
    if (this.state !== 'ready') {
      this.cityNumber += 1;
      this._seed = this._nextSeed;
    }
    this._reset();
    this.start();
  }

  // Give up the current run: move on to a newly generated city and wait there, ready for the next start.
  abandon() {
    if (this.state === 'ready') return;
    this.cityNumber += 1;
    this._seed = this._nextSeed;
    this._reset();
  }

  // Pick a random item from a list.
  _pick(items) {
    return items[Math.floor(this._unit() * items.length)];
  }

  // Advance the game by dt: movement, battery drain, spawns, monsters, hits, pickups, win/loss.
  update(dt, input = { move: 0 }) {
    if (this.state !== 'playing' || !Number.isFinite(dt) || dt <= 0) return;
    const move = Number.isFinite(input?.move) ? Math.sign(input.move) : 0;
    let remaining = dt;
    // Small steps make spawning, turning, and arriving independent of frame rate.
    while (remaining > EPSILON && this.state === 'playing') {
      const step = Math.min(remaining, 0.05);
      const previousPlayer = { x: this.player.x, z: this.player.z };
      this._updatePlayer(step, move);
      this.elapsed += step;
      const frame = { time: this.elapsed, x: this.player.x, z: this.player.z, heading: this.player.heading, battery: this.battery };
      this.route.push(frame);
      this.battery = Math.max(0, this.battery - step / WORLD.batterySeconds);
      if (this.elapsed + EPSILON >= this._nextSpawn) {
        this._openSpawnDoor();
        this._nextSpawn += GAMEPLAY.spawnInterval;
      }
      this._updateDoors(step);
      const previousNpcs = new Map(this.npcs.map((npc) => [npc.id, { x: npc.x, z: npc.z }]));
      this._updateNpcs(step);
      // A shared cooldown stops one hit from draining the battery several times.
      if ((!this.lastHit || this.elapsed - this.lastHit.at >= GAMEPLAY.hitCooldown)
        && this._checkMonsterContact(previousPlayer, previousNpcs)) {
        this.battery = Math.max(0, this.battery - GAMEPLAY.monsterDamage);
        this.lastHit = { at: this.elapsed };
        if (this.battery <= EPSILON) {
          frame.battery = 0;
          this.state = 'lost';
          this.lossReason = 'monster';
          break;
        }
      }
      // Collect recharge lights, then check for reaching the beacon or running out of power.
      this._collectPickups(previousPlayer);
      frame.battery = this.battery;
      if (this.distance <= 2.4 && this.battery > EPSILON) {
        this.state = 'won';
      } else if (this.battery <= EPSILON) {
        this.battery = 0;
        this.state = 'lost';
        this.lossReason = 'battery';
      }
      remaining -= step;
    }
  }

  // True if any monster touched the player during this step.
  _checkMonsterContact(previousPlayer, previousNpcs) {
    return this.npcs.some((npc) => sweptContact(
      previousPlayer, this.player, previousNpcs.get(npc.id) ?? npc, npc,
      GAMEPLAY.playerRadius + GAMEPLAY.monsterRadius,
    ));
  }

  // Collect any recharge light the player passed through and add battery.
  _collectPickups(previousPlayer) {
    for (const pickup of this.pickups) {
      if (pickup.collected || !sweptContact(previousPlayer, this.player, pickup, pickup,
        GAMEPLAY.playerRadius + GAMEPLAY.pickupRadius)) continue;
      pickup.collected = true;
      pickup.collectedAt = this.elapsed;
      const previousBattery = this.battery;
      this.battery = Math.min(1, this.battery + GAMEPLAY.rechargeAmount);
      this.rechargeCount += 1;
      this.lastRecharge = { at: this.elapsed, amount: this.battery - previousBattery };
    }
  }

  // Choose a closed door far from the player and other monsters, and start opening it.
  _openSpawnDoor() {
    const reserved = this.doors.filter((door) => door.phase === 'opening').length;
    if (this.npcs.length + reserved >= this.monsterLimit) return;
    const occupied = [...this.npcs, ...this.layout.doors
      .filter((door, index) => this.doors[index].phase === 'opening')
      .map((d) => ({ x: d.laneX, z: d.laneZ }))];
    const clearance = (door) => Math.min(...occupied.map((n) => Math.hypot(door.laneX - n.x, door.laneZ - n.z)), 100);
    const available = this.layout.doors.filter((door, index) => this.doors[index].phase === 'closed'
      && Math.hypot(door.laneX - this.player.x, door.laneZ - this.player.z) >= 10
      && clearance(door) >= 10);
    if (!available.length) return;
    const best = Math.max(...available.map(clearance));
    const choices = available.filter((door) => clearance(door) >= best - 3);
    const selected = this._pick(choices);
    this.doors.find((door) => door.id === selected.id).phase = 'opening';
  }

  // Animate doors: open, release a monster, hold, then close.
  _updateDoors(dt) {
    this.doors.forEach((door, index) => {
      if (door.phase === 'opening') {
        door.openness = Math.min(1, door.openness + dt * 1.6);
        if (door.openness >= 0.9) {
          const definition = this.layout.doors[index];
          const npc = {
            id: this._nextNpcId++,
            x: definition.x - definition.nx * 0.8,
            z: definition.z - definition.nz * 0.8,
            heading: Math.atan2(definition.nx, -definition.nz),
            emerging: true,
            doorId: door.id,
            speed: GAMEPLAY.monsterSpeed,
          };
          this.npcs.push(npc);
          this._npcMotions.set(npc.id, motionAt(this.network, definition.laneX, definition.laneZ));
          this._doorOccupants.set(door.id, npc);
          door.phase = 'open';
        }
      } else if (door.phase === 'open') {
        door.openness = Math.min(1, door.openness + dt * 1.6);
        if (!this._doorOccupants.get(door.id)?.emerging) {
          door.phase = 'holding';
          this._doorHoldTimes.set(door.id, 0.4);
        }
      } else if (door.phase === 'holding') {
        const hold = this._doorHoldTimes.get(door.id) - dt;
        this._doorHoldTimes.set(door.id, hold);
        if (hold <= 0) door.phase = 'closing';
      } else if (door.phase === 'closing') {
        door.openness = Math.max(0, door.openness - dt * 1.4);
        if (door.openness === 0) {
          door.phase = 'closed';
          this._doorOccupants.delete(door.id);
          this._doorHoldTimes.delete(door.id);
        }
      }
    });
  }

  // Road distance from every graph node to the player, refreshed a few times per second.
  _chaseDistances() {
    if (!this._chaseField || this.elapsed - this._chaseFieldAt >= GAMEPLAY.chaseRefresh) {
      this._chaseField = this.network.distancesFrom(this.network.nearestNode(this.player));
      this._chaseFieldAt = this.elapsed;
    }
    return this._chaseField;
  }

  // Move monsters: walk out of their door, then hunt the player by road when close, otherwise wander avoiding crowds.
  _updateNpcs(dt) {
    const network = this.network;
    const field = this._chaseDistances();
    for (const npc of this.npcs) {
      const motion = this._npcMotions.get(npc.id);
      if (npc.emerging) {
        const target = network.nodes[motion.nodeId];
        const distance = Math.hypot(target.x - npc.x, target.z - npc.z);
        const travel = npc.speed * dt;
        if (distance <= travel + EPSILON) {
          npc.x = target.x;
          npc.z = target.z;
          npc.emerging = false;
        } else {
          npc.x += (target.x - npc.x) * travel / distance;
          npc.z += (target.z - npc.z) * travel / distance;
        }
        continue;
      }
      const near = motion.segment ? motion.segment.targetId : motion.nodeId;
      npc.hunting = field[near] <= GAMEPLAY.chaseRadius;
      npc.speed = npc.hunting ? GAMEPLAY.chaseSpeed : GAMEPLAY.monsterSpeed;
      moveAlongGraph(network, npc, motion, npc.speed * dt, (node, previous) => {
        const options = Object.keys(node.neighbors);
        if (field[node.id] <= GAMEPLAY.chaseRadius && this._unit() < GAMEPLAY.chaseChance) {
          return options.reduce((best, direction) =>
            field[node.neighbors[direction]] < field[node.neighbors[best]] ? direction : best);
        }
        const onward = options.filter((option) => option !== DIRECTIONS[previous]?.opposite);
        const choices = onward.length ? onward : options;
        const crowding = (direction) => {
          const next = network.nodes[node.neighbors[direction]];
          return this.npcs.filter((other) => other !== npc)
            .reduce((sum, other) => sum + Math.max(0, 9 - Math.hypot(next.x - other.x, next.z - other.z)), 0);
        };
        const least = Math.min(...choices.map(crowding));
        return this._pick(choices.filter((direction) => crowding(direction) <= least + 0.5));
      });
    }
  }
}
