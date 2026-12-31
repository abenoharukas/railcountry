/**
 * Chunk building & tree instanced mesh builders (E03).
 * Consolidates model scaling, roof color attributes, shared-material ownership,
 * and C01 debug source-map recording with zero RailwayScene coupling.
 */

import * as THREE from 'three';
import { WORLD_SCALE } from '../units.js';
import { buildRenderSourceKey } from '../debug/sourceMap.js';

export const BROAD_TREE_TINT_HEXES = Object.freeze([
  0x608049, 0x739454, 0x82a35c, 0x93b068, 0x7b9b59, 0xa2bc73, 0xebb7c2, 0xe29fae
]);

export const CONIF_TREE_TINT_HEXES = Object.freeze([
  0x4e6e46, 0x5c7d50, 0x43623e, 0x688959
]);

export function buildInstancedBuildingsBatch({
  items,
  baseGeo,
  material,
  dummy = null,
  debugSourceMap = null,
  debugBatchMeta = null,
  worldScale = WORLD_SCALE
}) {
  if (!items || items.length === 0) return null;
  const geo = baseGeo.clone();
  const roofArr = new Float32Array(items.length * 3);
  const inst = new THREE.InstancedMesh(geo, material, items.length);
  inst.userData.sharedMaterials = true;
  inst.userData.resourceOwner = 'chunk_building_batch';

  const helper = dummy || new THREE.Object3D();
  if (!dummy) helper.rotation.order = 'YXZ';
  const wallCol = new THREE.Color();
  const roofCol = new THREE.Color();
  const sourceEntries = debugSourceMap?.enabled ? new Array(items.length) : null;

  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    helper.position.set(it.ux, it.baseY - 0.012, it.uz);
    helper.rotation.set(0, it.rotY, 0);
    helper.scale.set(it.sw, it.h + 0.012, it.sd);
    helper.updateMatrix();
    inst.setMatrixAt(i, helper.matrix);

    wallCol.setHex(it.colorHex);
    inst.setColorAt(i, wallCol);

    roofCol.setHex(it.roofColorHex);
    roofArr[i * 3] = roofCol.r;
    roofArr[i * 3 + 1] = roofCol.g;
    roofArr[i * 3 + 2] = roofCol.b;

    if (sourceEntries) {
      const m = it._sourceMeta;
      sourceEntries[i] = m
        ? { ...m, key: buildRenderSourceKey(m) }
        : {
            source: debugBatchMeta?.source || 'unknown',
            kind: 'building',
            chunkKey: debugBatchMeta?.chunkKey ?? null,
            x: it.ux / worldScale,
            z: it.uz / worldScale,
            w: it.sw / worldScale,
            d: it.sd / worldScale,
            angle: it.rotY - Math.PI * 0.5
          };
    }
  }

  geo.setAttribute('aRoofColor', new THREE.InstancedBufferAttribute(roofArr, 3));
  if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
  inst.computeBoundingSphere();

  if (sourceEntries) {
    debugSourceMap.recordInstanceBatch(inst, sourceEntries, debugBatchMeta || {});
  }

  return inst;
}

export function buildInstancedTreesBatch({
  list,
  baseGeo,
  material,
  tints,
  hJitter,
  dummy = null
}) {
  if (!list || list.length === 0) return null;
  const inst = new THREE.InstancedMesh(baseGeo, material, list.length);
  inst.castShadow = true;
  inst.receiveShadow = false;
  inst.userData.sharedResources = true;
  inst.userData.resourceOwner = 'shared_tree_assets';
  inst.userData.fullCount = list.length;
  inst.userData.midCount = Math.max(1, Math.ceil(list.length * 0.42));

  const helper = dummy || new THREE.Object3D();
  if (!dummy) helper.rotation.order = 'YXZ';
  const treeCol = new THREE.Color();

  for (let i = 0; i < list.length; i++) {
    const t = list[i];
    const s = t.scale;
    const tone = t.tone;
    helper.position.set(t.ux, t.uy, t.uz);
    helper.rotation.set(0, tone * Math.PI * 2, 0);
    helper.scale.set(s, s * (1 - hJitter + tone * hJitter * 2), s);
    helper.updateMatrix();
    inst.setMatrixAt(i, helper.matrix);

    const clampedTone = Math.max(0, Math.min(0.9999, tone));
    const scaledT = clampedTone * (tints.length - 1);
    const k = Math.floor(scaledT);
    const kNext = Math.min(tints.length - 1, k + 1);
    treeCol.copy(tints[k]).lerp(tints[kNext], scaledT - k);
    inst.setColorAt(i, treeCol);
  }
  if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
  inst.computeBoundingSphere();
  return inst;
}
