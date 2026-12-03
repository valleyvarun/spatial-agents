// Chase camera that follows behind the player and avoids clipping into buildings.
import * as THREE from '../vendor/three.module.js';

// Camera distance, height, look-ahead and collision margin.
export const CHASE_CAMERA = Object.freeze({
  distance: 4.2,
  height: 2.2,
  lookAhead: 8,
  lookHeight: 1,
  cursorHeight: 0.4,
  clearance: 0.25,
  edgeMargin: 0.7,
});

// Third-person camera rig; facing is clockwise from north, like the simulation.
export class ChaseCamera {
  constructor(masses = [], cityBounds = { minX: -53, maxX: 53, minZ: -53, maxZ: 53 }) {
    // Padded boxes for every building mass low enough to block the camera boom.
    const pad = CHASE_CAMERA.clearance;
    this.bounds = masses.filter((mass) => mass.bottom <= CHASE_CAMERA.height + pad).map((mass) => new THREE.Box3(
      new THREE.Vector3(mass.x - mass.width / 2 - pad, mass.bottom, mass.z - mass.depth / 2 - pad),
      new THREE.Vector3(mass.x + mass.width / 2 + pad, mass.top + pad, mass.z + mass.depth / 2 + pad),
    ));
    // The camera may not pass the low wall just outside the outermost roads.
    this.limits = {
      x: [cityBounds.minX - CHASE_CAMERA.edgeMargin, cityBounds.maxX + CHASE_CAMERA.edgeMargin],
      z: [cityBounds.minZ - CHASE_CAMERA.edgeMargin, cityBounds.maxZ + CHASE_CAMERA.edgeMargin],
    };
    // Reusable vectors so nothing is allocated per frame.
    this.forward = new THREE.Vector3();
    this.behind = new THREE.Vector3();
    this.origin = new THREE.Vector3();
    this.hit = new THREE.Vector3();
    this.target = new THREE.Vector3();
    this.ray = new THREE.Ray();
  }

  // Place the camera behind the player each frame, shortening the boom on collisions.
  update(camera, player, facingHeading = player.heading) {
    this.forward.set(Math.sin(facingHeading), 0, -Math.cos(facingHeading));
    this.behind.copy(this.forward).negate();
    this.origin.set(player.x, CHASE_CAMERA.height, player.z);
    this.ray.set(this.origin, this.behind);
    let distance = CHASE_CAMERA.distance;

    // Shorten the boom at the city edge instead of sliding the camera sideways.
    for (const axis of ['x', 'z']) {
      const component = this.behind[axis];
      if (Math.abs(component) < 1e-8) continue;
      const boundary = component > 0 ? this.limits[axis][1] : this.limits[axis][0];
      distance = Math.min(distance, Math.max(0, (boundary - this.origin[axis]) / component));
    }
    // Shorten the boom if a building is between the player and the camera.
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
    // Aim ahead of the player at a low height.
    this.target.set(
      player.x + this.forward.x * CHASE_CAMERA.lookAhead,
      Math.min(CHASE_CAMERA.lookHeight, camera.position.y - 0.2),
      player.z + this.forward.z * CHASE_CAMERA.lookAhead,
    );
    camera.lookAt(this.target);
  }
}
