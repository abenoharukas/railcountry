/**
 * C06: Dynamic train clearance auditor across curves, station platforms, turnouts, and
 * grade-separated crossings (pure physical meters, with far-view visual scale separated).
 *
 * Reuses:
 *   - Train consists & routing kinematics from `src/core/trains.js` (`TrainSimulator`, `TRAIN_CLASSES`)
 *   - Vehicle length & bogie geometry from `src/scene/trainModels.js` (`carLengthM`, `carBogieHalfM`,
 *     `getConsistLayoutUnits`, `MODEL_UNITS_PER_M`)
 *   - Scene unit conversions from `src/scene/units.js`
 */

import {
  TrainSimulator,
  TRAIN_CLASSES,
  THROAT_XOVER_END_M,
  SINGLE_TURNOUT_END_M,
  PASSING_TURNOUT_HALF_M
} from '../../src/core/trains.js';
import {
  MODEL_UNITS_PER_M,
  carLengthM,
  carBogieHalfM,
  getConsistLayoutUnits
} from '../../src/scene/trainModels.js';
import { HORIZONTAL_SCALE, sceneXZToMeters } from '../../src/scene/units.js';
import { clipConvexPolygons, polySignedArea2D } from './footprints.mjs';
import { createBuildingFootprint, createStationFootprint, pointToSegDist } from '../../src/core/spatial/index.js';

export const PHYSICAL_TRACK_SPACING_M = 4.6; // Matches REAL_TRACK_SPACING = 0.046 scene units
export const DEFAULT_MIN_CLEARANCE_BY_CATEGORY = Object.freeze({
  platform: 0.02,
  platform_post: 0.15,
  grade_separated_structure: 0.30,
  viaduct_pier: 0.30,
  overpass_beam: 0.30,
  generic: 0.10
});
export const DEFAULT_MIN_VERTICAL_CLEARANCE_M = 0.35;

/**
 * Explicit physical vehicle dimensions matching `CAR_PITCH_M` and `STYLES` in `src/scene/trainModels.js`.
 * Any train class absent from this registry (and without complete `cls.dimensionsM`) is flagged
 * as a coverage gap rather than silently falling back to an unverified default.
 */
export const EXPLICIT_TRAIN_DIMENSIONS_M = Object.freeze({
  express_emu: Object.freeze({ pitchM: 25.0, widthM: 2.80, floorM: 0.55, roofM: 3.05 }),
  intercity: Object.freeze({ pitchM: 24.5, widthM: 2.80, floorM: 0.55, roofM: 3.35 }),
  regional_dmu: Object.freeze({ pitchM: 20.0, widthM: 2.80, floorM: 0.55, roofM: 3.25 }),
  freight: Object.freeze({
    pitchM: 15.0,
    locoPitchM: 20.0,
    widthM: 2.80,
    locoWidthM: 2.84,
    floorM: 0.95,
    roofM: 3.60,
    locoRoofM: 3.85
  }),
  metro_loop: Object.freeze({ pitchM: 20.0, widthM: 2.80, floorM: 0.55, roofM: 3.25 }),
  metro_subway: Object.freeze({ pitchM: 19.5, widthM: 2.80, floorM: 0.55, roofM: 3.25 }),
  urban_tram: Object.freeze({ pitchM: 19.9, widthM: 2.80, floorM: 0.35, roofM: 3.30 }),
  coastal_scenic: Object.freeze({ pitchM: 20.5, widthM: 2.80, floorM: 0.55, roofM: 3.40 })
});

/**
 * Resolves explicit physical car dimensions in meters for `(cls, carIndex)`.
 * Returns `{ complete: false, reason: 'MISSING_VEHICLE_DIMENSIONS', missingFields }` whenever
 * a train class lacks explicit dimensions so coverage gaps are never silently masked.
 */
export function resolveCarDimensionsM(cls, carIndex = 0) {
  const classCode = cls?.code ?? 'unknown';

  // 1. Custom explicit override attached directly to cls.dimensionsM
  if (cls && cls.dimensionsM && typeof cls.dimensionsM === 'object') {
    const d = cls.dimensionsM;
    const missingFields = [];
    if (!Number.isFinite(d.lengthM) || d.lengthM <= 0) missingFields.push('lengthM');
    if (!Number.isFinite(d.widthM) || d.widthM <= 0) missingFields.push('widthM');
    const roofM = Number.isFinite(d.roofM) ? d.roofM : d.heightM;
    if (!Number.isFinite(roofM) || roofM <= 0) missingFields.push('heightM');
    if (!Number.isFinite(d.bogieHalfM) || d.bogieHalfM <= 0) missingFields.push('bogieHalfM');
    if (missingFields.length > 0) {
      return {
        complete: false,
        classCode,
        reason: 'MISSING_VEHICLE_DIMENSIONS',
        missingFields
      };
    }
    const floorM = Number.isFinite(d.floorM) ? d.floorM : 0.55;
    return {
      complete: true,
      classCode,
      lengthM: d.lengthM,
      widthM: d.widthM,
      floorM,
      roofM,
      heightM: roofM - floorM,
      bogieHalfM: d.bogieHalfM,
      overhangM: Math.max(0, d.lengthM * 0.5 - d.bogieHalfM),
      source: 'explicit_override'
    };
  }

  // 2. Known class from trainModels.js
  const spec = EXPLICIT_TRAIN_DIMENSIONS_M[classCode];
  if (!spec) {
    return {
      complete: false,
      classCode,
      reason: 'MISSING_VEHICLE_DIMENSIONS',
      missingFields: ['pitchM', 'lengthM', 'widthM', 'heightM', 'bogieHalfM']
    };
  }

  const isLoco = Boolean(cls.isFreight && carIndex === 0);
  const lengthM = carLengthM(cls, carIndex);
  const bogieHalfM = carBogieHalfM(cls, carIndex);
  const widthM = isLoco ? (spec.locoWidthM ?? spec.widthM) : spec.widthM;
  const roofM = isLoco ? (spec.locoRoofM ?? spec.roofM) : spec.roofM;
  const floorM = spec.floorM;

  return {
    complete: true,
    classCode,
    pitchM: isLoco ? (spec.locoPitchM ?? spec.pitchM) : spec.pitchM,
    lengthM,
    widthM,
    floorM,
    roofM,
    heightM: roofM - floorM,
    bogieHalfM,
    overhangM: Math.max(0, lengthM * 0.5 - bogieHalfM),
    source: 'trainModels'
  };
}

/**
 * Computes far-view visual magnification factor matching `RailwayScene.js::_updateTrains`.
 * Returns `1.0` at physical close-up distances (`cameraDistanceM <= 1800` m).
 */
export function computeVisualScaleFactor(cls, options = {}) {
  if (Number.isFinite(options.visualScaleFactor) && options.visualScaleFactor >= 1.0) {
    return options.visualScaleFactor;
  }
  const cameraDistanceM = options.cameraDistanceM;
  if (!Number.isFinite(cameraDistanceM) || cameraDistanceM <= 1800) return 1.0;

  const fovDeg = options.fovDeg ?? 45;
  const viewportHeightPx = options.viewportHeightPx ?? 900;
  const distU = cameraDistanceM * HORIZONTAL_SCALE;
  const upp = (2 * distU * Math.tan((fovDeg * Math.PI) / 360)) / viewportHeightPx;
  const physCarW = HORIZONTAL_SCALE / MODEL_UNITS_PER_M;

  const isTram = cls?.code === 'urban_tram';
  const isCoastal = cls?.code === 'coastal_scenic';
  const isUrban = Boolean(cls?.isUrban);

  let activeSpacing;
  let carW;
  if (isTram) {
    activeSpacing = Math.max(0.034, 2.15 * upp);
    carW = Math.min(0.12, activeSpacing * 0.68, Math.max(physCarW, 1.55 * upp));
  } else if (isUrban) {
    activeSpacing = Math.max(0.040, (isCoastal ? 2.70 : 2.50) * upp);
    carW = Math.min(0.135, activeSpacing * 0.70, Math.max(physCarW, 1.75 * upp));
  } else {
    activeSpacing = Math.max(0.046, 2.85 * upp);
    carW = Math.min(0.15, activeSpacing * 0.72, Math.max(physCarW, 1.90 * upp));
  }

  return Math.max(1.0, carW / physCarW);
}

// ---------------------------------------------------------------------------
// 2D Convex Hull & Exact Convex Polygon Distance Helpers (physical meters)
// ---------------------------------------------------------------------------

function ensureCcw(pts) {
  if (!Array.isArray(pts) || pts.length < 3) return [];
  const norm = pts.map(p => (Array.isArray(p) ? [p[0], p[1]] : [p.x, p.z]));
  return polySignedArea2D(norm) >= 0 ? norm : norm.reverse();
}

export function convexHull2D(points) {
  if (!points || points.length < 3) return [];
  const pts = points
    .map(p => [p[0], p[1]])
    .sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]));

  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

  const lower = [];
  for (let i = 0; i < pts.length; i++) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], pts[i]) <= 1e-9) {
      lower.pop();
    }
    lower.push(pts[i]);
  }
  const upper = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], pts[i]) <= 1e-9) {
      upper.pop();
    }
    upper.push(pts[i]);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

function polyBounds(poly) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < poly.length; i++) {
    const x = poly[i][0];
    const z = poly[i][1];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return { minX, maxX, minZ, maxZ };
}

function convexSatDepthM(polyA, polyB) {
  if (!polyA || polyA.length < 3 || !polyB || polyB.length < 3) return -Infinity;
  let minOverlap = Infinity;
  const checkAxes = (poly) => {
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      const ex = b[0] - a[0];
      const ez = b[1] - a[1];
      const len = Math.hypot(ex, ez);
      if (len < 1e-9) continue;
      const nx = ez / len;
      const nz = -ex / len;
      let minA = Infinity;
      let maxA = -Infinity;
      for (let k = 0; k < polyA.length; k++) {
        const p = polyA[k][0] * nx + polyA[k][1] * nz;
        if (p < minA) minA = p;
        if (p > maxA) maxA = p;
      }
      let minB = Infinity;
      let maxB = -Infinity;
      for (let k = 0; k < polyB.length; k++) {
        const p = polyB[k][0] * nx + polyB[k][1] * nz;
        if (p < minB) minB = p;
        if (p > maxB) maxB = p;
      }
      const ov = Math.min(maxA, maxB) - Math.max(minA, minB);
      if (ov < minOverlap) minOverlap = ov;
    }
  };
  checkAxes(polyA);
  checkAxes(polyB);
  return minOverlap;
}

function signedConvexPolyDistM(polyA, polyB, tol = 1e-6) {
  const sat = convexSatDepthM(polyA, polyB);
  if (sat > tol) {
    const clipped = clipConvexPolygons(polyA, polyB);
    return {
      overlaps: true,
      signedDistM: -sat,
      overlapAreaM2: clipped.areaM2
    };
  }
  let best = Infinity;
  for (let i = 0; i < polyA.length; i++) {
    const [px, pz] = polyA[i];
    for (let j = 0; j < polyB.length; j++) {
      const a = polyB[j];
      const b = polyB[(j + 1) % polyB.length];
      const d = pointToSegDist(px, pz, a[0], a[1], b[0], b[1]);
      if (d < best) best = d;
    }
  }
  for (let i = 0; i < polyB.length; i++) {
    const [px, pz] = polyB[i];
    for (let j = 0; j < polyA.length; j++) {
      const a = polyA[j];
      const b = polyA[(j + 1) % polyA.length];
      const d = pointToSegDist(px, pz, a[0], a[1], b[0], b[1]);
      if (d < best) best = d;
    }
  }
  return {
    overlaps: false,
    signedDistM: Number.isFinite(best) ? best : 0,
    overlapAreaM2: 0
  };
}

function normalizeObstacle(obs, idx) {
  let polygon = [];
  if (Array.isArray(obs.polygon) && obs.polygon.length >= 3) {
    polygon = ensureCcw(obs.polygon);
  } else if (Array.isArray(obs.vertices) && obs.vertices.length >= 3) {
    polygon = ensureCcw(obs.vertices);
  } else if (obs.footprint && Array.isArray(obs.footprint.corners)) {
    polygon = ensureCcw(obs.footprint.corners);
  } else if (Number.isFinite(obs.x) && Number.isFinite(obs.z)) {
    if (Number.isFinite(obs.w) && Number.isFinite(obs.d) && obs.w > 0 && obs.d > 0) {
      const fp =
        obs.kind === 'building'
          ? createBuildingFootprint({ x: obs.x, z: obs.z, w: obs.w, d: obs.d, angle: obs.angle || 0 })
          : createStationFootprint({ x: obs.x, z: obs.z, w: obs.w, d: obs.d, angle: obs.angle || 0 });
      polygon = ensureCcw(fp.corners);
    } else if (Number.isFinite(obs.radiusM) && obs.radiusM > 0) {
      const pts = [];
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2;
        pts.push([obs.x + Math.cos(a) * obs.radiusM, obs.z + Math.sin(a) * obs.radiusM]);
      }
      polygon = ensureCcw(pts);
    }
  }

  const category = obs.category || 'generic';
  const yMinM = Number.isFinite(obs.yMinM) ? obs.yMinM : (Number.isFinite(obs.bottomM) ? obs.bottomM : -2.0);
  const yMaxM = Number.isFinite(obs.yMaxM) ? obs.yMaxM : (Number.isFinite(obs.topM) ? obs.topM : 10.0);

  return {
    partId: obs.partId || obs.id || `obstacle:${idx}`,
    category,
    polygon,
    bounds: polygon.length >= 3 ? polyBounds(polygon) : { minX: 0, maxX: 0, minZ: 0, maxZ: 0 },
    yMinM,
    yMaxM,
    minClearanceM: Number.isFinite(obs.minClearanceM)
      ? obs.minClearanceM
      : (DEFAULT_MIN_CLEARANCE_BY_CATEGORY[category] ?? DEFAULT_MIN_CLEARANCE_BY_CATEGORY.generic),
    minVerticalClearanceM: Number.isFinite(obs.minVerticalClearanceM)
      ? obs.minVerticalClearanceM
      : DEFAULT_MIN_VERTICAL_CLEARANCE_M
  };
}

// ---------------------------------------------------------------------------
// 3D Bogie-Reconstructed Car Body Pose & Swept Envelope
// ---------------------------------------------------------------------------

/**
 * Reconstructs exact 3D car body pose from front and rear bogie positions along the rail.
 * Captures:
 *   - Mid-chord inward throw (versine offset of body midpoint toward curve center)
 *   - Front & rear overhang outward end-swing beyond the bogie kingpins on curves
 *   - Vertical pitch envelope on grades
 */
export function reconstructCarBodyPose({ sampleRailPointM, sCarM, dir = 1, dims, scaleFactor = 1.0 }) {
  const bogieHalfM = dims.bogieHalfM;
  const sFront = sCarM + dir * bogieHalfM;
  const sRear = sCarM - dir * bogieHalfM;

  const frontBogie = sampleRailPointM(sFront);
  const rearBogie = sampleRailPointM(sRear);
  const midRail = sampleRailPointM(sCarM);

  const cx = 0.5 * (frontBogie.x + rearBogie.x);
  const cy = 0.5 * (frontBogie.y + rearBogie.y);
  const cz = 0.5 * (frontBogie.z + rearBogie.z);

  const dx = frontBogie.x - rearBogie.x;
  const dy = frontBogie.y - rearBogie.y;
  const dz = frontBogie.z - rearBogie.z;
  const chordHoriz = Math.hypot(dx, dz) || 1e-6;
  const tx = dx / chordHoriz;
  const tz = dz / chordHoriz;
  const nx = -tz;
  const nz = tx;

  const yawRad = Math.atan2(tx, tz);
  const pitchRad = Math.atan2(dy, chordHoriz);
  const halfLenM = dims.lengthM * 0.5 * scaleFactor;
  const halfWidthM = dims.widthM * 0.5 * scaleFactor;

  const corners = ensureCcw([
    [cx - tx * halfLenM - nx * halfWidthM, cz - tz * halfLenM - nz * halfWidthM],
    [cx + tx * halfLenM - nx * halfWidthM, cz + tz * halfLenM - nz * halfWidthM],
    [cx + tx * halfLenM + nx * halfWidthM, cz + tz * halfLenM + nz * halfWidthM],
    [cx - tx * halfLenM + nx * halfWidthM, cz - tz * halfLenM + nz * halfWidthM]
  ]);

  const pitchVerticalSpan = Math.abs(Math.sin(pitchRad)) * halfLenM;
  const yMinM = cy - pitchVerticalSpan + dims.floorM;
  const yMaxM = cy + pitchVerticalSpan + dims.roofM * scaleFactor;
  const midChordThrowM = Math.hypot(cx - midRail.x, cz - midRail.z);

  return {
    sCarM,
    center: { x: cx, y: cy, z: cz },
    frontBogie,
    rearBogie,
    midRail,
    tx,
    tz,
    nx,
    nz,
    yawRad,
    pitchRad,
    halfLenM,
    halfWidthM,
    midChordThrowM,
    corners,
    yMinM,
    yMaxM,
    bounds: polyBounds(corners)
  };
}

/**
 * Computes the swept horizontal (2D convex hull of consecutive car corners) + vertical
 * interval between two consecutive car poses `poseA` and `poseB`.
 */
export function buildSweptCarEnvelope(poseA, poseB) {
  const polygon = poseB
    ? convexHull2D([...poseA.corners, ...poseB.corners])
    : poseA.corners;
  const yMinM = poseB ? Math.min(poseA.yMinM, poseB.yMinM) : poseA.yMinM;
  const yMaxM = poseB ? Math.max(poseA.yMaxM, poseB.yMaxM) : poseA.yMaxM;
  return {
    sStartM: poseA.sCarM,
    sEndM: poseB ? poseB.sCarM : poseA.sCarM,
    sMidM: poseB ? 0.5 * (poseA.sCarM + poseB.sCarM) : poseA.sCarM,
    polygon,
    bounds: polyBounds(polygon),
    yMinM,
    yMaxM,
    center: poseB
      ? {
          x: 0.5 * (poseA.center.x + poseB.center.x),
          y: 0.5 * (poseA.center.y + poseB.center.y),
          z: 0.5 * (poseA.center.z + poseB.center.z)
        }
      : poseA.center
  };
}

function estimateLocalCurvatureRadiusM(sampleRailPointM, sM, probeM = 4.0) {
  const p0 = sampleRailPointM(sM - probeM);
  const p1 = sampleRailPointM(sM);
  const p2 = sampleRailPointM(sM + probeM);
  const ax = p1.x - p0.x;
  const az = p1.z - p0.z;
  const bx = p2.x - p1.x;
  const bz = p2.z - p1.z;
  const la = Math.hypot(ax, az);
  const lb = Math.hypot(bx, bz);
  if (la < 1e-5 || lb < 1e-5) return Infinity;
  const dot = Math.max(-1, Math.min(1, (ax * bx + az * bz) / (la * lb)));
  const dTheta = Math.acos(dot);
  if (dTheta < 1e-5) return Infinity;
  return (0.5 * (la + lb)) / dTheta;
}

/**
 * Generates adaptive longitudinal sample stations along `[sStartM, sEndM]`, automatically
 * refining step size on curves, station turnouts/throats, and obstacle neighborhoods.
 */
export function buildAdaptiveSampleDistances({
  sStartM,
  sEndM,
  sampleRailPointM,
  baseStepM = 4.0,
  denseStepM = 0.75,
  curveRadiusThresholdM = 600,
  denseZones = []
}) {
  const lo = Math.min(sStartM, sEndM);
  const hi = Math.max(sStartM, sEndM);
  if (hi - lo < 1e-6) return [lo];

  const inDenseZone = (s) => {
    for (let i = 0; i < denseZones.length; i++) {
      if (s >= denseZones[i][0] && s <= denseZones[i][1]) return true;
    }
    return false;
  };

  const out = [lo];
  let s = lo;
  while (s < hi - 1e-6) {
    let step = baseStepM;
    if (inDenseZone(s)) {
      step = denseStepM;
    } else {
      const rad = estimateLocalCurvatureRadiusM(sampleRailPointM, s);
      if (rad < curveRadiusThresholdM) {
        step = denseStepM;
      }
    }
    s = Math.min(hi, s + step);
    out.push(s);
  }
  return out;
}

function evaluateSweptAgainstObstacle(swept, obs, tol = 1e-5) {
  const vOverlap = Math.min(swept.yMaxM, obs.yMaxM) - Math.max(swept.yMinM, obs.yMinM);
  const vGap = -vOverlap;

  // Vertically separated (e.g. grade-separated crossing)
  if (vGap > tol) {
    const hRes = signedConvexPolyDistM(swept.polygon, obs.polygon, tol);
    if (hRes.overlaps) {
      const ok = vGap + tol >= obs.minVerticalClearanceM;
      return {
        ok,
        violationType: ok ? null : 'vertical_clearance_violation',
        minClearanceM: vGap,
        horizontalClearanceM: hRes.signedDistM,
        verticalGapM: vGap
      };
    }
    // Disjoint both horizontally and vertically
    return {
      ok: true,
      violationType: null,
      minClearanceM: Math.hypot(hRes.signedDistM, vGap),
      horizontalClearanceM: hRes.signedDistM,
      verticalGapM: vGap
    };
  }

  // Vertically overlapping: exact 2D horizontal swept clearance
  const hRes = signedConvexPolyDistM(swept.polygon, obs.polygon, tol);
  const ok = !hRes.overlaps && hRes.signedDistM + tol >= obs.minClearanceM;
  return {
    ok,
    violationType: ok
      ? null
      : hRes.overlaps
        ? 'dynamic_envelope_intrusion'
        : 'insufficient_horizontal_clearance',
    minClearanceM: hRes.signedDistM,
    horizontalClearanceM: hRes.signedDistM,
    verticalGapM: vGap
  };
}

/**
 * Wraps `TrainSimulator.sampleRouteRailPoint` into a physical-meter sampler `(sM) => { x, y, z }`.
 */
export function createSimulatorRailSamplerM(trainSim, tr, trackSpacingM = null) {
  const isTram = tr.cls?.code === 'urban_tram';
  const isCoastal = tr.cls?.code === 'coastal_scenic';
  const effSpacingM = Number.isFinite(trackSpacingM)
    ? trackSpacingM
    : isTram
      ? 3.4
      : tr.isUrban
        ? (isCoastal ? 4.2 : 4.0)
        : PHYSICAL_TRACK_SPACING_M;
  const spacingU = effSpacingM * HORIZONTAL_SCALE;

  return (sRouteM) => {
    const pt = trainSim.sampleRouteRailPoint(tr, sRouteM, spacingU, HORIZONTAL_SCALE);
    return {
      x: sceneXZToMeters(pt.wx),
      y: Number.isFinite(pt.designY) ? pt.designY : 0,
      z: sceneXZToMeters(pt.wz),
      struct: pt.struct,
      routeLane: pt.routeLane
    };
  };
}

function getTrainRouteTotalM(tr) {
  if (tr.isUrban && tr.urbanLine) return tr.urbanLine.totalM ?? 0;
  if (tr.route && Number.isFinite(tr.route.totalM)) return tr.route.totalM;
  return Number.isFinite(tr.totalM) ? tr.totalM : 0;
}

function deriveTurnoutDenseZones(tr) {
  const totalM = getTrainRouteTotalM(tr);
  if (totalM <= 0) return [];
  const zones = [
    [0, Math.min(totalM, THROAT_XOVER_END_M + 20)],
    [Math.max(0, totalM - THROAT_XOVER_END_M - 20), totalM]
  ];
  if (tr.route && Array.isArray(tr.route.stationS)) {
    for (const sSt of tr.route.stationS) {
      zones.push([Math.max(0, sSt - PASSING_TURNOUT_HALF_M), Math.min(totalM, sSt + PASSING_TURNOUT_HALF_M)]);
    }
  }
  if (tr.route && Array.isArray(tr.route.legs)) {
    for (const leg of tr.route.legs) {
      if (leg.trackCount === 1) {
        zones.push([leg.startS, Math.min(leg.endS, leg.startS + SINGLE_TURNOUT_END_M)]);
        zones.push([Math.max(leg.startS, leg.endS - SINGLE_TURNOUT_END_M), leg.endS]);
      }
    }
  }
  return zones;
}

function computeConsistCarOffsetsM(cls, carCount) {
  if (Array.isArray(cls?.carOffsetsM) && cls.carOffsetsM.length === carCount) {
    return cls.carOffsetsM;
  }
  if (EXPLICIT_TRAIN_DIMENSIONS_M[cls?.code]) {
    const layout = getConsistLayoutUnits(cls, carCount);
    const out = [];
    for (let ci = 0; ci < carCount; ci++) {
      out.push(layout.offsets[ci] / MODEL_UNITS_PER_M);
    }
    return out;
  }
  const pitch = cls?.dimensionsM?.pitchM ?? (cls?.dimensionsM?.lengthM ? cls.dimensionsM.lengthM + 0.32 : 20);
  const half = 0.5 * (carCount - 1) * pitch;
  const out = [];
  for (let ci = 0; ci < carCount; ci++) out.push(half - ci * pitch);
  return out;
}

// ---------------------------------------------------------------------------
// Main Dynamic Train Clearance Auditor
// ---------------------------------------------------------------------------

/**
 * Audits dynamic swept train envelopes against fixed obstacles (platforms, platform-end posts,
 * grade-separated structures, etc.) at 1:1 physical scale, while reporting far-view visual
 * scaling enlargement separately in `visualScaleOcclusion` and missing vehicle dimensions in
 * `coverageGaps`.
 */
export function auditTrainDynamicClearance({
  trainSim = null,
  trains = null,
  obstacles = [],
  sampleRailPointFn = null,
  sRangeM = null,
  baseStepM = 4.0,
  denseStepM = 0.75,
  maxPoseStepM = 1.5,
  maxYawStepRad = 0.02,
  cameraDistanceM = null,
  visualScaleFactor = null,
  fovDeg = 45,
  viewportHeightPx = 900,
  broadPhaseMarginM = 30.0
} = {}) {
  const trainList = Array.isArray(trains)
    ? trains
    : trainSim && Array.isArray(trainSim.trains)
      ? trainSim.trains
      : [];

  const normObstacles = obstacles.map((o, i) => normalizeObstacle(o, i)).filter(o => o.polygon.length >= 3);

  const physicalViolations = [];
  const visualScaleOcclusion = [];
  const coverageGaps = [];
  const worstClearances = [];

  let checkedTrains = 0;
  let checkedCars = 0;
  let checkedSweptSteps = 0;

  for (let ti = 0; ti < trainList.length; ti++) {
    const tr = trainList[ti];
    if (!tr || !tr.cls) continue;
    checkedTrains++;

    const trainNo = tr.trainNo || tr.id || `train:${ti}`;
    const cls = tr.cls;
    const carCount = Number.isFinite(tr.carCount) ? tr.carCount : (cls.carCount ?? 1);
    const dir = tr.routeDir === -1 ? -1 : 1;

    // Resolve sampler for this train (physical meters)
    const sampleRailPointM = sampleRailPointFn
      ? (sM) => sampleRailPointFn(tr, sM)
      : tr.sampleRailPointM
        ? (sM) => tr.sampleRailPointM(sM)
        : trainSim
          ? createSimulatorRailSamplerM(trainSim, tr)
          : null;

    if (!sampleRailPointM) {
      coverageGaps.push({
        trainNo,
        carIndex: null,
        classCode: cls.code ?? 'unknown',
        reason: 'MISSING_RAIL_SAMPLER',
        missingFields: ['sampleRailPointM']
      });
      continue;
    }

    // Resolve dimensions for every car first (flag any missing dimensions as coverage gap)
    const carDims = [];
    let hasAllCarDims = true;
    for (let ci = 0; ci < carCount; ci++) {
      const dims = resolveCarDimensionsM(cls, ci);
      carDims.push(dims);
      if (!dims.complete) {
        hasAllCarDims = false;
        coverageGaps.push({
          trainNo,
          carIndex: ci,
          classCode: dims.classCode,
          reason: dims.reason,
          missingFields: dims.missingFields
        });
      }
    }
    if (!hasAllCarDims) continue;

    const carOffsetsM = computeConsistCarOffsetsM(cls, carCount);
    const totalM = getTrainRouteTotalM(tr);
    const [sStart, sEnd] = Array.isArray(tr.sRangeM)
      ? tr.sRangeM
      : Array.isArray(sRangeM)
        ? sRangeM
        : Number.isFinite(tr.centerS)
          ? [tr.centerS, tr.centerS]
          : [0, totalM];

    const denseZones = deriveTurnoutDenseZones(tr);
    const baseSamples = buildAdaptiveSampleDistances({
      sStartM: sStart,
      sEndM: sEnd,
      sampleRailPointM,
      baseStepM,
      denseStepM,
      denseZones
    });

    const visScale = computeVisualScaleFactor(cls, {
      cameraDistanceM,
      visualScaleFactor,
      fovDeg,
      viewportHeightPx
    });

    for (let ci = 0; ci < carCount; ci++) {
      checkedCars++;
      const dims = carDims[ci];
      const offsetM = carOffsetsM[ci];

      // Build physically accurate poses along the route, subdividing any large displacement/yaw jump
      const buildPoseChain = (scaleFactor) => {
        const rawPoses = baseSamples.map(sCenter =>
          reconstructCarBodyPose({
            sampleRailPointM,
            sCarM: sCenter + dir * offsetM,
            dir,
            dims,
            scaleFactor
          })
        );
        if (rawPoses.length <= 1) return rawPoses;

        const refined = [rawPoses[0]];
        const subdivide = (pA, pB, depth) => {
          const ds = Math.abs(pB.sCarM - pA.sCarM);
          let dYaw = Math.abs(pB.yawRad - pA.yawRad);
          if (dYaw > Math.PI) dYaw = Math.abs(dYaw - Math.PI * 2);
          if (depth < 5 && (ds > maxPoseStepM || dYaw > maxYawStepRad)) {
            const sMid = 0.5 * (pA.sCarM + pB.sCarM);
            const pMid = reconstructCarBodyPose({
              sampleRailPointM,
              sCarM: sMid,
              dir,
              dims,
              scaleFactor
            });
            subdivide(pA, pMid, depth + 1);
            subdivide(pMid, pB, depth + 1);
            return;
          }
          refined.push(pB);
        };
        for (let k = 0; k < rawPoses.length - 1; k++) {
          subdivide(rawPoses[k], rawPoses[k + 1], 0);
        }
        return refined;
      };

      const physPoses = buildPoseChain(1.0);
      const stepCount = Math.max(1, physPoses.length - 1);

      // Track worst physical clearance per obstacle for this car
      const physWorstByObs = new Map();
      const physViolatedObsIds = new Set();

      for (let k = 0; k < stepCount; k++) {
        const pA = physPoses[k];
        const pB = physPoses.length > 1 ? physPoses[k + 1] : null;
        const swept = buildSweptCarEnvelope(pA, pB);
        checkedSweptSteps++;

        for (let oi = 0; oi < normObstacles.length; oi++) {
          const obs = normObstacles[oi];
          if (
            swept.bounds.maxX + broadPhaseMarginM < obs.bounds.minX ||
            swept.bounds.minX - broadPhaseMarginM > obs.bounds.maxX ||
            swept.bounds.maxZ + broadPhaseMarginM < obs.bounds.minZ ||
            swept.bounds.minZ - broadPhaseMarginM > obs.bounds.maxZ
          ) {
            continue;
          }

          const ev = evaluateSweptAgainstObstacle(swept, obs);
          const prev = physWorstByObs.get(obs.partId);
          if (!prev || ev.minClearanceM < prev.minClearanceM || (!ev.ok && prev.ok)) {
            physWorstByObs.set(obs.partId, {
              trainNo,
              carIndex: ci,
              distM: swept.sMidM,
              minClearanceM: ev.minClearanceM,
              obstaclePartId: obs.partId,
              category: obs.category,
              status: ev.ok ? 'allow' : 'reject',
              violationType: ev.violationType,
              verticalGapM: ev.verticalGapM,
              location: swept.center,
              ok: ev.ok
            });
          }
          if (!ev.ok) {
            physViolatedObsIds.add(obs.partId);
          }
        }
      }

      for (const rec of physWorstByObs.values()) {
        const cleanRec = {
          trainNo: rec.trainNo,
          carIndex: rec.carIndex,
          distM: rec.distM,
          minClearanceM: rec.minClearanceM,
          obstaclePartId: rec.obstaclePartId,
          category: rec.category,
          status: rec.status,
          violationType: rec.violationType,
          verticalGapM: rec.verticalGapM,
          location: rec.location
        };
        worstClearances.push(cleanRec);
        if (!rec.ok) {
          physicalViolations.push(cleanRec);
        }
      }

      // Separate far-view visual scaling check (reported strictly as visualScaleOcclusion)
      if (visScale > 1.001) {
        const visPoses = buildPoseChain(visScale);
        const visSteps = Math.max(1, visPoses.length - 1);
        const visWorstByObs = new Map();

        for (let k = 0; k < visSteps; k++) {
          const pA = visPoses[k];
          const pB = visPoses.length > 1 ? visPoses[k + 1] : null;
          const swept = buildSweptCarEnvelope(pA, pB);

          for (let oi = 0; oi < normObstacles.length; oi++) {
            const obs = normObstacles[oi];
            if (physViolatedObsIds.has(obs.partId)) continue; // Already a true physical violation
            if (
              swept.bounds.maxX + broadPhaseMarginM < obs.bounds.minX ||
              swept.bounds.minX - broadPhaseMarginM > obs.bounds.maxX ||
              swept.bounds.maxZ + broadPhaseMarginM < obs.bounds.minZ ||
              swept.bounds.minZ - broadPhaseMarginM > obs.bounds.maxZ
            ) {
              continue;
            }
            const ev = evaluateSweptAgainstObstacle(swept, obs);
            if (!ev.ok) {
              const prev = visWorstByObs.get(obs.partId);
              if (!prev || ev.minClearanceM < prev.minClearanceM) {
                visWorstByObs.set(obs.partId, {
                  trainNo,
                  carIndex: ci,
                  distM: swept.sMidM,
                  minClearanceM: ev.minClearanceM,
                  obstaclePartId: obs.partId,
                  category: 'visual_scale_occlusion',
                  obstacleCategory: obs.category,
                  visualOnly: true,
                  visualScaleFactor: visScale,
                  cameraDistanceM: Number.isFinite(cameraDistanceM) ? cameraDistanceM : null,
                  location: swept.center
                });
              }
            }
          }
        }

        for (const rec of visWorstByObs.values()) {
          visualScaleOcclusion.push(rec);
        }
      }
    }
  }

  physicalViolations.sort((a, b) => a.minClearanceM - b.minClearanceM);
  visualScaleOcclusion.sort((a, b) => a.minClearanceM - b.minClearanceM);
  worstClearances.sort((a, b) => a.minClearanceM - b.minClearanceM);

  return {
    ok: physicalViolations.length === 0 && coverageGaps.length === 0,
    physicalOk: physicalViolations.length === 0,
    checkedTrains,
    checkedCars,
    checkedSweptSteps,
    physicalViolations,
    visualScaleOcclusion,
    coverageGaps,
    worstClearances,
    summary: {
      checkedTrains,
      checkedCars,
      checkedSweptSteps,
      physicalViolationCount: physicalViolations.length,
      visualScaleOcclusionCount: visualScaleOcclusion.length,
      coverageGapCount: coverageGaps.length,
      worstPhysicalClearanceM: worstClearances.length > 0 ? worstClearances[0].minClearanceM : null
    }
  };
}

export { TrainSimulator, TRAIN_CLASSES };
