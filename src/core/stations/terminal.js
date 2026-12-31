// Pure side-terminal placement planner with exact full-OBB clearance checks (zero scene dependencies).
// Fixes legacy `isPointClearOfStationBoxes(hx, hz, termW * 0.52)` center-circle bug by validating
// the complete rotated terminal footprint against station canopies/boxes, rail segments, and terrain.

import {
  createStationFootprint,
  obbSatDepthM,
  obbToObbMinDistM,
  obbToSegDist,
  packGridKey
} from '../spatial/index.js';
import {
  DEFAULT_CLEARANCE_RULES,
  DEFAULT_TOLERANCE_M,
  checkPartPairClearance
} from '../clearance/index.js';

export const TERMINAL_CLEARANCE_RULES = Object.freeze({
  ...DEFAULT_CLEARANCE_RULES,
  'terminal:terminal': Object.freeze({
    ruleId: 'terminal:terminal',
    minHorizontalGapM: 3.5,
    minVerticalClearanceM: 0.0,
    allowTouch: false,
    toleranceM: DEFAULT_TOLERANCE_M
  })
});

export const DEFAULT_TERMINAL_SEARCH_OPTIONS = Object.freeze({
  sides: Object.freeze([1, -1]),
  alongShiftsM: Object.freeze([12, -12, 24, -24]),
  compactScale: 0.75,
  setbackFromPlatformM: 12,
  minElevationM: 1.4,
  maxRiverValue: 0.25,
  railMarginM: 1.5,
  terminalBoxPadM: 3.5,
  degradedAccessWidthM: 8,
  degradedAccessDepthM: 18
});

/**
 * Convert any registered station box shape (B02 footprint, StationBoxGridIndex box, or raw {x,z,w,d,angle,padM})
 * into an exact B02 station footprint.
 */
export function stationBoxToFootprint(box) {
  if (!box) throw new TypeError('Station box must be an object');
  if (box.corners && box.widthAxis && box.depthAxis && Number.isFinite(box.halfW) && Number.isFinite(box.halfD)) {
    return box;
  }
  if (Number.isFinite(box.ux) && Number.isFinite(box.uz) && Number.isFinite(box.halfW) && Number.isFinite(box.halfD)) {
    const angle = Math.atan2(box.ux, box.uz);
    return createStationFootprint({
      x: box.x,
      z: box.z,
      w: box.halfW * 2,
      d: box.halfD * 2,
      angle,
      padM: 0
    });
  }
  return createStationFootprint({
    x: box.x,
    z: box.z,
    w: box.w,
    d: box.d,
    angle: box.angle || 0,
    padM: box.padM || 0
  });
}

/**
 * Exact 2D Euclidean distance from a station footprint (depthAxis=(sin a, cos a), widthAxis=(cos a, -sin a))
 * to line segment (x0, z0) -> (x1, z1).
 * Note: `obbToSegDist` maps its first half-extent along (sa, ca), which for station footprints is `halfD`.
 */
export function stationFootprintToSegDist(fp, x0, z0, x1, z1) {
  return obbToSegDist(fp.x, fp.z, fp.halfD, fp.halfW, fp.depthAxis.x, fp.depthAxis.z, x0, z0, x1, z1);
}

function queryCandidateStationBoxes(termFp, { stationBoxIndex, stationBoxes, searchMarginM = 4.0 }) {
  const minX = termFp.minX - searchMarginM;
  const maxX = termFp.maxX + searchMarginM;
  const minZ = termFp.minZ - searchMarginM;
  const maxZ = termFp.maxZ + searchMarginM;

  if (stationBoxIndex && stationBoxIndex.grid && typeof stationBoxIndex.grid.queryBox === 'function') {
    return stationBoxIndex.grid.queryBox(minX, minZ, maxX, maxZ);
  }
  if (Array.isArray(stationBoxes)) {
    const out = [];
    for (let i = 0; i < stationBoxes.length; i++) {
      const b = stationBoxes[i];
      if (!b) continue;
      const r = Number.isFinite(b.boundR)
        ? b.boundR
        : Math.hypot((b.halfW ?? (b.w || 0) * 0.5 + (b.padM || 0)), (b.halfD ?? (b.d || 0) * 0.5 + (b.padM || 0)));
      if (b.x + r < minX || b.x - r > maxX || b.z + r < minZ || b.z - r > maxZ) continue;
      out.push(b);
    }
    return out;
  }
  return [];
}

function queryCandidateRailSegs(termFp, { queryRailSegs, railSegs, railSegHash, railHashCellM = 140, railMarginM = 1.5 }) {
  const pad = railMarginM + 24;
  const minX = termFp.minX - pad;
  const maxX = termFp.maxX + pad;
  const minZ = termFp.minZ - pad;
  const maxZ = termFp.maxZ + pad;

  if (typeof queryRailSegs === 'function') {
    return queryRailSegs(minX, minZ, maxX, maxZ) || [];
  }

  if (railSegHash && Array.isArray(railSegs)) {
    const c0 = Math.floor(minX / railHashCellM);
    const c1 = Math.floor(maxX / railHashCellM);
    const r0 = Math.floor(minZ / railHashCellM);
    const r1 = Math.floor(maxZ / railHashCellM);
    const seen = new Set();
    const out = [];
    for (let cx = c0; cx <= c1; cx++) {
      for (let cz = r0; cz <= r1; cz++) {
        const bkt = railSegHash.get(packGridKey(cx, cz));
        if (!bkt) continue;
        for (let i = 0; i < bkt.length; i++) {
          const idx = bkt[i];
          if (seen.has(idx)) continue;
          seen.add(idx);
          const rs = railSegs[idx];
          if (rs) out.push(rs);
        }
      }
    }
    return out;
  }

  if (Array.isArray(railSegs)) {
    return railSegs;
  }

  return null;
}

/**
 * Sample points covering the full terminal rectangle (center, 4 corners, edge midpoints, and
 * dense long-edge samples) used only as a fallback when no raw rail segments are provided.
 */
function sampleFootprintFallbackPoints(fp) {
  const pts = [[fp.x, fp.z]];
  const c = fp.corners;
  for (let i = 0; i < 4; i++) {
    const a = c[i];
    const b = c[(i + 1) % 4];
    pts.push(a);
    const edgeLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const segs = Math.max(2, Math.ceil(edgeLen / 10));
    for (let s = 1; s < segs; s++) {
      const t = s / segs;
      pts.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  return pts;
}

/**
 * Evaluate a single side-terminal candidate footprint against terrain, river, station boxes, and rails.
 * Returns `{ accepted, centerElev, footprint, rejectionReasons }`.
 */
export function evaluateTerminalCandidate(
  candidate,
  {
    stationId = null,
    sampleElevation,
    sampleRiver,
    stationBoxIndex = null,
    stationBoxes = null,
    queryRailSegs = null,
    railSegs = null,
    railSegHash = null,
    railHashCellM = 140,
    isPointClearOfRails = null,
    clearanceRules = TERMINAL_CLEARANCE_RULES,
    minElevationM = DEFAULT_TERMINAL_SEARCH_OPTIONS.minElevationM,
    maxRiverValue = DEFAULT_TERMINAL_SEARCH_OPTIONS.maxRiverValue,
    railMarginM = DEFAULT_TERMINAL_SEARCH_OPTIONS.railMarginM
  }
) {
  const termFp = createStationFootprint({
    x: candidate.x,
    z: candidate.z,
    w: candidate.w,
    d: candidate.d,
    angle: candidate.angle,
    padM: 0
  });

  const rejectionReasons = [];

  // 1. Terrain elevation (> 1.4m) & river (< 0.25) across center + all 4 OBB corners
  const terrainSamples = [
    { label: 'center', x: termFp.x, z: termFp.z },
    { label: 'corner_0', x: termFp.corners[0][0], z: termFp.corners[0][1] },
    { label: 'corner_1', x: termFp.corners[1][0], z: termFp.corners[1][1] },
    { label: 'corner_2', x: termFp.corners[2][0], z: termFp.corners[2][1] },
    { label: 'corner_3', x: termFp.corners[3][0], z: termFp.corners[3][1] }
  ];

  let centerElev = 0;
  let worstElev = Infinity;
  let worstElevLabel = null;
  let worstRiver = -Infinity;
  let worstRiverLabel = null;

  for (let i = 0; i < terrainSamples.length; i++) {
    const pt = terrainSamples[i];
    const elev = typeof sampleElevation === 'function' ? sampleElevation(pt.x, pt.z) : 5.0;
    if (i === 0) centerElev = elev;
    if (!Number.isFinite(elev) || elev <= minElevationM) {
      if (elev < worstElev || worstElevLabel === null) {
        worstElev = elev;
        worstElevLabel = pt.label;
      }
    }
    const river = typeof sampleRiver === 'function' ? sampleRiver(pt.x, pt.z) : 0.0;
    if (!Number.isFinite(river) || river >= maxRiverValue) {
      if (river > worstRiver || worstRiverLabel === null) {
        worstRiver = river;
        worstRiverLabel = pt.label;
      }
    }
  }

  if (worstElevLabel !== null) {
    rejectionReasons.push({
      code: 'terrain_elevation',
      sample: worstElevLabel,
      actualM: worstElev,
      requiredMinM: minElevationM,
      message: `Terrain elevation ${worstElev}m <= ${minElevationM}m at ${worstElevLabel}`
    });
  }
  if (worstRiverLabel !== null) {
    rejectionReasons.push({
      code: 'river_encroachment',
      sample: worstRiverLabel,
      actual: worstRiver,
      maxAllowed: maxRiverValue,
      message: `River value ${worstRiver} >= ${maxRiverValue} at ${worstRiverLabel}`
    });
  }

  // 2. Exact full-OBB check against all registered station boxes (canopies/arms/other terminals)
  const termPart = {
    id: `${stationId || 'station'}:terminal_candidate`,
    partId: `${stationId || 'station'}:terminal_candidate`,
    ownerId: stationId,
    kind: 'terminal',
    footprint: termFp
  };
  const canopyRuleGap = clearanceRules['canopy:terminal']?.minHorizontalGapM ?? 1.5;
  const termRuleGap = clearanceRules['terminal:terminal']?.minHorizontalGapM ?? 3.5;
  const searchMarginM = Math.max(canopyRuleGap, termRuleGap, 4.0);

  const nearbyBoxes = queryCandidateStationBoxes(termFp, { stationBoxIndex, stationBoxes, searchMarginM });
  let worstStationConflict = null;
  for (let i = 0; i < nearbyBoxes.length; i++) {
    const box = nearbyBoxes[i];
    const boxFp = stationBoxToFootprint(box);
    const satDepthM = obbSatDepthM(termFp, boxFp);
    const minDistM = satDepthM >= 0 ? 0 : obbToObbMinDistM(termFp, boxFp);
    const boxKind = box.kind === 'terminal' || box.partRole === 'terminal' ? 'terminal' : 'canopy';
    const boxPart = {
      id: box.id ?? `station_box:${box.stationId ?? 'unknown'}:${i}`,
      partId: box.partId ?? `station_box:${box.stationId ?? 'unknown'}:${i}`,
      ownerId: box.stationId ?? null,
      kind: boxKind,
      footprint: boxFp
    };
    const check = checkPartPairClearance(termPart, boxPart, { rules: clearanceRules });
    if (check.status !== 'allow') {
      const signedGap = satDepthM > 0 ? -satDepthM : minDistM;
      if (!worstStationConflict || signedGap < worstStationConflict.actualGapM) {
        worstStationConflict = {
          code: 'station_box_conflict',
          conflictType: check.conflictType,
          ruleId: check.ruleId,
          boxStationId: box.stationId ?? null,
          actualGapM: signedGap,
          requiredGapM: check.requiredGapM,
          penetrationDepthM: check.penetrationDepthM,
          message: check.reason
        };
      }
    }
  }
  if (worstStationConflict) {
    rejectionReasons.push(worstStationConflict);
  }

  // 3. Exact full-OBB check against rail corridors (all corners/edges/interior vs rail segments)
  const candRailSegs = queryCandidateRailSegs(termFp, {
    queryRailSegs,
    railSegs,
    railSegHash,
    railHashCellM,
    railMarginM
  });

  if (candRailSegs !== null) {
    let worstRailConflict = null;
    for (let i = 0; i < candRailSegs.length; i++) {
      const rs = candRailSegs[i];
      if (!rs) continue;
      const halfW = Number.isFinite(rs.halfW) ? rs.halfW : 10.0;
      const requiredM = halfW + railMarginM;
      const segMinX = Number.isFinite(rs.minX) ? rs.minX : Math.min(rs.x0, rs.x1);
      const segMaxX = Number.isFinite(rs.maxX) ? rs.maxX : Math.max(rs.x0, rs.x1);
      const segMinZ = Number.isFinite(rs.minZ) ? rs.minZ : Math.min(rs.z0, rs.z1);
      const segMaxZ = Number.isFinite(rs.maxZ) ? rs.maxZ : Math.max(rs.z0, rs.z1);
      if (
        termFp.maxX < segMinX - requiredM ||
        termFp.minX > segMaxX + requiredM ||
        termFp.maxZ < segMinZ - requiredM ||
        termFp.minZ > segMaxZ + requiredM
      ) {
        continue;
      }
      const distM = stationFootprintToSegDist(termFp, rs.x0, rs.z0, rs.x1, rs.z1);
      if (distM < requiredM) {
        const deficit = distM - requiredM;
        if (!worstRailConflict || deficit < worstRailConflict.actualGapM - worstRailConflict.requiredGapM) {
          worstRailConflict = {
            code: 'rail_corridor_conflict',
            lineId: rs.lineId ?? null,
            actualGapM: distM,
            requiredGapM: requiredM,
            message: `Terminal OBB distance ${distM.toFixed(2)}m < required rail corridor ${requiredM.toFixed(2)}m (${rs.lineId ?? 'rail'})`
          };
        }
      }
    }
    if (worstRailConflict) {
      rejectionReasons.push(worstRailConflict);
    }
  } else if (typeof isPointClearOfRails === 'function') {
    // Fallback when caller provides only point-based rail query: check full rectangle perimeter + center
    const pts = sampleFootprintFallbackPoints(termFp);
    for (let i = 0; i < pts.length; i++) {
      if (!isPointClearOfRails(pts[i][0], pts[i][1], railMarginM)) {
        rejectionReasons.push({
          code: 'rail_corridor_conflict',
          lineId: null,
          actualGapM: 0,
          requiredGapM: railMarginM,
          message: `Terminal OBB sample point #${i} violates rail clearance (${railMarginM}m)`
        });
        break;
      }
    }
  }

  return {
    accepted: rejectionReasons.length === 0,
    centerElev,
    footprint: termFp,
    rejectionReasons
  };
}

/**
 * Compute degraded basic boarding access when all full & compact side-terminal candidates fail.
 * Chooses the side with better terrain/fewer severe conflicts so passengers always have explicit access,
 * without registering any orphan terminal boxes or global segments.
 */
function buildDegradedBoardingAccess({
  stationId,
  x,
  z,
  nx,
  nz,
  angle,
  platWidthM,
  sampleElevation,
  sampleRiver,
  attempts,
  widthM,
  depthM,
  minElevationM,
  maxRiverValue
}) {
  const accessOff = platWidthM * 0.5 + widthM * 0.5 + 2.0;
  let best = null;

  for (const side of [1, -1]) {
    const ax = x + nx * side * accessOff;
    const az = z + nz * side * accessOff;
    const elev = typeof sampleElevation === 'function' ? sampleElevation(ax, az) : 5.0;
    const river = typeof sampleRiver === 'function' ? sampleRiver(ax, az) : 0.0;
    const sideRejects = attempts.filter((a) => a.side === side).reduce((sum, a) => sum + a.rejectionReasons.length, 0);
    const terrainOk = Number.isFinite(elev) && elev > minElevationM && Number.isFinite(river) && river < maxRiverValue;
    const score = (terrainOk ? 1000 : 0) + (Number.isFinite(elev) ? Math.min(50, elev) : -100) - (Number.isFinite(river) ? river * 100 : 100) - sideRejects;
    if (!best || score > best.score) {
      best = {
        score,
        access: {
          kind: 'degraded_boarding_access',
          stationId,
          x: ax,
          z: az,
          y: Number.isFinite(elev) ? elev : 0,
          side,
          angle,
          widthM,
          depthM,
          degraded: true,
          reason: 'all_terminal_candidates_rejected'
        }
      };
    }
  }

  return best.access;
}

/**
 * Plan side-terminal placement using exact full-OBB clearance checks and a bounded fallback search:
 *   1. Original side (+1) at nominal offset & size (termW x termD)
 *   2. Opposite side (-1) at nominal offset & size
 *   3. Bounded shifts along platform (±12m, ±24m) on +1 then -1
 *   4. Compact terminal variant (0.75x width/depth) on +1 then -1 (nominal then bounded shifts)
 *   5. Explicit degraded boarding access (`degraded: true`, `terminal: null`, `stationBoxToRegister: null`, `globalSegToMark: null`)
 */
export function planSideTerminalPlacement({
  stationId,
  x,
  z,
  dirX,
  dirZ,
  nx,
  nz,
  angle,
  isHub = false,
  isMajor = false,
  platWidthM,
  platLenM,
  termW,
  termD,
  ridershipWan = 20,
  sampleElevation,
  sampleRiver,
  stationBoxIndex = null,
  stationBoxes = null,
  queryRailSegs = null,
  railSegs = null,
  railSegHash = null,
  railHashCellM = 140,
  isPointClearOfRails = null,
  clearanceRules = TERMINAL_CLEARANCE_RULES,
  options = {}
}) {
  const opts = { ...DEFAULT_TERMINAL_SEARCH_OPTIONS, ...options };

  // Resolve consistent unit axis vectors (dirX, dirZ) along platform and (nx, nz) perpendicular
  let ux = Number.isFinite(dirX) ? dirX : Number.isFinite(angle) ? Math.sin(angle) : 1;
  let uz = Number.isFinite(dirZ) ? dirZ : Number.isFinite(angle) ? Math.cos(angle) : 0;
  const uLen = Math.hypot(ux, uz) || 1;
  ux /= uLen;
  uz /= uLen;
  const resolvedAngle = Number.isFinite(angle) ? angle : Math.atan2(ux, uz);
  const resolvedNx = Number.isFinite(nx) ? nx : -uz;
  const resolvedNz = Number.isFinite(nz) ? nz : ux;

  const resolvedPlatW = Number.isFinite(platWidthM) ? platWidthM : isHub ? 36 : isMajor ? 30 : 24;
  const resolvedPlatL = Number.isFinite(platLenM) ? platLenM : isHub ? 188 : isMajor ? 156 : 128;
  const nominalW = Number.isFinite(termW) ? termW : isHub ? 34 : isMajor ? 28 : 22;
  const nominalD = Number.isFinite(termD) ? termD : isHub ? 86 : isMajor ? 68 : 52;

  const primarySide = opts.sides[0] ?? 1;
  const oppositeSide = opts.sides[1] ?? -primarySide;
  const shifts = Array.isArray(opts.alongShiftsM) ? opts.alongShiftsM : DEFAULT_TERMINAL_SEARCH_OPTIONS.alongShiftsM;
  const compactScale = opts.compactScale ?? 0.75;
  const setbackM = opts.setbackFromPlatformM ?? 12;

  // Build deterministic bounded search queue
  const candidates = [
    { stage: 'nominal_primary', side: primarySide, alongShiftM: 0, scale: 1.0 },
    { stage: 'nominal_opposite', side: oppositeSide, alongShiftM: 0, scale: 1.0 }
  ];

  for (const side of [primarySide, oppositeSide]) {
    for (const shiftM of shifts) {
      candidates.push({ stage: 'shifted', side, alongShiftM: shiftM, scale: 1.0 });
    }
  }

  candidates.push(
    { stage: 'compact', side: primarySide, alongShiftM: 0, scale: compactScale },
    { stage: 'compact', side: oppositeSide, alongShiftM: 0, scale: compactScale }
  );

  for (const side of [primarySide, oppositeSide]) {
    for (const shiftM of shifts) {
      candidates.push({ stage: 'compact_shifted', side, alongShiftM: shiftM, scale: compactScale });
    }
  }

  const evalCtx = {
    stationId,
    sampleElevation,
    sampleRiver,
    stationBoxIndex,
    stationBoxes,
    queryRailSegs,
    railSegs,
    railSegHash,
    railHashCellM,
    isPointClearOfRails,
    clearanceRules,
    minElevationM: opts.minElevationM,
    maxRiverValue: opts.maxRiverValue,
    railMarginM: opts.railMarginM
  };

  const attempts = [];

  for (const spec of candidates) {
    const candW = spec.scale === 1.0 ? nominalW : +(nominalW * spec.scale).toFixed(2);
    const candD = spec.scale === 1.0 ? nominalD : +(nominalD * spec.scale).toFixed(2);
    const candHallOff = resolvedPlatW * 0.5 + candW * 0.5 + setbackM;
    const hx = x + resolvedNx * spec.side * candHallOff + ux * spec.alongShiftM;
    const hz = z + resolvedNz * spec.side * candHallOff + uz * spec.alongShiftM;

    const evalRes = evaluateTerminalCandidate(
      { x: hx, z: hz, w: candW, d: candD, angle: resolvedAngle },
      evalCtx
    );

    attempts.push({
      stage: spec.stage,
      side: spec.side,
      alongShiftM: spec.alongShiftM,
      scale: spec.scale,
      x: hx,
      z: hz,
      w: candW,
      d: candD,
      hallOff: candHallOff,
      accepted: evalRes.accepted,
      rejectionReasons: evalRes.rejectionReasons
    });

    if (evalRes.accepted) {
      const terminal = {
        kind: 'terminal',
        x: hx,
        z: hz,
        y: evalRes.centerElev,
        w: candW,
        d: candD,
        h: Math.min(48, Math.round(Math.min(candW * 1.45, Math.max(20, 16 + ridershipWan * 0.36)))),
        angle: resolvedAngle,
        colorHex: 0xf2ece0,
        towerColorHex: 0x48525a,
        isHighRise: ridershipWan >= 32,
        stationId,
        placementStage: spec.stage,
        side: spec.side,
        alongShiftM: spec.alongShiftM,
        isCompact: spec.scale < 1.0
      };

      const stationBoxToRegister = {
        x: hx,
        z: hz,
        w: candW,
        d: candD,
        angle: resolvedAngle,
        padM: opts.terminalBoxPadM,
        stationId,
        partRole: 'terminal'
      };

      const globalSegToMark = {
        x0: hx - ux * (candD * 0.5),
        z0: hz - uz * (candD * 0.5),
        x1: hx + ux * (candD * 0.5),
        z1: hz + uz * (candD * 0.5),
        halfWidthM: candW * 0.5 + 8,
        val: 1
      };

      const frontClearOff = spec.side === 1 ? candHallOff + candW * 0.5 + 14 : resolvedPlatW * 0.5 + 18;
      const backClearOff = spec.side === -1 ? candHallOff + candW * 0.5 + 14 : resolvedPlatW * 0.5 + 18;

      const boardingAccess = {
        kind: 'terminal_concourse',
        stationId,
        x: hx,
        z: hz,
        y: evalRes.centerElev,
        side: spec.side,
        angle: resolvedAngle,
        widthM: candW,
        depthM: candD,
        degraded: false
      };

      return {
        placed: true,
        degraded: false,
        terminal,
        stationBoxToRegister,
        globalSegToMark,
        boardingAccess,
        frontClearOff,
        backClearOff,
        platLenM: resolvedPlatL,
        attempts,
        failureReasons: []
      };
    }
  }

  // All bounded candidates failed: return explicit degraded boarding access and ZERO boxes/segments
  const boardingAccess = buildDegradedBoardingAccess({
    stationId,
    x,
    z,
    nx: resolvedNx,
    nz: resolvedNz,
    angle: resolvedAngle,
    platWidthM: resolvedPlatW,
    sampleElevation,
    sampleRiver,
    attempts,
    widthM: opts.degradedAccessWidthM,
    depthM: opts.degradedAccessDepthM,
    minElevationM: opts.minElevationM,
    maxRiverValue: opts.maxRiverValue
  });

  const failureReasons = attempts.map((a) => ({
    stage: a.stage,
    side: a.side,
    alongShiftM: a.alongShiftM,
    scale: a.scale,
    reasons: a.rejectionReasons
  }));

  return {
    placed: false,
    degraded: true,
    terminal: null,
    stationBoxToRegister: null,
    globalSegToMark: null,
    boardingAccess,
    frontClearOff: resolvedPlatW * 0.5 + 18,
    backClearOff: resolvedPlatW * 0.5 + 18,
    platLenM: resolvedPlatL,
    attempts,
    failureReasons
  };
}
