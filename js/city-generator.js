// Seeded procedural city generator: streets, closed roads, blocks, lots, buildings, plazas and doors.
import { RoadNetwork, ROAD_WIDTH, LANE_OFFSETS } from './road-network.js';

const HALF_ROAD = ROAD_WIDTH / 2;
const EDGE_LANE = LANE_OFFSETS.at(-1);
// Smallest facade that fits a door, and how far lot splits stay from a door.
const DOOR_FACADE = 5.8;
const DOOR_KEEP_CLEAR = 3.6;
// Allowed city size along each axis, measured between the outermost street centerlines.
const EXTENT = Object.freeze({ min: 84, max: 150 });

// Small, fast seeded random number generator (mulberry32).
export function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Random helpers bound to one generator.
function randomTools(rand) {
  return {
    range: (a, b) => a + rand() * (b - a),
    int: (a, b) => a + Math.floor(rand() * (b - a + 1)),
    pick: (list) => list[Math.floor(rand() * list.length)],
    chance: (p) => rand() < p,
    shuffle: (list) => {
      for (let i = list.length - 1; i > 0; i -= 1) {
        const j = Math.floor(rand() * (i + 1));
        [list[i], list[j]] = [list[j], list[i]];
      }
      return list;
    },
  };
}

// City styles: street count and spacing, closed-road rate, lot sizes, building heights, extras and fog.
const STYLES = Object.freeze([
  {
    id: 'grid', suffixes: ['Grid', 'Blocks', 'Avenues', 'District'],
    streets: [5, 7], spacing: [19, 26], closeRate: 0.06, lot: [7, 15], heights: [6, 16],
    towerChance: 0.15, towers: [20, 30], setbackChance: 0.35, tierShrink: [0.6, 0.85],
    plazaChance: 0.05, alley: [0.6, 1.0], sidewalk: 0.8, fog: 0.022,
  },
  {
    id: 'downtown', suffixes: ['Heights', 'Center', 'Towers', 'Core'],
    streets: [5, 6], spacing: [22, 32], closeRate: 0.08, lot: [8, 18], heights: [10, 22],
    towerChance: 0.55, towers: [28, 46], setbackChance: 0.7, tierShrink: [0.6, 0.85],
    plazaChance: 0.08, alley: [0.4, 0.9], sidewalk: 1.0, fog: 0.019,
  },
  {
    id: 'maze', suffixes: ['Maze', 'Warren', 'Tangle', 'Labyrinth'],
    streets: [6, 8], spacing: [17, 22], closeRate: 0.3, lot: [4.5, 9], heights: [4, 10],
    towerChance: 0.05, towers: [12, 18], setbackChance: 0.2, tierShrink: [0.6, 0.85],
    plazaChance: 0.03, alley: [0.3, 0.7], sidewalk: 0.6, fog: 0.03,
  },
  {
    id: 'industrial', suffixes: ['Yards', 'Works', 'Docks', 'Foundry'],
    streets: [4, 5], spacing: [26, 38], closeRate: 0.14, lot: [11, 24], heights: [4, 9],
    towerChance: 0.12, towers: [16, 26], setbackChance: 0.15, tierShrink: [0.25, 0.4],
    plazaChance: 0.1, alley: [1.0, 1.8], sidewalk: 0.9, fog: 0.025,
  },
  {
    id: 'oldtown', suffixes: ['Quarter', 'Old Town', 'Lanes', 'Ward'],
    streets: [5, 8], spacing: [17, 34], closeRate: 0.2, lot: [5, 11], heights: [5, 13],
    towerChance: 0.1, towers: [18, 26], setbackChance: 0.45, tierShrink: [0.55, 0.85],
    plazaChance: 0.12, alley: [0.4, 1.1], sidewalk: 0.7, fog: 0.026,
  },
  {
    id: 'spires', suffixes: ['Spires', 'Needles', 'Pillars', 'Crown'],
    streets: [4, 6], spacing: [24, 32], closeRate: 0.1, lot: [9, 20], heights: [3, 6],
    towerChance: 0.75, towers: [30, 50], setbackChance: 0.85, tierShrink: [0.35, 0.6],
    plazaChance: 0.18, alley: [1.2, 2.2], sidewalk: 1.0, fog: 0.018,
  },
]);

// First word of generated city names.
const NAME_PREFIXES = Object.freeze([
  'Violet', 'Hollow', 'Ash', 'Lantern', 'Glass', 'Quiet', 'Ember', 'Velvet', 'Iron', 'Dusk',
  'Static', 'Cinder', 'Moth', 'Silent', 'Umbra', 'Neon', 'Pale', 'Rust', 'Gloam', 'Ink',
]);

// Style and name of the city a seed produces; the same draws start every generation.
function identity(seed) {
  const tools = randomTools(seededRandom(seed));
  const style = tools.pick(STYLES);
  const name = `${tools.pick(NAME_PREFIXES)} ${tools.pick(style.suffixes)}`;
  return { tools, style, name };
}

// Name of the city a seed will generate, without generating it.
export function cityName(seed) {
  return identity(seed >>> 0).name;
}

// Street centerlines along one axis: irregular integer spacing, centered on 0.
function makeStreets(t, style) {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    const gaps = Array.from({ length: t.int(...style.streets) - 1 }, () => t.int(...style.spacing));
    const total = gaps.reduce((sum, gap) => sum + gap, 0);
    if (total < EXTENT.min || total > EXTENT.max) continue;
    const streets = [-Math.round(total / 2)];
    for (const gap of gaps) streets.push(streets.at(-1) + gap);
    return streets;
  }
  return [-48, -24, 0, 24, 48];
}

// True if every junction touching an open road can reach every other such junction.
function roadsConnected(streets, open) {
  const columns = streets.z.length;
  const id = (i, j) => i * columns + j;
  const neighbors = new Map();
  const connect = (a, b) => {
    if (!neighbors.has(a)) neighbors.set(a, []);
    if (!neighbors.has(b)) neighbors.set(b, []);
    neighbors.get(a).push(b);
    neighbors.get(b).push(a);
  };
  open.z.forEach((row, i) => row.forEach((paved, k) => { if (paved) connect(id(i, k), id(i, k + 1)); }));
  open.x.forEach((row, j) => row.forEach((paved, k) => { if (paved) connect(id(k, j), id(k + 1, j)); }));
  if (!neighbors.size) return false;
  const [first] = neighbors.keys();
  const seen = new Set([first]);
  const queue = [first];
  while (queue.length) for (const next of neighbors.get(queue.pop())) if (!seen.has(next)) { seen.add(next); queue.push(next); }
  return seen.size === neighbors.size;
}

// Close random road segments (dead ends, T-junctions, superblocks) while keeping all roads connected.
function closeRoads(t, streets, rate) {
  const open = {
    z: streets.x.map(() => Array(streets.z.length - 1).fill(true)),
    x: streets.z.map(() => Array(streets.x.length - 1).fill(true)),
  };
  const candidates = [];
  for (const axis of ['x', 'z']) open[axis].forEach((row, street) => row.forEach((_, gap) => candidates.push([axis, street, gap])));
  let remaining = Math.round(candidates.length * rate);
  for (const [axis, street, gap] of t.shuffle(candidates)) {
    if (remaining <= 0) break;
    open[axis][street][gap] = false;
    if (roadsConnected(streets, open)) remaining -= 1;
    else open[axis][street][gap] = true;
  }
  return open;
}

// Areas to build on: blocks between streets, plus closed road segments and closed junctions.
function makeRegions(t, style, streets, network) {
  const regions = [];
  const { x: sx, z: sz } = streets;
  for (let i = 0; i < sx.length - 1; i += 1) {
    for (let j = 0; j < sz.length - 1; j += 1) {
      regions.push({
        kind: t.chance(style.plazaChance) ? 'plaza' : 'block', i, j,
        minX: sx[i] + HALF_ROAD, maxX: sx[i + 1] - HALF_ROAD, minZ: sz[j] + HALF_ROAD, maxZ: sz[j + 1] - HALF_ROAD,
      });
    }
  }
  sx.forEach((x, i) => sz.slice(0, -1).forEach((z, k) => {
    if (network.segmentOpen('z', i, k)) return;
    regions.push({ kind: 'fill', axis: 'z', minX: x - HALF_ROAD, maxX: x + HALF_ROAD, minZ: z + HALF_ROAD, maxZ: sz[k + 1] - HALF_ROAD });
  }));
  sz.forEach((z, j) => sx.slice(0, -1).forEach((x, k) => {
    if (network.segmentOpen('x', j, k)) return;
    regions.push({ kind: 'fill', axis: 'x', minX: x + HALF_ROAD, maxX: sx[k + 1] - HALF_ROAD, minZ: z - HALF_ROAD, maxZ: z + HALF_ROAD });
  }));
  sx.forEach((x, i) => sz.forEach((z, j) => {
    if (network.junctionOpen(i, j)) return;
    regions.push({ kind: 'fill', axis: null, minX: x - HALF_ROAD, maxX: x + HALF_ROAD, minZ: z - HALF_ROAD, maxZ: z + HALF_ROAD });
  }));
  return regions;
}

// Buildable rectangle of a region: sidewalks on road-facing edges, flush where it meets other buildings.
function lotArea(region, sidewalk) {
  const insetX = region.kind !== 'fill' || region.axis === 'x' ? sidewalk : 0;
  const insetZ = region.kind !== 'fill' || region.axis === 'z' ? sidewalk : 0;
  return { minX: region.minX + insetX, maxX: region.maxX - insetX, minZ: region.minZ + insetZ, maxZ: region.maxZ - insetZ };
}

// Recursively split a rectangle into lots separated by narrow alleys, never cutting through a door.
function splitLots(t, style, rect, keep, axes, depth = 0) {
  const size = { x: rect.maxX - rect.minX, z: rect.maxZ - rect.minZ };
  const [minLot, maxLot] = style.lot;
  const alley = t.range(...style.alley);
  const options = ['x', 'z'].filter((axis) => axes.includes(axis) && size[axis] >= minLot * 2 + alley);
  if (!options.length || depth > 6 || (!options.some((axis) => size[axis] > maxLot) && !t.chance(0.3))) return [rect];
  const axis = options.length === 2 ? (size.x >= size.z ? 'x' : 'z') : options[0];
  const low = axis === 'x' ? rect.minX : rect.minZ;
  const high = axis === 'x' ? rect.maxX : rect.maxZ;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const cut = t.range(low + minLot + alley / 2, high - minLot - alley / 2);
    if (keep[axis].some((door) => Math.abs(door - cut) < DOOR_KEEP_CLEAR + alley / 2)) continue;
    const first = { ...rect };
    const second = { ...rect };
    if (axis === 'x') { first.maxX = cut - alley / 2; second.minX = cut + alley / 2; } else { first.maxZ = cut - alley / 2; second.minZ = cut + alley / 2; }
    return [...splitLots(t, style, first, keep, axes, depth + 1), ...splitLots(t, style, second, keep, axes, depth + 1)];
  }
  return [rect];
}

// Stack a building on a lot: full-footprint base, then setback tiers or a tower, then rooftop clutter.
function addBuilding(t, style, lot, masses) {
  const width = lot.maxX - lot.minX;
  const depth = lot.maxZ - lot.minZ;
  let top = { x: (lot.minX + lot.maxX) / 2, z: (lot.minZ + lot.maxZ) / 2, width, depth, top: Math.round(t.range(...style.heights) * 2) / 2 };
  masses.push({ x: top.x, z: top.z, width, depth, bottom: 0, top: top.top, cap: true });
  const tower = t.chance(style.towerChance);
  if ((tower || t.chance(style.setbackChance)) && Math.min(width, depth) >= 4) {
    const peak = tower ? Math.max(t.range(...style.towers), top.top + 6) : top.top + t.range(2, 7);
    const tiers = tower ? t.int(1, 3) : 1;
    for (let tier = 0; tier < tiers; tier += 1) {
      const tierWidth = top.width * t.range(...style.tierShrink);
      const tierDepth = top.depth * t.range(...style.tierShrink);
      if (Math.min(tierWidth, tierDepth) < 1.6) break;
      const tierTop = tier === tiers - 1 ? peak : top.top + (peak - top.top) * t.range(0.35, 0.6);
      const x = top.x + t.range(-1, 1) * (top.width - tierWidth) / 2;
      const z = top.z + t.range(-1, 1) * (top.depth - tierDepth) / 2;
      masses.push({ x, z, width: tierWidth, depth: tierDepth, bottom: top.top, top: tierTop, cap: true });
      top = { x, z, width: tierWidth, depth: tierDepth, top: tierTop };
    }
  }
  if (t.chance(0.5) && Math.min(top.width, top.depth) >= 2.5) {
    for (let count = t.int(1, 3); count > 0; count -= 1) {
      const boxWidth = t.range(0.6, Math.min(2.2, top.width * 0.4));
      const boxDepth = t.range(0.6, Math.min(2.2, top.depth * 0.4));
      masses.push({
        x: top.x + t.range(-1, 1) * (top.width - boxWidth) / 2, z: top.z + t.range(-1, 1) * (top.depth - boxDepth) / 2,
        width: boxWidth, depth: boxDepth, bottom: top.top, top: top.top + t.range(0.4, 1.6), cap: false,
      });
    }
  }
}

// Plaza: low hedges along each edge with an opening in the middle, and a monument at the center.
function addPlaza(t, rect, masses) {
  const cx = (rect.minX + rect.maxX) / 2;
  const cz = (rect.minZ + rect.maxZ) / 2;
  const size = t.range(1.5, 3.5);
  masses.push({ x: cx, z: cz, width: size, depth: size, bottom: 0, top: t.range(2, 6), cap: true });
  const hedge = (x, z, width, depth) => {
    if (width > 0.3 && depth > 0.3) masses.push({ x, z, width, depth, bottom: 0, top: 0.6, cap: false });
  };
  const halfGap = 1.6;
  const spanX = (rect.maxX - rect.minX) / 2 - halfGap;
  const spanZ = (rect.maxZ - rect.minZ) / 2 - halfGap;
  for (const side of [-1, 1]) {
    hedge(rect.minX + spanX / 2, side < 0 ? rect.minZ + 0.35 : rect.maxZ - 0.35, spanX, 0.7);
    hedge(rect.maxX - spanX / 2, side < 0 ? rect.minZ + 0.35 : rect.maxZ - 0.35, spanX, 0.7);
    hedge(side < 0 ? rect.minX + 0.35 : rect.maxX - 0.35, rect.minZ + spanZ / 2, 0.7, spanZ);
    hedge(side < 0 ? rect.minX + 0.35 : rect.maxX - 0.35, rect.maxZ - spanZ / 2, 0.7, spanZ);
  }
}

// Doors at the middle of every block face that looks onto an open road, with the lane point monsters walk to.
function addDoors(region, lot, streets, network, doors) {
  const { i, j } = region;
  const { x: sx, z: sz } = streets;
  const midX = (sx[i] + sx[i + 1]) / 2;
  const midZ = (sz[j] + sz[j + 1]) / 2;
  const wide = lot.maxX - lot.minX >= DOOR_FACADE;
  const deep = lot.maxZ - lot.minZ >= DOOR_FACADE;
  const faces = [
    { side: 'n', paved: wide && network.segmentOpen('x', j, i), x: midX, z: lot.minZ, nx: 0, nz: -1, laneX: midX, laneZ: sz[j] + EDGE_LANE },
    { side: 's', paved: wide && network.segmentOpen('x', j + 1, i), x: midX, z: lot.maxZ, nx: 0, nz: 1, laneX: midX, laneZ: sz[j + 1] - EDGE_LANE },
    { side: 'w', paved: deep && network.segmentOpen('z', i, j), x: lot.minX, z: midZ, nx: -1, nz: 0, laneX: sx[i] + EDGE_LANE, laneZ: midZ },
    { side: 'e', paved: deep && network.segmentOpen('z', i + 1, j), x: lot.maxX, z: midZ, nx: 1, nz: 0, laneX: sx[i + 1] - EDGE_LANE, laneZ: midZ },
  ];
  for (const { side, paved, ...door } of faces) if (paved) doors.push(Object.freeze({ id: `${i}-${j}-${side}`, ...door }));
}

// Generate a complete city from a seed; the same seed always gives the same city.
export function generateCity(seed) {
  const cleanSeed = seed >>> 0;
  const { tools: t, style, name } = identity(cleanSeed);
  const streets = Object.freeze({ x: Object.freeze(makeStreets(t, style)), z: Object.freeze(makeStreets(t, style)) });
  const network = new RoadNetwork(streets, closeRoads(t, streets, style.closeRate));
  const regions = makeRegions(t, style, streets, network);
  const masses = [];
  const doors = [];
  for (const region of regions) {
    const lot = lotArea(region, style.sidewalk);
    if (region.kind === 'plaza') {
      addPlaza(t, lot, masses);
      continue;
    }
    const keep = region.kind === 'block'
      ? { x: [(streets.x[region.i] + streets.x[region.i + 1]) / 2], z: [(streets.z[region.j] + streets.z[region.j + 1]) / 2] }
      : { x: [], z: [] };
    const axes = region.kind === 'block' ? ['x', 'z'] : region.axis ? [region.axis] : [];
    for (const piece of splitLots(t, style, lot, keep, axes)) addBuilding(t, style, piece, masses);
    if (region.kind === 'block') addDoors(region, lot, streets, network, doors);
  }
  const tallest = Math.max(...masses.map((mass) => mass.top));
  return Object.freeze({
    id: `city-${cleanSeed}`,
    seed: cleanSeed,
    name,
    style: style.id,
    fogDensity: style.fog,
    streets,
    network,
    bounds: Object.freeze({
      minX: streets.x[0] - HALF_ROAD, maxX: streets.x.at(-1) + HALF_ROAD,
      minZ: streets.z[0] - HALF_ROAD, maxZ: streets.z.at(-1) + HALF_ROAD,
    }),
    regions: Object.freeze(regions),
    masses: Object.freeze(masses),
    doors: Object.freeze(doors),
    beaconHeight: Math.max(60, Math.ceil(tallest * 1.6)),
  });
}
