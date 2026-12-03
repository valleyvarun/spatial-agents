// Road network queries for a generated city: lanes, travel limits, turns, random road points and the monster graph.

// Road width and lane offsets from a street's centerline.
export const ROAD_WIDTH = 10;
export const LANE_OFFSETS = Object.freeze([-3.75, -1.25, 1.25, 3.75]);
const HALF_ROAD = ROAD_WIDTH / 2;
const EDGE_LANE = LANE_OFFSETS.at(-1);
// How far the player stays inside the pavement edge (the outer lane line).
const EDGE_MARGIN = HALF_ROAD - EDGE_LANE;
const EPSILON = 1e-6;

// Heading index (0 north, 1 east, 2 south, 3 west) mapped to its movement axis and direction.
export const HEADINGS = Object.freeze([
  Object.freeze({ axis: 'z', sign: -1 }),
  Object.freeze({ axis: 'x', sign: 1 }),
  Object.freeze({ axis: 'z', sign: 1 }),
  Object.freeze({ axis: 'x', sign: -1 }),
]);

// The other horizontal axis.
export const crossAxis = (axis) => (axis === 'x' ? 'z' : 'x');

// Index of the value closest to v.
function nearestIndex(values, v) {
  let best = 0;
  for (let i = 1; i < values.length; i += 1) if (Math.abs(values[i] - v) < Math.abs(values[best] - v)) best = i;
  return best;
}

// World point from a position along a road axis and a lateral coordinate.
const pointOn = (axis, along, lateral) => (axis === 'z' ? { x: lateral, z: along } : { x: along, z: lateral });

// Minimal binary heap keyed by distance, used for shortest-path searches.
class MinHeap {
  constructor() { this.items = []; }
  get size() { return this.items.length; }
  push(id, priority) {
    const items = this.items;
    items.push([priority, id]);
    let i = items.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (items[parent][0] <= items[i][0]) break;
      [items[parent], items[i]] = [items[i], items[parent]];
      i = parent;
    }
  }
  pop() {
    const items = this.items;
    const top = items[0];
    const last = items.pop();
    if (items.length) {
      items[0] = last;
      let i = 0;
      for (;;) {
        const left = i * 2 + 1;
        const right = left + 1;
        let smallest = i;
        if (left < items.length && items[left][0] < items[smallest][0]) smallest = left;
        if (right < items.length && items[right][0] < items[smallest][0]) smallest = right;
        if (smallest === i) break;
        [items[smallest], items[i]] = [items[i], items[smallest]];
        i = smallest;
      }
    }
    return top;
  }
}

// streets.x/z hold street centerlines; open.z[i][k] means the north-south street i is paved between streets.z[k] and streets.z[k+1] (open.x likewise).
export class RoadNetwork {
  // Index the open road segments, lane coordinates and the monster graph.
  constructor(streets, open) {
    this.streets = streets;
    this.open = open;
    this.lanes = {
      x: streets.x.flatMap((center) => LANE_OFFSETS.map((offset) => center + offset)),
      z: streets.z.flatMap((center) => LANE_OFFSETS.map((offset) => center + offset)),
    };
    this.segments = [];
    for (const axis of ['x', 'z']) {
      const cross = streets[axis];
      streets[crossAxis(axis)].forEach((_, street) => {
        for (let gap = 0; gap < cross.length - 1; gap += 1) {
          if (!this.segmentOpen(axis, street, gap)) continue;
          this.segments.push({ axis, street, gap, from: cross[gap], to: cross[gap + 1], length: cross[gap + 1] - cross[gap] });
        }
      });
    }
    this.totalLength = this.segments.reduce((sum, segment) => sum + segment.length, 0);
    this._buildGraph();
  }

  // True if the street (index into the perpendicular street list) running along `axis` is paved across `gap`.
  segmentOpen(axis, street, gap) {
    return Boolean(this.open[axis][street]?.[gap]);
  }

  // True if any road leaves the junction of north-south street i and east-west street j.
  junctionOpen(i, j) {
    return this.segmentOpen('z', i, j - 1) || this.segmentOpen('z', i, j)
      || this.segmentOpen('x', j, i - 1) || this.segmentOpen('x', j, i);
  }

  // Closest lane centerline coordinate on an axis.
  nearestLane(axis, value) {
    return this.lanes[axis][nearestIndex(this.lanes[axis], value)];
  }

  // Closest street centerline coordinate on an axis.
  nearestStreet(axis, value) {
    return this.streets[axis][nearestIndex(this.streets[axis], value)];
  }

  // True if the junction where street `street` (running along `axis`) meets cross street `cross` is paved.
  junctionOn(axis, street, cross) {
    return axis === 'z' ? this.junctionOpen(street, cross) : this.junctionOpen(cross, street);
  }

  // True if the street running along `axis` (index `street`) is paved at the given coordinate along it.
  pavedAlong(axis, street, at) {
    const cross = this.streets[axis];
    for (let j = 0; j < cross.length; j += 1) {
      if (Math.abs(at - cross[j]) <= HALF_ROAD + EPSILON && this.junctionOn(axis, street, j)) return true;
    }
    for (let gap = 0; gap < cross.length - 1; gap += 1) {
      if (at >= cross[gap] && at <= cross[gap + 1] && this.segmentOpen(axis, street, gap)) return true;
    }
    return false;
  }

  // Merged paved stretches of the straight line running along `axis` at a fixed lateral coordinate.
  pavedIntervals(axis, lateral) {
    const lateralAxis = crossAxis(axis);
    const cross = this.streets[axis];
    const pieces = [];
    // Roads running along the line contribute their open segments and junctions.
    this.streets[lateralAxis].forEach((center, street) => {
      if (Math.abs(lateral - center) > HALF_ROAD + EPSILON) return;
      cross.forEach((at, j) => { if (this.junctionOn(axis, street, j)) pieces.push([at - HALF_ROAD, at + HALF_ROAD]); });
      for (let gap = 0; gap < cross.length - 1; gap += 1) if (this.segmentOpen(axis, street, gap)) pieces.push([cross[gap], cross[gap + 1]]);
    });
    // Roads crossing the line contribute their width wherever they are paved at this lateral coordinate.
    cross.forEach((at, street) => {
      if (this.pavedAlong(lateralAxis, street, lateral)) pieces.push([at - HALF_ROAD, at + HALF_ROAD]);
    });
    pieces.sort((p, q) => p[0] - q[0]);
    const merged = [];
    for (const piece of pieces) {
      const last = merged.at(-1);
      if (last && piece[0] <= last[1] + EPSILON) last[1] = Math.max(last[1], piece[1]);
      else merged.push([...piece]);
    }
    return merged;
  }

  // True if a point lies on pavement.
  isPaved(position) {
    return this.pavedIntervals('x', position.z).some(([low, high]) => position.x >= low - EPSILON && position.x <= high + EPSILON);
  }

  // True if a lateral coordinate lies within the width of a road running along `axis`.
  onRoadAlong(axis, lateral) {
    const lateralAxis = crossAxis(axis);
    return Math.abs(lateral - this.nearestStreet(lateralAxis, lateral)) <= HALF_ROAD + EPSILON;
  }

  // Lowest and highest position along `axis` reachable in a straight line, kept a lane-edge margin inside the pavement.
  travelRange(axis, position) {
    const along = position[axis];
    const stretch = this.pavedIntervals(axis, position[crossAxis(axis)])
      .find(([low, high]) => along >= low - EPSILON && along <= high + EPSILON);
    if (!stretch) return [along, along];
    return [Math.min(along, stretch[0] + EDGE_MARGIN), Math.max(along, stretch[1] - EDGE_MARGIN)];
  }

  // Random point on a lane centerline of an open road, weighted by road length.
  randomPoint(rand) {
    let pick = rand() * this.totalLength;
    const segment = this.segments.find((candidate) => (pick -= candidate.length) < 0) ?? this.segments.at(-1);
    const center = this.streets[crossAxis(segment.axis)][segment.street];
    const lane = LANE_OFFSETS[Math.min(LANE_OFFSETS.length - 1, Math.floor(rand() * LANE_OFFSETS.length))];
    const along = segment.from + rand() * segment.length;
    return { ...pointOn(segment.axis, along, center + lane), axis: segment.axis };
  }

  // Build lane-crossing nodes in every open junction and lane lines along every open segment.
  _buildGraph() {
    this.nodes = [];
    this._index = new Map();
    const add = (x, z) => {
      const key = `${x},${z}`;
      let id = this._index.get(key);
      if (id === undefined) {
        id = this.nodes.length;
        this.nodes.push({ id, x, z, neighbors: {} });
        this._index.set(key, id);
      }
      return id;
    };
    const link = (a, b) => {
      const first = this.nodes[a];
      const second = this.nodes[b];
      if (first.x !== second.x) {
        const [west, east] = second.x > first.x ? [first, second] : [second, first];
        west.neighbors.east = east.id;
        east.neighbors.west = west.id;
      } else {
        const [north, south] = second.z > first.z ? [first, second] : [second, first];
        north.neighbors.south = south.id;
        south.neighbors.north = north.id;
      }
    };
    // Each open junction square is a 4x4 grid of lane crossings.
    this.streets.x.forEach((sx, i) => this.streets.z.forEach((sz, j) => {
      if (!this.junctionOpen(i, j)) return;
      const ids = LANE_OFFSETS.map((oz) => LANE_OFFSETS.map((ox) => add(sx + ox, sz + oz)));
      for (let row = 0; row < ids.length; row += 1) {
        for (let column = 0; column < ids.length; column += 1) {
          if (column + 1 < ids.length) link(ids[row][column], ids[row][column + 1]);
          if (row + 1 < ids.length) link(ids[row][column], ids[row + 1][column]);
        }
      }
    }));
    // Each lane of an open segment runs junction edge -> midpoint -> next junction edge.
    for (const segment of this.segments) {
      const center = this.streets[crossAxis(segment.axis)][segment.street];
      const middle = (segment.from + segment.to) / 2;
      for (const offset of LANE_OFFSETS) {
        const at = (along) => {
          const point = pointOn(segment.axis, along, center + offset);
          return add(point.x, point.z);
        };
        const mid = at(middle);
        link(at(segment.from + EDGE_LANE), mid);
        link(mid, at(segment.to - EDGE_LANE));
      }
    }
  }

  // Graph node at an exact position, if any.
  nodeAt(x, z) {
    return this._index.get(`${x},${z}`);
  }

  // Id of the graph node closest to a position.
  nearestNode(position) {
    let best = 0;
    let bestDistance = Infinity;
    for (const node of this.nodes) {
      const distance = (node.x - position.x) ** 2 + (node.z - position.z) ** 2;
      if (distance < bestDistance) {
        best = node.id;
        bestDistance = distance;
      }
    }
    return best;
  }

  // Shortest road distance from one node to every node.
  distancesFrom(source) {
    const distances = new Float64Array(this.nodes.length).fill(Infinity);
    distances[source] = 0;
    const heap = new MinHeap();
    heap.push(source, 0);
    while (heap.size) {
      const [distance, id] = heap.pop();
      if (distance > distances[id]) continue;
      const node = this.nodes[id];
      for (const nextId of Object.values(node.neighbors)) {
        const next = this.nodes[nextId];
        const total = distance + Math.abs(next.x - node.x) + Math.abs(next.z - node.z);
        if (total < distances[nextId]) {
          distances[nextId] = total;
          heap.push(nextId, total);
        }
      }
    }
    return distances;
  }

  // Road distance from a position to the source of a distance field.
  pathDistance(distances, position) {
    const id = this.nearestNode(position);
    const node = this.nodes[id];
    return distances[id] + Math.hypot(node.x - position.x, node.z - position.z);
  }
}
