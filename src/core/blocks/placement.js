/**
 * Unified building placement & registration engine (D02 + D03).
 * Zero Three.js / scene dependencies; pure metric geometry.
 *
 * Key guarantees:
 * - Explicitly parameterizes macro vs chunk rule differences (`PLACEMENT_RULE_PROFILES`).
 * - Strictly separates pure `checkPlacement(candidate)` (zero side effects on rejection)
 *   from `registerBuilding(candidate)` (mutates spatial index and output list).
 * - Supports:
 *     - `mode: 'legacy'`: exact 0.85 bounding-circle check for D02 equivalence tests
 *     - `mode: 'exact'` (default, D03): conservative broadphase circle + exact B04
 *       `checkPartPairClearance` (`obbSatDepthM` + `obbToObbMinDistM`), eliminating
 *       0.85-circle false negatives while allowing narrow parallel buildings when
 *       edge-to-edge gap >= `padGapM`.
 * - Deterministic conflict resolution (`resolveCandidatePlacement`): keep / shift / downgrade / reject
 *   with explicit reason and zero hidden side effects.
 */

import {
  SpatialGridIndex,
  createBuildingFootprint,
  buildingLocalAxes
} from '../spatial/index.js';
import {
  DEFAULT_TOLERANCE_M,
  checkPartPairClearance
} from '../clearance/index.js';

export const DEFAULT_BLDG_CELL_M = 45;

/**
 * Explicit rule-difference matrix between macro and chunk building placement sources
 * (matches `canPlaceMacroBuilding` vs `canPlaceChunkBuilding` in urban.js).
 */
export const PLACEMENT_RULE_PROFILES = Object.freeze({
  macro: Object.freeze({
    source: 'macro',
    plazaSetbackM: 6.0,
    railPadM: 3.5,
    stationBoxPadM: 2.0,
    highwayPadM: null,
    enforceBounds: false,
    defaultPadGapM: 2.0
  }),
  chunk: Object.freeze({
    source: 'chunk',
    plazaSetbackM: 5.8,
    railPadM: 3.5,
    stationBoxPadM: 2.0,
    highwayPadM: 11.5,
    enforceBounds: true,
    defaultPadGapM: 2.0
  })
});

export function normalizeBuildingHeight(b) {
  if (!b || b.category === 'pier') return b;
  const minSide = Math.max(4.5, Math.min(b.w, b.d));
  const maxRatio = b.isLandmarkPeak ? 3.10 : 2.50;
  if (b.h > minSide * maxRatio) {
    b.h = +(minSide * maxRatio).toFixed(2);
  }
  b.isHighRise = b.h >= 26;
  return b;
}

function buildFootprintForBuilding(b) {
  return createBuildingFootprint({
    x: b.x,
    z: b.z,
    w: b.w,
    d: b.d,
    angle: b.angle || 0
  });
}

function toClearancePart(b, fp) {
  return {
    id: b.id ?? b.plotId ?? null,
    partId: b.partId ?? b.plotId ?? null,
    ownerId: b.stationId ?? null,
    kind: 'building',
    footprint: fp,
    vertical: b.vertical ?? null,
    connections: b.connections ?? null
  };
}

/**
 * Deterministic candidate conflict resolver (pure; does not mutate spatial index).
 * Order:
 *   1. Check original candidate -> `action: 'keep'` if valid
 *   2. Optional deterministic lateral shifts along width axis (`shiftStepsM` or `allowShift`) -> `action: 'shift'`
 *   3. Optional deterministic footprint downgrades (`downgradeScales` or `allowDowngrade`) -> `action: 'downgrade'`
 *   4. Otherwise -> `action: 'reject'` with explicit initial reason & conflict details
 */
export function resolveCandidatePlacement(engine, candidate, options = {}) {
  if (!engine || typeof engine.checkPlacement !== 'function') {
    throw new TypeError('engine must provide checkPlacement(candidate)');
  }
  if (!candidate || !Number.isFinite(candidate.x) || !Number.isFinite(candidate.z)) {
    throw new TypeError('candidate must provide finite x and z');
  }

  const {
    allowShift = false,
    shiftStepsM = allowShift ? [1.5, -1.5, 3.0, -3.0] : [],
    allowDowngrade = false,
    downgradeScales = allowDowngrade ? [0.85, 0.78] : [],
    preserveHeight = false,
    anchor = null,
    validateTerrain = null,
    log = null
  } = options;

  const attempts = [];
  const checkWithTerrain = (cand, kind, detail = null) => {
    if (typeof validateTerrain === 'function') {
      const terrainOk = validateTerrain(cand);
      if (!terrainOk) {
        const res = {
          ok: false,
          reason: 'terrain_invalid',
          source: engine.getConfig().source,
          mode: engine.getConfig().mode,
          conflict: null
        };
        attempts.push({ kind, detail, ok: false, reason: res.reason });
        return res;
      }
    }
    const res = engine.checkPlacement(cand);
    attempts.push({ kind, detail, ok: res.ok, reason: res.reason });
    return res;
  };

  const initialCheck = checkWithTerrain(candidate, 'original', null);
  if (initialCheck.ok) {
    const out = {
      ok: true,
      action: 'keep',
      reason: 'ok',
      candidate,
      originalCandidate: candidate,
      check: initialCheck,
      initialConflict: null,
      attempts
    };
    if (Array.isArray(log)) log.push(out);
    return out;
  }

  const angle = candidate.angle || 0;
  const { widthAxis } = buildingLocalAxes(angle);

  // 2. Deterministic shifts along building width/street axis
  for (let i = 0; i < shiftStepsM.length; i++) {
    const stepM = shiftStepsM[i];
    if (!Number.isFinite(stepM) || stepM === 0) continue;
    const dx = widthAxis.x * stepM;
    const dz = widthAxis.z * stepM;
    const shifted = {
      ...candidate,
      x: candidate.x + dx,
      z: candidate.z + dz
    };
    const res = checkWithTerrain(shifted, 'shift', { stepM, dx, dz });
    if (res.ok) {
      const out = {
        ok: true,
        action: 'shift',
        reason: initialCheck.reason,
        candidate: shifted,
        originalCandidate: candidate,
        shift: { stepM, dx, dz },
        check: res,
        initialConflict: initialCheck.conflict,
        attempts
      };
      if (Array.isArray(log)) log.push(out);
      return out;
    }
  }

  // 3. Deterministic footprint scale downgrades
  for (let i = 0; i < downgradeScales.length; i++) {
    const scale = downgradeScales[i];
    if (!Number.isFinite(scale) || scale <= 0 || scale >= 1) continue;
    const tw = candidate.w * scale;
    const td = candidate.d * scale;
    let tx = candidate.x;
    let tz = candidate.z;
    if (anchor) {
      const off = (anchor.streetHalf || 0) + td * 0.5 + (anchor.setbackM ?? 2.2);
      tx = anchor.px + anchor.nx * (anchor.side ?? 1) * off;
      tz = anchor.pz + anchor.nz * (anchor.side ?? 1) * off;
    }
    const scaled = {
      ...candidate,
      x: tx,
      z: tz,
      w: tw,
      d: td,
      ...(Number.isFinite(candidate.h) && !preserveHeight ? { h: candidate.h * scale } : {})
    };
    const res = checkWithTerrain(scaled, 'downgrade', { scale });
    if (res.ok) {
      const out = {
        ok: true,
        action: 'downgrade',
        reason: initialCheck.reason,
        candidate: scaled,
        originalCandidate: candidate,
        scale,
        check: res,
        initialConflict: initialCheck.conflict,
        attempts
      };
      if (Array.isArray(log)) log.push(out);
      return out;
    }
  }

  // 4. Reject
  const out = {
    ok: false,
    action: 'reject',
    reason: initialCheck.reason,
    candidate: null,
    originalCandidate: candidate,
    check: initialCheck,
    initialConflict: initialCheck.conflict,
    attempts
  };
  if (Array.isArray(log)) log.push(out);
  return out;
}

/**
 * Creates a unified building placement engine supporting both legacy (D02) and exact (D03) modes.
 */
export function createBuildingPlacementEngine(deps = {}) {
  const source = deps.source ?? 'chunk';
  const profile = PLACEMENT_RULE_PROFILES[source];
  if (!profile) {
    throw new RangeError(`Unknown placement source "${source}". Expected "macro" or "chunk".`);
  }

  const mode = deps.mode ?? 'exact';
  if (mode !== 'exact' && mode !== 'legacy') {
    throw new RangeError(`Unknown placement mode "${mode}". Expected "exact" or "legacy".`);
  }

  const cellSizeM = deps.cellSizeM ?? DEFAULT_BLDG_CELL_M;
  const bounds = deps.bounds ?? null;
  const plazaSetbackM = deps.plazaSetbackM !== undefined ? deps.plazaSetbackM : profile.plazaSetbackM;
  const railPadM = deps.railPadM !== undefined ? deps.railPadM : profile.railPadM;
  const stationBoxPadM = deps.stationBoxPadM !== undefined ? deps.stationBoxPadM : profile.stationBoxPadM;
  const highwayPadM = deps.highwayPadM !== undefined ? deps.highwayPadM : profile.highwayPadM;
  const defaultPadGapM = deps.defaultPadGapM !== undefined ? deps.defaultPadGapM : profile.defaultPadGapM;
  const clearanceToleranceM = deps.clearanceToleranceM ?? DEFAULT_TOLERANCE_M;

  const isInsideAnyPlaza = deps.isInsideAnyPlaza ?? null;
  const isPointClearOfRails = deps.isPointClearOfRails ?? null;
  const isPointClearOfStationBoxes = deps.isPointClearOfStationBoxes ?? null;
  const isPointClearOfHighways = deps.isPointClearOfHighways ?? null;
  const isObbClearOfRoads = deps.isObbClearOfRoads ?? null;
  const outputList = Array.isArray(deps.outputList) ? deps.outputList : null;

  const grid = new SpatialGridIndex(cellSizeM);
  const registered = [];

  const insertIntoIndex = (entry) => {
    const footRad = Number.isFinite(entry._footRad)
      ? entry._footRad
      : Math.hypot(entry.w * 0.5, entry.d * 0.5);
    entry._footRad = footRad;
    if (!entry._footprint) {
      entry._footprint = buildFootprintForBuilding(entry);
    }
    grid.insert(entry, entry.x - footRad, entry.z - footRad, entry.x + footRad, entry.z + footRad);
    return entry;
  };

  /**
   * Seeds an already-placed building (e.g. nearby macro building when initializing a chunk)
   * into the spatial index without adding it to `outputList` or `registered`.
   */
  const seedBuilding = (b) => {
    if (!b || b.category === 'pier') return null;
    const copy = {
      ...b,
      _footRad: Math.hypot(b.w * 0.5, b.d * 0.5)
    };
    copy._footprint = buildFootprintForBuilding(copy);
    return insertIntoIndex(copy);
  };

  if (Array.isArray(deps.seedBuildings)) {
    for (let i = 0; i < deps.seedBuildings.length; i++) {
      seedBuilding(deps.seedBuildings[i]);
    }
  }

  /**
   * Pure placement check with ZERO side effects on acceptance or rejection.
   */
  const checkPlacement = (candidate) => {
    const bx = candidate.x;
    const bz = candidate.z;
    const w = candidate.w;
    const d = candidate.d;
    const angle = candidate.angle || 0;
    const padGapM = candidate.padGapM !== undefined ? candidate.padGapM : defaultPadGapM;

    if (bounds) {
      if (bx < bounds.minX || bx >= bounds.maxX || bz < bounds.minZ || bz >= bounds.maxZ) {
        return { ok: false, reason: 'out_of_bounds', source, mode, conflict: null };
      }
    }

    const footRad = Math.hypot(w * 0.5, d * 0.5);

    if (isInsideAnyPlaza && plazaSetbackM != null) {
      if (isInsideAnyPlaza(bx, bz, -(plazaSetbackM + footRad))) {
        return { ok: false, reason: 'plaza_setback', source, mode, conflict: null };
      }
    }
    if (isPointClearOfRails && railPadM != null) {
      if (!isPointClearOfRails(bx, bz, footRad + railPadM)) {
        return { ok: false, reason: 'rail_clearance', source, mode, conflict: null };
      }
    }
    if (isPointClearOfStationBoxes && stationBoxPadM != null) {
      if (!isPointClearOfStationBoxes(bx, bz, footRad + stationBoxPadM)) {
        return { ok: false, reason: 'station_box_clearance', source, mode, conflict: null };
      }
    }
    if (isPointClearOfHighways && highwayPadM != null) {
      if (!isPointClearOfHighways(bx, bz, highwayPadM + footRad)) {
        return { ok: false, reason: 'highway_clearance', source, mode, conflict: null };
      }
    }
    if (isObbClearOfRoads) {
      if (!isObbClearOfRoads(bx, bz, w, d, angle)) {
        return { ok: false, reason: 'road_clearance', source, mode, conflict: null };
      }
    }

    const checkR = footRad + padGapM + 0.5;
    const nearby = grid.queryBox(bx - checkR, bz - checkR, bx + checkR, bz + checkR);

    if (mode === 'legacy') {
      for (let i = 0; i < nearby.length; i++) {
        const o = nearby[i];
        const minSep = footRad * 0.85 + o._footRad * 0.85 + padGapM;
        const dx = bx - o.x;
        const dz = bz - o.z;
        const distSq = dx * dx + dz * dz;
        if (distSq < minSep * minSep) {
          const dist = Math.sqrt(distSq);
          return {
            ok: false,
            reason: 'building_overlap',
            source,
            mode,
            conflict: {
              withBuilding: o,
              conflictType: 'legacy_circle',
              actualGapM: dist - (footRad * 0.85 + o._footRad * 0.85),
              requiredGapM: padGapM,
              penetrationDepthM: minSep - dist,
              clearanceResult: null
            }
          };
        }
      }
      return { ok: true, reason: 'ok', source, mode, conflict: null };
    }

    // Exact mode (D03): conservative broadphase circle -> exact B04 OBB SAT + min-distance clearance
    const candFp = createBuildingFootprint({ x: bx, z: bz, w, d, angle });
    const candPart = toClearancePart(candidate, candFp);
    const pairRule = {
      ruleId: 'building:building',
      minHorizontalGapM: padGapM,
      minVerticalClearanceM: 0.0,
      allowTouch: padGapM <= 0,
      toleranceM: clearanceToleranceM
    };

    for (let i = 0; i < nearby.length; i++) {
      const o = nearby[i];
      const broadLim = footRad + o._footRad + padGapM + clearanceToleranceM;
      const dx = bx - o.x;
      const dz = bz - o.z;
      if (dx * dx + dz * dz > broadLim * broadLim) continue;

      const existingFp = o._footprint || buildFootprintForBuilding(o);
      const existingPart = toClearancePart(o, existingFp);
      const res = checkPartPairClearance(candPart, existingPart, { rule: pairRule });
      if (res.status !== 'allow') {
        return {
          ok: false,
          reason: res.conflictType === 'solid_overlap' ? 'building_overlap' : 'building_setback',
          source,
          mode,
          conflict: {
            withBuilding: o,
            conflictType: res.conflictType,
            actualGapM: res.actualGapM,
            requiredGapM: res.requiredGapM,
            penetrationDepthM: res.penetrationDepthM,
            clearanceResult: res
          }
        };
      }
    }

    return { ok: true, reason: 'ok', source, mode, conflict: null };
  };

  /**
   * 6-argument boolean adapter matching legacy `canPlaceMacroBuilding` / `canPlaceChunkBuilding`.
   * Strictly pure: zero side effects on acceptance or rejection.
   */
  const canPlaceBuilding = (bx, bz, w, d, padGapM = defaultPadGapM, angle = 0, meta = null) => {
    const res = checkPlacement({
      ...(meta || {}),
      x: bx,
      z: bz,
      w,
      d,
      padGapM,
      angle
    });
    return res.ok;
  };

  /**
   * Registers an accepted building: normalizes height, appends to output list,
   * and writes to the spatial index (skipping piers, matching urban.js).
   */
  const registerBuilding = (b) => {
    normalizeBuildingHeight(b);
    const footRad = Math.hypot(b.w * 0.5, b.d * 0.5);
    b._footRad = footRad;
    registered.push(b);
    if (outputList) {
      outputList.push(b);
    }
    if (b.category === 'pier') return b;
    insertIntoIndex(b);
    return b;
  };

  /**
   * Exact oriented-box point clearance query against indexed buildings
   * (matches urban.js `isClearOfChunkBldgs` used by urban tree placement).
   */
  const isPointClearOfBuildings = (px, pz, padM = 0.55) => {
    const checkR = padM + 0.5;
    const nearby = grid.queryBox(px - checkR, pz - checkR, px + checkR, pz + checkR);
    for (let i = 0; i < nearby.length; i++) {
      const o = nearby[i];
      const dx = px - o.x;
      const dz = pz - o.z;
      const sep = o._footRad + padM;
      if (dx * dx + dz * dz >= sep * sep) continue;
      const ca = Math.cos(o.angle || 0);
      const sa = Math.sin(o.angle || 0);
      const along = Math.abs(dx * sa + dz * ca);
      const across = Math.abs(-dx * ca + dz * sa);
      if (along < (o.w * 0.5 + padM) && across < (o.d * 0.5 + padM)) return false;
    }
    return true;
  };

  const getConfig = () => ({
    source,
    mode,
    cellSizeM,
    bounds,
    plazaSetbackM,
    railPadM,
    stationBoxPadM,
    highwayPadM,
    defaultPadGapM,
    clearanceToleranceM
  });

  const engine = {
    checkPlacement,
    canPlaceBuilding,
    registerBuilding,
    seedBuilding,
    isPointClearOfBuildings,
    resolveCandidatePlacement: (candidate, options) => resolveCandidatePlacement(engine, candidate, options),
    getIndexedBuildings: () => grid.items,
    getRegisteredBuildings: () => registered,
    getIndexedCount: () => grid.size,
    getConfig,
    clear: () => {
      grid.clear();
      registered.length = 0;
    }
  };

  return engine;
}
