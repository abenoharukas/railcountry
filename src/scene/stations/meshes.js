/**
 * Station complex & side terminal mesh builders (E02).
 * Keeps lazy ward-station loading intact and preserves C01 source mapping.
 */

import * as THREE from 'three';
import { buildMultiTrackStationComplexGeometry } from '../archGeometries.js';
import { WORLD_SCALE, ELEV_SCALE, BUILDING_HEIGHT_SCALE, STATION_SHED_HEIGHT_SCALE } from '../units.js';

export function buildStationComplexMeshes({
  complexes,
  sampleTerrainY,
  frameMaterial,
  glassMaterial,
  trackQuery,
  debugSourceMap = null,
  frustumCulled = true,
  worldScale = WORLD_SCALE,
  shedHScale = STATION_SHED_HEIGHT_SCALE,
  elevScale = ELEV_SCALE
}) {
  if (!Array.isArray(complexes) || complexes.length === 0) return null;
  const recordParts = Boolean(debugSourceMap?.enabled);
  const { frameGeo, glassGeo, partRanges } = buildMultiTrackStationComplexGeometry(
    complexes,
    sampleTerrainY,
    worldScale,
    shedHScale,
    elevScale,
    trackQuery,
    { recordParts }
  );

  const frameMesh = new THREE.Mesh(frameGeo, frameMaterial);
  frameMesh.frustumCulled = frustumCulled;
  frameMesh.userData.sharedMaterials = true;

  const glassMesh = new THREE.Mesh(glassGeo, glassMaterial);
  glassMesh.renderOrder = 25;
  glassMesh.frustumCulled = frustumCulled;
  glassMesh.userData.sharedMaterials = true;

  if (recordParts && partRanges) {
    debugSourceMap.recordTriangleRanges(frameMesh, partRanges.frame);
    debugSourceMap.recordTriangleRanges(glassMesh, partRanges.glass);
  }

  return {
    frameMesh,
    glassMesh,
    partRanges,
    dispose() {
      frameGeo.dispose();
      glassGeo.dispose();
    }
  };
}

export function buildStationTerminalsMesh({
  terminals,
  baseGeo,
  material,
  sampleTerrainY,
  isFootprintClearOfSurfaceTracks,
  debugSourceMap = null,
  worldScale = WORLD_SCALE,
  bldgHScale = BUILDING_HEIGHT_SCALE
}) {
  if (!Array.isArray(terminals) || terminals.length === 0) {
    return { mesh: null, renderedCount: 0, skippedCount: 0 };
  }

  const clearTerminals = [];
  let skippedCount = 0;

  for (let ti = 0; ti < terminals.length; ti++) {
    const t = terminals[ti];
    const ux = t.x * worldScale;
    const uz = t.z * worldScale;
    const sw = t.w * worldScale;
    const sd = t.d * worldScale;
    if (isFootprintClearOfSurfaceTracks && !isFootprintClearOfSurfaceTracks(ux, uz, Math.hypot(sw, sd) * 0.5 + 0.018)) {
      skippedCount++;
      debugSourceMap?.recordSkipped({
        source: 'station_structure',
        kind: 'terminal',
        stationId: t.stationId ?? null,
        reason: 'surface_tracks',
        x: t.x,
        z: t.z,
        w: t.w,
        d: t.d,
        angle: t.angle || 0,
        sourceIndex: ti
      });
      continue;
    }
    clearTerminals.push({ t, ti });
  }

  if (clearTerminals.length === 0) {
    return { mesh: null, renderedCount: 0, skippedCount };
  }

  const termGeo = baseGeo.clone();
  const termInst = new THREE.InstancedMesh(termGeo, material, clearTerminals.length);
  termInst.castShadow = true;
  termInst.receiveShadow = true;
  termInst.userData.sharedMaterials = true;
  const roofArr = new Float32Array(clearTerminals.length * 3);
  const col = new THREE.Color(0xf4efe4);
  const rCol = new THREE.Color(0x6d8760);
  const dummy = new THREE.Object3D();
  dummy.rotation.order = 'YXZ';
  const termEntries = debugSourceMap?.enabled ? [] : null;

  for (let i = 0; i < clearTerminals.length; i++) {
    const { t, ti } = clearTerminals[i];
    const ux = t.x * worldScale;
    const uz = t.z * worldScale;
    const baseY = Math.max(0.01, sampleTerrainY(ux, uz));
    const sw = t.w * worldScale;
    const sd = t.d * worldScale;
    const sh = Math.max(0.18, Math.min(Math.min(sw, sd) * 1.45, t.h * bldgHScale * 0.82));

    dummy.position.set(ux, baseY - 0.01, uz);
    dummy.rotation.set(0, t.angle + Math.PI * 0.5, 0);
    dummy.scale.set(sd, sh + 0.01, sw);
    dummy.updateMatrix();
    termInst.setMatrixAt(i, dummy.matrix);
    termInst.setColorAt(i, col);
    roofArr[i * 3] = rCol.r;
    roofArr[i * 3 + 1] = rCol.g;
    roofArr[i * 3 + 2] = rCol.b;

    if (termEntries) {
      termEntries.push({
        key: `station:${t.stationId ?? ti}:terminal:${ti}`,
        source: 'station_structure',
        kind: 'terminal',
        stationId: t.stationId ?? null,
        shape: 'euro_chateau',
        x: t.x,
        z: t.z,
        w: t.w,
        d: t.d,
        h: t.h,
        angle: t.angle || 0,
        sourceIndex: ti
      });
    }
  }

  termGeo.setAttribute('aRoofColor', new THREE.InstancedBufferAttribute(roofArr, 3));
  if (termInst.instanceColor) termInst.instanceColor.needsUpdate = true;
  termInst.computeBoundingSphere();

  if (termEntries) {
    debugSourceMap.recordInstanceBatch(termInst, termEntries, { source: 'station_structure', kind: 'terminal' });
  }

  return {
    mesh: termInst,
    renderedCount: clearTerminals.length,
    skippedCount,
    dispose() {
      termGeo.dispose();
    }
  };
}
