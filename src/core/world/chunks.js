/**
 * Versioned Road & Building Chunk Cache + Order-Independent Cross-Chunk Boundary Resolver (D04 + D05).
 * Pure core module (zero Three.js or scene dependencies).
 */

import { createBuildingFootprint, obbSatDepthM, obbToObbMinDistM } from '../spatial/index.js';

export function makeChunkCacheKey(worldVersion, chunkSizeM, cx, cz) {
  return `${worldVersion}|${chunkSizeM}|${cx},${cz}`;
}

export function isOwnedByChunk(x, z, cx, cz, chunkSizeM) {
  const minX = cx * chunkSizeM;
  const minZ = cz * chunkSizeM;
  return x >= minX && x < minX + chunkSizeM && z >= minZ && z < minZ + chunkSizeM;
}

export function isNearChunkBoundary(x, z, cx, cz, chunkSizeM, bandM) {
  const minX = cx * chunkSizeM;
  const maxX = minX + chunkSizeM;
  const minZ = cz * chunkSizeM;
  const maxZ = minZ + chunkSizeM;
  return (
    x - minX <= bandM ||
    maxX - x <= bandM ||
    z - minZ <= bandM ||
    maxZ - z <= bandM
  );
}

/**
 * Deterministic candidate key for order-independent cross-chunk arbitration.
 */
export function buildBoundaryCandidateKey(c) {
  if (c.stableKey) return c.stableKey;
  if (c.id) return String(c.id);
  const proto = c.shape || c.category || 'bldg';
  const x = Number.isFinite(c.x) ? c.x.toFixed(3) : '0';
  const z = Number.isFinite(c.z) ? c.z.toFixed(3) : '0';
  const w = Number.isFinite(c.w) ? c.w.toFixed(3) : '0';
  const d = Number.isFinite(c.d) ? c.d.toFixed(3) : '0';
  const a = Number.isFinite(c.angle) ? c.angle.toFixed(4) : '0';
  return `${proto}|x:${x},z:${z}|w:${w},d:${d},a:${a}`;
}

/**
 * Resolves cross-chunk boundary conflicts deterministically without recursive full-chunk generation.
 *
 * All candidates near chunk boundaries across the target chunk and its 8 neighbor boundary bands
 * are merged, deduplicated by stableKey, and accepted in canonical order:
 *   (priority DESC, stableKey ASC)
 * using exact OBB SAT + minimum edge-to-edge setback.
 * Only accepted candidates owned by `(cx, cz)` are returned for output.
 */
export function resolveBoundaryCandidatesForChunk({
  cx,
  cz,
  chunkSizeM = 5000,
  borderBandM = 90,
  defaultPadGapM = 2.0,
  getRawCandidatesForChunk
}) {
  const minX = cx * chunkSizeM;
  const maxX = minX + chunkSizeM;
  const minZ = cz * chunkSizeM;
  const maxZ = minZ + chunkSizeM;

  const ownRaw = getRawCandidatesForChunk(cx, cz, chunkSizeM) || [];
  const interior = [];
  const boundaryPool = [];

  for (let i = 0; i < ownRaw.length; i++) {
    const c = ownRaw[i];
    if (!c || !isOwnedByChunk(c.x, c.z, cx, cz, chunkSizeM)) continue;
    if (isNearChunkBoundary(c.x, c.z, cx, cz, chunkSizeM, borderBandM)) {
      boundaryPool.push(c);
    } else {
      interior.push(c);
    }
  }

  // Pull ONLY neighbor candidates within borderBandM of THIS chunk's edges/corners (no recursive full build)
  const neighborMinX = minX - borderBandM;
  const neighborMaxX = maxX + borderBandM;
  const neighborMinZ = minZ - borderBandM;
  const neighborMaxZ = maxZ + borderBandM;

  for (let dx = -1; dx <= 1; dx++) {
    for (let dz = -1; dz <= 1; dz++) {
      if (dx === 0 && dz === 0) continue;
      const ncx = cx + dx;
      const ncz = cz + dz;
      const nRaw = getRawCandidatesForChunk(ncx, ncz, chunkSizeM) || [];
      for (let i = 0; i < nRaw.length; i++) {
        const c = nRaw[i];
        if (!c || !isOwnedByChunk(c.x, c.z, ncx, ncz, chunkSizeM)) continue;
        if (c.x < neighborMinX || c.x > neighborMaxX || c.z < neighborMinZ || c.z > neighborMaxZ) continue;
        boundaryPool.push(c);
      }
    }
  }

  // Deduplicate by stableKey and sort in canonical, load-order-independent order
  const dedupMap = new Map();
  for (let i = 0; i < boundaryPool.length; i++) {
    const c = boundaryPool[i];
    const key = buildBoundaryCandidateKey(c);
    if (!dedupMap.has(key)) {
      dedupMap.set(key, {
        raw: c,
        key,
        priority: Number.isFinite(c.priority) ? c.priority : 0,
        padGapM: Number.isFinite(c.padGapM) ? c.padGapM : defaultPadGapM,
        fp: createBuildingFootprint({ x: c.x, z: c.z, w: c.w, d: c.d, angle: c.angle || 0 })
      });
    }
  }

  const sorted = [...dedupMap.values()].sort(
    (a, b) => (b.priority - a.priority) || a.key.localeCompare(b.key)
  );

  // Also check interior items close to borderBandM * 2 so border winners never clip interior buildings
  const interiorNearBorder = interior
    .filter(c => isNearChunkBoundary(c.x, c.z, cx, cz, chunkSizeM, borderBandM * 2))
    .map(c => ({
      raw: c,
      key: buildBoundaryCandidateKey(c),
      priority: Number.isFinite(c.priority) ? c.priority : 0,
      padGapM: Number.isFinite(c.padGapM) ? c.padGapM : defaultPadGapM,
      fp: createBuildingFootprint({ x: c.x, z: c.z, w: c.w, d: c.d, angle: c.angle || 0 })
    }));

  const acceptedBoundary = [];
  const arbitrations = [];

  for (let i = 0; i < sorted.length; i++) {
    const cand = sorted[i];
    let blocker = null;
    let blockReason = null;

    for (let j = 0; j < acceptedBoundary.length; j++) {
      const other = acceptedBoundary[j];
      const reqGap = Math.max(cand.padGapM, other.padGapM);
      const rSum = cand.fp.boundR + other.fp.boundR + reqGap;
      const ddx = cand.fp.x - other.fp.x;
      const ddz = cand.fp.z - other.fp.z;
      if (ddx * ddx + ddz * ddz > rSum * rSum) continue;

      const sat = obbSatDepthM(cand.fp, other.fp);
      if (sat > 1e-6) {
        blocker = other;
        blockReason = 'solid_overlap';
        break;
      }
      const dist = obbToObbMinDistM(cand.fp, other.fp);
      if (dist + 1e-6 < reqGap) {
        blocker = other;
        blockReason = 'setback_violation';
        break;
      }
    }

    if (!blocker && isOwnedByChunk(cand.raw.x, cand.raw.z, cx, cz, chunkSizeM)) {
      for (let j = 0; j < interiorNearBorder.length; j++) {
        const other = interiorNearBorder[j];
        const reqGap = Math.max(cand.padGapM, other.padGapM);
        const sat = obbSatDepthM(cand.fp, other.fp);
        if (sat > 1e-6 || obbToObbMinDistM(cand.fp, other.fp) + 1e-6 < reqGap) {
          blocker = other;
          blockReason = sat > 1e-6 ? 'interior_overlap' : 'interior_setback';
          break;
        }
      }
    }

    if (blocker) {
      arbitrations.push({
        winnerKey: blocker.key,
        winnerPriority: blocker.priority,
        loserKey: cand.key,
        loserPriority: cand.priority,
        samePriorityTieBreak: blocker.priority === cand.priority,
        reason: blockReason
      });
      continue;
    }

    acceptedBoundary.push(cand);
  }

  // Emit interior + ONLY accepted boundary candidates owned by (cx, cz)
  const ownAcceptedBoundary = acceptedBoundary
    .filter(item => isOwnedByChunk(item.raw.x, item.raw.z, cx, cz, chunkSizeM))
    .map(item => item.raw);

  return {
    buildings: [...interior, ...ownAcceptedBoundary],
    arbitrations,
    interiorCount: interior.length,
    boundaryAcceptedCount: ownAcceptedBoundary.length
  };
}

/**
 * Versioned chunk cache orchestrator separating road cache and building/tree cache (D04).
 */
export class ChunkWorldCache {
  constructor({
    worldVersion = 1,
    defaultChunkSizeM = 5000,
    generateRoads,
    generateBuildingsAndTrees
  }) {
    if (typeof generateRoads !== 'function') {
      throw new TypeError('ChunkWorldCache requires generateRoads(cx, cz, chunkSizeM)');
    }
    if (typeof generateBuildingsAndTrees !== 'function') {
      throw new TypeError('ChunkWorldCache requires generateBuildingsAndTrees(cx, cz, chunkSizeM, roadState)');
    }
    this.worldVersion = worldVersion;
    this.defaultChunkSizeM = defaultChunkSizeM;
    this._generateRoads = generateRoads;
    this._generateBuildingsAndTrees = generateBuildingsAndTrees;
    this._roadCache = new Map();
    this._bldgCache = new Map();
    this.loadedStats = {
      roadChunks: 0,
      bldgChunks: 0,
      localStreets: 0,
      buildings: 0,
      trees: 0
    };
  }

  setWorldVersion(nextVersion) {
    if (nextVersion === this.worldVersion) return;
    this.worldVersion = nextVersion;
    this.clear();
  }

  clear() {
    this._roadCache.clear();
    this._bldgCache.clear();
    this.loadedStats.roadChunks = 0;
    this.loadedStats.bldgChunks = 0;
    this.loadedStats.localStreets = 0;
    this.loadedStats.buildings = 0;
    this.loadedStats.trees = 0;
  }

  unloadChunk(cx, cz, chunkSizeM = this.defaultChunkSizeM) {
    const key = makeChunkCacheKey(this.worldVersion, chunkSizeM, cx, cz);
    const prevR = this._roadCache.get(key);
    if (prevR) {
      this._roadCache.delete(key);
      this.loadedStats.roadChunks = Math.max(0, this.loadedStats.roadChunks - 1);
      this.loadedStats.localStreets = Math.max(0, this.loadedStats.localStreets - (prevR.localStreets?.length || 0));
    }
    const prevB = this._bldgCache.get(key);
    if (prevB) {
      this._bldgCache.delete(key);
      this.loadedStats.bldgChunks = Math.max(0, this.loadedStats.bldgChunks - 1);
      this.loadedStats.buildings = Math.max(0, this.loadedStats.buildings - (prevB.buildings?.length || 0));
      this.loadedStats.trees = Math.max(0, this.loadedStats.trees - (prevB.trees?.length || 0));
    }
  }

  ensureChunkRoads(cx, cz, chunkSizeM = this.defaultChunkSizeM) {
    const key = makeChunkCacheKey(this.worldVersion, chunkSizeM, cx, cz);
    const cached = this._roadCache.get(key);
    if (cached) return cached;

    const roadState = this._generateRoads(cx, cz, chunkSizeM) || { localStreets: [], haloLocalStreets: [] };
    this._roadCache.set(key, roadState);
    this.loadedStats.roadChunks++;
    this.loadedStats.localStreets += roadState.localStreets?.length || 0;
    return roadState;
  }

  ensureChunkBuildingsAndTrees(cx, cz, chunkSizeM = this.defaultChunkSizeM) {
    const key = makeChunkCacheKey(this.worldVersion, chunkSizeM, cx, cz);
    const cached = this._bldgCache.get(key);
    if (cached) return cached;

    const roadState = this.ensureChunkRoads(cx, cz, chunkSizeM);
    const bldgState = this._generateBuildingsAndTrees(cx, cz, chunkSizeM, roadState) || { buildings: [], trees: [] };
    this._bldgCache.set(key, bldgState);
    this.loadedStats.bldgChunks++;
    this.loadedStats.buildings += bldgState.buildings?.length || 0;
    this.loadedStats.trees += bldgState.trees?.length || 0;
    return bldgState;
  }

  generateChunkDetail(cx, cz, chunkSizeM = this.defaultChunkSizeM) {
    const r = this.ensureChunkRoads(cx, cz, chunkSizeM);
    const b = this.ensureChunkBuildingsAndTrees(cx, cz, chunkSizeM);
    return {
      localStreets: r.localStreets || [],
      buildings: b.buildings || [],
      trees: b.trees || []
    };
  }
}
