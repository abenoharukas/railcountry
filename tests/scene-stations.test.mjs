import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { StationSceneIndexes } from '../src/scene/stations/indexes.js';
import { buildStationTerminalsMesh } from '../src/scene/stations/meshes.js';
import { SceneSourceMapRegistry } from '../src/scene/debug/sourceMap.js';
import { WORLD_SCALE } from '../src/scene/units.js';

test('E02: StationSceneIndexes tracks shed arms, terminals, and station zones accurately', () => {
  const idx = new StationSceneIndexes();
  const structs = [
    {
      kind: 'station_complex',
      stationId: 'st1',
      x: 1000,
      z: -500,
      arms: [{ angle: 0, lenM: 120, widthM: 28 }]
    },
    {
      kind: 'terminal',
      stationId: 'st1',
      x: 1050,
      z: -500,
      w: 34,
      d: 86,
      angle: 0
    }
  ];
  idx.indexStationSheds(structs);
  idx.buildStationZoneIndex({ stations: [], lines: [], urbanData: { stationStructures: structs } });

  assert.equal(idx.isInsideStationShed(1000, -450, 2), true);
  assert.equal(idx.isInsideStationShed(1050, -500, 2), true);
  assert.equal(idx.isInsideStationShed(1400, -500, 2), false);
  assert.equal(idx.isNearAnyStationZone(1000 * WORLD_SCALE, -450 * WORLD_SCALE, 2), true);
  assert.equal(idx.isNearAnyStationZone(1400 * WORLD_SCALE, -500 * WORLD_SCALE, 2), false);
});

test('E02: buildStationTerminalsMesh records skipped terminals and maps rendered terminals in sourceMap', () => {
  const sourceMap = new SceneSourceMapRegistry({ enabled: true });
  const res = buildStationTerminalsMesh({
    terminals: [
      { stationId: 'st_ok', x: 100, z: 100, w: 30, d: 70, h: 28, angle: 0 },
      { stationId: 'st_blocked', x: 500, z: 500, w: 30, d: 70, h: 28, angle: 0 }
    ],
    baseGeo: new THREE.BoxGeometry(1, 1, 1),
    material: new THREE.MeshBasicMaterial(),
    sampleTerrainY: () => 0.1,
    isFootprintClearOfSurfaceTracks: (ux) => ux < 3.0,
    debugSourceMap: sourceMap
  });

  assert.equal(res.renderedCount, 1);
  assert.equal(res.skippedCount, 1);
  assert.ok(res.mesh);
  assert.equal(sourceMap.lookupInstance(res.mesh, 0).stationId, 'st_ok');
  assert.equal(sourceMap.getSummary().skippedByReason.surface_tracks, 1);
  res.dispose();
});
