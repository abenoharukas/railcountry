import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { SceneSourceMapRegistry, buildRenderSourceKey } from '../src/scene/debug/sourceMap.js';
import { buildMultiTrackStationComplexGeometry } from '../src/scene/archGeometries.js';
import { createAuditWorld, generateAuditUrbanData, getAuditCaseBySeed } from '../scripts/audit/world.mjs';
import { WORLD_SCALE, ELEV_SCALE, STATION_SHED_HEIGHT_SCALE } from '../src/scene/units.js';

test('reverse-lookup works for global building, local building, terminal, and real station canopy post', () => {
  const reg = new SceneSourceMapRegistry({ enabled: true });

  const globalMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial(), 1);
  const localMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial(), 1);
  const termMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial(), 1);

  reg.recordInstanceBatch(globalMesh, [
    { source: 'global', kind: 'building', shape: 'jp_tower', x: 100, z: -200, w: 28, d: 24, angle: 0.2, sourceIndex: 4 }
  ]);
  reg.recordInstanceBatch(localMesh, [
    { source: 'chunk', chunkKey: '2,-2', kind: 'building', shape: 'jp_mansion', x: 14258.9, z: -8943.4, w: 18, d: 14, angle: 0.5, sourceIndex: 12 }
  ]);
  reg.recordInstanceBatch(termMesh, [
    { key: 'station:st_0:terminal:0', source: 'station_structure', kind: 'terminal', stationId: 'st_0', shape: 'euro_chateau', x: 14350, z: -9850, w: 34, d: 86, angle: 0 }
  ]);

  const gRec = reg.lookupInstance(globalMesh, 0);
  assert.equal(gRec.source, 'global');
  assert.equal(gRec.shape, 'jp_tower');

  const lRec = reg.lookupInstance(localMesh, 0);
  assert.equal(lRec.source, 'chunk');
  assert.equal(lRec.chunkKey, '2,-2');

  const tRec = reg.lookupInstance(termMesh, 0);
  assert.equal(tRec.kind, 'terminal');
  assert.equal(tRec.stationId, 'st_0');
  assert.equal(reg.lookupByKey('station:st_0:terminal:0').length, 1);

  const world = createAuditWorld(getAuditCaseBySeed(202618), { includeUrban: false });
  const urbanData = generateAuditUrbanData(world);
  const mainComplex = urbanData.stationStructures.find(s => s.kind === 'station_complex' && s.isMain);
  assert.ok(mainComplex, 'expected a main station_complex in seed 202618');

  const { frameGeo, glassGeo, partRanges } = buildMultiTrackStationComplexGeometry(
    [mainComplex],
    (ux, uz) => Math.max(0.003, world.terrain.sampleElevationWorld(ux / WORLD_SCALE, uz / WORLD_SCALE) * ELEV_SCALE),
    WORLD_SCALE,
    STATION_SHED_HEIGHT_SCALE,
    ELEV_SCALE,
    null,
    { recordParts: true }
  );
  assert.ok(partRanges && partRanges.frame.length > 0, 'expected frame partRanges');
  const postRange = partRanges.frame.find(r => r.partType === 'canopy_post');
  assert.ok(postRange, 'expected at least one canopy_post triangle range');

  const frameMesh = new THREE.Mesh(frameGeo, new THREE.MeshBasicMaterial());
  reg.recordTriangleRanges(frameMesh, partRanges.frame);

  const midTri = Math.floor((postRange.startTri + postRange.endTri) / 2);
  const lookedUpPost = reg.lookupTriangle(frameMesh, midTri);
  assert.ok(lookedUpPost, 'expected triangle lookup to return canopy_post record');
  assert.equal(lookedUpPost.partType, 'canopy_post');
  assert.equal(lookedUpPost.stationId, mainComplex.stationId);

  frameGeo.dispose();
  glassGeo.dispose();
});

test('separates unloaded chunks from filtered/skipped objects, clears on disable and on world switch', () => {
  const reg = new SceneSourceMapRegistry({ enabled: true });
  reg.recordUnloadedChunk('0,0', 100);
  reg.recordUnloadedChunk('1,0', 200);
  reg.markChunkLoaded('0,0');
  reg.recordSkipped({ source: 'chunk', chunkKey: '0,0', kind: 'building', reason: 'surface_tracks', x: 10, z: 20, w: 10, d: 10 });
  reg.recordSkipped({ source: 'global', kind: 'building', reason: 'terrain_cutout', x: 50, z: 60, w: 12, d: 12 });

  const s1 = reg.getSummary();
  assert.equal(s1.unloadedChunkCount, 1);
  assert.equal(s1.loadedChunkCount, 1);
  assert.equal(s1.skippedTotal, 2);
  assert.equal(s1.skippedByReason.surface_tracks, 1);
  assert.equal(s1.skippedByReason.terrain_cutout, 1);

  const dummyMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial(), 1);
  reg.recordInstanceBatch(dummyMesh, [{ source: 'global', kind: 'building', x: 1, z: 2, w: 5, d: 5 }]);
  assert.equal(reg.getAllKeys().length, 1);

  reg.setEnabled(false);
  assert.equal(reg.getAllKeys().length, 0);
  assert.equal(reg.lookupInstance(dummyMesh, 0), null);
  assert.equal(reg.getSkippedRecords().length, 0);

  reg.setEnabled(true);
  reg.recordInstanceBatch(dummyMesh, [{ source: 'global', kind: 'building', x: 1, z: 2, w: 5, d: 5 }]);
  const vBefore = reg.worldVersion;
  reg.reset();
  assert.equal(reg.worldVersion, vBefore + 1);
  assert.equal(reg.getSummary().renderedInstances, 0);
  assert.equal(reg.getSummary().skippedTotal, 0);
  assert.equal(reg.getSummary().unloadedChunkCount, 0);
});

test('buildMultiTrackStationComplexGeometry returns null partRanges when recordParts is omitted', () => {
  const { frameGeo, glassGeo, partRanges } = buildMultiTrackStationComplexGeometry(
    [],
    () => 0.1,
    WORLD_SCALE,
    STATION_SHED_HEIGHT_SCALE,
    ELEV_SCALE
  );
  assert.equal(partRanges, null);
  frameGeo.dispose();
  glassGeo.dispose();
});

test('buildRenderSourceKey produces stable deterministic keys', () => {
  const k1 = buildRenderSourceKey({ source: 'chunk', chunkKey: '2,-2', shape: 'jp_mansion', x: 10, z: -20, w: 15, d: 12, angle: 0.5 });
  const k2 = buildRenderSourceKey({ source: 'chunk', chunkKey: '2,-2', shape: 'jp_mansion', x: 10, z: -20, w: 15, d: 12, angle: 0.5 });
  assert.equal(k1, k2);
});
