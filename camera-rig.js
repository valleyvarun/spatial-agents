import * as THREE from './vendor/three.module.js';

export const CHASE_CAMERA = Object.freeze({
  distance: 4.2,
  height: 2.2,
  lookAhead: 8,
  lookHeight: 1,
  cursorHeight: 0.4,
  clearance: 0.25,
  worldLimit: 53.7,
});

// Facing is clockwise from north, matching the game simulation. The renderer
// supplies its smoothed cursor heading so both cursor and camera turn together.
export class ChaseCamera {
  constructor(buildings = []) {
    this.bounds = buildings.flatMap(({ x, z, size, height, width = size, depth = size, baseHeight = height }) => {
      const bounds = (w, d, bottom, top) => new THREE.Box3(
        new THREE.Vector3(x - w / 2 - CHASE_CAMERA.clearance, bottom, z - d / 2 - CHASE_CAMERA.clearance),
        new THREE.Vector3(x + w / 2 + CHASE_CAMERA.clearance, top + CHASE_CAMERA.clearance, z + d / 2 + CHASE_CAMERA.clearance),
      );
      return [bounds(size, size, 0, baseHeight), ...(height > baseHeight ? [bounds(width, depth, baseHeight, height)] : [])];
    });
    this.forward = new THREE.Vector3();
    this.behind = new THREE.Vector3();
    this.origin = new THREE.Vector3();
    this.hit = new THREE.Vector3();
    this.target = new THREE.Vector3();
    this.ray = new THREE.Ray();
  }

  update(camera, player, facingHeading = player.heading) {
    this.forward.set(Math.sin(facingHeading), 0, -Math.cos(facingHeading));
    this.behind.copy(this.forward).negate();
    this.origin.set(player.x, CHASE_CAMERA.height, player.z);
    this.ray.set(this.origin, this.behind);
    let distance = CHASE_CAMERA.distance;

    // Shorten the boom at the city's outer edge rather than moving it sideways.
    // This preserves the cursor's facing direction in the view.
    for (const axis of ['x', 'z']) {
      const component = this.behind[axis];
      if (Math.abs(component) < 1e-8) continue;
      const boundary = Math.sign(component) * CHASE_CAMERA.worldLimit;
      distance = Math.min(distance, Math.max(0, (boundary - this.origin[axis]) / component));
    }
    for (const bounds of this.bounds) {
      if (bounds.containsPoint(this.origin)) {
        distance = 0;
      } else if (this.ray.intersectBox(bounds, this.hit)) {
        distance = Math.min(distance, Math.max(0, this.origin.distanceTo(this.hit) - 0.05));
      }
    }

    camera.position.copy(this.origin).addScaledVector(this.behind, distance);
    // A shortened boom also lowers the viewpoint to keep the cursor visible.
    camera.position.y = CHASE_CAMERA.cursorHeight
      + (CHASE_CAMERA.height - CHASE_CAMERA.cursorHeight) * distance / CHASE_CAMERA.distance;
    this.target.set(
      player.x + this.forward.x * CHASE_CAMERA.lookAhead,
      Math.min(CHASE_CAMERA.lookHeight, camera.position.y - 0.2),
      player.z + this.forward.z * CHASE_CAMERA.lookAhead,
    );
    camera.lookAt(this.target);
  }
}
