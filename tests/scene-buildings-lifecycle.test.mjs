import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  buildInstancedBuildingsBatch,
  buildInstancedTreesBatch,
  BROAD_TREE_TINT_HEXES
} from '../src/scene/buildings/instancing.js';
import { WorldLifecycleGuard, clearObjectGroup } from '../src/scene/chunks/lifecycle.js';
import { SceneSourceMapRegistry } from '../src/scene/debug/sourceMap.js';

test('E03: buildInstancedBuildingsBatch preserves matrices, roof colors, shared material, and source mapping', () => {
  const baseGeo = new THREE.BoxGeometry(1, 1, 1);
  const sharedMat = new THREE.MeshBasicMaterial();
  const sourceMap = new SceneSourceMapRegistry({ enabled: true });

  const mesh = buildInstancedBuildingsBatch({
    items: [
      { ux: 1.5, uz: -2.0, baseY: 0.1, sw: 0.2, sd: 0.3, h: 0.4, rotY: Math.PI / 2, colorHex: 0xeeeedd, roofColorHex: 0xcc785c },
      { ux: 3.0, uz: -1.0, baseY: 0.2, sw: 0.15, sd: 0.15, h: 0.25, rotY: 0, colorHex: 0xdddddd, roofColorHex: 0x5f6670 }
    ],
    baseGeo,
    material: sharedMat,
    debugSourceMap: sourceMap,
    debugBatchMeta: { source: 'chunk', chunkKey: '0,-1' }
  });

  assert.equal(mesh.count, 2);
  assert.equal(mesh.material, sharedMat);
  assert.equal(mesh.userData.sharedMaterials, true);
  assert.ok(mesh.geometry.getAttribute('aRoofColor'));
  assert.equal(sourceMap.lookupInstance(mesh, 0).chunkKey, '0,-1');

  // Disposing group disposes cloned geometry but preserves sharedMat across 3 world switches
  let matDisposed = false;
  const origMatDispose = sharedMat.dispose.bind(sharedMat);
  sharedMat.dispose = () => { matDisposed = true; origMatDispose(); };

  const group = new THREE.Group();
  group.add(mesh);
  const stats = { instancedMeshesDisposed: 0, geometriesDisposed: 0, materialsDisposed: 0 };
  clearObjectGroup(group, stats);
  assert.equal(stats.instancedMeshesDisposed, 1);
  assert.equal(stats.geometriesDisposed, 1);
  assert.equal(stats.materialsDisposed, 0);
  assert.equal(matDisposed, false);
  baseGeo.dispose();
  origMatDispose();
});

test('E03/E04: tree batch preserves shared geometry & material across 3 world-switch cycles; WorldLifecycleGuard rejects stale tasks', () => {
  const sharedTreeGeo = new THREE.ConeGeometry(0.5, 1, 5);
  const sharedTreeMat = new THREE.MeshBasicMaterial();
  let geoDisposed = false;
  let matDisposed = false;
  const origGeoDisp = sharedTreeGeo.dispose.bind(sharedTreeGeo);
  const origMatDisp = sharedTreeMat.dispose.bind(sharedTreeMat);
  sharedTreeGeo.dispose = () => { geoDisposed = true; origGeoDisp(); };
  sharedTreeMat.dispose = () => { matDisposed = true; origMatDisp(); };

  const guard = new WorldLifecycleGuard();
  const tints = BROAD_TREE_TINT_HEXES.map(h => new THREE.Color(h));

  let prevToken = guard.captureToken();
  for (let round = 0; round < 3; round++) {
    const token = guard.advanceWorld();
    assert.equal(guard.isCurrent(prevToken), false, 'stale task from previous world must be rejected');
    assert.equal(guard.isCurrent(token), true);
    prevToken = token;

    const treeMesh = buildInstancedTreesBatch({
      list: [{ ux: 1, uy: 0, uz: 1, scale: 0.05, tone: 0.5 }],
      baseGeo: sharedTreeGeo,
      material: sharedTreeMat,
      tints,
      hJitter: 0.12
    });
    const g = new THREE.Group();
    g.add(treeMesh);
    clearObjectGroup(g);
  }

  assert.equal(geoDisposed, false, 'shared tree geometry must stay alive across world switches');
  assert.equal(matDisposed, false, 'shared tree material must stay alive across world switches');
  origGeoDisp();
  origMatDisp();
});
