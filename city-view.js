import * as THREE from './vendor/three.module.js';

const DOOR_WIDTH = 4.6;
const DOOR_HEIGHT = 2.5;
const PICKUP_LIGHT_INTENSITY = 12;

// Owns the parts of the city that change from one run to the next. The road
// grid, player, monsters, and shared violet material belong to the main scene.
export class CityView {
  constructor(scene, material) {
    this.scene = scene;
    this.material = material;
    this.group = new THREE.Group();
    this.group.name = 'city-layout';
    this.doorViews = new Map();
    this.pickupViews = new Map();
    this.beaconLight = null;
    this._geometries = new Set();
    this._materials = new Set();
    scene.add(this.group);
  }

  _geometry(geometry) {
    this._geometries.add(geometry);
    return geometry;
  }

  _emissiveMaterial(intensity) {
    const material = this.material.clone();
    // The luminous cores are nearly white, with just a trace of violet.
    material.color.set('#eee8fa');
    material.emissive.set('#fbf8ff');
    material.emissiveIntensity = intensity;
    this._materials.add(material);
    return material;
  }

  _box(width, height, depth, x, y, z, parent = this.group) {
    const mesh = new THREE.Mesh(this._boxGeometry, this.material);
    mesh.scale.set(width, height, depth);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  }

  setLayout(layout) {
    this._clearLayout();
    this.layout = layout;
    this.group.userData.layoutId = layout.id;
    if (this.group.parent !== this.scene) this.scene.add(this.group);
    this._boxGeometry = this._geometry(new THREE.BoxGeometry(1, 1, 1));

    for (const [index, building] of layout.buildings.entries()) {
      const { x, z, size, height } = building;
      const { width = size, depth = size, baseHeight = height } = building;
      const group = new THREE.Group();
      group.name = `building-${index}`;
      this.group.add(group);
      this._box(size, baseHeight - DOOR_HEIGHT, size, x, DOOR_HEIGHT + (baseHeight - DOOR_HEIGHT) / 2, z, group).name = 'solid-base';
      if (height > baseHeight) {
        this._box(width, height - baseHeight, depth, x, (height + baseHeight) / 2, z, group).name = 'upper-building';
      }
      this._box(width, 0.18, depth, x, height + 0.09, z, group);

      const half = size / 2;
      // Each curb has a gap aligned with its wide ground-level door.
      for (const side of [-1, 1]) for (const segment of [-1, 1]) {
        const length = (size - DOOR_WIDTH) / 2;
        const offset = segment * (DOOR_WIDTH / 2 + length / 2);
        this._box(length, 0.14, 0.22, x + offset, 0.04, z + side * (half + 0.1), group);
        this._box(0.22, 0.14, length, x + side * (half + 0.1), 0.04, z + offset, group);
      }
    }

    for (const door of layout.doors) {
      const group = new THREE.Group();
      group.name = `door-${door.id}`;
      group.position.set(door.x, 0, door.z);
      group.rotation.y = Math.atan2(door.nx, door.nz);
      this.group.add(group);
      const size = layout.buildings[door.buildingIndex].size;
      const sideWidth = (size - DOOR_WIDTH) / 2;
      const sideCenter = DOOR_WIDTH / 2 + sideWidth / 2;
      for (const side of [-1, 1]) {
        this._box(sideWidth, DOOR_HEIGHT, 0.65, side * sideCenter, DOOR_HEIGHT / 2, -0.32, group);
        this._box(0.13, DOOR_HEIGHT, 0.2, side * (DOOR_WIDTH / 2 + 0.07), DOOR_HEIGHT / 2, 0.08, group);
      }
      this._box(DOOR_WIDTH + 0.28, 0.18, 0.23, 0, DOOR_HEIGHT + 0.01, 0.1, group);
      // The main block starts above these panels, leaving a real open doorway.
      const left = this._box(DOOR_WIDTH / 2 - 0.035, DOOR_HEIGHT - 0.08, 0.17, -DOOR_WIDTH / 4, DOOR_HEIGHT / 2, 0.02, group);
      const right = this._box(DOOR_WIDTH / 2 - 0.035, DOOR_HEIGHT - 0.08, 0.17, DOOR_WIDTH / 4, DOOR_HEIGHT / 2, 0.02, group);
      this.doorViews.set(door.id, { group, left, right });
    }

    const beacon = new THREE.Mesh(
      this._geometry(new THREE.CylinderGeometry(1.35, 1.35, 9, 24)),
      this._emissiveMaterial(6),
    );
    beacon.name = 'beacon';
    beacon.position.set(layout.beacon.x, 4.5, layout.beacon.z);
    this.group.add(beacon);
    const base = new THREE.Mesh(this._geometry(new THREE.CylinderGeometry(1.95, 2.2, 0.3, 24)), this.material);
    base.position.set(layout.beacon.x, 0.15, layout.beacon.z);
    base.receiveShadow = true;
    this.group.add(base);
    const beaconLight = new THREE.PointLight(0xffffff, 530, 48, 1.55);
    beaconLight.position.set(layout.beacon.x, 5.2, layout.beacon.z);
    beaconLight.castShadow = true;
    beaconLight.shadow.mapSize.set(512, 512);
    beaconLight.shadow.camera.far = 50;
    beaconLight.shadow.bias = -0.001;
    beaconLight.shadow.normalBias = 0.04;
    this.beaconLight = beaconLight;
    this.group.add(beaconLight);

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
      const base = new THREE.Mesh(pickupBaseGeometry, this.material);
      base.position.y = 0.06;
      base.receiveShadow = true;
      group.add(base);
      this.group.add(group);

      const light = new THREE.PointLight(0xffffff, PICKUP_LIGHT_INTENSITY, 4, 1.5);
      light.position.set(pickup.x, 0.85, pickup.z);
      // These small local lights do not need shadow maps. Keep zero-intensity
      // collected lights in the scene to avoid shader recompilation on pickup.
      this.group.add(light);
      this.pickupViews.set(pickup.id, { group, cylinder, base, light });
    }
  }

  update(game) {
    for (const door of game.doors) {
      const view = this.doorViews.get(door.id);
      if (!view) continue;
      const openness = THREE.MathUtils.clamp(door.openness, 0, 1);
      view.left.position.x = -DOOR_WIDTH / 4 - openness * (DOOR_WIDTH / 2 + 0.1);
      view.right.position.x = DOOR_WIDTH / 4 + openness * (DOOR_WIDTH / 2 + 0.1);
    }
    for (const pickup of game.pickups) {
      const view = this.pickupViews.get(pickup.id);
      if (!view) continue;
      view.group.visible = !pickup.collected;
      view.light.intensity = pickup.collected ? 0 : PICKUP_LIGHT_INTENSITY;
    }
  }

  _clearLayout() {
    this.group.traverse((object) => {
      if (object.isLight && typeof object.dispose === 'function') object.dispose();
    });
    for (const geometry of this._geometries) geometry.dispose();
    for (const material of this._materials) material.dispose();
    this._geometries.clear();
    this._materials.clear();
    this.group.clear();
    this.doorViews.clear();
    this.pickupViews.clear();
    this.beaconLight = null;
  }

  dispose() {
    this._clearLayout();
    this.group.removeFromParent();
  }
}
