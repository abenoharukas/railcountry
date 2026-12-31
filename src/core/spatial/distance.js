/**
 * Pure 2D metric distance & SAT geometry primitives (zero Three.js / scene dependencies).
 * Re-exports segToSegDist from core/roadGraph.js so segment distance lives in one place.
 */

import { segToSegDist, pointToSegProjection } from '../roadGraph.js';

export { segToSegDist, pointToSegProjection };

export function pointToSegDistSq(px, pz, x0, z0, x1, z1) {
  const dx = x1 - x0;
  const dz = z1 - z0;
  const lenSq = dx * dx + dz * dz;
  if (lenSq < 1e-6) {
    const rx = px - x0;
    const rz = pz - z0;
    return rx * rx + rz * rz;
  }
  let t = ((px - x0) * dx + (pz - z0) * dz) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const rx = px - (x0 + dx * t);
  const rz = pz - (z0 + dz * t);
  return rx * rx + rz * rz;
}

export function pointToSegDist(px, pz, x0, z0, x1, z1) {
  return Math.sqrt(pointToSegDistSq(px, pz, x0, z0, x1, z1));
}

/**
 * Exact 2D Euclidean distance from point (px, pz) to an oriented bounding box.
 * Supports both legacy stationBox shape `{ x, z, ux, uz, rx, rz, halfW, halfD }`
 * and B02 footprint shape `{ x, z, widthAxis, depthAxis, halfW, halfD }`.
 */
export function pointToOBBDist(px, pz, box) {
  const dx = px - box.x;
  const dz = pz - box.z;
  let localW;
  let localD;
  if (box.widthAxis && box.depthAxis) {
    localW = dx * box.widthAxis.x + dz * box.widthAxis.z;
    localD = dx * box.depthAxis.x + dz * box.depthAxis.z;
  } else {
    localD = dx * box.ux + dz * box.uz;
    localW = dx * box.rx + dz * box.rz;
  }
  const ex = Math.max(0, Math.abs(localW) - box.halfW);
  const ez = Math.max(0, Math.abs(localD) - box.halfD);
  return Math.hypot(ex, ez);
}

/**
 * Exact 2D Euclidean distance from an oriented rectangle (bx, bz, halfW along (sa, ca), halfD across)
 * to line segment (x0, z0) -> (x1, z1).
 */
export function obbToSegDist(bx, bz, halfW, halfD, sa, ca, x0, z0, x1, z1) {
  const dx0 = x0 - bx;
  const dz0 = z0 - bz;
  const dx1 = x1 - bx;
  const dz1 = z1 - bz;
  const u0 = dx0 * sa + dz0 * ca;
  const v0 = -dx0 * ca + dz0 * sa;
  const u1 = dx1 * sa + dz1 * ca;
  const v1 = -dx1 * ca + dz1 * sa;

  // Liang-Barsky segment-vs-AABB intersection check
  const du = u1 - u0;
  const dv = v1 - v0;
  let tMin = 0;
  let tMax = 1;
  const clip1D = (p, q) => {
    if (Math.abs(p) < 1e-9) return q >= 0;
    const r = q / p;
    if (p < 0) {
      if (r > tMax) return false;
      if (r > tMin) tMin = r;
    } else {
      if (r < tMin) return false;
      if (r < tMax) tMax = r;
    }
    return true;
  };
  if (
    clip1D(-du, u0 + halfW) &&
    clip1D(du, halfW - u0) &&
    clip1D(-dv, v0 + halfD) &&
    clip1D(dv, halfD - v0)
  ) {
    return 0;
  }

  const ptBoxSq = (u, v) => {
    const eu = Math.max(0, Math.abs(u) - halfW);
    const ev = Math.max(0, Math.abs(v) - halfD);
    return eu * eu + ev * ev;
  };
  let bestSq = Math.min(ptBoxSq(u0, v0), ptBoxSq(u1, v1));
  for (const cu of [-halfW, halfW]) {
    for (const cv of [-halfD, halfD]) {
      const d2 = pointToSegDistSq(cu, cv, u0, v0, u1, v1);
      if (d2 < bestSq) bestSq = d2;
    }
  }
  return Math.sqrt(bestSq);
}

/**
 * Signed SAT penetration depth between two B02 footprints in meters.
 * > 0 => overlapping (minimum translation distance along a principal axis)
 * = 0 => touching
 * < 0 => separated along at least one separating axis
 */
export function obbSatDepthM(fpA, fpB) {
  const dx = fpB.x - fpA.x;
  const dz = fpB.z - fpA.z;
  const axes = [fpA.widthAxis, fpA.depthAxis, fpB.widthAxis, fpB.depthAxis];

  let minOverlap = Infinity;
  for (let i = 0; i < 4; i++) {
    const ax = axes[i].x;
    const az = axes[i].z;
    const centerProj = Math.abs(dx * ax + dz * az);
    const rA =
      fpA.halfW * Math.abs(fpA.widthAxis.x * ax + fpA.widthAxis.z * az) +
      fpA.halfD * Math.abs(fpA.depthAxis.x * ax + fpA.depthAxis.z * az);
    const rB =
      fpB.halfW * Math.abs(fpB.widthAxis.x * ax + fpB.widthAxis.z * az) +
      fpB.halfD * Math.abs(fpB.depthAxis.x * ax + fpB.depthAxis.z * az);
    const overlap = rA + rB - centerProj;
    if (overlap < minOverlap) minOverlap = overlap;
  }
  return minOverlap;
}

/**
 * Exact minimum Euclidean edge-to-edge distance between two B02 footprints in meters.
 * Returns 0 if overlapping or touching.
 */
export function obbToObbMinDistM(fpA, fpB) {
  const sat = obbSatDepthM(fpA, fpB);
  if (sat >= 0) return 0;

  let bestSq = Infinity;
  const cA = fpA.corners;
  const cB = fpB.corners;

  for (let i = 0; i < 4; i++) {
    const [px, pz] = cA[i];
    for (let j = 0; j < 4; j++) {
      const e0 = cB[j];
      const e1 = cB[(j + 1) % 4];
      const d2 = pointToSegDistSq(px, pz, e0[0], e0[1], e1[0], e1[1]);
      if (d2 < bestSq) bestSq = d2;
    }
  }
  for (let i = 0; i < 4; i++) {
    const [px, pz] = cB[i];
    for (let j = 0; j < 4; j++) {
      const e0 = cA[j];
      const e1 = cA[(j + 1) % 4];
      const d2 = pointToSegDistSq(px, pz, e0[0], e0[1], e1[0], e1[1]);
      if (d2 < bestSq) bestSq = d2;
    }
  }
  return Math.sqrt(bestSq);
}
