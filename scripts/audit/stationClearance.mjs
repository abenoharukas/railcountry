/**
 * C05: Station-street physical interface clearance auditor (pure physical meters, with explicit
 * scene-unit adapter for RoadClearanceIndex via src/scene/units.js).
 *
 * Audits 3 physical invariants:
 *   (a) Grounded pillar feet vs road carriageways, sidewalks, intersections, and plazas
 *   (b) Elevated beam/deck soffit vs sloped road surface (minimum vertical headroom inside
 *       exact horizontal overlap polygon; default requirement >= 4.5 m)
 *   (c) Station entrance to adjacent sidewalk/plaza unobstructed walkable path
 */

import { RoadClearanceIndex } from '../../src/scene/viaductCrossings.js';
import {
  HORIZONTAL_SCALE,
  TERRAIN_ELEV_SCALE,
  metersToSceneXZ,
  sceneXZToMeters,
  terrainElevMetersToSceneY,
  sceneYToTerrainElevMeters
} from '../../src/scene/units.js';
import { tierHalfWidthsM, planarizeRoadSegments } from '../../src/core/roads/planarize.js';
import {
  createBuildingFootprint,
  createStationFootprint,
  pointToSegDist
} from '../../src/core/spatial/index.js';
import { clipConvexPolygons, polySignedArea2D } from './footprints.mjs';

export const DEFAULT_MIN_BEAM_HEADROOM_M = 4.5;
export const DEFAULT_TOLERANCE_M = 1e-4;
export const DEFAULT_PEDESTRIAN_RADIUS_M = 0.75;
export const DEFAULT_WALK_GRID_STEP_M = 1.0;
export const DEFAULT_MAX_WALK_DIST_M = 80.0;

// ---------------------------------------------------------------------------
// 2D Convex Polygon & Geometry Helpers (physical meters, CCW orientation)
// ---------------------------------------------------------------------------

export function ensureCcwPolygon(pts) {
  if (!Array.isArray(pts) || pts.length < 3) return [];
  const norm = pts.map(p => (Array.isArray(p) ? [p[0], p[1]] : [p.x, p.z]));
  return polySignedArea2D(norm) >= 0 ? norm : norm.reverse();
}

export function polygonBounds(poly) {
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

export function polygonCentroid(poly) {
  if (!poly || poly.length === 0) return { x: 0, z: 0 };
  let sx = 0;
  let sz = 0;
  for (let i = 0; i < poly.length; i++) {
    sx += poly[i][0];
    sz += poly[i][1];
  }
  return { x: sx / poly.length, z: sz / poly.length };
}

export function buildRegularPolygon(cx, cz, radiusM, sides = 12) {
  const pts = [];
  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * Math.PI * 2;
    pts.push([cx + Math.cos(a) * radiusM, cz + Math.sin(a) * radiusM]);
  }
  return ensureCcwPolygon(pts);
}

/**
 * Normalizes any rectangle, footprint, circle, or vertex list into a CCW meter polygon.
 */
export function normalizeMetricPolygon(item, defaultKind = 'station') {
  if (!item) return [];
  if (Array.isArray(item.polygon) && item.polygon.length >= 3) {
    return ensureCcwPolygon(item.polygon);
  }
  if (Array.isArray(item.vertices) && item.vertices.length >= 3) {
    return ensureCcwPolygon(item.vertices);
  }
  if (Array.isArray(item.corners) && item.corners.length >= 3) {
    return ensureCcwPolygon(item.corners);
  }
  if (item.footprint && Array.isArray(item.footprint.corners) && item.footprint.corners.length >= 3) {
    return ensureCcwPolygon(item.footprint.corners);
  }
  if (Number.isFinite(item.x) && Number.isFinite(item.z)) {
    if (Number.isFinite(item.w) && Number.isFinite(item.d) && item.w > 0 && item.d > 0) {
      const kind = item.kind || defaultKind;
      const fp =
        kind === 'building'
          ? createBuildingFootprint({ x: item.x, z: item.z, w: item.w, d: item.d, angle: item.angle || 0 })
          : createStationFootprint({ x: item.x, z: item.z, w: item.w, d: item.d, angle: item.angle || 0 });
      return ensureCcwPolygon(fp.corners);
    }
    if (Number.isFinite(item.radiusM) && item.radiusM > 0) {
      return buildRegularPolygon(item.x, item.z, item.radiusM, 12);
    }
  }
  return [];
}

/**
 * Build a rectangular strip polygon aligned with segment (x0,z0) -> (x1,z1) spanning lateral
 * offset range [latMinM, latMaxM] along right-hand normal (-dz/len, dx/len).
 */
export function buildSegmentStripPolygon(x0, z0, x1, z1, latMinM, latMaxM) {
  const dx = x1 - x0;
  const dz = z1 - z0;
  const len = Math.hypot(dx, dz);
  if (len < 1e-6 || latMaxM <= latMinM) return [];
  const nx = -dz / len;
  const nz = dx / len;
  return ensureCcwPolygon([
    [x0 + nx * latMinM, z0 + nz * latMinM],
    [x1 + nx * latMinM, z1 + nz * latMinM],
    [x1 + nx * latMaxM, z1 + nz * latMaxM],
    [x0 + nx * latMaxM, z0 + nz * latMaxM]
  ]);
}

export function isPointInConvexPolygon(px, pz, poly, tol = 1e-6) {
  if (!poly || poly.length < 3) return false;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const cross = (b[0] - a[0]) * (pz - a[1]) - (b[1] - a[1]) * (px - a[0]);
    if (cross < -tol) return false;
  }
  return true;
}

export function pointToConvexPolygonDistM(px, pz, poly) {
  if (!poly || poly.length < 3) return Infinity;
  if (isPointInConvexPolygon(px, pz, poly, 1e-7)) return 0;
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const d = pointToSegDist(px, pz, a[0], a[1], b[0], b[1]);
    if (d < best) best = d;
  }
  return best;
}

/**
 * Exact SAT signed penetration depth between two CCW convex polygons in meters.
 * > 0 => overlapping (minimum translation depth), 0 => touching, < 0 => separated.
 */
export function convexPolySatDepthM(polyA, polyB) {
  if (!polyA || polyA.length < 3 || !polyB || polyB.length < 3) return -Infinity;
  let minOverlap = Infinity;

  const testNormals = (poly) => {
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
      const overlap = Math.min(maxA, maxB) - Math.max(minA, minB);
      if (overlap < minOverlap) minOverlap = overlap;
    }
  };

  testNormals(polyA);
  testNormals(polyB);
  return minOverlap;
}

/**
 * Exact clearance analysis between two CCW convex polygons in meters.
 * Returns signedClearanceM (>0 clear gap, <0 penetration depth), overlapPolygon, overlapAreaM2, and worstPoint.
 */
export function computeConvexPolyClearanceM(polyA, polyB, tol = DEFAULT_TOLERANCE_M) {
  const satDepthM = convexPolySatDepthM(polyA, polyB);
  if (satDepthM > tol) {
    const clipped = clipConvexPolygons(polyA, polyB);
    const worstPoint = clipped.polygon.length >= 3
      ? polygonCentroid(clipped.polygon)
      : polygonCentroid(polyA);
    return {
      overlaps: true,
      satDepthM,
      minDistanceM: 0,
      signedClearanceM: -satDepthM,
      overlapAreaM2: clipped.areaM2,
      overlapPolygon: clipped.polygon,
      worstPoint
    };
  }

  let bestDist = Infinity;
  let worstPoint = polygonCentroid(polyA);
  for (let i = 0; i < polyA.length; i++) {
    const [px, pz] = polyA[i];
    for (let j = 0; j < polyB.length; j++) {
      const a = polyB[j];
      const b = polyB[(j + 1) % polyB.length];
      const d = pointToSegDist(px, pz, a[0], a[1], b[0], b[1]);
      if (d < bestDist) {
        bestDist = d;
        worstPoint = { x: px, z: pz };
      }
    }
  }
  for (let i = 0; i < polyB.length; i++) {
    const [px, pz] = polyB[i];
    for (let j = 0; j < polyA.length; j++) {
      const a = polyA[j];
      const b = polyA[(j + 1) % polyA.length];
      const d = pointToSegDist(px, pz, a[0], a[1], b[0], b[1]);
      if (d < bestDist) {
        bestDist = d;
        worstPoint = { x: px, z: pz };
      }
    }
  }
  if (!Number.isFinite(bestDist)) bestDist = 0;

  return {
    overlaps: false,
    satDepthM,
    minDistanceM: bestDist,
    signedClearanceM: bestDist,
    overlapAreaM2: 0,
    overlapPolygon: [],
    worstPoint
  };
}

function findAllowedConnection(partA, partB, overlapPoly, satDepthM, tol = DEFAULT_TOLERANCE_M) {
  const idA = partA?.partId ?? partA?.id;
  const idB = partB?.partId ?? partB?.id;
  if (!idA || !idB) return null;

  const checkDir = (owner, targetId) => {
    const conns = owner?.connections;
    if (!Array.isArray(conns)) return null;
    for (let i = 0; i < conns.length; i++) {
      const c = conns[i];
      if (!c || c.targetPartId !== targetId) continue;
      if (Number.isFinite(c.maxOverlapM) && satDepthM > c.maxOverlapM + tol) continue;
      if (c.zone) {
        const zonePoly = normalizeMetricPolygon(c.zone, 'station');
        if (zonePoly.length < 3) continue;
        if (overlapPoly.length >= 3) {
          const allInside = overlapPoly.every(pt => isPointInConvexPolygon(pt[0], pt[1], zonePoly, tol + 1e-3));
          if (!allInside) continue;
        }
      }
      return {
        declaredBy: owner.partId ?? owner.id,
        targetPartId: targetId,
        type: c.type || 'join',
        zoneChecked: Boolean(c.zone)
      };
    }
    return null;
  };

  return checkDir(partA, idB) || checkDir(partB, idA);
}

// ---------------------------------------------------------------------------
// Explicit Metric <-> Scene Unit Adapter for RoadClearanceIndex
// ---------------------------------------------------------------------------

/**
 * Explicit adapter wrapping `RoadClearanceIndex` (which stores XZ in `HORIZONTAL_SCALE = 0.01`
 * scene units and Y in `TERRAIN_ELEV_SCALE = 0.0128` scene units) so all audit callers operate
 * strictly in physical meters.
 */
export class MetricRoadClearanceAdapter {
  constructor(roadIndex = new RoadClearanceIndex()) {
    this.roadIndex = roadIndex;
    this.metricRoads = [];
  }

  getScaleMetadata() {
    return {
      horizontalScale: HORIZONTAL_SCALE,
      terrainElevScale: TERRAIN_ELEV_SCALE
    };
  }

  /**
   * Normalizes and registers a metric road segment into both the metric geometry list and
   * the adapted scene-unit `RoadClearanceIndex`.
   */
  addRoadSegmentM(rawSeg, idx = this.metricRoads.length) {
    const tier = rawSeg.tier ?? (rawSeg.isHighway ? 3 : rawSeg.isArterial ? 2 : 1);
    const tierSpec = tierHalfWidthsM(tier);
    const carriagewayHalfWM = Number.isFinite(rawSeg.carriagewayHalfWM)
      ? rawSeg.carriagewayHalfWM
      : Number.isFinite(rawSeg.asphHalfWM)
        ? rawSeg.asphHalfWM
        : Number.isFinite(rawSeg.halfWM)
          ? rawSeg.halfWM
          : tierSpec.asph;
    const sidewalkWidthM = Number.isFinite(rawSeg.sidewalkWidthM)
      ? Math.max(0, rawSeg.sidewalkWidthM)
      : Number.isFinite(rawSeg.totalHalfWM)
        ? Math.max(0, rawSeg.totalHalfWM - carriagewayHalfWM)
        : tierSpec.sw;
    const totalHalfWM = Number.isFinite(rawSeg.totalHalfWM)
      ? Math.max(carriagewayHalfWM, rawSeg.totalHalfWM)
      : carriagewayHalfWM + sidewalkWidthM;

    const y0M = Number.isFinite(rawSeg.y0M) ? rawSeg.y0M : (Number.isFinite(rawSeg.yM) ? rawSeg.yM : 0);
    const y1M = Number.isFinite(rawSeg.y1M) ? rawSeg.y1M : y0M;

    // Register carriageway in scene units on the wrapped RoadClearanceIndex
    this.roadIndex.addRoadSegment(
      metersToSceneXZ(rawSeg.x0),
      metersToSceneXZ(rawSeg.z0),
      metersToSceneXZ(rawSeg.x1),
      metersToSceneXZ(rawSeg.z1),
      terrainElevMetersToSceneY(y0M),
      terrainElevMetersToSceneY(y1M),
      metersToSceneXZ(carriagewayHalfWM),
      Boolean(rawSeg.isBridge)
    );

    const partId = rawSeg.partId || rawSeg.id || `road:${idx}`;
    const carriagewayPoly = Array.isArray(rawSeg.polygon) && rawSeg.polygon.length >= 3
      ? ensureCcwPolygon(rawSeg.polygon)
      : buildSegmentStripPolygon(rawSeg.x0, rawSeg.z0, rawSeg.x1, rawSeg.z1, -carriagewayHalfWM, carriagewayHalfWM);
    const totalRoadPoly = buildSegmentStripPolygon(
      rawSeg.x0,
      rawSeg.z0,
      rawSeg.x1,
      rawSeg.z1,
      -totalHalfWM,
      totalHalfWM
    );
    const leftSidewalkPoly =
      sidewalkWidthM > 1e-4
        ? buildSegmentStripPolygon(rawSeg.x0, rawSeg.z0, rawSeg.x1, rawSeg.z1, carriagewayHalfWM, totalHalfWM)
        : [];
    const rightSidewalkPoly =
      sidewalkWidthM > 1e-4
        ? buildSegmentStripPolygon(rawSeg.x0, rawSeg.z0, rawSeg.x1, rawSeg.z1, -totalHalfWM, -carriagewayHalfWM)
        : [];

    const entry = {
      ...rawSeg,
      partId,
      tier,
      y0M,
      y1M,
      carriagewayHalfWM,
      sidewalkWidthM,
      totalHalfWM,
      carriagewayPoly,
      totalRoadPoly,
      leftSidewalkPoly,
      rightSidewalkPoly,
      bounds: polygonBounds(totalRoadPoly.length >= 3 ? totalRoadPoly : carriagewayPoly)
    };
    this.metricRoads.push(entry);
    return entry;
  }

  /**
   * Explicit meter -> scene-unit call into `RoadClearanceIndex.isColumnClearOfRoads`.
   */
  isColumnClearOfRoadsM(xM, zM, radiusM, yBotM, yTopM) {
    return this.roadIndex.isColumnClearOfRoads(
      metersToSceneXZ(xM),
      metersToSceneXZ(zM),
      metersToSceneXZ(radiusM),
      terrainElevMetersToSceneY(yBotM),
      terrainElevMetersToSceneY(yTopM)
    );
  }

  /**
   * Explicit meter -> scene-unit call into `RoadClearanceIndex.maxRoadYUnderSegment`,
   * converting the returned scene Y back to physical elevation meters.
   */
  maxRoadYUnderSegmentM(x0M, z0M, x1M, z1M, padM = 3.0) {
    const rawY = this.roadIndex.maxRoadYUnderSegment(
      metersToSceneXZ(x0M),
      metersToSceneXZ(z0M),
      metersToSceneXZ(x1M),
      metersToSceneXZ(z1M),
      metersToSceneXZ(padM)
    );
    return Number.isFinite(rawY) ? sceneYToTerrainElevMeters(rawY) : -Infinity;
  }

  /**
   * Converts any scene-unit XZ coordinate back to meters (explicit inverse helper).
   */
  sceneXZToMeters(u) {
    return sceneXZToMeters(u);
  }
}

export function evalRoadSurfaceYM(road, px, pz) {
  if (typeof road.elevationAt === 'function') {
    const v = road.elevationAt(px, pz);
    if (Number.isFinite(v)) return v;
  }
  const dx = road.x1 - road.x0;
  const dz = road.z1 - road.z0;
  const lenSq = dx * dx + dz * dz;
  if (lenSq < 1e-8) return road.y0M ?? 0;
  let t = ((px - road.x0) * dx + (pz - road.z0) * dz) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const y0 = Number.isFinite(road.y0M) ? road.y0M : 0;
  const y1 = Number.isFinite(road.y1M) ? road.y1M : y0;
  return y0 + (y1 - y0) * t;
}

export function evalBeamSoffitYM(beam, px, pz) {
  if (typeof beam.soffitAt === 'function') {
    const v = beam.soffitAt(px, pz);
    if (Number.isFinite(v)) return v;
  }
  if (
    Number.isFinite(beam.soffitY0M) &&
    Number.isFinite(beam.soffitY1M) &&
    Number.isFinite(beam.x0) &&
    Number.isFinite(beam.x1)
  ) {
    const dx = beam.x1 - beam.x0;
    const dz = beam.z1 - beam.z0;
    const lenSq = dx * dx + dz * dz;
    const t = lenSq < 1e-8 ? 0 : Math.max(0, Math.min(1, ((px - beam.x0) * dx + (pz - beam.z0) * dz) / lenSq));
    return beam.soffitY0M + (beam.soffitY1M - beam.soffitY0M) * t;
  }
  return Number.isFinite(beam.soffitYM) ? beam.soffitYM : (Number.isFinite(beam.bottomM) ? beam.bottomM : 0);
}

// ---------------------------------------------------------------------------
// Check (a): Grounded Pillar Feet vs Roads, Sidewalks, Intersections & Plazas
// ---------------------------------------------------------------------------

function buildIntersectionsFromRoads(metricRoads) {
  if (!metricRoads || metricRoads.length < 2) return [];
  const raw = metricRoads.map(r => ({
    x0: r.x0,
    z0: r.z0,
    x1: r.x1,
    z1: r.z1,
    tier: r.tier
  }));
  const planar = planarizeRoadSegments(raw);
  const out = [];
  for (let i = 0; i < planar.nodes.length; i++) {
    const nd = planar.nodes[i];
    if (!nd || !Array.isArray(nd.arms) || nd.arms.length < 3) continue;
    let maxHalfW = 3.4;
    for (const arm of nd.arms) {
      const hw = arm.totalHalfW ?? tierHalfWidthsM(arm.tier ?? 1).total;
      if (hw > maxHalfW) maxHalfW = hw;
    }
    const radiusM = maxHalfW + 1.0;
    out.push({
      partId: `intersection:node:${i}`,
      x: nd.x,
      z: nd.z,
      radiusM,
      polygon: buildRegularPolygon(nd.x, nd.z, radiusM, 12)
    });
  }
  return out;
}

export function checkPillarRoadPlazaClearance({
  pillars = [],
  roads = [],
  sidewalks = [],
  intersections = null,
  plazas = [],
  roadAdapter = null,
  minHorizontalGapM = 0.0,
  toleranceM = DEFAULT_TOLERANCE_M,
  deriveIntersections = true
} = {}) {
  const adapter = roadAdapter || new MetricRoadClearanceAdapter();
  if (!roadAdapter) {
    for (let i = 0; i < roads.length; i++) {
      adapter.addRoadSegmentM(roads[i], i);
    }
  }
  const metricRoads = adapter.metricRoads;

  // Build unified list of forbidden street-level surfaces for grounded pillar feet
  const surfaces = [];
  for (const r of metricRoads) {
    if (r.carriagewayPoly.length >= 3) {
      surfaces.push({
        partId: `${r.partId}:carriageway`,
        rawPartId: r.partId,
        surfaceType: 'carriageway',
        road: r,
        polygon: r.carriagewayPoly,
        bounds: polygonBounds(r.carriagewayPoly),
        connections: r.connections
      });
    }
    if (r.leftSidewalkPoly.length >= 3) {
      surfaces.push({
        partId: `${r.partId}:sidewalk_l`,
        rawPartId: r.partId,
        surfaceType: 'sidewalk',
        road: r,
        polygon: r.leftSidewalkPoly,
        bounds: polygonBounds(r.leftSidewalkPoly),
        connections: r.connections
      });
    }
    if (r.rightSidewalkPoly.length >= 3) {
      surfaces.push({
        partId: `${r.partId}:sidewalk_r`,
        rawPartId: r.partId,
        surfaceType: 'sidewalk',
        road: r,
        polygon: r.rightSidewalkPoly,
        bounds: polygonBounds(r.rightSidewalkPoly),
        connections: r.connections
      });
    }
  }

  for (let i = 0; i < sidewalks.length; i++) {
    const sw = sidewalks[i];
    const poly = normalizeMetricPolygon(sw, 'station');
    if (poly.length < 3) continue;
    surfaces.push({
      partId: sw.partId || sw.id || `sidewalk:${i}`,
      rawPartId: sw.partId || sw.id || `sidewalk:${i}`,
      surfaceType: 'sidewalk',
      polygon: poly,
      bounds: polygonBounds(poly),
      connections: sw.connections
    });
  }

  const resolvedIntersections = Array.isArray(intersections)
    ? intersections
    : deriveIntersections
      ? buildIntersectionsFromRoads(metricRoads)
      : [];

  for (let i = 0; i < resolvedIntersections.length; i++) {
    const ix = resolvedIntersections[i];
    const poly = normalizeMetricPolygon(ix, 'station');
    if (poly.length < 3) continue;
    surfaces.push({
      partId: ix.partId || ix.id || `intersection:${i}`,
      rawPartId: ix.partId || ix.id || `intersection:${i}`,
      surfaceType: 'intersection',
      polygon: poly,
      bounds: polygonBounds(poly),
      connections: ix.connections
    });
  }

  for (let i = 0; i < plazas.length; i++) {
    const pl = plazas[i];
    const poly = normalizeMetricPolygon(pl, 'station');
    if (poly.length < 3) continue;
    surfaces.push({
      partId: pl.partId || pl.id || `plaza:${i}`,
      rawPartId: pl.partId || pl.id || `plaza:${i}`,
      surfaceType: 'plaza',
      polygon: poly,
      bounds: polygonBounds(poly),
      connections: pl.connections
    });
  }

  const results = [];
  const violations = [];
  let worstClearanceM = Infinity;
  let worstLocation = null;
  let worstPartId = null;

  for (let pi = 0; pi < pillars.length; pi++) {
    const pillar = pillars[pi];
    if (!pillar) continue;
    const partId = pillar.partId || pillar.id || `pillar:${pi}`;
    const poly = normalizeMetricPolygon(pillar, 'station');
    if (poly.length < 3) continue;
    const pBounds = polygonBounds(poly);
    const pCenter = Number.isFinite(pillar.x) && Number.isFinite(pillar.z)
      ? { x: pillar.x, z: pillar.z }
      : polygonCentroid(poly);
    const pRadiusM = Number.isFinite(pillar.radiusM)
      ? pillar.radiusM
      : Math.hypot((pBounds.maxX - pBounds.minX) * 0.5, (pBounds.maxZ - pBounds.minZ) * 0.5);
    const yBotM = Number.isFinite(pillar.yBotM) ? pillar.yBotM : (Number.isFinite(pillar.bottomM) ? pillar.bottomM : -1.0);
    const yTopM = Number.isFinite(pillar.yTopM) ? pillar.yTopM : (Number.isFinite(pillar.topM) ? pillar.topM : 6.0);

    // Cross-check carriageway via explicit scene-unit adapter over RoadClearanceIndex
    const roadIndexClear = adapter.isColumnClearOfRoadsM(pCenter.x, pCenter.z, pRadiusM, yBotM, yTopM);

    let pillarBestClearanceM = Infinity;
    let pillarWorstLoc = pCenter;
    let pillarWorstTarget = null;
    let pillarWorstSurfaceType = null;
    let pillarViolated = false;

    for (let si = 0; si < surfaces.length; si++) {
      const surf = surfaces[si];
      // Fast AABB prune when we only need violations or tight clearances
      const pad = Math.max(25, minHorizontalGapM + 5);
      if (
        pBounds.maxX + pad < surf.bounds.minX ||
        pBounds.minX - pad > surf.bounds.maxX ||
        pBounds.maxZ + pad < surf.bounds.minZ ||
        pBounds.minZ - pad > surf.bounds.maxZ
      ) {
        continue;
      }

      // Skip grounded check if pillar bottom is clearly elevated above road surface
      if (surf.road) {
        const roadYM = evalRoadSurfaceYM(surf.road, pCenter.x, pCenter.z);
        if (yBotM > roadYM + 2.0) continue;
      }

      const res = computeConvexPolyClearanceM(poly, surf.polygon, toleranceM);
      const signedGap = res.signedClearanceM;

      // Check explicit allowed connection exception (e.g. declared plaza plinth / canopy joint)
      const conn = res.overlaps || signedGap < minHorizontalGapM - toleranceM
        ? (findAllowedConnection(pillar, surf, res.overlapPolygon, Math.max(0, res.satDepthM), toleranceM) ||
          findAllowedConnection(pillar, { partId: surf.rawPartId, connections: surf.connections }, res.overlapPolygon, Math.max(0, res.satDepthM), toleranceM))
        : null;

      if (conn) {
        results.push({
          partId,
          targetPartId: surf.partId,
          surfaceType: surf.surfaceType,
          status: 'allow',
          conflictType: 'allowed_connection',
          clearanceM: signedGap,
          overlapAreaM2: res.overlapAreaM2,
          worstLocation: res.worstPoint,
          connectionException: conn,
          roadIndexClear
        });
        continue;
      }

      if (signedGap < pillarBestClearanceM) {
        pillarBestClearanceM = signedGap;
        pillarWorstLoc = res.worstPoint;
        pillarWorstTarget = surf.partId;
        pillarWorstSurfaceType = surf.surfaceType;
      }

      const isViolation = res.overlaps || signedGap < minHorizontalGapM - toleranceM;
      if (isViolation) {
        pillarViolated = true;
        const v = {
          check: 'pillarClearance',
          partId,
          targetPartId: surf.partId,
          surfaceType: surf.surfaceType,
          clearanceM: signedGap,
          requiredM: minHorizontalGapM,
          overlapAreaM2: res.overlapAreaM2,
          worstLocation: res.worstPoint,
          roadIndexClear,
          reason: res.overlaps
            ? `Grounded pillar "${partId}" intersects ${surf.surfaceType} "${surf.partId}" (depth ${res.satDepthM.toFixed(3)}m, area ${res.overlapAreaM2.toFixed(2)}m²)`
            : `Grounded pillar "${partId}" violates ${surf.surfaceType} "${surf.partId}" horizontal clearance (${signedGap.toFixed(3)}m < ${minHorizontalGapM.toFixed(3)}m)`
        };
        violations.push(v);
        results.push({ ...v, status: 'reject', conflictType: res.overlaps ? 'pillar_surface_intrusion' : 'pillar_setback_violation' });
      }
    }

    if (!pillarViolated) {
      results.push({
        partId,
        targetPartId: pillarWorstTarget,
        surfaceType: pillarWorstSurfaceType,
        status: 'allow',
        conflictType: 'clear',
        clearanceM: Number.isFinite(pillarBestClearanceM) ? pillarBestClearanceM : null,
        overlapAreaM2: 0,
        worstLocation: pillarWorstLoc,
        roadIndexClear
      });
    }

    if (pillarBestClearanceM < worstClearanceM) {
      worstClearanceM = pillarBestClearanceM;
      worstLocation = pillarWorstLoc;
      worstPartId = partId;
    }
  }

  return {
    ok: violations.length === 0,
    checkedCount: pillars.length,
    surfaceCount: surfaces.length,
    violationCount: violations.length,
    worstClearanceM: Number.isFinite(worstClearanceM) ? worstClearanceM : null,
    worstLocation,
    worstPartId,
    violations,
    results,
    roadAdapterMeta: adapter.getScaleMetadata()
  };
}

// ---------------------------------------------------------------------------
// Check (b): Beam Soffit vs Sloped Road Surface Minimum Headroom
// ---------------------------------------------------------------------------

function collectInteriorAndVertexSamples(overlapPoly, road, sampleSpacingM = 1.0) {
  const pts = [];
  for (let i = 0; i < overlapPoly.length; i++) {
    const a = overlapPoly[i];
    const b = overlapPoly[(i + 1) % overlapPoly.length];
    pts.push([a[0], a[1]]);
    pts.push([(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5]);
  }
  const c = polygonCentroid(overlapPoly);
  pts.push([c.x, c.z]);

  // Sample densely along road centerline projected inside the overlap polygon
  const dx = road.x1 - road.x0;
  const dz = road.z1 - road.z0;
  const segLen = Math.hypot(dx, dz);
  if (segLen > 1e-4) {
    const steps = Math.min(80, Math.max(4, Math.ceil(segLen / Math.max(0.5, sampleSpacingM))));
    for (let k = 0; k <= steps; k++) {
      const t = k / steps;
      const px = road.x0 + dx * t;
      const pz = road.z0 + dz * t;
      if (isPointInConvexPolygon(px, pz, overlapPoly, 1e-4)) {
        pts.push([px, pz]);
      }
    }
  }

  // Interior grid samples covering non-linear slope variations across the overlap polygon
  const b = polygonBounds(overlapPoly);
  const spanX = b.maxX - b.minX;
  const spanZ = b.maxZ - b.minZ;
  const effStep = Math.max(sampleSpacingM, Math.max(spanX, spanZ) / 20);
  if (effStep > 1e-4 && spanX > 1e-4 && spanZ > 1e-4) {
    for (let x = b.minX + effStep * 0.5; x < b.maxX; x += effStep) {
      for (let z = b.minZ + effStep * 0.5; z < b.maxZ; z += effStep) {
        if (isPointInConvexPolygon(x, z, overlapPoly, 1e-5)) {
          pts.push([x, z]);
        }
      }
    }
  }

  return pts;
}

export function checkBeamRoadHeadroom({
  beams = [],
  roads = [],
  roadAdapter = null,
  minHeadroomM = DEFAULT_MIN_BEAM_HEADROOM_M,
  sampleSpacingM = 1.0,
  toleranceM = DEFAULT_TOLERANCE_M
} = {}) {
  const adapter = roadAdapter || new MetricRoadClearanceAdapter();
  if (!roadAdapter) {
    for (let i = 0; i < roads.length; i++) {
      adapter.addRoadSegmentM(roads[i], i);
    }
  }
  const metricRoads = adapter.metricRoads;

  const results = [];
  const violations = [];
  let worstClearanceM = Infinity;
  let worstLocation = null;
  let worstPartId = null;
  let checkedCrossings = 0;

  for (let bi = 0; bi < beams.length; bi++) {
    const beam = beams[bi];
    if (!beam) continue;
    const partId = beam.partId || beam.id || `beam:${bi}`;
    const beamPoly = normalizeMetricPolygon(beam, 'station');
    if (beamPoly.length < 3) continue;
    const bBounds = polygonBounds(beamPoly);

    for (let ri = 0; ri < metricRoads.length; ri++) {
      const road = metricRoads[ri];
      const roadPoly = road.totalRoadPoly.length >= 3 ? road.totalRoadPoly : road.carriagewayPoly;
      if (roadPoly.length < 3) continue;

      if (
        bBounds.maxX < road.bounds.minX ||
        bBounds.minX > road.bounds.maxX ||
        bBounds.maxZ < road.bounds.minZ ||
        bBounds.minZ > road.bounds.maxZ
      ) {
        continue;
      }

      const clipped = clipConvexPolygons(beamPoly, roadPoly);
      if (clipped.polygon.length < 3 || clipped.areaM2 <= 1e-6) continue;

      // Check explicit allowed connection joint (e.g. intentional grade ramp join)
      const conn = findAllowedConnection(beam, road, clipped.polygon, 0, toleranceM);
      if (conn) {
        results.push({
          partId,
          roadPartId: road.partId,
          status: 'allow',
          conflictType: 'allowed_connection',
          overlapAreaM2: clipped.areaM2,
          minHeadroomM: null,
          requiredHeadroomM: minHeadroomM,
          connectionException: conn,
          worstLocation: polygonCentroid(clipped.polygon)
        });
        continue;
      }

      checkedCrossings++;
      const samples = collectInteriorAndVertexSamples(clipped.polygon, road, sampleSpacingM);
      let minHead = Infinity;
      let worstPt = null;

      for (let si = 0; si < samples.length; si++) {
        const [px, pz] = samples[si];
        const roadSurfaceYM = evalRoadSurfaceYM(road, px, pz);
        const beamSoffitYM = evalBeamSoffitYM(beam, px, pz);
        const headroomM = beamSoffitYM - roadSurfaceYM;
        if (headroomM < minHead) {
          minHead = headroomM;
          worstPt = { x: px, z: pz, roadSurfaceYM, beamSoffitYM };
        }
      }

      // Supplementary check via adapted RoadClearanceIndex along beam centerline if available
      let roadIndexMaxRoadYM = null;
      if (Number.isFinite(beam.x0) && Number.isFinite(beam.x1)) {
        const ry = adapter.maxRoadYUnderSegmentM(beam.x0, beam.z0, beam.x1, beam.z1);
        if (Number.isFinite(ry)) roadIndexMaxRoadYM = ry;
      }

      if (minHead < worstClearanceM) {
        worstClearanceM = minHead;
        worstLocation = worstPt;
        worstPartId = partId;
      }

      const ok = minHead + toleranceM >= minHeadroomM;
      const entry = {
        check: 'beamHeadroom',
        partId,
        roadPartId: road.partId,
        targetPartId: road.partId,
        status: ok ? 'allow' : 'reject',
        conflictType: ok ? 'vertical_separated' : 'beam_headroom_violation',
        clearanceM: minHead,
        minHeadroomM: minHead,
        requiredM: minHeadroomM,
        requiredHeadroomM: minHeadroomM,
        overlapAreaM2: clipped.areaM2,
        sampleCount: samples.length,
        roadIndexMaxRoadYM,
        worstLocation: worstPt,
        reason: ok
          ? `Beam "${partId}" clears sloped road "${road.partId}" by ${minHead.toFixed(3)}m >= ${minHeadroomM.toFixed(2)}m`
          : `Beam "${partId}" soffit headroom ${minHead.toFixed(3)}m < ${minHeadroomM.toFixed(2)}m over road "${road.partId}" at (${worstPt.x.toFixed(1)}, ${worstPt.z.toFixed(1)})`
      };
      results.push(entry);
      if (!ok) violations.push(entry);
    }
  }

  return {
    ok: violations.length === 0,
    checkedCount: beams.length,
    checkedCrossings,
    requiredHeadroomM: minHeadroomM,
    violationCount: violations.length,
    worstClearanceM: Number.isFinite(worstClearanceM) ? worstClearanceM : null,
    worstLocation,
    worstPartId,
    violations,
    results
  };
}

// ---------------------------------------------------------------------------
// Check (c): Station Entrance to Sidewalk/Plaza Walkable Path Connectivity
// ---------------------------------------------------------------------------

class MinHeap {
  constructor() {
    this.items = [];
  }
  get size() {
    return this.items.length;
  }
  push(item) {
    this.items.push(item);
    let i = this.items.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.items[p].f <= this.items[i].f) break;
      const tmp = this.items[p];
      this.items[p] = this.items[i];
      this.items[i] = tmp;
      i = p;
    }
  }
  pop() {
    const top = this.items[0];
    const last = this.items.pop();
    if (this.items.length > 0) {
      this.items[0] = last;
      let i = 0;
      const n = this.items.length;
      while (true) {
        let best = i;
        const l = i * 2 + 1;
        const r = i * 2 + 2;
        if (l < n && this.items[l].f < this.items[best].f) best = l;
        if (r < n && this.items[r].f < this.items[best].f) best = r;
        if (best === i) break;
        const tmp = this.items[i];
        this.items[i] = this.items[best];
        this.items[best] = tmp;
        i = best;
      }
    }
    return top;
  }
}

export function checkEntranceWalkablePaths({
  entrances = [],
  roads = [],
  sidewalks = [],
  plazas = [],
  obstacles = [],
  roadAdapter = null,
  gridStepM = DEFAULT_WALK_GRID_STEP_M,
  pedRadiusM = DEFAULT_PEDESTRIAN_RADIUS_M,
  defaultMaxWalkDistM = DEFAULT_MAX_WALK_DIST_M
} = {}) {
  const adapter = roadAdapter || new MetricRoadClearanceAdapter();
  if (!roadAdapter) {
    for (let i = 0; i < roads.length; i++) {
      adapter.addRoadSegmentM(roads[i], i);
    }
  }

  // Collect all walkable destination surfaces (sidewalks + plazas)
  const walkableTargets = [];
  for (const r of adapter.metricRoads) {
    if (r.leftSidewalkPoly.length >= 3) {
      walkableTargets.push({
        partId: `${r.partId}:sidewalk_l`,
        surfaceType: 'sidewalk',
        polygon: r.leftSidewalkPoly,
        bounds: polygonBounds(r.leftSidewalkPoly)
      });
    }
    if (r.rightSidewalkPoly.length >= 3) {
      walkableTargets.push({
        partId: `${r.partId}:sidewalk_r`,
        surfaceType: 'sidewalk',
        polygon: r.rightSidewalkPoly,
        bounds: polygonBounds(r.rightSidewalkPoly)
      });
    }
  }
  for (let i = 0; i < sidewalks.length; i++) {
    const sw = sidewalks[i];
    const poly = normalizeMetricPolygon(sw, 'station');
    if (poly.length < 3) continue;
    walkableTargets.push({
      partId: sw.partId || sw.id || `sidewalk:${i}`,
      surfaceType: 'sidewalk',
      polygon: poly,
      bounds: polygonBounds(poly)
    });
  }
  for (let i = 0; i < plazas.length; i++) {
    const pl = plazas[i];
    const poly = normalizeMetricPolygon(pl, 'station');
    if (poly.length < 3) continue;
    walkableTargets.push({
      partId: pl.partId || pl.id || `plaza:${i}`,
      surfaceType: 'plaza',
      polygon: poly,
      bounds: polygonBounds(poly)
    });
  }

  const normObstacles = [];
  for (let i = 0; i < obstacles.length; i++) {
    const ob = obstacles[i];
    const poly = normalizeMetricPolygon(ob, ob?.kind === 'building' ? 'building' : 'station');
    if (poly.length < 3) continue;
    normObstacles.push({
      partId: ob.partId || ob.id || `obstacle:${i}`,
      kind: ob.kind || 'obstacle',
      polygon: poly,
      bounds: polygonBounds(poly),
      connections: ob.connections
    });
  }

  const results = [];
  const violations = [];
  let worstClearanceM = Infinity;
  let worstLocation = null;
  let worstPartId = null;

  const DIRS = [
    [1, 0, 1],
    [-1, 0, 1],
    [0, 1, 1],
    [0, -1, 1],
    [1, 1, Math.SQRT2],
    [1, -1, Math.SQRT2],
    [-1, 1, Math.SQRT2],
    [-1, -1, Math.SQRT2]
  ];

  for (let ei = 0; ei < entrances.length; ei++) {
    const ent = entrances[ei];
    if (!ent || !Number.isFinite(ent.x) || !Number.isFinite(ent.z)) continue;
    const partId = ent.partId || ent.id || `entrance:${ei}`;
    const maxWalkM = Number.isFinite(ent.maxWalkDistM) ? ent.maxWalkDistM : defaultMaxWalkDistM;
    const effPedRad = Number.isFinite(ent.pedRadiusM) ? ent.pedRadiusM : pedRadiusM;
    const effStep = Math.max(0.5, Number.isFinite(ent.gridStepM) ? ent.gridStepM : gridStepM);
    const ignoreSet = new Set(ent.ignoreObstaclePartIds || []);
    if (Array.isArray(ent.connections)) {
      for (const c of ent.connections) {
        if (c && c.targetPartId) ignoreSet.add(c.targetPartId);
      }
    }

    const sx = ent.x;
    const sz = ent.z;
    const searchRad = Math.min(maxWalkM, 120);

    // Filter local targets and obstacles within search radius
    const localTargets = walkableTargets.filter(t => {
      if (Array.isArray(ent.targetSidewalkIds) && ent.targetSidewalkIds.length > 0) {
        if (!ent.targetSidewalkIds.includes(t.partId)) return false;
      }
      return !(
        t.bounds.maxX < sx - searchRad - 4 ||
        t.bounds.minX > sx + searchRad + 4 ||
        t.bounds.maxZ < sz - searchRad - 4 ||
        t.bounds.minZ > sz + searchRad + 4
      );
    });

    const localObstacles = normObstacles.filter(o => {
      if (ignoreSet.has(o.partId)) return false;
      return !(
        o.bounds.maxX < sx - searchRad - effPedRad - 4 ||
        o.bounds.minX > sx + searchRad + effPedRad + 4 ||
        o.bounds.maxZ < sz - searchRad - effPedRad - 4 ||
        o.bounds.minZ > sz + searchRad + effPedRad + 4
      );
    });

    // Helper: clearance from point (px, pz) to nearest local solid obstacle
    const evalObstacleClearance = (px, pz) => {
      let bestDist = Infinity;
      let nearestId = null;
      for (let oi = 0; oi < localObstacles.length; oi++) {
        const o = localObstacles[oi];
        if (
          px < o.bounds.minX - bestDist ||
          px > o.bounds.maxX + bestDist ||
          pz < o.bounds.minZ - bestDist ||
          pz > o.bounds.maxZ + bestDist
        ) {
          continue;
        }
        const d = pointToConvexPolygonDistM(px, pz, o.polygon);
        if (d < bestDist) {
          bestDist = d;
          nearestId = o.partId;
        }
      }
      return { distM: bestDist, obstaclePartId: nearestId };
    };

    const findGoalTargetAt = (px, pz, tolM) => {
      for (let ti = 0; ti < localTargets.length; ti++) {
        const t = localTargets[ti];
        if (
          px < t.bounds.minX - tolM ||
          px > t.bounds.maxX + tolM ||
          pz < t.bounds.minZ - tolM ||
          pz > t.bounds.maxZ + tolM
        ) {
          continue;
        }
        if (pointToConvexPolygonDistM(px, pz, t.polygon) <= tolM) {
          return t;
        }
      }
      return null;
    };

    if (localTargets.length === 0) {
      const v = {
        check: 'entranceWalkability',
        partId,
        targetPartId: null,
        status: 'reject',
        conflictType: 'isolated_entrance',
        reachable: false,
        pathLengthM: Infinity,
        clearanceM: -1,
        requiredM: effPedRad,
        blockingObstaclePartId: null,
        worstLocation: { x: sx, z: sz },
        reason: `Station entrance "${partId}" has no sidewalk or plaza within ${maxWalkM.toFixed(1)}m`
      };
      violations.push(v);
      results.push(v);
      if (-1 < worstClearanceM) {
        worstClearanceM = -1;
        worstLocation = { x: sx, z: sz };
        worstPartId = partId;
      }
      continue;
    }

    // Check if entrance start itself is blocked
    const startObs = evalObstacleClearance(sx, sz);
    if (startObs.distM < effPedRad - 1e-4) {
      const clearanceM = startObs.distM - effPedRad;
      const v = {
        check: 'entranceWalkability',
        partId,
        targetPartId: startObs.obstaclePartId,
        status: 'reject',
        conflictType: 'entrance_blocked',
        reachable: false,
        pathLengthM: Infinity,
        clearanceM,
        requiredM: effPedRad,
        blockingObstaclePartId: startObs.obstaclePartId,
        worstLocation: { x: sx, z: sz },
        reason: `Station entrance "${partId}" threshold is blocked by obstacle "${startObs.obstaclePartId}" (clearance ${startObs.distM.toFixed(2)}m < ${effPedRad.toFixed(2)}m)`
      };
      violations.push(v);
      results.push(v);
      if (clearanceM < worstClearanceM) {
        worstClearanceM = clearanceM;
        worstLocation = { x: sx, z: sz };
        worstPartId = partId;
      }
      continue;
    }

    // Build local grid centered on (sx, sz)
    const halfN = Math.min(80, Math.max(8, Math.ceil(searchRad / effStep)));
    const gridW = halfN * 2 + 1;
    const totalCells = gridW * gridW;
    const blocked = new Uint8Array(totalCells); // 0 = unknown, 1 = free, 2 = blocked
    const cellToWorld = (gx, gz) => [sx + (gx - halfN) * effStep, sz + (gz - halfN) * effStep];
    const isCellFree = (gx, gz) => {
      if (gx < 0 || gx >= gridW || gz < 0 || gz >= gridW) return false;
      const idx = gz * gridW + gx;
      if (blocked[idx] !== 0) return blocked[idx] === 1;
      const [wx, wz] = cellToWorld(gx, gz);
      const c = evalObstacleClearance(wx, wz);
      const ok = c.distM >= effPedRad - 1e-4;
      blocked[idx] = ok ? 1 : 2;
      return ok;
    };

    const distArr = new Float64Array(totalCells);
    distArr.fill(Infinity);
    const parentArr = new Int32Array(totalCells);
    parentArr.fill(-1);

    const startIdx = halfN * gridW + halfN;
    blocked[startIdx] = 1;
    distArr[startIdx] = 0;

    const heap = new MinHeap();
    heap.push({ idx: startIdx, gx: halfN, gz: halfN, f: 0 });

    let foundIdx = -1;
    let foundTarget = null;
    const goalTolM = effStep * 0.65;

    while (heap.size > 0) {
      const cur = heap.pop();
      if (cur.f > distArr[cur.idx] + 1e-9) continue;
      if (cur.f > maxWalkM) break;

      const [wx, wz] = cellToWorld(cur.gx, cur.gz);
      const hitGoal = findGoalTargetAt(wx, wz, goalTolM);
      if (hitGoal) {
        foundIdx = cur.idx;
        foundTarget = hitGoal;
        break;
      }

      for (let d = 0; d < DIRS.length; d++) {
        const dx = DIRS[d][0];
        const dz = DIRS[d][1];
        const nx = cur.gx + dx;
        const nz = cur.gz + dz;
        if (!isCellFree(nx, nz)) continue;
        // Prevent cutting corners through solid obstacles on diagonal moves
        if (dx !== 0 && dz !== 0) {
          if (!isCellFree(cur.gx + dx, cur.gz) || !isCellFree(cur.gx, cur.gz + dz)) continue;
        }
        const nd = cur.f + DIRS[d][2] * effStep;
        if (nd > maxWalkM) continue;
        const nIdx = nz * gridW + nx;
        if (nd < distArr[nIdx]) {
          distArr[nIdx] = nd;
          parentArr[nIdx] = cur.idx;
          heap.push({ idx: nIdx, gx: nx, gz: nz, f: nd });
        }
      }
    }

    if (foundIdx >= 0 && foundTarget) {
      // Reconstruct path and measure minimum lateral clearance along the unobstructed corridor
      const path = [];
      let cur = foundIdx;
      let minCorrClear = Infinity;
      let pinchLoc = { x: sx, z: sz };
      while (cur >= 0) {
        const gx = cur % gridW;
        const gz = Math.floor(cur / gridW);
        const [wx, wz] = cellToWorld(gx, gz);
        path.push({ x: wx, z: wz });
        const obsC = evalObstacleClearance(wx, wz);
        if (obsC.distM < minCorrClear) {
          minCorrClear = obsC.distM;
          pinchLoc = { x: wx, z: wz };
        }
        cur = parentArr[cur];
      }
      path.reverse();

      const reportedClearance = Number.isFinite(minCorrClear) ? minCorrClear : maxWalkM;
      if (reportedClearance < worstClearanceM) {
        worstClearanceM = reportedClearance;
        worstLocation = pinchLoc;
        worstPartId = partId;
      }

      results.push({
        check: 'entranceWalkability',
        partId,
        targetPartId: foundTarget.partId,
        targetSurfaceType: foundTarget.surfaceType,
        status: 'allow',
        conflictType: 'clear',
        reachable: true,
        pathLengthM: distArr[foundIdx],
        clearanceM: reportedClearance,
        requiredM: effPedRad,
        blockingObstaclePartId: null,
        worstLocation: pinchLoc,
        path
      });
    } else {
      // Unreachable: identify nearest obstacle between entrance and closest walkable target
      let nearestTargetPt = null;
      let bestTargetD = Infinity;
      for (const t of localTargets) {
        const tc = polygonCentroid(t.polygon);
        const d = Math.hypot(tc.x - sx, tc.z - sz);
        if (d < bestTargetD) {
          bestTargetD = d;
          nearestTargetPt = tc;
        }
      }
      let blockingId = null;
      let blockPoint = { x: sx, z: sz };
      if (nearestTargetPt && localObstacles.length > 0) {
        const steps = Math.max(8, Math.ceil(bestTargetD / 1.0));
        for (let k = 1; k <= steps; k++) {
          const frac = k / steps;
          const px = sx + (nearestTargetPt.x - sx) * frac;
          const pz = sz + (nearestTargetPt.z - sz) * frac;
          const c = evalObstacleClearance(px, pz);
          if (c.distM < effPedRad) {
            blockingId = c.obstaclePartId;
            blockPoint = { x: px, z: pz };
            break;
          }
        }
      }
      if (!blockingId && startObs.obstaclePartId) {
        blockingId = startObs.obstaclePartId;
      }

      const v = {
        check: 'entranceWalkability',
        partId,
        targetPartId: blockingId,
        status: 'reject',
        conflictType: blockingId ? 'entrance_blocked' : 'isolated_entrance',
        reachable: false,
        pathLengthM: Infinity,
        clearanceM: 0,
        requiredM: effPedRad,
        blockingObstaclePartId: blockingId,
        worstLocation: blockPoint,
        reason: blockingId
          ? `Station entrance "${partId}" has no walkable path to any sidewalk/plaza within ${maxWalkM.toFixed(1)}m (blocked by "${blockingId}")`
          : `Station entrance "${partId}" is isolated from sidewalks/plazas beyond ${maxWalkM.toFixed(1)}m`
      };
      violations.push(v);
      results.push(v);
      if (0 < worstClearanceM) {
        worstClearanceM = 0;
        worstLocation = blockPoint;
        worstPartId = partId;
      }
    }
  }

  return {
    ok: violations.length === 0,
    checkedCount: entrances.length,
    walkableTargetCount: walkableTargets.length,
    violationCount: violations.length,
    worstClearanceM: Number.isFinite(worstClearanceM) ? worstClearanceM : null,
    worstLocation,
    worstPartId,
    violations,
    results
  };
}

// ---------------------------------------------------------------------------
// Unified Station-Street Clearance Auditor
// ---------------------------------------------------------------------------

export function auditStationClearance(scene = {}, options = {}) {
  const {
    pillars = [],
    beams = [],
    entrances = [],
    roads = [],
    sidewalks = [],
    intersections = null,
    plazas = [],
    obstacles = []
  } = scene;

  const roadAdapter = options.roadAdapter || new MetricRoadClearanceAdapter();
  if (!options.roadAdapter) {
    for (let i = 0; i < roads.length; i++) {
      roadAdapter.addRoadSegmentM(roads[i], i);
    }
  }

  const pillarClearance = checkPillarRoadPlazaClearance({
    pillars,
    roads,
    sidewalks,
    intersections,
    plazas,
    roadAdapter,
    minHorizontalGapM: options.minPillarRoadGapM ?? 0.0,
    toleranceM: options.toleranceM ?? DEFAULT_TOLERANCE_M,
    deriveIntersections: options.deriveIntersections !== false
  });

  const beamHeadroom = checkBeamRoadHeadroom({
    beams,
    roads,
    roadAdapter,
    minHeadroomM: options.minHeadroomM ?? DEFAULT_MIN_BEAM_HEADROOM_M,
    sampleSpacingM: options.beamSampleSpacingM ?? 1.0,
    toleranceM: options.toleranceM ?? DEFAULT_TOLERANCE_M
  });

  const entranceWalkability = checkEntranceWalkablePaths({
    entrances,
    roads,
    sidewalks,
    plazas,
    obstacles: [...obstacles, ...pillars],
    roadAdapter,
    gridStepM: options.walkGridStepM ?? DEFAULT_WALK_GRID_STEP_M,
    pedRadiusM: options.pedRadiusM ?? DEFAULT_PEDESTRIAN_RADIUS_M,
    defaultMaxWalkDistM: options.defaultMaxWalkDistM ?? DEFAULT_MAX_WALK_DIST_M
  });

  const violations = [
    ...pillarClearance.violations,
    ...beamHeadroom.violations,
    ...entranceWalkability.violations
  ];

  return {
    ok: violations.length === 0,
    units: {
      horizontal: 'meters',
      vertical: 'meters',
      roadIndexAdapter: roadAdapter.getScaleMetadata()
    },
    checks: {
      pillarClearance,
      beamHeadroom,
      entranceWalkability
    },
    violations,
    summary: {
      totalViolations: violations.length,
      pillarViolations: pillarClearance.violationCount,
      beamHeadroomViolations: beamHeadroom.violationCount,
      entranceWalkabilityViolations: entranceWalkability.violationCount
    }
  };
}

// ---------------------------------------------------------------------------
// Real-World Extractor (e.g. Harumi Central / ST-01 from seed 202618)
// ---------------------------------------------------------------------------

/**
 * Extracts a lightweight physical station-street audit scene around a real station from
 * an audit world created via `createAuditWorld(cfg, { includeUrban: true })`.
 */
export function extractStationClearanceSceneFromWorld(world, options = {}) {
  const {
    stationId = null,
    stationName = null,
    radiusM = 200,
    chunkSizeM = 5000,
    deckThicknessM = 1.1
  } = options;

  const st = world.stations.find(s =>
    (stationId && s.id === stationId) ||
    (stationName && s.name === stationName)
  ) || world.stations[0];

  if (!st) {
    throw new Error('No station found in audit world');
  }

  const urbanData = world.urbanData;
  if (!urbanData) {
    throw new Error('world.urbanData is required; create world with { includeUrban: true }');
  }

  const sampleTerrain = (x, z) => world.terrain.sampleElevationWorld(x, z);

  // Gather nearby roads from global avenues/highways and local chunk streets
  const cx = Math.floor(st.x / chunkSizeM);
  const cz = Math.floor(st.z / chunkSizeM);
  const chunkRoadState = urbanData.ensureChunkRoads(cx, cz, chunkSizeM);
  const chunkBldgState = urbanData.ensureChunkBuildingsAndTrees(cx, cz, chunkSizeM);

  const rawRoadLists = [
    ...(urbanData.highways || []),
    ...(urbanData.avenues || []),
    ...(chunkRoadState.localStreets || [])
  ];

  const roads = [];
  for (let i = 0; i < rawRoadLists.length; i++) {
    const r = rawRoadLists[i];
    if (!r) continue;
    const midX = (r.x0 + r.x1) * 0.5;
    const midZ = (r.z0 + r.z1) * 0.5;
    if (Math.hypot(midX - st.x, midZ - st.z) > radiusM + 60) continue;
    const tier = r.tier ?? (r.isHighway ? 3 : r.isArterial ? 2 : 1);
    const spec = tierHalfWidthsM(tier);
    roads.push({
      partId: `${r.kind || 'road'}:${r.stationId || 'global'}:${i}`,
      x0: r.x0,
      z0: r.z0,
      x1: r.x1,
      z1: r.z1,
      y0M: sampleTerrain(r.x0, r.z0),
      y1M: sampleTerrain(r.x1, r.z1),
      tier,
      carriagewayHalfWM: spec.asph,
      sidewalkWidthM: spec.sw,
      totalHalfWM: spec.total,
      elevationAt: (px, pz) => sampleTerrain(px, pz)
    });
  }

  // Extract elevated station complex beams/decks and terminal entrance(s)
  const beams = [];
  const pillars = [];
  const entrances = [];
  const obstacles = [];

  const stationStructs = (urbanData.stationStructures || []).filter(s => s && s.stationId === st.id);
  for (let si = 0; si < stationStructs.length; si++) {
    const s = stationStructs[si];
    if (s.kind === 'station_complex') {
      const arms = Array.isArray(s.arms) ? s.arms : [];
      for (let ai = 0; ai < arms.length; ai++) {
        const arm = arms[ai];
        if (!arm || !arm.isElevated) continue;
        const ux = Math.sin(arm.angle);
        const uz = Math.cos(arm.angle);
        const cxArm = s.x + ux * (arm.lenM * 0.5);
        const czArm = s.z + uz * (arm.lenM * 0.5);
        const railYM = (s.y ?? st.elevation) + (arm.railRelElevM ?? 5.8);
        const soffitYM = railYM - deckThicknessM;
        beams.push({
          partId: `station:${st.id}:complex:${si}:arm:${ai}:deck`,
          stationId: st.id,
          x: cxArm,
          z: czArm,
          x0: s.x,
          z0: s.z,
          x1: s.x + ux * arm.lenM,
          z1: s.z + uz * arm.lenM,
          w: arm.widthM,
          d: arm.lenM,
          angle: arm.angle,
          kind: 'station',
          soffitYM,
          topYM: railYM
        });
      }
    } else if (s.kind === 'terminal') {
      const termPartId = `station:${st.id}:terminal:${si}`;
      obstacles.push({
        partId: termPartId,
        kind: 'station',
        x: s.x,
        z: s.z,
        w: s.w,
        d: s.d,
        angle: s.angle || 0
      });
      // Main entrance sits on the street-facing side of the terminal (away from tracks/station center)
      const dxOut = s.x - st.x;
      const dzOut = s.z - st.z;
      const outLen = Math.hypot(dxOut, dzOut) || 1;
      const outDirX = dxOut / outLen;
      const outDirZ = dzOut / outLen;
      const entDist = s.w * 0.5 + 1.5;
      entrances.push({
        partId: `station:${st.id}:terminal:${si}:entrance`,
        stationId: st.id,
        x: s.x + outDirX * entDist,
        z: s.z + outDirZ * entDist,
        outDirX,
        outDirZ,
        ignoreObstaclePartIds: [termPartId],
        maxWalkDistM: 80
      });
    }
  }

  // Nearby solid buildings as walkable obstacles
  const bldgLists = [
    ...(urbanData.buildings || []),
    ...(chunkBldgState.buildings || [])
  ];
  for (let i = 0; i < bldgLists.length; i++) {
    const b = bldgLists[i];
    if (!b || b.category === 'pier') continue;
    if (Math.hypot(b.x - st.x, b.z - st.z) > radiusM) continue;
    obstacles.push({
      partId: `building:${i}`,
      kind: 'building',
      x: b.x,
      z: b.z,
      w: b.w,
      d: b.d,
      angle: b.angle || 0
    });
  }

  return {
    station: { id: st.id, name: st.name, x: st.x, z: st.z, elevation: st.elevation },
    pillars,
    beams,
    entrances,
    roads,
    sidewalks: [],
    plazas: [],
    obstacles
  };
}
