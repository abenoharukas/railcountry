/**
 * Independent 2D XZ footprint overlap calculations for scene auditing.
 * Uses full width & depth (no 0.90 road-encroachment shrinkage).
 */

export function polySignedArea2D(pts) {
  if (!pts || pts.length < 3) return 0;
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a * 0.5;
}

export function polyArea2D(pts) {
  return Math.abs(polySignedArea2D(pts));
}

export function clipPolyAgainstHalfPlane(poly, ax, az, bx, bz, eps = 1e-9) {
  const out = [];
  const ex = bx - ax;
  const ez = bz - az;
  const inside = (p) => ex * (p[1] - az) - ez * (p[0] - ax) >= -eps;

  for (let i = 0; i < poly.length; i++) {
    const cur = poly[i];
    const prv = poly[(i + poly.length - 1) % poly.length];
    const curIn = inside(cur);
    const prvIn = inside(prv);
    if (curIn !== prvIn) {
      const dx = cur[0] - prv[0];
      const dz = cur[1] - prv[1];
      const denom = ex * dz - ez * dx;
      const t = Math.abs(denom) > 1e-12 ? ((ax - prv[0]) * ez - (az - prv[1]) * ex) / (-denom) : 0.5;
      out.push([prv[0] + dx * t, prv[1] + dz * t]);
    }
    if (curIn) out.push(cur);
  }
  return out;
}

export function clipConvexPolygons(polyA, polyB) {
  if (!polyA || polyA.length < 3 || !polyB || polyB.length < 3) {
    return { polygon: [], areaM2: 0 };
  }
  const sAreaB = polySignedArea2D(polyB);
  if (Math.abs(sAreaB) < 1e-9) {
    return { polygon: [], areaM2: 0 };
  }
  const sAreaA = polySignedArea2D(polyA);
  if (Math.abs(sAreaA) < 1e-9) {
    return { polygon: [], areaM2: 0 };
  }
  const clipB = sAreaB > 0 ? polyB : [...polyB].reverse();
  let res = sAreaA > 0 ? polyA : [...polyA].reverse();
  for (let i = 0; i < clipB.length && res.length >= 3; i++) {
    const a = clipB[i];
    const b = clipB[(i + 1) % clipB.length];
    res = clipPolyAgainstHalfPlane(res, a[0], a[1], b[0], b[1]);
  }
  if (res.length < 3) {
    return { polygon: [], areaM2: 0 };
  }
  const areaM2 = polyArea2D(res);
  return { polygon: res, areaM2 };
}

export function convexPolyOverlapAreaM2(polyA, polyB) {
  return clipConvexPolygons(polyA, polyB).areaM2;
}

/**
 * Build full-size OBB + CCW polygon for a normal building.
 * Normal building local axes (matching urban.js obbToSegDist & RailwayScene):
 *   width axis u = (sin(angle), cos(angle)), half-extent = w / 2
 *   depth axis v = (-cos(angle), sin(angle)), half-extent = d / 2
 */
export function buildBuildingObb(b) {
  const angle = b.angle || 0;
  const sa = Math.sin(angle);
  const ca = Math.cos(angle);
  const hw = (b.w || 0) * 0.5;
  const hd = (b.d || 0) * 0.5;
  const ux = sa;
  const uz = ca;
  const vx = -ca;
  const vz = sa;
  const cx = b.x;
  const cz = b.z;
  const radius = Math.hypot(hw, hd);

  const polygon = [
    [cx - ux * hw - vx * hd, cz - uz * hw - vz * hd],
    [cx + ux * hw - vx * hd, cz + uz * hw - vz * hd],
    [cx + ux * hw + vx * hd, cz + uz * hw + vz * hd],
    [cx - ux * hw + vx * hd, cz - uz * hw + vz * hd]
  ];

  // Ensure positive signed area (CCW in XZ)
  const poly = polySignedArea2D(polygon) >= 0 ? polygon : polygon.reverse();

  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const p of poly) {
    if (p[0] < minX) minX = p[0];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] < minZ) minZ = p[1];
    if (p[1] > maxZ) maxZ = p[1];
  }

  return {
    cx,
    cz,
    w: b.w,
    d: b.d,
    hw,
    hd,
    angle,
    ux,
    uz,
    vx,
    vz,
    radius,
    minX,
    maxX,
    minZ,
    maxZ,
    polygon: poly
  };
}

/**
 * Build full-size OBB for a station structure (terminal or station_complex arm).
 * Station local axes (matching urban.js registerStationBox):
 *   depth axis along (sin(angle), cos(angle)), half-extent = d / 2
 *   width axis perpendicular (-cos(angle), sin(angle)), half-extent = w / 2
 */
export function buildStationObb(s) {
  return buildBuildingObb({
    x: s.x,
    z: s.z,
    w: s.d,
    d: s.w,
    angle: s.angle || 0
  });
}

/**
 * SAT axial penetration depth between two 2D OBBs.
 * Positive => overlap depth in meters; 0 => touching; negative => separating gap.
 */
export function computeObbSatDepthM(obbA, obbB) {
  const dx = obbB.cx - obbA.cx;
  const dz = obbB.cz - obbA.cz;
  const axes = [
    [obbA.ux, obbA.uz],
    [obbA.vx, obbA.vz],
    [obbB.ux, obbB.uz],
    [obbB.vx, obbB.vz]
  ];

  let minOverlap = Infinity;
  for (let i = 0; i < 4; i++) {
    const ax = axes[i][0];
    const az = axes[i][1];
    const centerProj = Math.abs(dx * ax + dz * az);
    const rA = obbA.hw * Math.abs(obbA.ux * ax + obbA.uz * az) + obbA.hd * Math.abs(obbA.vx * ax + obbA.vz * az);
    const rB = obbB.hw * Math.abs(obbB.ux * ax + obbB.uz * az) + obbB.hd * Math.abs(obbB.vx * ax + obbB.vz * az);
    const overlap = rA + rB - centerProj;
    if (overlap < minOverlap) {
      minOverlap = overlap;
    }
  }
  return minOverlap;
}

/**
 * Sweep along X to find all overlapping OBB pairs (counted once per unordered pair).
 * Input entries: array of either raw building objects {x,z,w,d,angle,...} or wrappers { building, ... }.
 */
export function findFootprintOverlaps(entries, options = {}) {
  const {
    satDepthThresholdM = 1e-6,
    areaThresholdM2 = 0.01,
    buildObb = buildBuildingObb
  } = options;

  const items = entries.map((entry, idx) => {
    const raw = entry.building || entry;
    const obb = entry.obb || buildObb(raw);
    return { idx, entry, raw, obb };
  });

  // Sort by x (sweep along x), keeping maxRadius for exact pruning without missing large boxes
  let maxRadius = 0;
  for (let i = 0; i < items.length; i++) {
    if (items[i].obb.radius > maxRadius) maxRadius = items[i].obb.radius;
  }

  items.sort((a, b) => (a.obb.cx - b.obb.cx) || (a.obb.cz - b.obb.cz) || (a.idx - b.idx));

  let candidatePairs = 0;
  const overlaps = [];

  for (let i = 0; i < items.length; i++) {
    const a = items[i];
    const ax = a.obb.cx;
    const az = a.obb.cz;
    const aRad = a.obb.radius;
    const xCut = ax + aRad + maxRadius + satDepthThresholdM;

    for (let j = i + 1; j < items.length; j++) {
      const b = items[j];
      if (b.obb.cx > xCut) break;

      const radSum = aRad + b.obb.radius;
      const dx = b.obb.cx - ax;
      if (dx > radSum) continue;
      const dz = Math.abs(b.obb.cz - az);
      if (dz > radSum) continue;
      if (dx * dx + dz * dz > radSum * radSum) continue;

      candidatePairs++;
      const satDepthM = computeObbSatDepthM(a.obb, b.obb);
      if (satDepthM <= satDepthThresholdM) continue;

      const clipped = clipConvexPolygons(a.obb.polygon, b.obb.polygon);
      overlaps.push({
        a: a.entry,
        b: b.entry,
        obbA: a.obb,
        obbB: b.obb,
        satDepthM,
        areaM2: clipped.areaM2,
        intersectionPolygon: clipped.polygon,
        exceedsAreaThreshold: clipped.areaM2 > areaThresholdM2
      });
    }
  }

  overlaps.sort((p, q) => (q.areaM2 - p.areaM2) || (q.satDepthM - p.satDepthM));

  const areaExceedOverlaps = overlaps.filter(o => o.exceedsAreaThreshold);
  return {
    scannedCount: items.length,
    candidatePairs,
    satDepthThresholdM,
    areaThresholdM2,
    satOverlapCount: overlaps.length,
    areaExceedCount: areaExceedOverlaps.length,
    maxAreaM2: overlaps.length > 0 ? overlaps[0].areaM2 : 0,
    overlaps
  };
}
