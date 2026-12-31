/**
 * Development-mode render source mapping registry (C01).
 *
 * Maps rendered Three.js InstancedMesh instances and batched station-complex triangle
 * ranges back to their originating planning objects, tracks filtered/skipped reasons
 * before dropping objects, and separates unloaded chunks from filtered objects.
 *
 * When `enabled === false`, all per-object recording is a zero-cost no-op and disabling
 * clears existing maps so production memory footprint stays untouched.
 */

function fmtNum(v, digits = 3) {
  return Number.isFinite(v) ? Number(v).toFixed(digits) : 'NaN';
}

export function buildRenderSourceKey({ source = 'unknown', chunkKey = null, stationId = null, kind = 'building', shape = null, partId = null, x, z, w, d, angle = 0 }) {
  if (partId) return partId;
  const scope = chunkKey || (stationId ? `station:${stationId}` : 'world');
  const proto = shape || kind || 'unknown';
  return `${source}|${scope}|${proto}|x:${fmtNum(x, 3)},z:${fmtNum(z, 3)}|w:${fmtNum(w, 3)},d:${fmtNum(d, 3)},a:${fmtNum(angle, 4)}`;
}

export class SceneSourceMapRegistry {
  constructor({ enabled = false } = {}) {
    this.enabled = Boolean(enabled);
    this.worldVersion = 0;
    this._meshInstances = new Map();
    this._meshTriRanges = new Map();
    this._byKey = new Map();
    this._skipped = [];
    this._skippedByReason = Object.create(null);
    this._unloadedChunks = new Map();
    this._loadedChunks = new Set();
  }

  setEnabled(enabled) {
    const next = Boolean(enabled);
    this.enabled = next;
    if (!next) {
      this._clearObjectMaps();
    }
  }

  _clearObjectMaps() {
    this._meshInstances.clear();
    this._meshTriRanges.clear();
    this._byKey.clear();
    this._skipped.length = 0;
  }

  reset() {
    this.worldVersion++;
    this._clearObjectMaps();
    this._skippedByReason = Object.create(null);
    this._unloadedChunks.clear();
    this._loadedChunks.clear();
  }

  recordUnloadedChunk(chunkKey, estimatedCount = 0) {
    if (this._loadedChunks.has(chunkKey)) return;
    this._unloadedChunks.set(chunkKey, { chunkKey, estimatedCount });
  }

  markChunkLoaded(chunkKey) {
    this._unloadedChunks.delete(chunkKey);
    this._loadedChunks.add(chunkKey);
  }

  recordSkipped(record) {
    const reason = record?.reason || 'unknown';
    this._skippedByReason[reason] = (this._skippedByReason[reason] || 0) + 1;
    if (!this.enabled) return;
    const key = record.key || buildRenderSourceKey(record);
    this._skipped.push({ ...record, key, reason });
  }

  recordInstanceBatch(mesh, entries, batchMeta = {}) {
    if (!this.enabled || !mesh || !Array.isArray(entries) || entries.length === 0) return;
    const normalized = new Array(entries.length);
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i] || {};
      const key = e.key || buildRenderSourceKey(e);
      const rec = {
        key,
        instanceId: i,
        mesh,
        source: e.source || batchMeta.source || 'unknown',
        kind: e.kind || batchMeta.kind || 'building',
        lod: e.lod ?? batchMeta.lod ?? 'lod0',
        chunkKey: e.chunkKey ?? batchMeta.chunkKey ?? null,
        stationId: e.stationId ?? null,
        shape: e.shape ?? null,
        x: e.x ?? null,
        z: e.z ?? null,
        w: e.w ?? null,
        d: e.d ?? null,
        h: e.h ?? null,
        angle: e.angle ?? 0,
        sourceIndex: e.sourceIndex ?? null
      };
      normalized[i] = rec;
      let list = this._byKey.get(key);
      if (!list) {
        list = [];
        this._byKey.set(key, list);
      }
      list.push({ type: 'instance', mesh, instanceId: i, record: rec });
    }
    this._meshInstances.set(mesh, normalized);
  }

  recordTriangleRanges(mesh, ranges) {
    if (!this.enabled || !mesh || !Array.isArray(ranges) || ranges.length === 0) return;
    const sorted = [...ranges].sort((a, b) => a.startTri - b.startTri);
    this._meshTriRanges.set(mesh, sorted);
    for (let i = 0; i < sorted.length; i++) {
      const r = sorted[i];
      const key = r.key || r.partId;
      if (!key) continue;
      let list = this._byKey.get(key);
      if (!list) {
        list = [];
        this._byKey.set(key, list);
      }
      list.push({ type: 'triangle_range', mesh, range: r });
    }
  }

  lookupInstance(mesh, instanceId) {
    if (!this.enabled || !mesh) return null;
    const arr = this._meshInstances.get(mesh);
    if (!arr || instanceId < 0 || instanceId >= arr.length) return null;
    return arr[instanceId];
  }

  lookupTriangle(mesh, triIndex) {
    if (!this.enabled || !mesh || !Number.isInteger(triIndex) || triIndex < 0) return null;
    const ranges = this._meshTriRanges.get(mesh);
    if (!ranges || ranges.length === 0) return null;
    let lo = 0;
    let hi = ranges.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const r = ranges[mid];
      if (triIndex < r.startTri) {
        hi = mid - 1;
      } else if (triIndex >= r.endTri) {
        lo = mid + 1;
      } else {
        return r;
      }
    }
    return null;
  }

  lookupByKey(key) {
    if (!this.enabled) return [];
    return this._byKey.get(key) || [];
  }

  getAllKeys() {
    if (!this.enabled) return [];
    return [...this._byKey.keys()];
  }

  getSkippedRecords(reason = null) {
    if (!this.enabled) return [];
    if (!reason) return [...this._skipped];
    return this._skipped.filter(r => r.reason === reason);
  }

  getSummary() {
    let renderedInstances = 0;
    for (const arr of this._meshInstances.values()) renderedInstances += arr.length;
    let trianglePartRanges = 0;
    for (const arr of this._meshTriRanges.values()) trianglePartRanges += arr.length;
    let skippedTotal = 0;
    for (const k of Object.keys(this._skippedByReason)) skippedTotal += this._skippedByReason[k];

    return {
      enabled: this.enabled,
      worldVersion: this.worldVersion,
      renderedInstances,
      mappedMeshCount: this._meshInstances.size + this._meshTriRanges.size,
      uniqueObjectKeys: this._byKey.size,
      trianglePartRanges,
      skippedTotal,
      skippedByReason: { ...this._skippedByReason },
      unloadedChunkCount: this._unloadedChunks.size,
      loadedChunkCount: this._loadedChunks.size
    };
  }
}
