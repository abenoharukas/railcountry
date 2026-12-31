import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  createBuildingFootprint,
  createStationFootprint,
  footprintLocalToWorld,
  worldToFootprintLocal
} from '../src/core/spatial/footprint.js';
import {
  HORIZONTAL_SCALE,
  WORLD_SCALE,
  TERRAIN_ELEV_SCALE,
  ELEV_SCALE,
  BUILDING_HEIGHT_SCALE,
  STATION_SHED_HEIGHT_SCALE,
  CHUNK_SIZE_M,
  metersToSceneXZ,
  sceneXZToMeters,
  terrainElevMetersToSceneY,
  sceneYToTerrainElevMeters,
  buildingHeightMetersToSceneY,
  stationShedHeightMetersToSceneY
} from '../src/scene/units.js';

/**
 * Compute expected XZ corners directly from Three.js Matrix4 (independent of footprint.js).
 * Mirrors RailwayScene.js:
 * - Normal building: rotation.y = angle + PI/2, scale = (w * WORLD_SCALE, h, d * WORLD_SCALE)
 * - Station terminal: rotation.y = angle + PI/2, scale = (d * WORLD_SCALE, h, w * WORLD_SCALE)
 */
function threeMatrixCornersMeters({ x, z, w, d, angle, swapForStation }) {
  const dummy = new THREE.Object3D();
  dummy.position.set(x * WORLD_SCALE, 0, z * WORLD_SCALE);
  dummy.rotation.set(0, angle + Math.PI * 0.5, 0);
  if (swapForStation) {
    dummy.scale.set(d * WORLD_SCALE, 1, w * WORLD_SCALE);
  } else {
    dummy.scale.set(w * WORLD_SCALE, 1, d * WORLD_SCALE);
  }
  dummy.updateMatrix();

  const unitCorners = [
    new THREE.Vector3(-0.5, 0, -0.5),
    new THREE.Vector3(0.5, 0, -0.5),
    new THREE.Vector3(0.5, 0, 0.5),
    new THREE.Vector3(-0.5, 0, 0.5)
  ];
  return unitCorners.map(v => {
    v.applyMatrix4(dummy.matrix);
    return [v.x / WORLD_SCALE, v.z / WORLD_SCALE];
  });
}

function sortCorners(corners) {
  return [...corners].sort((a, b) => (Math.abs(a[0] - b[0]) > 1e-6 ? a[0] - b[0] : a[1] - b[1]));
}

function assertCornerSetsMatch(actual, expected, label) {
  const sa = sortCorners(actual);
  const se = sortCorners(expected);
  assert.equal(sa.length, 4, label);
  for (let i = 0; i < 4; i++) {
    assert.ok(
      Math.abs(sa[i][0] - se[i][0]) < 1e-7 && Math.abs(sa[i][1] - se[i][1]) < 1e-7,
      `${label} corner[${i}] mismatch: actual=(${sa[i][0]}, ${sa[i][1]}) expected=(${se[i][0]}, ${se[i][1]})`
    );
  }
}

test('10x40m normal building corners match Three.js instance matrix at 0, 30, 90 degrees', () => {
  const anglesDeg = [0, 30, 90];
  for (const deg of anglesDeg) {
    const angle = (deg * Math.PI) / 180;
    const spec = { x: 1200, z: -850, w: 10, d: 40, angle };
    const fp = createBuildingFootprint(spec);
    const expected = threeMatrixCornersMeters({ ...spec, swapForStation: false });
    assertCornerSetsMatch(fp.corners, expected, `building@${deg}deg`);
  }
});

test('10x40m station terminal corners match Three.js sd/sw-swapped instance matrix at 0, 30, 90 degrees', () => {
  const anglesDeg = [0, 30, 90];
  for (const deg of anglesDeg) {
    const angle = (deg * Math.PI) / 180;
    const spec = { x: -450, z: 320, w: 10, d: 40, angle };
    const fp = createStationFootprint(spec);
    const expected = threeMatrixCornersMeters({ ...spec, swapForStation: true });
    assertCornerSetsMatch(fp.corners, expected, `station@${deg}deg`);
  }
});

test('building and station local axes differ by 90 degrees (width vs depth along (sin, cos))', () => {
  const b = createBuildingFootprint({ x: 0, z: 0, w: 10, d: 40, angle: 0 });
  const s = createStationFootprint({ x: 0, z: 0, w: 10, d: 40, angle: 0 });
  // At angle=0: (sin 0, cos 0) = (0, 1) -> +Z axis
  // Normal building has w=10 along Z (z in [-5, +5]) and d=40 along X (x in [-20, +20])
  assert.ok(Math.abs((b.maxZ - b.minZ) - 10) < 1e-9);
  assert.ok(Math.abs((b.maxX - b.minX) - 40) < 1e-9);
  // Station has d=40 along Z (z in [-20, +20]) and w=10 along X (x in [-5, +5])
  assert.ok(Math.abs((s.maxZ - s.minZ) - 40) < 1e-9);
  assert.ok(Math.abs((s.maxX - s.minX) - 10) < 1e-9);
});

test('localToWorld and worldToLocal are exact inverses', () => {
  const fp = createBuildingFootprint({ x: 312.5, z: -987.25, w: 18, d: 32, angle: 0.73 });
  const wPt = footprintLocalToWorld(fp, 4.2, -9.8);
  const back = worldToFootprintLocal(fp, wPt.x, wPt.z);
  assert.ok(Math.abs(back.localW - 4.2) < 1e-9);
  assert.ok(Math.abs(back.localD - (-9.8)) < 1e-9);
});

test('scene/units exports distinct named scales and round-trip conversions', () => {
  assert.equal(HORIZONTAL_SCALE, 0.01);
  assert.equal(WORLD_SCALE, HORIZONTAL_SCALE);
  assert.equal(TERRAIN_ELEV_SCALE, 0.0128);
  assert.equal(ELEV_SCALE, TERRAIN_ELEV_SCALE);
  assert.equal(BUILDING_HEIGHT_SCALE, 0.01);
  assert.equal(STATION_SHED_HEIGHT_SCALE, 0.0115);
  assert.equal(CHUNK_SIZE_M, 5000);

  assert.ok(Math.abs(sceneXZToMeters(metersToSceneXZ(14337.5)) - 14337.5) < 1e-9);
  assert.ok(Math.abs(sceneYToTerrainElevMeters(terrainElevMetersToSceneY(42.5)) - 42.5) < 1e-9);
  assert.ok(Math.abs(buildingHeightMetersToSceneY(25) - 0.25) < 1e-12);
  assert.ok(Math.abs(stationShedHeightMetersToSceneY(20) - 0.23) < 1e-12);
});
