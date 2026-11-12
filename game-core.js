// The simulation is independent of the renderer so lane rules and the game clock
// can be checked without WebGL or a browser.
export const WORLD = Object.freeze({
  streetCenters: Object.freeze([-48, -24, 0, 24, 48]),
  roadWidth: 10,
  laneOffsets: Object.freeze([-3.75, -1.25, 1.25, 3.75]),
  buildingSize: 14,
  batterySeconds: 50,
  playerSpeed: 5.5,
  worldLimit: 53,
});

export const START = Object.freeze({ x: -1.25, z: 44.25 });
export const GAMEPLAY = Object.freeze({
  playerRadius: 0.7,
  monsterRadius: 0.58,
  monsterDamage: 0.30,
  hitCooldown: 1.5,
  monsterSpeed: 2.3,
  monsterLimit: 24,
  spawnInterval: 1.5,
  pickupRadius: 0.32,
  rechargeAmount: 0.25,
});

const EPSILON = 1e-8;
const LANE_SHIFT_SECONDS = 0.2;
const TURN_APPROACH_DISTANCE = 2;
const DIRECTIONS = Object.freeze({
  north: { x: 0, z: -1, heading: 0, opposite: 'south' },
  east: { x: 1, z: 0, heading: Math.PI / 2, opposite: 'west' },
  south: { x: 0, z: 1, heading: Math.PI, opposite: 'north' },
  west: { x: -1, z: 0, heading: -Math.PI / 2, opposite: 'east' },
});

const blockCenters = WORLD.streetCenters.slice(0, -1).map((center, index) =>
  (center + WORLD.streetCenters[index + 1]) / 2);
function makeBuildings(variation) {
  // Solid low bases fill every block; rectangular upper sections vary in all
  // three dimensions without creating vacant ground or narrowing road lanes.
  return Object.freeze(blockCenters.flatMap((z, row) =>
    blockCenters.map((x, column) => Object.freeze({
      x, z, size: WORLD.buildingSize,
      baseHeight: 3.2,
      width: [6, 9, 12, 14][(row + column * 3 + variation) % 4],
      depth: [14, 8, 11, 6][(row * 3 + column * 2 + variation) % 4],
      height: 6 + ((row * 7 + column * 3 + variation * (row + column + 3)) % 15),
    })),
  ));
}

const laneCoordinates = WORLD.streetCenters.flatMap((center) =>
  WORLD.laneOffsets.map((offset) => center + offset));
const laneSet = new Set(laneCoordinates);
const coordinates = [...laneCoordinates, ...blockCenters].sort((a, b) => a - b);
const nodeKey = (x, z) => `${x},${z}`;
const nodeByPosition = new Map();
const nodes = [];
const edges = [];

for (const z of coordinates) {
  for (const x of coordinates) {
    if (!laneSet.has(x) && !laneSet.has(z)) continue;
    const node = { id: nodes.length, x, z, neighbors: {} };
    nodes.push(node);
    nodeByPosition.set(nodeKey(x, z), node.id);
  }
}
for (let zi = 0; zi < coordinates.length; zi += 1) {
  for (let xi = 0; xi < coordinates.length; xi += 1) {
    const x = coordinates[xi];
    const z = coordinates[zi];
    const id = nodeByPosition.get(nodeKey(x, z));
    if (id === undefined) continue;
    if (laneSet.has(z) && xi + 1 < coordinates.length) {
      const next = nodeByPosition.get(nodeKey(coordinates[xi + 1], z));
      nodes[id].neighbors.east = next;
      nodes[next].neighbors.west = id;
      edges.push(Object.freeze({ a: id, b: next }));
    }
    if (laneSet.has(x) && zi + 1 < coordinates.length) {
      const next = nodeByPosition.get(nodeKey(x, coordinates[zi + 1]));
      nodes[id].neighbors.south = next;
      nodes[next].neighbors.north = id;
      edges.push(Object.freeze({ a: id, b: next }));
    }
  }
}
for (const node of nodes) {
  Object.freeze(node.neighbors);
  Object.freeze(node);
}
export const ROAD_GRAPH = Object.freeze({
  nodes: Object.freeze(nodes),
  edges: Object.freeze(edges),
  coordinates: Object.freeze(coordinates),
  laneCoordinates: Object.freeze(laneCoordinates),
});

function nearestLane(value) {
  return laneCoordinates.reduce((best, lane) =>
    Math.abs(lane - value) < Math.abs(best - value) ? lane : best);
}

function makeDoors(buildings) {
  return Object.freeze(buildings.flatMap((building, buildingIndex) =>
    Object.entries(DIRECTIONS).map(([side, normal]) => {
      const x = building.x + normal.x * building.size / 2;
      const z = building.z + normal.z * building.size / 2;
      return Object.freeze({
        id: `${buildingIndex}-${side}`, buildingIndex, x, z,
        nx: normal.x, nz: normal.z,
        laneX: normal.x ? nearestLane(x) : x,
        laneZ: normal.z ? nearestLane(z) : z,
      });
    }),
  ));
}

function makeLayout(id, name, variation, beacon, pickupPositions) {
  const buildings = makeBuildings(variation);
  return Object.freeze({
    id, name, buildings, doors: makeDoors(buildings), start: START,
    beacon: Object.freeze(beacon),
    pickups: Object.freeze(pickupPositions.map(([x, z], index) =>
      Object.freeze({ id: `${id}-charge-${index}`, x, z }))),
  });
}

// Distinct skylines share a fully built city and the four-lane road network.
export const LAYOUTS = Object.freeze([
  makeLayout('violet-district', 'Violet District', 0, { x: 46.75, z: -36 }, [
    [-1.25, 24], [-25.25, 36], [25.25, 12], [-25.25, -12], [1.25, -36], [39, -44.25],
  ]),
  makeLayout('tower-district', 'Tower District', 1, { x: -46.75, z: -12 }, [
    [-1.25, 24], [25.25, 36], [-25.25, 12], [25.25, -12], [-1.25, -36], [-39, -44.25],
  ]),
  makeLayout('staggered-blocks', 'Staggered Blocks', 2, { x: 22.75, z: -36 }, [
    [-1.25, 24], [-25.25, 36], [25.25, 12], [-25.25, -12], [1.25, -36], [46.75, -36],
  ]),
  makeLayout('broken-skyline', 'Broken Skyline', 3, { x: -22.75, z: -36 }, [
    [-1.25, 24], [25.25, 36], [-25.25, 12], [25.25, -12], [-1.25, -36], [-46.75, -36],
  ]),
]);

// Default-layout aliases keep standalone world inspection straightforward.
export const BUILDINGS = LAYOUTS[0].buildings;
export const DOORS = LAYOUTS[0].doors;
export const BEACON = LAYOUTS[0].beacon;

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

function motionAt(x, z) {
  const nodeId = nodeByPosition.get(nodeKey(x, z));
  if (nodeId === undefined) throw new Error('An actor must start on a lane node.');
  return { nodeId, segment: null, lastDirection: null };
}

// Turns happen at lane nodes, so actors cannot cut corners or move diagonally.
function moveAlongGraph(actor, motion, distance, chooseDirection) {
  while (distance > EPSILON) {
    if (!motion.segment) {
      const node = nodes[motion.nodeId];
      const direction = chooseDirection(node, motion.lastDirection);
      if (!direction || node.neighbors[direction] === undefined) return;
      motion.segment = { targetId: node.neighbors[direction], direction };
      motion.lastDirection = direction;
      actor.heading = DIRECTIONS[direction].heading;
    }
    const target = nodes[motion.segment.targetId];
    const remaining = Math.hypot(target.x - actor.x, target.z - actor.z);
    if (remaining <= distance + EPSILON) {
      actor.x = target.x;
      actor.z = target.z;
      distance = Math.max(0, distance - remaining);
      motion.nodeId = target.id;
      motion.segment = null;
    } else {
      const normal = DIRECTIONS[motion.segment.direction];
      actor.x += normal.x * distance;
      actor.z += normal.z * distance;
      distance = 0;
    }
  }
}

export class Game {
  constructor({ random = Math.random, layoutIndex = 0 } = {}) {
    this.random = random;
    this.layoutIndex = Number.isInteger(layoutIndex)
      ? ((layoutIndex % LAYOUTS.length) + LAYOUTS.length) % LAYOUTS.length : 0;
    this._reset();
  }

  _reset() {
    this.state = 'ready';
    this.controlMode = 'user';
    this.layout = LAYOUTS[this.layoutIndex];
    this.player = { ...this.layout.start, heading: 0 };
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
    this._pendingTurn = 0;
    this._assistTurnAlignment = false;
    this._heldSteer = 0;
    this._steerTurnUsed = false;
    this._npcMotions = new Map();
    this._doorOccupants = new Map();
    this._doorHoldTimes = new Map();
    this._nextSpawn = 2;
    this._nextNpcId = 1;
  }

  get distance() {
    return Math.hypot(this.player.x - this.layout.beacon.x, this.player.z - this.layout.beacon.z);
  }

  get remainingSeconds() {
    return this.battery * WORLD.batterySeconds;
  }

  get pendingTurn() {
    return this._pendingTurn;
  }

  // A/D chooses the useful action for the current road: change one lane between
  // junctions, or take the left/right road when at or approaching a junction.
  steer(side) {
    if (this.controlMode !== 'user' || this.state !== 'playing' || !Number.isFinite(side) || !side) return false;
    this._heldSteer = Math.sign(side);
    this._steerTurnUsed = false;
    if (this._requestSteeringTurn()) return true;
    return this.changeLane(side);
  }

  _junctionDistance() {
    const axis = this._headingIndex() % 2 === 0 ? 'z' : 'x';
    return Math.min(...WORLD.streetCenters.map((center) => Math.abs(center - this.player[axis])));
  }

  _requestSteeringTurn() {
    if (!this._heldSteer || this._steerTurnUsed
      || this._junctionDistance() > WORLD.roadWidth / 2 + TURN_APPROACH_DISTANCE) return false;
    this._pendingTurn = this._heldSteer;
    this._assistTurnAlignment = true;
    // One held key takes one turn, even while crossing several lane centers.
    this._steerTurnUsed = true;
    this._turnIfAligned();
    return true;
  }

  // A lane change is relative to the cursor's facing, not the world's axes.
  // It is independent of graph nodes, so even a quick tap works mid-block.
  changeLane(side) {
    if (this.controlMode !== 'user' || this.state !== 'playing' || !Number.isFinite(side) || !side) return false;
    const headingIndex = this._headingIndex();
    const axis = headingIndex % 2 === 0 ? 'x' : 'z';
    const target = this._laneShift?.target ?? this.player[axis];
    const street = WORLD.streetCenters.reduce((best, center) =>
      Math.abs(center - target) < Math.abs(best - target) ? center : best);
    const currentLane = WORLD.laneOffsets.reduce((best, offset, index) =>
      Math.abs(street + offset - target) < Math.abs(street + WORLD.laneOffsets[best] - target) ? index : best, 0);
    const nextLane = currentLane + Math.sign(side) * (headingIndex < 2 ? 1 : -1);
    if (nextLane < 0 || nextLane >= WORLD.laneOffsets.length) return false;
    const destination = street + WORLD.laneOffsets[nextLane];
    const laneWidth = WORLD.roadWidth / WORLD.laneOffsets.length;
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

  // Explicit turn shortcuts can also be pressed ahead of a junction. They wait
  // for road lane centers to meet, preventing turns through building corners.
  turn(side, controller = 'user') {
    if (controller !== this.controlMode || this.state !== 'playing' || !Number.isFinite(side) || !side) return false;
    this._pendingTurn = Math.sign(side);
    this._assistTurnAlignment = false;
    this._turnIfAligned();
    return true;
  }

  cancelSteering() {
    this._pendingTurn = 0;
    this._assistTurnAlignment = false;
    this._heldSteer = 0;
    this._steerTurnUsed = false;
    // Complete an in-progress lane shift so the cursor stays on a valid lane.
  }

  setControlMode(mode) {
    this.controlMode = mode === 'agent' ? 'agent' : 'user';
    this.cancelSteering();
  }

  _headingIndex() {
    return ((Math.round(this.player.heading / (Math.PI / 2)) % 4) + 4) % 4;
  }

  _turnIfAligned() {
    if (!this._pendingTurn || this._laneShift) return false;
    const x = nearestLane(this.player.x);
    const z = nearestLane(this.player.z);
    const vertical = this._headingIndex() % 2 === 0;
    const lateralError = Math.abs((vertical ? x : z) - (vertical ? this.player.x : this.player.z));
    const alongError = Math.abs((vertical ? z : x) - (vertical ? this.player.z : this.player.x));
    const canAlignInsideJunction = this._assistTurnAlignment
      && this._junctionDistance() <= WORLD.roadWidth / 2 + EPSILON
      && alongError <= WORLD.roadWidth / WORLD.laneOffsets.length / 2 + EPSILON;
    if (lateralError > EPSILON || (alongError > EPSILON && !canAlignInsideJunction)) return false;
    this.player.x = x;
    this.player.z = z;
    this.player.heading = ((this._headingIndex() + this._pendingTurn + 4) % 4) * Math.PI / 2;
    this._pendingTurn = 0;
    this._assistTurnAlignment = false;
    return true;
  }

  _advancePlayer(distance, move) {
    this._turnIfAligned();
    while (distance > EPSILON) {
      const headingIndex = this._headingIndex();
      const axis = headingIndex % 2 === 0 ? 'z' : 'x';
      const sign = (headingIndex === 0 || headingIndex === 3 ? -1 : 1) * move;
      const current = this.player[axis];
      const limit = sign < 0 ? laneCoordinates[0] : laneCoordinates.at(-1);
      let travel = Math.min(distance, Math.max(0, (limit - current) * sign));
      let crossing;
      if (this._pendingTurn && !this._laneShift) {
        const ahead = laneCoordinates.filter((lane) => (lane - current) * sign > EPSILON
          && (lane - current) * sign <= travel + EPSILON);
        crossing = sign < 0 ? ahead.at(-1) : ahead[0];
        if (crossing !== undefined) travel = Math.abs(crossing - current);
      }
      this.player[axis] = crossing ?? current + sign * travel;
      distance = Math.max(0, distance - travel);
      if (crossing === undefined || !this._turnIfAligned()) break;
    }
  }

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
      this._turnIfAligned();
      remaining -= step;
    }
  }

  start() {
    if (this.state === 'ready') {
      this._seedMonsters();
      this.state = 'playing';
    }
  }

  _seedMonsters() {
    // Begin with a city-wide population instead of slowly filling the player's
    // surroundings. The first patrol is visible nearby, with a safe head start.
    const candidates = this.layout.doors.map(d => ({ x: d.laneX, z: d.laneZ }))
      .filter(p => Math.hypot(p.x - this.player.x, p.z - this.player.z) >= 8
        && this.pickups.every(l => Math.hypot(p.x - l.x, p.z - l.z) >= 5));
    for (let i = 0; i < 16; i++) {
      const clearance = p => this.npcs.length
        ? Math.min(...this.npcs.map(n => Math.hypot(p.x - n.x, p.z - n.z)))
        : -Math.hypot(p.x - this.player.x, p.z - this.player.z);
      const ranked = [...candidates].sort((a, b) => clearance(b) - clearance(a));
      const p = ranked[0];
      if (!p || (this.npcs.length && clearance(p) < 14)) break;
      const npc = { id: this._nextNpcId++, ...p, heading: 0, emerging: false, speed: GAMEPLAY.monsterSpeed };
      this.npcs.push(npc);
      this._npcMotions.set(npc.id, motionAt(p.x, p.z));
    }
  }

  pause() {
    if (this.state === 'playing') {
      this.state = 'paused';
      this.cancelSteering();
    }
  }

  resume() {
    if (this.state === 'paused') this.state = 'playing';
  }

  restart() {
    if (this.state !== 'ready') this.layoutIndex = (this.layoutIndex + 1) % LAYOUTS.length;
    this._reset();
    this.start();
  }

  _pick(items) {
    const value = this.random();
    const fraction = Number.isFinite(value) ? Math.min(0.999999999, Math.max(0, value)) : 0.5;
    return items[Math.floor(fraction * items.length)];
  }

  update(dt, input = { move: 0 }, controller = 'user') {
    if (controller !== this.controlMode || this.state !== 'playing' || !Number.isFinite(dt) || dt <= 0) return;
    const move = Number.isFinite(input?.move) ? Math.sign(input.move) : 0;
    const steer = Number.isFinite(input?.steer) ? Math.sign(input.steer) : 0;
    if (steer !== this._heldSteer) {
      this._heldSteer = steer;
      this._steerTurnUsed = false;
    }
    let remaining = dt;
    // Small steps make spawning, turning, and arriving independent of frame rate.
    while (remaining > EPSILON && this.state === 'playing') {
      const step = Math.min(remaining, 0.05);
      const previousPlayer = { x: this.player.x, z: this.player.z };
      this._requestSteeringTurn();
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
      // One shared cooldown prevents overlapping monsters or successive frames
      // from taking the entire battery at once. It uses active game time.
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

  _checkMonsterContact(previousPlayer, previousNpcs) {
    return this.npcs.some((npc) => sweptContact(
      previousPlayer, this.player, previousNpcs.get(npc.id) ?? npc, npc,
      GAMEPLAY.playerRadius + GAMEPLAY.monsterRadius,
    ));
  }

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

  _openSpawnDoor() {
    const reserved = this.doors.filter((door) => door.phase === 'opening').length;
    if (this.npcs.length + reserved >= GAMEPLAY.monsterLimit) return;
    const occupied = [...this.npcs, ...this.layout.doors
      .filter((door, index) => this.doors[index].phase === 'opening')
      .map(d => ({ x: d.laneX, z: d.laneZ }))];
    const clearance = door => Math.min(...occupied.map(n => Math.hypot(door.laneX - n.x, door.laneZ - n.z)), 100);
    const available = this.layout.doors.filter((door, index) => this.doors[index].phase === 'closed'
      && Math.hypot(door.laneX - this.player.x, door.laneZ - this.player.z) >= 8
      && clearance(door) >= 12);
    const best = Math.max(...available.map(clearance));
    const choices = available.filter(door => clearance(door) >= best - 3);
    if (!choices.length) return;
    const selected = this._pick(choices);
    this.doors.find((door) => door.id === selected.id).phase = 'opening';
  }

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
          this._npcMotions.set(npc.id, motionAt(definition.laneX, definition.laneZ));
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

  _updateNpcs(dt) {
    for (const npc of this.npcs) {
      const motion = this._npcMotions.get(npc.id);
      if (npc.emerging) {
        const target = nodes[motion.nodeId];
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
      moveAlongGraph(npc, motion, npc.speed * dt, (node, previous) => {
        const options = Object.keys(node.neighbors);
        const onward = options.filter((option) => option !== DIRECTIONS[previous]?.opposite);
        const choices = onward.length ? onward : options;
        const crowding = direction => {
          const next = nodes[node.neighbors[direction]];
          return this.npcs.filter(other => other !== npc)
            .reduce((sum, other) => sum + Math.max(0, 9 - Math.hypot(next.x - other.x, next.z - other.z)), 0);
        };
        const least = Math.min(...choices.map(crowding));
        return this._pick(choices.filter(direction => crowding(direction) <= least + 0.5));
      });
    }
  }
}
