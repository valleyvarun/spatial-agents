// Builds and updates the per-city 3D meshes: ground, road markings, sidewalks, buildings, doors, beacon tower and recharge lights.
import * as THREE from '../vendor/three.module.js';

// Door size and recharge light brightness.
const DOOR_WIDTH = 4.6;
const DOOR_HEIGHT = 2.5;
const PICKUP_LIGHT_INTENSITY = 12;
// Glow around the beacon tower: [radius, opacity, color] of each see-through halo column, pale near the tower and violet further out.
const BEACON_HALOS = Object.freeze([[2.6, 0.3, '#e2d2ff'], [4.8, 0.18, '#a67cf0']]);

// Owns the meshes that change between cities; the player cursor and monsters live in script.js.
export class CityView {
  // Set up an empty group in the scene, the pitch-black doorway material and trackers for disposable resources.
  constructor(scene, material) {
    this.scene = scene;
    this.material = material;
    this.doorwayMaterial = new THREE.MeshBasicMaterial({ color: 0x000000 });
    this.group = new THREE.Group();
    this.group.name = 'city-layout';
    this.pickupViews = new Map();
    this.beaconLight = null;
    this._dummy = new THREE.Object3D();
    this._geometries = new Set();
    this._materials = new Set();
    scene.add(this.group);
  }

  // Track a geometry so it can be disposed later.
  _geometry(geometry) {
    this._geometries.add(geometry);
    return geometry;
  }

  // Clone the base material into a glowing near-white one.
  _emissiveMaterial(intensity) {
    const material = this.material.clone();
    material.color.set('#eee8fa');
    material.emissive.set('#fbf8ff');
    material.emissiveIntensity = intensity;
    this._materials.add(material);
    return material;
  }

  // One instanced mesh for a list of axis-aligned boxes given as [width, height, depth, x, y, z].
  _boxes(boxes, material, { cast = true, receive = true } = {}) {
    const mesh = new THREE.InstancedMesh(this._unitBox, material, Math.max(1, boxes.length));
    mesh.count = boxes.length;
    boxes.forEach((box, index) => this._setBox(mesh, index, box));
    mesh.castShadow = cast;
    mesh.receiveShadow = receive;
    mesh.frustumCulled = false;
    this.group.add(mesh);
    return mesh;
  }

  // Write one box's transform into an instanced mesh.
  _setBox(mesh, index, [width, height, depth, x, y, z]) {
    this._dummy.position.set(x, y, z);
    this._dummy.scale.set(width, height, depth);
    this._dummy.updateMatrix();
    mesh.setMatrixAt(index, this._dummy.matrix);
  }

  // A box placed in a door's own frame (lx along the facade, lz outward), converted to world axes.
  _doorBox(door, width, height, depth, lx, ly, lz) {
    const alongX = door.nz !== 0;
    return [
      alongX ? width : depth, height, alongX ? depth : width,
      door.x + (alongX ? lx : 0) + door.nx * lz, ly, door.z + (alongX ? 0 : lx) + door.nz * lz,
    ];
  }

  // The two sliding door panels at a given openness (0 closed, 1 fully open).
  _doorPanels(door, openness) {
    const slide = openness * (DOOR_WIDTH / 2 + 0.1);
    const panel = [DOOR_WIDTH / 2 - 0.035, DOOR_HEIGHT - 0.08, 0.12];
    return [
      this._doorBox(door, ...panel, -DOOR_WIDTH / 4 - slide, DOOR_HEIGHT / 2, 0.12),
      this._doorBox(door, ...panel, DOOR_WIDTH / 4 + slide, DOOR_HEIGHT / 2, 0.12),
    ];
  }

  // Rebuild every mesh for a new city.
  setLayout(layout) {
    this._clearLayout();
    this.layout = layout;
    this.group.userData.layoutId = layout.id;
    if (this.group.parent !== this.scene) this.scene.add(this.group);
    this._unitBox = this._geometry(new THREE.BoxGeometry(1, 1, 1));
    const { bounds, network, streets } = layout;
    const width = bounds.maxX - bounds.minX;
    const depth = bounds.maxZ - bounds.minZ;
    const cx = (bounds.minX + bounds.maxX) / 2;
    const cz = (bounds.minZ + bounds.maxZ) / 2;

    // Ground slab under the whole city.
    this._boxes([[width + 4, 0.22, depth + 4, cx, -0.15, cz]], this.material, { cast: false });

    // Lane divider dashes along every open road segment.
    const dashes = [];
    for (const segment of network.segments) {
      const center = streets[segment.axis === 'z' ? 'x' : 'z'][segment.street];
      for (let along = segment.from + 5.5; along <= segment.to - 5.5; along += 2) {
        for (const divider of [-2.5, 0, 2.5]) {
          dashes.push(segment.axis === 'z'
            ? [0.075, 0.07, 0.85, center + divider, 0.025, along]
            : [0.85, 0.07, 0.075, along, 0.025, center + divider]);
        }
      }
    }
    this._boxes(dashes, this.material, { cast: false });

    // Static solids: perimeter wall, sidewalk plinths, building masses with roof caps, and door frames.
    const solids = [
      [width + 2, 0.6, 0.6, cx, 0.2, bounds.minZ - 1], [width + 2, 0.6, 0.6, cx, 0.2, bounds.maxZ + 1],
      [0.6, 0.6, depth + 2, bounds.minX - 1, 0.2, cz], [0.6, 0.6, depth + 2, bounds.maxX + 1, 0.2, cz],
    ];
    for (const region of layout.regions) {
      solids.push([region.maxX - region.minX, 0.16, region.maxZ - region.minZ, (region.minX + region.maxX) / 2, 0.04, (region.minZ + region.maxZ) / 2]);
    }
    for (const mass of layout.masses) {
      solids.push([mass.width, mass.top - mass.bottom, mass.depth, mass.x, (mass.top + mass.bottom) / 2, mass.z]);
      if (mass.cap) solids.push([mass.width + 0.24, 0.18, mass.depth + 0.24, mass.x, mass.top + 0.09, mass.z]);
    }
    const doorways = [];
    for (const door of layout.doors) {
      for (const side of [-1, 1]) solids.push(this._doorBox(door, 0.14, DOOR_HEIGHT, 0.24, side * (DOOR_WIDTH / 2 + 0.07), DOOR_HEIGHT / 2, 0.12));
      solids.push(this._doorBox(door, DOOR_WIDTH + 0.28, 0.18, 0.24, 0, DOOR_HEIGHT + 0.09, 0.12));
      doorways.push(this._doorBox(door, DOOR_WIDTH, DOOR_HEIGHT, 0.06, 0, DOOR_HEIGHT / 2, 0.03));
    }
    this._boxes(solids, this.material);
    this._boxes(doorways, this.doorwayMaterial, { cast: false, receive: false });

    // Sliding door panels, moved every frame by update().
    this._panelMesh = this._boxes(layout.doors.flatMap((door) => this._doorPanels(door, 0)), this.material);
    this._doorOpenness = new Float32Array(layout.doors.length);

    // Beacon tower: a tall glowing cylinder that fog never dims, so it stays bright from any distance.
    const beaconMaterial = this._emissiveMaterial(10);
    beaconMaterial.fog = false;
    const beacon = new THREE.Mesh(this._geometry(new THREE.CylinderGeometry(1.35, 1.35, layout.beaconHeight, 24)), beaconMaterial);
    beacon.name = 'beacon';
    beacon.position.set(layout.beacon.x, layout.beaconHeight / 2, layout.beacon.z);
    this.group.add(beacon);
    // Halos: wider see-through columns around the tower that add their glow to whatever is behind them, also undimmed by fog.
    for (const [radius, opacity, color] of BEACON_HALOS) {
      const haloMaterial = new THREE.MeshBasicMaterial({
        color, transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, side: THREE.DoubleSide,
      });
      this._materials.add(haloMaterial);
      const halo = new THREE.Mesh(this._geometry(new THREE.CylinderGeometry(radius, radius, layout.beaconHeight, 24, 1, true)), haloMaterial);
      halo.position.copy(beacon.position);
      this.group.add(halo);
    }
    // Base plate, and the light the tower casts on the streets around it.
    const base = new THREE.Mesh(this._geometry(new THREE.CylinderGeometry(1.95, 2.2, 0.3, 24)), this.material);
    base.position.set(layout.beacon.x, 0.15, layout.beacon.z);
    base.receiveShadow = true;
    this.group.add(base);
    const beaconLight = new THREE.PointLight(0xffffff, 760, 64, 1.55);
    beaconLight.position.set(layout.beacon.x, 5.2, layout.beacon.z);
    beaconLight.castShadow = true;
    beaconLight.shadow.mapSize.set(512, 512);
    beaconLight.shadow.camera.far = 66;
    beaconLight.shadow.bias = -0.001;
    beaconLight.shadow.normalBias = 0.04;
    this.beaconLight = beaconLight;
    this.group.add(beaconLight);

    // Recharge lights: glowing cylinder, base and small point light each.
    const pickupGeometry = this._geometry(new THREE.CylinderGeometry(0.32, 0.32, 0.9, 16));
    const pickupBaseGeometry = this._geometry(new THREE.CylinderGeometry(0.45, 0.45, 0.12, 16));
    const pickupMaterial = this._emissiveMaterial(4.5);
    for (const pickup of layout.pickups) {
      const group = new THREE.Group();
      group.name = `charge-${pickup.id}`;
      group.position.set(pickup.x, 0, pickup.z);
      const cylinder = new THREE.Mesh(pickupGeometry, pickupMaterial);
      cylinder.position.y = 0.51;
      group.add(cylinder);
      const pickupBase = new THREE.Mesh(pickupBaseGeometry, this.material);
      pickupBase.position.y = 0.06;
      pickupBase.receiveShadow = true;
      group.add(pickupBase);
      this.group.add(group);
      const light = new THREE.PointLight(0xffffff, PICKUP_LIGHT_INTENSITY, 4, 1.5);
      light.position.set(pickup.x, 0.85, pickup.z);
      // No shadows for these lights; collected ones stay at zero intensity to avoid shader recompiles.
      this.group.add(light);
      this.pickupViews.set(pickup.id, { group, light });
    }
  }

  // Sync door panels and collected lights with the game state.
  update(game) {
    if (this._panelMesh) {
      let changed = false;
      game.doors.forEach((door, index) => {
        const openness = THREE.MathUtils.clamp(door.openness, 0, 1);
        if (openness === this._doorOpenness[index]) return;
        this._doorOpenness[index] = openness;
        this._doorPanels(this.layout.doors[index], openness).forEach((box, side) => this._setBox(this._panelMesh, index * 2 + side, box));
        changed = true;
      });
      if (changed) this._panelMesh.instanceMatrix.needsUpdate = true;
    }
    for (const pickup of game.pickups) {
      const view = this.pickupViews.get(pickup.id);
      if (!view) continue;
      view.group.visible = !pickup.collected;
      view.light.intensity = pickup.collected ? 0 : PICKUP_LIGHT_INTENSITY;
    }
  }

  // Dispose all layout meshes, geometries, materials and lights.
  _clearLayout() {
    this.group.traverse((object) => {
      if ((object.isLight || object.isInstancedMesh) && typeof object.dispose === 'function') object.dispose();
    });
    for (const geometry of this._geometries) geometry.dispose();
    for (const material of this._materials) material.dispose();
    this._geometries.clear();
    this._materials.clear();
    this.group.clear();
    this.pickupViews.clear();
    this._panelMesh = null;
    this.beaconLight = null;
  }

  // Remove the layout group from the scene entirely.
  dispose() {
    this._clearLayout();
    this.group.removeFromParent();
  }
}
