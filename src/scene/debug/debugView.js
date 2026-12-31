/**
 * Scene debug overlay controller for conflict visualization, object-key jump,
 * pair isolation, and deterministic GPU resource disposal (C02).
 */

import * as THREE from 'three';
import { WORLD_SCALE, BUILDING_HEIGHT_SCALE, sceneXZToMeters } from '../units.js';
import { CONFLICT_COLORS } from './meshAudit.js';

export const DEBUG_CONFLICT_COLORS = Object.freeze({
  SOLID_INTERPENETRATION: CONFLICT_COLORS.SOLID_INTERPENETRATION, // 0xe53935 (RED)
  CLEARANCE_VIOLATION: CONFLICT_COLORS.CLEARANCE_VIOLATION,       // 0xfb8c00 (ORANGE)
  MODEL_PLAN_MISMATCH: CONFLICT_COLORS.MODEL_PLAN_MISMATCH        // 0x8e24aa (PURPLE)
});

export function resolveConflictColorHex(conflictInfo = {}) {
  if (Number.isInteger(conflictInfo.colorHex)) {
    return conflictInfo.colorHex;
  }
  const rawType = String(conflictInfo.type || conflictInfo.status || conflictInfo.severity || '').toLowerCase();
  if (
    rawType.includes('plan') ||
    rawType.includes('mismatch') ||
    rawType.includes('overhang_plan') ||
    rawType === 'purple'
  ) {
    return DEBUG_CONFLICT_COLORS.MODEL_PLAN_MISMATCH;
  }
  if (
    rawType.includes('clearance') ||
    rawType.includes('setback') ||
    rawType === 'orange'
  ) {
    return DEBUG_CONFLICT_COLORS.CLEARANCE_VIOLATION;
  }
  return DEBUG_CONFLICT_COLORS.SOLID_INTERPENETRATION;
}

function box3FromAabb(aabb) {
  if (!aabb) return null;
  if (aabb.isBox3) return aabb.clone();
  return new THREE.Box3(
    new THREE.Vector3(aabb.minX, aabb.minY, aabb.minZ),
    new THREE.Vector3(aabb.maxX, aabb.maxY, aabb.maxZ)
  );
}

function computeEntryWorldBox3(entry) {
  if (!entry) return null;
  const box = new THREE.Box3();
  const v = new THREE.Vector3();

  if (entry.type === 'instance' && entry.mesh) {
    const mesh = entry.mesh;
    mesh.updateMatrixWorld?.(true);
    const geo = mesh.geometry;
    if (geo) {
      if (!geo.boundingBox) geo.computeBoundingBox();
      const lb = geo.boundingBox;
      const instMat = new THREE.Matrix4();
      mesh.getMatrixAt(entry.instanceId, instMat);
      const combined = new THREE.Matrix4().multiplyMatrices(mesh.matrixWorld, instMat);
      const xs = [lb.min.x, lb.max.x];
      const ys = [lb.min.y, lb.max.y];
      const zs = [lb.min.z, lb.max.z];
      for (let ix = 0; ix < 2; ix++) {
        for (let iy = 0; iy < 2; iy++) {
          for (let iz = 0; iz < 2; iz++) {
            v.set(xs[ix], ys[iy], zs[iz]).applyMatrix4(combined);
            box.expandByPoint(v);
          }
        }
      }
      if (!box.isEmpty()) return box;
    }

    const rec = entry.record;
    if (rec && Number.isFinite(rec.x) && Number.isFinite(rec.z)) {
      const cx = rec.x * WORLD_SCALE;
      const cz = rec.z * WORLD_SCALE;
      const hw = Math.max(0.02, ((rec.w || 10) * WORLD_SCALE) * 0.5);
      const hd = Math.max(0.02, ((rec.d || 10) * WORLD_SCALE) * 0.5);
      const h = Math.max(0.05, (rec.h || 10) * BUILDING_HEIGHT_SCALE);
      box.set(new THREE.Vector3(cx - hw, 0, cz - hd), new THREE.Vector3(cx + hw, h, cz + hd));
      return box;
    }
  }

  if (entry.type === 'triangle_range' && entry.mesh && entry.range) {
    const mesh = entry.mesh;
    mesh.updateMatrixWorld?.(true);
    const pos = mesh.geometry?.getAttribute?.('position');
    if (pos) {
      const idx = mesh.geometry.index;
      const startTri = Math.max(0, entry.range.startTri | 0);
      const endTri = Math.max(startTri, entry.range.endTri | 0);
      for (let t = startTri; t < endTri; t++) {
        for (let k = 0; k < 3; k++) {
          const vi = idx ? idx.getX(t * 3 + k) : t * 3 + k;
          if (vi >= pos.count) continue;
          v.set(pos.getX(vi), pos.getY(vi), pos.getZ(vi)).applyMatrix4(mesh.matrixWorld);
          box.expandByPoint(v);
        }
      }
      if (!box.isEmpty()) return box;
    }
  }

  return null;
}

export class SceneDebugOverlayController {
  constructor({ scene = null, sourceMap = null, focusPointFn = null } = {}) {
    this.scene = scene;
    this.sourceMap = sourceMap;
    this.focusPointFn = focusPointFn;
    this.overlayGroup = new THREE.Group();
    this.overlayGroup.name = 'SceneDebugOverlays';
    this.isolatedPair = null;
    this._lastFocusedKey = null;
    this._disposables = [];
    this._disposed = false;

    if (this.scene && typeof this.scene.add === 'function') {
      this.scene.add(this.overlayGroup);
    }
  }

  _trackDisposable(resource) {
    if (resource && typeof resource.dispose === 'function') {
      this._disposables.push(resource);
    }
    return resource;
  }

  _resolveWorldBounds(key, fallbackBounds = null) {
    if (key && this.sourceMap && typeof this.sourceMap.lookupByKey === 'function') {
      const entries = this.sourceMap.lookupByKey(key);
      if (entries && entries.length > 0) {
        const union = new THREE.Box3();
        for (const e of entries) {
          const b = computeEntryWorldBox3(e);
          if (b && !b.isEmpty()) union.union(b);
        }
        if (!union.isEmpty()) {
          const centerScene = union.getCenter(new THREE.Vector3());
          return {
            found: true,
            key,
            box: union,
            centerScene,
            centerMeters: {
              wx: sceneXZToMeters(centerScene.x),
              wz: sceneXZToMeters(centerScene.z)
            },
            entries
          };
        }
      }
    }

    const fb = box3FromAabb(fallbackBounds);
    if (fb && !fb.isEmpty()) {
      const centerScene = fb.getCenter(new THREE.Vector3());
      return {
        found: true,
        key,
        box: fb,
        centerScene,
        centerMeters: {
          wx: sceneXZToMeters(centerScene.x),
          wz: sceneXZToMeters(centerScene.z)
        },
        entries: []
      };
    }

    return { found: false, key, box: null, centerScene: null, centerMeters: null, entries: [] };
  }

  _addBoxOverlay(box, colorHex, { opacity = 0.24, wireframe = true, label = '' } = {}) {
    if (!box || box.isEmpty()) return null;
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const sx = Math.max(0.01, size.x);
    const sy = Math.max(0.01, size.y);
    const sz = Math.max(0.01, size.z);

    const group = new THREE.Group();
    group.name = label || 'DebugBoxOverlay';
    group.userData.colorHex = colorHex;

    const boxGeo = this._trackDisposable(new THREE.BoxGeometry(sx, sy, sz));
    const fillMat = this._trackDisposable(new THREE.MeshBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity,
      depthTest: false,
      side: THREE.DoubleSide
    }));
    const fillMesh = new THREE.Mesh(boxGeo, fillMat);
    fillMesh.position.copy(center);
    fillMesh.renderOrder = 998;
    group.add(fillMesh);

    if (wireframe) {
      const edgesGeo = this._trackDisposable(new THREE.EdgesGeometry(boxGeo));
      const lineMat = this._trackDisposable(new THREE.LineBasicMaterial({
        color: colorHex,
        depthTest: false
      }));
      const lines = new THREE.LineSegments(edgesGeo, lineMat);
      lines.position.copy(center);
      lines.renderOrder = 999;
      group.add(lines);
    }

    this.overlayGroup.add(group);
    return group;
  }

  /**
   * Looks up `key` in `sourceMap`, computes its world-space center (meters),
   * and invokes `focusPointFn(wx, wz, spanOrDist)`.
   */
  jumpToObjectKey(key, { spanOrDist = null } = {}) {
    const resolved = this._resolveWorldBounds(key);
    if (!resolved.found) {
      return { found: false, key };
    }
    const size = resolved.box.getSize(new THREE.Vector3());
    const spanU = Math.max(size.x, size.y, size.z);
    const span = spanOrDist ?? Math.max(8, Math.min(48, spanU * 18));
    this._lastFocusedKey = key;

    if (typeof this.focusPointFn === 'function') {
      this.focusPointFn(resolved.centerMeters.wx, resolved.centerMeters.wz, span);
    }

    return {
      found: true,
      key,
      wx: resolved.centerMeters.wx,
      wz: resolved.centerMeters.wz,
      centerScene: resolved.centerScene,
      box: resolved.box,
      spanOrDist: span
    };
  }

  /**
   * Isolates a conflicting pair `(keyA, keyB)` and builds color-coded 3D overlays:
   * - RED (`0xe53935`): solid interpenetration
   * - ORANGE (`0xfb8c00`): clearance / setback violation
   * - PURPLE (`0x8e24aa`): model-vs-plan deviation
   */
  isolatePair(keyA, keyB, conflictInfo = {}) {
    this.clearOverlays();

    const colorHex = resolveConflictColorHex(conflictInfo);
    const resA = this._resolveWorldBounds(keyA, conflictInfo.boundsA || null);
    const resB = this._resolveWorldBounds(keyB, conflictInfo.boundsB || null);

    let overlayCount = 0;
    if (resA.found) {
      this._addBoxOverlay(resA.box, colorHex, { opacity: 0.18, wireframe: true, label: `pairA:${keyA}` });
      overlayCount++;
    }
    if (resB.found) {
      this._addBoxOverlay(resB.box, colorHex, { opacity: 0.18, wireframe: true, label: `pairB:${keyB}` });
      overlayCount++;
    }

    // Highlight exact 3D intersection volume if provided (or Box3 intersection of A & B)
    let interBox = box3FromAabb(conflictInfo.intersectionBounds || null);
    if (!interBox && resA.found && resB.found) {
      const candidate = resA.box.clone().intersect(resB.box);
      if (!candidate.isEmpty()) interBox = candidate;
    }
    if (interBox && !interBox.isEmpty()) {
      this._addBoxOverlay(interBox, colorHex, { opacity: 0.45, wireframe: true, label: 'intersection_zone' });
      overlayCount++;
    }

    // Optional planned-footprint comparison bounds (purple outline)
    if (conflictInfo.plannedBoundsA) {
      const pbA = box3FromAabb(conflictInfo.plannedBoundsA);
      if (pbA && !pbA.isEmpty()) {
        this._addBoxOverlay(pbA, DEBUG_CONFLICT_COLORS.MODEL_PLAN_MISMATCH, {
          opacity: 0.10,
          wireframe: true,
          label: `plannedA:${keyA}`
        });
        overlayCount++;
      }
    }
    if (conflictInfo.plannedBoundsB) {
      const pbB = box3FromAabb(conflictInfo.plannedBoundsB);
      if (pbB && !pbB.isEmpty()) {
        this._addBoxOverlay(pbB, DEBUG_CONFLICT_COLORS.MODEL_PLAN_MISMATCH, {
          opacity: 0.10,
          wireframe: true,
          label: `plannedB:${keyB}`
        });
        overlayCount++;
      }
    }

    this.isolatedPair = {
      keyA,
      keyB,
      colorHex,
      conflictInfo: { ...conflictInfo },
      overlayCount,
      boundsA: resA.box,
      boundsB: resB.box,
      intersectionBounds: interBox
    };

    return this.isolatedPair;
  }

  clearOverlays() {
    for (let i = 0; i < this._disposables.length; i++) {
      this._disposables[i].dispose();
    }
    this._disposables.length = 0;
    while (this.overlayGroup.children.length > 0) {
      this.overlayGroup.remove(this.overlayGroup.children[this.overlayGroup.children.length - 1]);
    }
    this.isolatedPair = null;
  }

  dispose() {
    this.clearOverlays();
    if (this.overlayGroup.parent) {
      this.overlayGroup.parent.remove(this.overlayGroup);
    }
    this._disposed = true;
  }
}
