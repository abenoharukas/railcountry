/**
 * 3D mesh-level geometry audit & verification (C02).
 *
 * Transforms actual Three.js geometry vertices by `matrixWorld * instanceMatrix` (InstancedMesh)
 * or `matrixWorld` (batched Mesh / C01 partRanges), re-broadphases using actual 3D AABBs,
 * performs exact 3D triangle-triangle intersection (Moller) + closed-mesh raycast point-in-solid
 * containment, flags open surfaces / shader-deformed meshes as `review_required`, and verifies
 * actual XZ mesh bounds against planned footprints (`model_plan_mismatch`).
 */

import * as THREE from 'three';
import {
  WORLD_SCALE,
  ELEV_SCALE,
  BUILDING_HEIGHT_SCALE,
  STATION_SHED_HEIGHT_SCALE,
  sceneXZToMeters
} from '../units.js';
import {
  createBuildingFootprint,
  createStationFootprint,
  worldToFootprintLocal
} from '../../core/spatial/footprint.js';
import {
  createArchitecturalGeometries,
  buildMultiTrackStationComplexGeometry
} from '../archGeometries.js';
import { buildRenderSourceKey } from './sourceMap.js';

export const CONFLICT_COLORS = Object.freeze({
  SOLID_INTERPENETRATION: 0xe53935, // Red: confirmed 3D solid interpenetration / containment
  CLEARANCE_VIOLATION: 0xfb8c00,    // Orange: clearance / setback violation
  MODEL_PLAN_MISMATCH: 0x8e24aa     // Purple: actual model vs planned footprint deviation
});

const RAY_DIRS_3D = [
  [0.8191520442889918, 0.3420201433256687, 0.4606127671156484],
  [-0.4714045207910317, 0.6666666666666666, 0.5773502691896257],
  [0.2672612419124244, -0.5345224838248488, 0.8017837257372732]
].map(([x, y, z]) => {
  const len = Math.hypot(x, y, z);
  return [x / len, y / len, z / len];
});

const RAY_DIRS_HORIZ = [
  [0.9238795325112867, 0, 0.3826834323650898],
  [-0.5547001962252291, 0, 0.8320502943378437],
  [0.24253562503633297, 0, -0.9701425001453319]
];

// ---------------------------------------------------------------------------
// 1. Triangle Extraction & Transform (matrixWorld * instanceMatrix)
// ---------------------------------------------------------------------------

export function computeTrianglesAabb(triangles) {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < triangles.length; i += 3) {
    const x = triangles[i];
    const y = triangles[i + 1];
    const z = triangles[i + 2];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  if (!Number.isFinite(minX)) {
    return { minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0 };
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

export function aabbsOverlap3D(a, b, eps = 0) {
  return (
    a.minX <= b.maxX + eps &&
    a.maxX >= b.minX - eps &&
    a.minY <= b.maxY + eps &&
    a.maxY >= b.minY - eps &&
    a.minZ <= b.maxZ + eps &&
    a.maxZ >= b.minZ - eps
  );
}

/**
 * Extracts world-transformed triangles (9 floats per triangle) from a BufferGeometry,
 * applying `matrix` (`matrixWorld * instanceMatrix` or `matrixWorld`) and optional `triRange`.
 */
export function extractTransformedTriangles(geometry, matrix, triRange = null) {
  const posAttr = geometry?.getAttribute?.('position');
  if (!posAttr || posAttr.count < 3) {
    return {
      triangles: new Float32Array(0),
      partMasks: null,
      triCount: 0,
      aabb: { minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0 }
    };
  }

  const idxAttr = geometry.index;
  const totalTris = idxAttr ? Math.floor(idxAttr.count / 3) : Math.floor(posAttr.count / 3);
  const startTri = triRange ? Math.max(0, Math.min(totalTris, triRange.startTri | 0)) : 0;
  const endTri = triRange ? Math.max(startTri, Math.min(totalTris, triRange.endTri | 0)) : totalTris;
  const triCount = endTri - startTri;

  const triangles = new Float32Array(triCount * 9);
  const maskAttr = geometry.getAttribute?.('aPartMask');
  const partMasks = maskAttr ? new Float32Array(triCount) : null;

  const e = matrix ? matrix.elements : null;
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  for (let t = 0; t < triCount; t++) {
    const srcT = startTri + t;
    const base = srcT * 3;
    const i0 = idxAttr ? idxAttr.getX(base) : base;
    const i1 = idxAttr ? idxAttr.getX(base + 1) : base + 1;
    const i2 = idxAttr ? idxAttr.getX(base + 2) : base + 2;
    const idxs = [i0, i1, i2];
    const outBase = t * 9;

    for (let k = 0; k < 3; k++) {
      const vi = idxs[k];
      const lx = posAttr.getX(vi);
      const ly = posAttr.getY(vi);
      const lz = posAttr.getZ(vi);
      let wx, wy, wz;
      if (e) {
        wx = e[0] * lx + e[4] * ly + e[8] * lz + e[12];
        wy = e[1] * lx + e[5] * ly + e[9] * lz + e[13];
        wz = e[2] * lx + e[6] * ly + e[10] * lz + e[14];
      } else {
        wx = lx;
        wy = ly;
        wz = lz;
      }
      triangles[outBase + k * 3] = wx;
      triangles[outBase + k * 3 + 1] = wy;
      triangles[outBase + k * 3 + 2] = wz;
      if (wx < minX) minX = wx;
      if (wx > maxX) maxX = wx;
      if (wy < minY) minY = wy;
      if (wy > maxY) maxY = wy;
      if (wz < minZ) minZ = wz;
      if (wz > maxZ) maxZ = wz;
    }

    if (partMasks) {
      partMasks[t] = (maskAttr.getX(i0) + maskAttr.getX(i1) + maskAttr.getX(i2)) / 3;
    }
  }

  const aabb = triCount > 0
    ? { minX, minY, minZ, maxX, maxY, maxZ }
    : { minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0 };

  return { triangles, partMasks, triCount, aabb };
}

// ---------------------------------------------------------------------------
// 2. Topology (Closed vs Ground-Seated Bottomless vs Open Surface) & Shader Check
// ---------------------------------------------------------------------------

/**
 * Classifies mesh surface topology:
 * - 'closed_manifold': zero odd-count boundary edges (watertight solid; full 3D raycast valid)
 * - 'bottomless_grounded': all boundary edges are horizontal underside edges whose incident
 *   triangles rise upward (e.g. archGeometries 5-face ground-seated boxes; horizontal raycast valid)
 * - 'open_surface': single-sided sheet, unclosed wall, open-top shell -> must flag `review_required`
 */
export function analyzeMeshTopology(triangles, options = {}) {
  const quantScale = options.quantScale ?? 1e4;
  const triCount = Math.floor(triangles.length / 9);
  if (triCount === 0) {
    return {
      triCount: 0,
      degenerateCount: 0,
      totalEdges: 0,
      openBoundaryEdges: 0,
      horizontalOpenEdges: 0,
      nonHorizontalOpenEdges: 0,
      isClosed: false,
      isBottomlessGrounded: false,
      surfaceStatus: 'open_surface'
    };
  }

  const edges = new Map();
  let degenerateCount = 0;
  let nonHorizontalTris = 0;
  let minY = Infinity;
  let maxY = -Infinity;

  const q = (v) => Math.round(v * quantScale);

  for (let t = 0; t < triCount; t++) {
    const o = t * 9;
    const x0 = triangles[o], y0 = triangles[o + 1], z0 = triangles[o + 2];
    const x1 = triangles[o + 3], y1 = triangles[o + 4], z1 = triangles[o + 5];
    const x2 = triangles[o + 6], y2 = triangles[o + 7], z2 = triangles[o + 8];

    if (y0 < minY) minY = y0;
    if (y1 < minY) minY = y1;
    if (y2 < minY) minY = y2;
    if (y0 > maxY) maxY = y0;
    if (y1 > maxY) maxY = y1;
    if (y2 > maxY) maxY = y2;

    const ex1 = x1 - x0, ey1 = y1 - y0, ez1 = z1 - z0;
    const ex2 = x2 - x0, ey2 = y2 - y0, ez2 = z2 - z0;
    const nx = ey1 * ez2 - ez1 * ey2;
    const ny = ez1 * ex2 - ex1 * ez2;
    const nz = ex1 * ey2 - ey1 * ex2;
    const area2 = Math.hypot(nx, ny, nz);
    if (area2 < 1e-12) {
      degenerateCount++;
      continue;
    }
    if (Math.abs(ny) < area2 * 0.98) {
      nonHorizontalTris++;
    }

    const triMinY = Math.min(y0, y1, y2);
    const triMaxY = Math.max(y0, y1, y2);
    const vs = [
      `${q(x0)},${q(y0)},${q(z0)}`,
      `${q(x1)},${q(y1)},${q(z1)}`,
      `${q(x2)},${q(y2)},${q(z2)}`
    ];
    const ys = [y0, y1, y2];

    for (let e = 0; e < 3; e++) {
      const a = vs[e];
      const b = vs[(e + 1) % 3];
      if (a === b) continue;
      const key = a < b ? `${a}|${b}` : `${b}|${a}`;
      const isHoriz = Math.abs(ys[e] - ys[(e + 1) % 3]) < 1e-5;
      const edgeY = 0.5 * (ys[e] + ys[(e + 1) % 3]);
      const extendsUpward = triMaxY > edgeY + 1e-5;
      const extendsDownward = triMinY < edgeY - 1e-5;
      let rec = edges.get(key);
      if (!rec) {
        rec = { count: 0, isHoriz, upwardOnly: true, a, b };
        edges.set(key, rec);
      }
      rec.count++;
      if (!isHoriz) rec.isHoriz = false;
      if (!extendsUpward || extendsDownward) rec.upwardOnly = false;
    }
  }

  let openBoundaryEdges = 0;
  let horizontalOpenEdges = 0;
  let nonHorizontalOpenEdges = 0;
  let allUpwardOnly = true;
  const openVertDeg = new Map();

  for (const rec of edges.values()) {
    if ((rec.count & 1) === 1) {
      openBoundaryEdges++;
      if (rec.isHoriz) {
        horizontalOpenEdges++;
        if (!rec.upwardOnly) allUpwardOnly = false;
      } else {
        nonHorizontalOpenEdges++;
        allUpwardOnly = false;
      }
      openVertDeg.set(rec.a, (openVertDeg.get(rec.a) || 0) + 1);
      openVertDeg.set(rec.b, (openVertDeg.get(rec.b) || 0) + 1);
    }
  }

  let openLoopsClosed = true;
  for (const deg of openVertDeg.values()) {
    if ((deg & 1) === 1) {
      openLoopsClosed = false;
      break;
    }
  }

  const validTris = triCount - degenerateCount;
  const isClosed = validTris >= 4 && openBoundaryEdges === 0;
  const isBottomlessGrounded =
    !isClosed &&
    validTris >= 4 &&
    (maxY - minY) > 1e-4 &&
    nonHorizontalTris >= 4 &&
    nonHorizontalOpenEdges === 0 &&
    horizontalOpenEdges >= 3 &&
    allUpwardOnly &&
    openLoopsClosed;

  const surfaceStatus = isClosed
    ? 'closed_manifold'
    : isBottomlessGrounded
      ? 'bottomless_grounded'
      : 'open_surface';

  return {
    triCount,
    degenerateCount,
    totalEdges: edges.size,
    openBoundaryEdges,
    horizontalOpenEdges,
    nonHorizontalOpenEdges,
    isClosed,
    isBottomlessGrounded,
    surfaceStatus
  };
}

export function detectShaderDeformation(mesh, explicitFlag = null) {
  if (explicitFlag === true) {
    return { shaderDeformed: true, reason: 'EXPLICIT_SHADER_DEFORMED' };
  }
  if (explicitFlag === false) {
    return { shaderDeformed: false, reason: null };
  }
  if (!mesh) return { shaderDeformed: false, reason: null };
  if (mesh.userData?.shaderDeformed === true) {
    return { shaderDeformed: true, reason: 'MESH_USERDATA_SHADER_DEFORMED' };
  }
  const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  for (const mat of mats) {
    if (!mat) continue;
    if (mat.userData?.shaderDeformed === true || mat.userData?.vertexDisplacement === true) {
      return { shaderDeformed: true, reason: 'MATERIAL_VERTEX_DISPLACEMENT' };
    }
    if (mat.isShaderMaterial && mat.userData?.verifiedNoVertexDeform !== true) {
      return { shaderDeformed: true, reason: 'UNVERIFIED_SHADER_MATERIAL' };
    }
  }
  return { shaderDeformed: false, reason: null };
}

// ---------------------------------------------------------------------------
// 3. Exact 3D Triangle-Triangle Intersection (Moller + 2D Coplanar Clipping)
// ---------------------------------------------------------------------------

function clip2DPolyAgainstEdge(poly, ax, ay, bx, by, eps = 1e-10) {
  const out = [];
  const ex = bx - ax;
  const ey = by - ay;
  const inside = (p) => ex * (p[1] - ay) - ey * (p[0] - ax) >= -eps;
  for (let i = 0; i < poly.length; i++) {
    const cur = poly[i];
    const prv = poly[(i + poly.length - 1) % poly.length];
    const curIn = inside(cur);
    const prvIn = inside(prv);
    if (curIn !== prvIn) {
      const dx = cur[0] - prv[0];
      const dy = cur[1] - prv[1];
      const denom = ex * dy - ey * dx;
      const t = Math.abs(denom) > 1e-14 ? ((ax - prv[0]) * ey - (ay - prv[1]) * ex) / (-denom) : 0.5;
      out.push([prv[0] + dx * t, prv[1] + dy * t]);
    }
    if (curIn) out.push(cur);
  }
  return out;
}

function signedArea2D(pts) {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a * 0.5;
}

function intersectCoplanarTriangles3D(u0, u1, u2, v0, v1, v2, n, eps) {
  const ax = Math.abs(n[0]);
  const ay = Math.abs(n[1]);
  const az = Math.abs(n[2]);
  // Drop dominant axis to project onto 2D plane
  const dropAxis = ax >= ay && ax >= az ? 0 : (ay >= az ? 1 : 2);
  const c0 = dropAxis === 0 ? 1 : 0;
  const c1 = dropAxis === 2 ? 1 : 2;

  let polyA = [
    [u0[c0], u0[c1]],
    [u1[c0], u1[c1]],
    [u2[c0], u2[c1]]
  ];
  let polyB = [
    [v0[c0], v0[c1]],
    [v1[c0], v1[c1]],
    [v2[c0], v2[c1]]
  ];

  const areaA = signedArea2D(polyA);
  const areaB = signedArea2D(polyB);
  if (Math.abs(areaA) < 1e-14 || Math.abs(areaB) < 1e-14) return null;
  if (areaA < 0) polyA = polyA.reverse();
  if (areaB < 0) polyB = polyB.reverse();

  let res = polyA;
  for (let i = 0; i < 3 && res.length >= 3; i++) {
    const p = polyB[i];
    const q = polyB[(i + 1) % 3];
    res = clip2DPolyAgainstEdge(res, p[0], p[1], q[0], q[1], eps);
  }
  if (res.length < 3) return null;
  const overlapArea2D = Math.abs(signedArea2D(res));
  if (overlapArea2D <= eps * eps) return null;

  let mx = 0;
  let my = 0;
  for (let i = 0; i < res.length; i++) {
    mx += res[i][0];
    my += res[i][1];
  }
  mx /= res.length;
  my /= res.length;

  // Lift 2D centroid back to plane n . (p - v0) = 0
  const pt3 = [0, 0, 0];
  pt3[c0] = mx;
  pt3[c1] = my;
  const planeD = n[0] * v0[0] + n[1] * v0[1] + n[2] * v0[2];
  pt3[dropAxis] = (planeD - n[c0] * mx - n[c1] * my) / n[dropAxis];

  return {
    intersects: true,
    coplanar: true,
    segLength: Math.sqrt(overlapArea2D),
    overlapArea2D,
    point: pt3,
    segA: pt3,
    segB: pt3
  };
}

function trianglePlaneCrossingInterval(p0, p1, p2, d0, d1, d2, dx, dy, dz) {
  const pts = [p0, p1, p2];
  const ds = [d0, d1, d2];
  let minS = Infinity;
  let maxS = -Infinity;
  let minPt = null;
  let maxPt = null;

  const pushPt = (x, y, z) => {
    const s = x * dx + y * dy + z * dz;
    if (s < minS) {
      minS = s;
      minPt = [x, y, z];
    }
    if (s > maxS) {
      maxS = s;
      maxPt = [x, y, z];
    }
  };

  for (let i = 0; i < 3; i++) {
    if (ds[i] === 0) {
      const p = pts[i];
      pushPt(p[0], p[1], p[2]);
    }
    const j = (i + 1) % 3;
    if ((ds[i] > 0 && ds[j] < 0) || (ds[i] < 0 && ds[j] > 0)) {
      const t = ds[i] / (ds[i] - ds[j]);
      const pi = pts[i];
      const pj = pts[j];
      pushPt(
        pi[0] + (pj[0] - pi[0]) * t,
        pi[1] + (pj[1] - pi[1]) * t,
        pi[2] + (pj[2] - pi[2]) * t
      );
    }
  }
  if (!minPt) return null;
  return { minS, maxS, minPt, maxPt };
}

/**
 * Exact 3D triangle-triangle intersection (Moller plane-interval method + coplanar 2D clipping).
 * Accepts packed triangles (or 3-element vertex arrays).
 */
export function intersectTriangleTriangle3D(u0, u1, u2, v0, v1, v2, options = {}) {
  const eps = options.eps ?? 1e-6;
  const strictInterior = options.strictInterior ?? true;

  // Fast per-triangle 3D AABB reject
  const uMinX = Math.min(u0[0], u1[0], u2[0]);
  const uMaxX = Math.max(u0[0], u1[0], u2[0]);
  const vMinX = Math.min(v0[0], v1[0], v2[0]);
  const vMaxX = Math.max(v0[0], v1[0], v2[0]);
  if (uMaxX < vMinX - eps || vMaxX < uMinX - eps) return null;

  const uMinY = Math.min(u0[1], u1[1], u2[1]);
  const uMaxY = Math.max(u0[1], u1[1], u2[1]);
  const vMinY = Math.min(v0[1], v1[1], v2[1]);
  const vMaxY = Math.max(v0[1], v1[1], v2[1]);
  if (uMaxY < vMinY - eps || vMaxY < uMinY - eps) return null;

  const uMinZ = Math.min(u0[2], u1[2], u2[2]);
  const uMaxZ = Math.max(u0[2], u1[2], u2[2]);
  const vMinZ = Math.min(v0[2], v1[2], v2[2]);
  const vMaxZ = Math.max(v0[2], v1[2], v2[2]);
  if (uMaxZ < vMinZ - eps || vMaxZ < uMinZ - eps) return null;

  // Plane of V
  const e1x = v1[0] - v0[0], e1y = v1[1] - v0[1], e1z = v1[2] - v0[2];
  const e2x = v2[0] - v0[0], e2y = v2[1] - v0[1], e2z = v2[2] - v0[2];
  let n2x = e1y * e2z - e1z * e2y;
  let n2y = e1z * e2x - e1x * e2z;
  let n2z = e1x * e2y - e1y * e2x;
  const n2Len = Math.hypot(n2x, n2y, n2z);
  if (n2Len < 1e-12) return null;
  n2x /= n2Len;
  n2y /= n2Len;
  n2z /= n2Len;

  let du0 = (u0[0] - v0[0]) * n2x + (u0[1] - v0[1]) * n2y + (u0[2] - v0[2]) * n2z;
  let du1 = (u1[0] - v0[0]) * n2x + (u1[1] - v0[1]) * n2y + (u1[2] - v0[2]) * n2z;
  let du2 = (u2[0] - v0[0]) * n2x + (u2[1] - v0[1]) * n2y + (u2[2] - v0[2]) * n2z;

  const planeEps = eps * 0.25;
  if (Math.abs(du0) < planeEps) du0 = 0;
  if (Math.abs(du1) < planeEps) du1 = 0;
  if (Math.abs(du2) < planeEps) du2 = 0;

  if ((du0 > 0 && du1 > 0 && du2 > 0) || (du0 < 0 && du1 < 0 && du2 < 0)) return null;

  if (du0 === 0 && du1 === 0 && du2 === 0) {
    return intersectCoplanarTriangles3D(u0, u1, u2, v0, v1, v2, [n2x, n2y, n2z], eps);
  }

  // Plane of U
  const f1x = u1[0] - u0[0], f1y = u1[1] - u0[1], f1z = u1[2] - u0[2];
  const f2x = u2[0] - u0[0], f2y = u2[1] - u0[1], f2z = u2[2] - u0[2];
  let n1x = f1y * f2z - f1z * f2y;
  let n1y = f1z * f2x - f1x * f2z;
  let n1z = f1x * f2y - f1y * f2x;
  const n1Len = Math.hypot(n1x, n1y, n1z);
  if (n1Len < 1e-12) return null;
  n1x /= n1Len;
  n1y /= n1Len;
  n1z /= n1Len;

  let dv0 = (v0[0] - u0[0]) * n1x + (v0[1] - u0[1]) * n1y + (v0[2] - u0[2]) * n1z;
  let dv1 = (v1[0] - u0[0]) * n1x + (v1[1] - u0[1]) * n1y + (v1[2] - u0[2]) * n1z;
  let dv2 = (v2[0] - u0[0]) * n1x + (v2[1] - u0[1]) * n1y + (v2[2] - u0[2]) * n1z;

  if (Math.abs(dv0) < planeEps) dv0 = 0;
  if (Math.abs(dv1) < planeEps) dv1 = 0;
  if (Math.abs(dv2) < planeEps) dv2 = 0;

  if ((dv0 > 0 && dv1 > 0 && dv2 > 0) || (dv0 < 0 && dv1 < 0 && dv2 < 0)) return null;

  // Intersection line direction D = N1 x N2
  let dx = n1y * n2z - n1z * n2y;
  let dy = n1z * n2x - n1x * n2z;
  let dz = n1x * n2y - n1y * n2x;
  const dLen = Math.hypot(dx, dy, dz);
  if (dLen < 1e-9) {
    return intersectCoplanarTriangles3D(u0, u1, u2, v0, v1, v2, [n2x, n2y, n2z], eps);
  }
  dx /= dLen;
  dy /= dLen;
  dz /= dLen;

  const i1 = trianglePlaneCrossingInterval(u0, u1, u2, du0, du1, du2, dx, dy, dz);
  const i2 = trianglePlaneCrossingInterval(v0, v1, v2, dv0, dv1, dv2, dx, dy, dz);
  if (!i1 || !i2) return null;

  const lo = Math.max(i1.minS, i2.minS);
  const hi = Math.min(i1.maxS, i2.maxS);
  if (hi < lo - eps) return null;

  const segLength = Math.max(0, hi - lo);
  if (strictInterior && segLength <= eps) return null;

  const segA = i1.minS >= i2.minS ? i1.minPt : i2.minPt;
  const segB = i1.maxS <= i2.maxS ? i1.maxPt : i2.maxPt;
  const point = [
    0.5 * (segA[0] + segB[0]),
    0.5 * (segA[1] + segB[1]),
    0.5 * (segA[2] + segB[2])
  ];

  return {
    intersects: true,
    coplanar: false,
    segLength,
    point,
    segA,
    segB
  };
}

// ---------------------------------------------------------------------------
// 4. Lightweight AABB BVH + Moller-Trumbore Raycast Point-in-Solid
// ---------------------------------------------------------------------------

export function buildTriangleBvh(triangles, leafSize = 8) {
  const triCount = Math.floor(triangles.length / 9);
  const triIndices = new Int32Array(triCount);
  const triBounds = new Float32Array(triCount * 6);
  const triCentroids = new Float32Array(triCount * 3);

  for (let t = 0; t < triCount; t++) {
    triIndices[t] = t;
    const o = t * 9;
    const x0 = triangles[o], y0 = triangles[o + 1], z0 = triangles[o + 2];
    const x1 = triangles[o + 3], y1 = triangles[o + 4], z1 = triangles[o + 5];
    const x2 = triangles[o + 6], y2 = triangles[o + 7], z2 = triangles[o + 8];
    const b = t * 6;
    triBounds[b] = Math.min(x0, x1, x2);
    triBounds[b + 1] = Math.min(y0, y1, y2);
    triBounds[b + 2] = Math.min(z0, z1, z2);
    triBounds[b + 3] = Math.max(x0, x1, x2);
    triBounds[b + 4] = Math.max(y0, y1, y2);
    triBounds[b + 5] = Math.max(z0, z1, z2);
    const c = t * 3;
    triCentroids[c] = (x0 + x1 + x2) / 3;
    triCentroids[c + 1] = (y0 + y1 + y2) / 3;
    triCentroids[c + 2] = (z0 + z1 + z2) / 3;
  }

  const nodes = [];

  const buildNode = (start, end) => {
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = start; i < end; i++) {
      const b = triIndices[i] * 6;
      if (triBounds[b] < minX) minX = triBounds[b];
      if (triBounds[b + 1] < minY) minY = triBounds[b + 1];
      if (triBounds[b + 2] < minZ) minZ = triBounds[b + 2];
      if (triBounds[b + 3] > maxX) maxX = triBounds[b + 3];
      if (triBounds[b + 4] > maxY) maxY = triBounds[b + 4];
      if (triBounds[b + 5] > maxZ) maxZ = triBounds[b + 5];
    }

    const nodeIdx = nodes.length;
    const count = end - start;
    const node = { minX, minY, minZ, maxX, maxY, maxZ, left: -1, right: -1, start, count };
    nodes.push(node);

    if (count <= leafSize) return nodeIdx;

    const sx = maxX - minX;
    const sy = maxY - minY;
    const sz = maxZ - minZ;
    const axis = sx >= sy && sx >= sz ? 0 : (sy >= sz ? 1 : 2);
    const midVal = axis === 0 ? 0.5 * (minX + maxX) : axis === 1 ? 0.5 * (minY + maxY) : 0.5 * (minZ + maxZ);

    let left = start;
    let right = end - 1;
    while (left <= right) {
      const cVal = triCentroids[triIndices[left] * 3 + axis];
      if (cVal < midVal) {
        left++;
      } else {
        const tmp = triIndices[left];
        triIndices[left] = triIndices[right];
        triIndices[right] = tmp;
        right--;
      }
    }

    let mid = left;
    if (mid <= start || mid >= end) {
      mid = (start + end) >> 1;
    }

    node.left = buildNode(start, mid);
    node.right = buildNode(mid, end);
    node.count = 0;
    return nodeIdx;
  };

  if (triCount > 0) buildNode(0, triCount);
  return { triangles, triIndices, nodes };
}

function getBvh(auditObj) {
  if (!auditObj._bvh) {
    auditObj._bvh = buildTriangleBvh(auditObj.triangles);
  }
  return auditObj._bvh;
}

function rayIntersectsAabb(ox, oy, oz, invDx, invDy, invDz, node) {
  const tx1 = (node.minX - ox) * invDx;
  const tx2 = (node.maxX - ox) * invDx;
  let tmin = Math.min(tx1, tx2);
  let tmax = Math.max(tx1, tx2);

  const ty1 = (node.minY - oy) * invDy;
  const ty2 = (node.maxY - oy) * invDy;
  tmin = Math.max(tmin, Math.min(ty1, ty2));
  tmax = Math.min(tmax, Math.max(ty1, ty2));

  const tz1 = (node.minZ - oz) * invDz;
  const tz2 = (node.maxZ - oz) * invDz;
  tmin = Math.max(tmin, Math.min(tz1, tz2));
  tmax = Math.min(tmax, Math.max(tz1, tz2));

  return tmax >= Math.max(0, tmin);
}

function rayIntersectsTriangleMT(ox, oy, oz, dx, dy, dz, tris, o) {
  const v0x = tris[o], v0y = tris[o + 1], v0z = tris[o + 2];
  const e1x = tris[o + 3] - v0x, e1y = tris[o + 4] - v0y, e1z = tris[o + 5] - v0z;
  const e2x = tris[o + 6] - v0x, e2y = tris[o + 7] - v0y, e2z = tris[o + 8] - v0z;

  const px = dy * e2z - dz * e2y;
  const py = dz * e2x - dx * e2z;
  const pz = dx * e2y - dy * e2x;
  const det = e1x * px + e1y * py + e1z * pz;
  if (Math.abs(det) < 1e-12) return -1;
  const invDet = 1 / det;

  const tx = ox - v0x, ty = oy - v0y, tz = oz - v0z;
  const u = (tx * px + ty * py + tz * pz) * invDet;
  if (u < -1e-7 || u > 1 + 1e-7) return -1;

  const qx = ty * e1z - tz * e1y;
  const qy = tz * e1x - tx * e1z;
  const qz = tx * e1y - ty * e1x;
  const v = (dx * qx + dy * qy + dz * qz) * invDet;
  if (v < -1e-7 || u + v > 1 + 1e-7) return -1;

  const t = (e2x * qx + e2y * qy + e2z * qz) * invDet;
  return t > 1e-6 ? t : -1;
}

function countUniqueRayHits(bvh, origin, dir) {
  if (!bvh || bvh.nodes.length === 0) return 0;
  const [ox, oy, oz] = origin;
  const [dx, dy, dz] = dir;
  const invDx = Math.abs(dx) > 1e-12 ? 1 / dx : (dx >= 0 ? 1e12 : -1e12);
  const invDy = Math.abs(dy) > 1e-12 ? 1 / dy : (dy >= 0 ? 1e12 : -1e12);
  const invDz = Math.abs(dz) > 1e-12 ? 1 / dz : (dz >= 0 ? 1e12 : -1e12);

  const hits = [];
  const stack = [0];
  const { nodes, triIndices, triangles } = bvh;

  while (stack.length > 0) {
    const ni = stack.pop();
    const node = nodes[ni];
    if (!rayIntersectsAabb(ox, oy, oz, invDx, invDy, invDz, node)) continue;
    if (node.count > 0) {
      for (let i = node.start; i < node.start + node.count; i++) {
        const t = rayIntersectsTriangleMT(ox, oy, oz, dx, dy, dz, triangles, triIndices[i] * 9);
        if (t > 0) hits.push(t);
      }
    } else {
      if (node.left >= 0) stack.push(node.left);
      if (node.right >= 0) stack.push(node.right);
    }
  }

  if (hits.length <= 1) return hits.length;
  hits.sort((a, b) => a - b);
  let unique = 1;
  let last = hits[0];
  for (let i = 1; i < hits.length; i++) {
    if (hits[i] - last > 1e-5) {
      unique++;
      last = hits[i];
    }
  }
  return unique;
}

/**
 * Raycast point-in-solid containment test for closed (or ground-seated bottomless) meshes.
 * Returns `true` if strictly inside, `false` if outside, or `null` if surface is open/unverifiable.
 */
export function isPointInsideClosedMesh(point, auditObj, eps = 1e-5) {
  if (!auditObj || auditObj.triCount === 0) return false;
  if (auditObj.surfaceStatus === 'open_surface') return null;

  const [px, py, pz] = point;
  const b = auditObj.aabb;
  if (
    px < b.minX - eps || px > b.maxX + eps ||
    py < b.minY - eps || py > b.maxY + eps ||
    pz < b.minZ - eps || pz > b.maxZ + eps
  ) {
    return false;
  }

  const bvh = getBvh(auditObj);
  if (auditObj.surfaceStatus === 'bottomless_grounded') {
    if (py <= b.minY + eps || py >= b.maxY - eps) return false;
    let oddVotes = 0;
    for (let r = 0; r < RAY_DIRS_HORIZ.length; r++) {
      const count = countUniqueRayHits(bvh, point, RAY_DIRS_HORIZ[r]);
      if ((count & 1) === 1) oddVotes++;
    }
    return oddVotes >= 2;
  }

  let oddVotes = 0;
  for (let r = 0; r < RAY_DIRS_3D.length; r++) {
    const count = countUniqueRayHits(bvh, point, RAY_DIRS_3D[r]);
    if ((count & 1) === 1) oddVotes++;
  }
  return oddVotes >= 2;
}

function pickInteriorSamplePoints(auditObj, maxSamples = 3) {
  const tris = auditObj.triangles;
  const triCount = auditObj.triCount;
  if (triCount === 0) return [];
  const samples = [];
  const step = Math.max(1, Math.floor(triCount / maxSamples));
  for (let t = 0; t < triCount && samples.length < maxSamples; t += step) {
    const o = t * 9;
    samples.push([
      (tris[o] + tris[o + 3] + tris[o + 6]) / 3,
      (tris[o + 1] + tris[o + 4] + tris[o + 7]) / 3,
      (tris[o + 2] + tris[o + 5] + tris[o + 8]) / 3
    ]);
  }
  return samples;
}

// ---------------------------------------------------------------------------
// 5. Model-vs-Plan Deviation Check (`model_plan_mismatch`, PURPLE)
// ---------------------------------------------------------------------------

/**
 * Compares actual transformed mesh XZ extents against a planned footprint (meters).
 * Projects every vertex into the planned footprint's local width/depth axes so rotated
 * buildings & stations are checked accurately without AABB rotation inflation.
 */
export function checkModelAgainstPlan(auditObj, plannedFootprint, options = {}) {
  if (!auditObj || !plannedFootprint || auditObj.triCount === 0) return null;
  const overhangToleranceM = options.overhangToleranceM ?? 0.05;
  const centerToleranceM = options.centerToleranceM ?? 0.25;
  const worldScale = options.worldScale ?? WORLD_SCALE;

  let actualMinW = Infinity;
  let actualMaxW = -Infinity;
  let actualMinD = Infinity;
  let actualMaxD = -Infinity;

  const tris = auditObj.triangles;
  for (let i = 0; i < tris.length; i += 3) {
    const wx = tris[i] / worldScale;
    const wz = tris[i + 2] / worldScale;
    const loc = worldToFootprintLocal(plannedFootprint, wx, wz);
    if (loc.localW < actualMinW) actualMinW = loc.localW;
    if (loc.localW > actualMaxW) actualMaxW = loc.localW;
    if (loc.localD < actualMinD) actualMinD = loc.localD;
    if (loc.localD > actualMaxD) actualMaxD = loc.localD;
  }

  const overhangPosW = Math.max(0, actualMaxW - plannedFootprint.halfW);
  const overhangNegW = Math.max(0, -plannedFootprint.halfW - actualMinW);
  const overhangPosD = Math.max(0, actualMaxD - plannedFootprint.halfD);
  const overhangNegD = Math.max(0, -plannedFootprint.halfD - actualMinD);
  const maxOverhangM = Math.max(overhangPosW, overhangNegW, overhangPosD, overhangNegD);

  const actualSpanW = actualMaxW - actualMinW;
  const actualSpanD = actualMaxD - actualMinD;
  const centerLocalW = 0.5 * (actualMinW + actualMaxW);
  const centerLocalD = 0.5 * (actualMinD + actualMaxD);
  const centerOffsetM = Math.hypot(centerLocalW, centerLocalD);

  const meshMinXM = sceneXZToMeters(auditObj.aabb.minX);
  const meshMaxXM = sceneXZToMeters(auditObj.aabb.maxX);
  const meshMinZM = sceneXZToMeters(auditObj.aabb.minZ);
  const meshMaxZM = sceneXZToMeters(auditObj.aabb.maxZ);
  const worldAabbExceedM = Math.max(
    0,
    plannedFootprint.minX - meshMinXM,
    meshMaxXM - plannedFootprint.maxX,
    plannedFootprint.minZ - meshMinZM,
    meshMaxZM - plannedFootprint.maxZ
  );

  const adaptiveCenterTolM = Math.max(
    centerToleranceM,
    Math.min(plannedFootprint.w, plannedFootprint.d) * 0.12
  );
  const mismatch = maxOverhangM > overhangToleranceM || centerOffsetM > adaptiveCenterTolM;

  return {
    status: mismatch ? 'model_plan_mismatch' : 'within_plan',
    mismatch,
    colorHex: mismatch ? CONFLICT_COLORS.MODEL_PLAN_MISMATCH : null,
    plannedW: plannedFootprint.w,
    plannedD: plannedFootprint.d,
    actualSpanW,
    actualSpanD,
    widthFillRatio: plannedFootprint.w > 1e-6 ? actualSpanW / plannedFootprint.w : 0,
    depthFillRatio: plannedFootprint.d > 1e-6 ? actualSpanD / plannedFootprint.d : 0,
    overhangPosW,
    overhangNegW,
    overhangPosD,
    overhangNegD,
    maxOverhangM,
    centerOffsetM,
    worldAabbExceedM,
    overhangToleranceM,
    centerToleranceM: adaptiveCenterTolM
  };
}

// ---------------------------------------------------------------------------
// 6. Audit Mesh Object Extraction (InstancedMesh or Batched Mesh / partRanges)
// ---------------------------------------------------------------------------

/**
 * Extracts a world-space AuditMeshObject from either:
 * - An `InstancedMesh` + `instanceId` (`matrixWorld * instanceMatrix`)
 * - A batched `Mesh` + optional `triRange` (`{ startTri, endTri }`, `matrixWorld`)
 * - Or a raw `geometry` + `matrix`
 */
export function extractWorldMeshObject({
  key,
  mesh = null,
  instanceId = null,
  triRange = null,
  geometry = null,
  matrix = null,
  plannedFootprint = null,
  meta = {},
  shaderDeformed = null,
  overhangToleranceM = 0.05
}) {
  let geo = geometry;
  let worldMat = matrix;

  if (mesh) {
    mesh.updateMatrixWorld?.(true);
    geo = geo || mesh.geometry;
    if (mesh.isInstancedMesh && instanceId !== null && instanceId !== undefined) {
      const instMat = new THREE.Matrix4();
      mesh.getMatrixAt(instanceId, instMat);
      worldMat = new THREE.Matrix4().multiplyMatrices(mesh.matrixWorld, instMat);
    } else {
      worldMat = mesh.matrixWorld;
    }
  }

  const { triangles, partMasks, triCount, aabb } = extractTransformedTriangles(geo, worldMat, triRange);
  const topology = analyzeMeshTopology(triangles);
  const shaderCheck = detectShaderDeformation(mesh, shaderDeformed);

  const reviewReasons = [];
  if (topology.surfaceStatus === 'open_surface') reviewReasons.push('OPEN_SURFACE');
  if (shaderCheck.shaderDeformed) reviewReasons.push(shaderCheck.reason || 'SHADER_DEFORMED');

  const center = {
    x: 0.5 * (aabb.minX + aabb.maxX),
    y: 0.5 * (aabb.minY + aabb.maxY),
    z: 0.5 * (aabb.minZ + aabb.maxZ)
  };

  const obj = {
    key: key || meta.key || buildRenderSourceKey(meta),
    meta,
    triangles,
    partMasks,
    triCount,
    aabb,
    center,
    centerMeters: {
      wx: sceneXZToMeters(center.x),
      wz: sceneXZToMeters(center.z)
    },
    topology,
    isClosed: topology.isClosed,
    surfaceStatus: topology.surfaceStatus,
    shaderDeformed: shaderCheck.shaderDeformed,
    reviewRequired: reviewReasons.length > 0,
    reviewReasons,
    plannedFootprint,
    modelPlanCheck: null,
    _bvh: null
  };

  if (plannedFootprint) {
    obj.modelPlanCheck = checkModelAgainstPlan(obj, plannedFootprint, { overhangToleranceM });
  }
  return obj;
}

// ---------------------------------------------------------------------------
// 7. Pairwise 3D Narrowphase + 3D AABB Re-Broadphase
// ---------------------------------------------------------------------------

/**
 * Tests two AuditMeshObjects in actual 3D world space:
 * 1. 3D AABB check
 * 2. BVH-accelerated exact Moller 3D triangle-triangle intersection
 * 3. Closed-mesh raycast point-in-solid containment (catching full containment)
 * 4. Explicit `review_required` flag when open surface or shader deformation prevents proof
 */
export function testMeshPair3D(objA, objB, options = {}) {
  const eps = options.eps ?? 1e-6;
  const strictInterior = options.strictInterior ?? true;
  const maxRecordedHits = options.maxRecordedHits ?? 256;

  if (!aabbsOverlap3D(objA.aabb, objB.aabb, eps)) {
    return {
      keyA: objA.key,
      keyB: objB.key,
      aabbOverlap: false,
      intersects: false,
      contained: false,
      containment: null,
      intersectingTriPairs: 0,
      coplanarTriPairs: 0,
      roofOnlyContact: false,
      status: 'clear',
      colorHex: null,
      reviewRequired: false,
      reviewReasons: [],
      samplePoint: null,
      intersectionBounds: null
    };
  }

  const reviewReasons = [];
  if (objA.surfaceStatus === 'open_surface' || objB.surfaceStatus === 'open_surface') {
    reviewReasons.push('OPEN_SURFACE');
  }
  if (objA.shaderDeformed || objB.shaderDeformed) {
    reviewReasons.push('SHADER_DEFORMED');
  }

  const bvhA = getBvh(objA);
  const bvhB = getBvh(objB);

  let intersectingTriPairs = 0;
  let coplanarTriPairs = 0;
  let nonRoofContact = false;
  let maxSegLength = 0;
  let samplePoint = null;
  let iMinX = Infinity, iMinY = Infinity, iMinZ = Infinity;
  let iMaxX = -Infinity, iMaxY = -Infinity, iMaxZ = -Infinity;

  const trisA = objA.triangles;
  const trisB = objB.triangles;
  const masksA = objA.partMasks;
  const masksB = objB.partMasks;

  if (bvhA.nodes.length > 0 && bvhB.nodes.length > 0) {
    const stackA = [0];
    const stackB = [0];
    const nodesA = bvhA.nodes;
    const nodesB = bvhB.nodes;
    const idxA = bvhA.triIndices;
    const idxB = bvhB.triIndices;

    const u0 = [0, 0, 0], u1 = [0, 0, 0], u2 = [0, 0, 0];
    const v0 = [0, 0, 0], v1 = [0, 0, 0], v2 = [0, 0, 0];

    while (stackA.length > 0) {
      const naIdx = stackA.pop();
      const nbIdx = stackB.pop();
      const na = nodesA[naIdx];
      const nb = nodesB[nbIdx];
      if (!aabbsOverlap3D(na, nb, eps)) continue;

      if (na.count > 0 && nb.count > 0) {
        for (let i = na.start; i < na.start + na.count; i++) {
          const tiA = idxA[i];
          const oa = tiA * 9;
          u0[0] = trisA[oa]; u0[1] = trisA[oa + 1]; u0[2] = trisA[oa + 2];
          u1[0] = trisA[oa + 3]; u1[1] = trisA[oa + 4]; u1[2] = trisA[oa + 5];
          u2[0] = trisA[oa + 6]; u2[1] = trisA[oa + 7]; u2[2] = trisA[oa + 8];

          for (let j = nb.start; j < nb.start + nb.count; j++) {
            const tiB = idxB[j];
            const ob = tiB * 9;
            v0[0] = trisB[ob]; v0[1] = trisB[ob + 1]; v0[2] = trisB[ob + 2];
            v1[0] = trisB[ob + 3]; v1[1] = trisB[ob + 4]; v1[2] = trisB[ob + 5];
            v2[0] = trisB[ob + 6]; v2[1] = trisB[ob + 7]; v2[2] = trisB[ob + 8];

            const hit = intersectTriangleTriangle3D(u0, u1, u2, v0, v1, v2, { eps, strictInterior });
            if (hit) {
              intersectingTriPairs++;
              if (hit.coplanar) coplanarTriPairs++;
              if (hit.segLength > maxSegLength) maxSegLength = hit.segLength;
              if (!samplePoint) samplePoint = hit.point;

              const pA = hit.segA || hit.point;
              const pB = hit.segB || hit.point;
              if (pA[0] < iMinX) iMinX = pA[0];
              if (pA[0] > iMaxX) iMaxX = pA[0];
              if (pA[1] < iMinY) iMinY = pA[1];
              if (pA[1] > iMaxY) iMaxY = pA[1];
              if (pA[2] < iMinZ) iMinZ = pA[2];
              if (pA[2] > iMaxZ) iMaxZ = pA[2];
              if (pB[0] < iMinX) iMinX = pB[0];
              if (pB[0] > iMaxX) iMaxX = pB[0];
              if (pB[1] < iMinY) iMinY = pB[1];
              if (pB[1] > iMaxY) iMaxY = pB[1];
              if (pB[2] < iMinZ) iMinZ = pB[2];
              if (pB[2] > iMaxZ) iMaxZ = pB[2];

              const mA = masksA ? masksA[tiA] : 0;
              const mB = masksB ? masksB[tiB] : 0;
              if (mA < 0.95 && mB < 0.95) {
                nonRoofContact = true;
              }

              if (intersectingTriPairs >= maxRecordedHits && nonRoofContact) {
                stackA.length = 0;
                stackB.length = 0;
                break;
              }
            }
          }
          if (stackA.length === 0 && intersectingTriPairs >= maxRecordedHits && nonRoofContact) break;
        }
      } else if (na.count === 0 && (nb.count > 0 || (na.maxX - na.minX) >= (nb.maxX - nb.minX))) {
        stackA.push(na.left, na.right);
        stackB.push(nbIdx, nbIdx);
      } else {
        stackA.push(naIdx, naIdx);
        stackB.push(nb.left, nb.right);
      }
    }
  }

  // Note: avoid O(N) nodes.indexOf above -> store node index directly in stack!
  const roofOnlyContact = intersectingTriPairs > 0 && !nonRoofContact && Boolean(masksA || masksB);
  const intersectionBounds = Number.isFinite(iMinX)
    ? { minX: iMinX, minY: iMinY, minZ: iMinZ, maxX: iMaxX, maxY: iMaxY, maxZ: iMaxZ }
    : null;

  if (intersectingTriPairs > 0) {
    return {
      keyA: objA.key,
      keyB: objB.key,
      aabbOverlap: true,
      intersects: true,
      contained: false,
      containment: null,
      intersectingTriPairs,
      coplanarTriPairs,
      maxSegLength,
      roofOnlyContact,
      status: 'solid_interpenetration',
      colorHex: CONFLICT_COLORS.SOLID_INTERPENETRATION,
      reviewRequired: reviewReasons.length > 0,
      reviewReasons,
      samplePoint,
      samplePointMeters: samplePoint ? { wx: sceneXZToMeters(samplePoint[0]), wz: sceneXZToMeters(samplePoint[2]) } : null,
      intersectionBounds
    };
  }

  // Zero tri-tri intersections: check full containment (closed or ground-seated solids)
  if (objA.surfaceStatus === 'open_surface' || objB.surfaceStatus === 'open_surface') {
    return {
      keyA: objA.key,
      keyB: objB.key,
      aabbOverlap: true,
      intersects: false,
      contained: false,
      containment: null,
      intersectingTriPairs: 0,
      coplanarTriPairs: 0,
      roofOnlyContact: false,
      status: 'review_required',
      colorHex: null,
      reviewRequired: true,
      reviewReasons,
      samplePoint: null,
      intersectionBounds: null
    };
  }

  let containment = null;
  let containedSample = null;

  for (const pt of pickInteriorSamplePoints(objA, 3)) {
    if (isPointInsideClosedMesh(pt, objB, eps) === true) {
      containment = 'A_in_B';
      containedSample = pt;
      break;
    }
  }
  if (!containment) {
    for (const pt of pickInteriorSamplePoints(objB, 3)) {
      if (isPointInsideClosedMesh(pt, objA, eps) === true) {
        containment = 'B_in_A';
        containedSample = pt;
        break;
      }
    }
  }

  if (containment) {
    const innerBounds = containment === 'A_in_B' ? { ...objA.aabb } : { ...objB.aabb };
    return {
      keyA: objA.key,
      keyB: objB.key,
      aabbOverlap: true,
      intersects: true,
      contained: true,
      containment,
      intersectingTriPairs: 0,
      coplanarTriPairs: 0,
      roofOnlyContact: false,
      status: 'solid_interpenetration',
      colorHex: CONFLICT_COLORS.SOLID_INTERPENETRATION,
      reviewRequired: reviewReasons.length > 0,
      reviewReasons,
      samplePoint: containedSample,
      samplePointMeters: containedSample
        ? { wx: sceneXZToMeters(containedSample[0]), wz: sceneXZToMeters(containedSample[2]) }
        : null,
      intersectionBounds: innerBounds
    };
  }

  if (reviewReasons.length > 0) {
    return {
      keyA: objA.key,
      keyB: objB.key,
      aabbOverlap: true,
      intersects: false,
      contained: false,
      containment: null,
      intersectingTriPairs: 0,
      coplanarTriPairs: 0,
      roofOnlyContact: false,
      status: 'review_required',
      colorHex: null,
      reviewRequired: true,
      reviewReasons,
      samplePoint: null,
      intersectionBounds: null
    };
  }

  return {
    keyA: objA.key,
    keyB: objB.key,
    aabbOverlap: true,
    intersects: false,
    contained: false,
    containment: null,
    intersectingTriPairs: 0,
    coplanarTriPairs: 0,
    roofOnlyContact: false,
    status: 'clear',
    colorHex: null,
    reviewRequired: false,
    reviewReasons: [],
    samplePoint: null,
    intersectionBounds: null
  };
}

/**
 * Re-broadphases a list of AuditMeshObjects strictly by their actual transformed 3D AABBs
 * (catching overhangs outside planned footprints!), runs exact 3D pair checks, and flags
 * open surfaces, shader-deformed meshes, and model-vs-plan deviations.
 */
export function auditMeshObjects(objects, options = {}) {
  const eps = options.eps ?? 1e-6;
  const pairFilter = options.pairFilter || null;

  const sorted = [...objects].sort((a, b) => (a.aabb.minX - b.aabb.minX) || (a.aabb.minZ - b.aabb.minZ));
  let broadphaseCandidates = 0;
  const solidInterpenetrations = [];
  const reviewRequiredPairs = [];
  const allPairResults = [];

  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i];
    const aMaxX = a.aabb.maxX + eps;
    for (let j = i + 1; j < sorted.length; j++) {
      const b = sorted[j];
      if (b.aabb.minX > aMaxX) break;
      if (!aabbsOverlap3D(a.aabb, b.aabb, eps)) continue;
      if (pairFilter && !pairFilter(a, b)) continue;

      broadphaseCandidates++;
      const res = testMeshPair3D(a, b, options);
      allPairResults.push(res);
      if (res.status === 'solid_interpenetration') {
        solidInterpenetrations.push(res);
      } else if (res.status === 'review_required') {
        reviewRequiredPairs.push(res);
      }
    }
  }

  const reviewRequiredObjects = [];
  const modelPlanMismatches = [];
  for (const obj of objects) {
    if (obj.reviewRequired) {
      reviewRequiredObjects.push({
        key: obj.key,
        surfaceStatus: obj.surfaceStatus,
        shaderDeformed: obj.shaderDeformed,
        reviewReasons: [...obj.reviewReasons]
      });
    }
    if (obj.modelPlanCheck?.mismatch) {
      modelPlanMismatches.push({
        key: obj.key,
        status: 'model_plan_mismatch',
        colorHex: CONFLICT_COLORS.MODEL_PLAN_MISMATCH,
        ...obj.modelPlanCheck
      });
    }
  }

  return {
    scannedCount: objects.length,
    broadphaseCandidates,
    solidInterpenetrations,
    reviewRequiredPairs,
    reviewRequiredObjects,
    modelPlanMismatches,
    allPairResults
  };
}

// ---------------------------------------------------------------------------
// 8. Domain Helpers: Harumi Buildings & Station Complex / Terminal 3D Audits
// ---------------------------------------------------------------------------

/**
 * Computes the exact RailwayScene.js building instance Matrix4.
 */
export function buildBuildingInstanceMatrix(b, sampleTerrainY) {
  const ux = b.x * WORLD_SCALE;
  const uz = b.z * WORLD_SCALE;
  const baseY = Math.max(0.01, sampleTerrainY(ux, uz));
  const sw = b.w * WORLD_SCALE;
  const sd = b.d * WORLD_SCALE;
  const minVisualW = Math.min(sw, sd) * 0.88;
  const maxVisualRatio = b.isLandmarkPeak ? 3.55 : 2.86;
  const fullH = Math.min(minVisualW * maxVisualRatio, Math.max(0.052, (b.h || 8) * BUILDING_HEIGHT_SCALE));
  const rotY = (b.angle || 0) + Math.PI * 0.5;

  const dummy = new THREE.Object3D();
  dummy.position.set(ux, baseY - 0.012, uz);
  dummy.rotation.set(0, rotY, 0);
  dummy.scale.set(sw, fullH + 0.012, sd);
  dummy.updateMatrix();
  return { matrix: dummy.matrix.clone(), ux, uz, baseY, sw, sd, fullH, rotY };
}

/**
 * Computes the exact RailwayScene.js side-terminal instance Matrix4 (`scale(sd, sh + 0.01, sw)`).
 */
export function buildTerminalInstanceMatrix(t, sampleTerrainY) {
  const ux = t.x * WORLD_SCALE;
  const uz = t.z * WORLD_SCALE;
  const baseY = Math.max(0.01, sampleTerrainY(ux, uz));
  const sw = t.w * WORLD_SCALE;
  const sd = t.d * WORLD_SCALE;
  const sh = Math.max(0.18, Math.min(Math.min(sw, sd) * 1.45, (t.h || 20) * BUILDING_HEIGHT_SCALE * 0.82));
  const rotY = (t.angle || 0) + Math.PI * 0.5;

  const dummy = new THREE.Object3D();
  dummy.position.set(ux, baseY - 0.01, uz);
  dummy.rotation.set(0, rotY, 0);
  dummy.scale.set(sd, sh + 0.01, sw);
  dummy.updateMatrix();
  return { matrix: dummy.matrix.clone(), ux, uz, baseY, sw, sd, sh, rotY };
}

function computeTransformedLocalBoxAabb(localBox, matrix) {
  const e = matrix.elements;
  const xs = [localBox.min.x, localBox.max.x];
  const ys = [localBox.min.y, localBox.max.y];
  const zs = [localBox.min.z, localBox.max.z];
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let ix = 0; ix < 2; ix++) {
    for (let iy = 0; iy < 2; iy++) {
      for (let iz = 0; iz < 2; iz++) {
        const lx = xs[ix], ly = ys[iy], lz = zs[iz];
        const wx = e[0] * lx + e[4] * ly + e[8] * lz + e[12];
        const wy = e[1] * lx + e[5] * ly + e[9] * lz + e[13];
        const wz = e[2] * lx + e[6] * ly + e[10] * lz + e[14];
        if (wx < minX) minX = wx;
        if (wx > maxX) maxX = wx;
        if (wy < minY) minY = wy;
        if (wy > maxY) maxY = wy;
        if (wz < minZ) minZ = wz;
        if (wz > maxZ) maxZ = wz;
      }
    }
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

/**
 * Audits actual 3D building meshes in a chunk (e.g. Harumi Central chunk (2,-2), seed 202618):
 * - Re-broadphases ALL chunk buildings using their actual transformed 3D geometry AABBs
 * - Explains every A02 2D footprint overlap pair (solid 3D interpenetration vs eave overhang vs plan-only)
 * - Reports any extra 3D mesh conflicts outside the planned 2D pairs and any model-vs-plan mismatches
 */
export function auditChunkBuildingMeshes({
  buildingEntries,
  planOverlaps = [],
  sampleTerrainY,
  archGeos = null,
  overhangToleranceM = 0.05
}) {
  const ownsGeos = !archGeos;
  const geos = archGeos || createArchitecturalGeometries();
  const localBoxes = {};
  for (const [k, g] of Object.entries(geos)) {
    if (!g.boundingBox) g.computeBoundingBox();
    localBoxes[k] = g.boundingBox;
  }

  // 1. Transform actual prototype bounding boxes for all buildings -> conservative 3D AABB re-broadphase
  const items = buildingEntries.map((entry, idx) => {
    const b = entry.building || entry;
    const shapeKey = geos[b.shape] ? b.shape : 'ikkodate_gable';
    const tf = buildBuildingInstanceMatrix(b, sampleTerrainY);
    const aabb = computeTransformedLocalBoxAabb(localBoxes[shapeKey], tf.matrix);
    const key = entry.stableKey || buildRenderSourceKey({
      source: entry.source || 'unknown',
      chunkKey: entry.chunkKey ?? null,
      kind: 'building',
      shape: b.shape,
      x: b.x,
      z: b.z,
      w: b.w,
      d: b.d,
      angle: b.angle || 0
    });
    return { idx, key, entry, building: b, shapeKey, tf, aabb, auditObj: null };
  });

  const byKey = new Map();
  for (const it of items) {
    if (!byKey.has(it.key)) byKey.set(it.key, it);
  }

  const getAuditObj = (it) => {
    if (!it.auditObj) {
      const b = it.building;
      const plannedFp = createBuildingFootprint({
        x: b.x,
        z: b.z,
        w: b.w,
        d: b.d,
        angle: b.angle || 0
      });
      it.auditObj = extractWorldMeshObject({
        key: it.key,
        geometry: geos[it.shapeKey],
        matrix: it.tf.matrix,
        plannedFootprint: plannedFp,
        overhangToleranceM,
        meta: {
          source: it.entry.source || 'unknown',
          chunkKey: it.entry.chunkKey ?? null,
          shape: it.shapeKey,
          x: b.x,
          z: b.z,
          w: b.w,
          d: b.d,
          h: b.h,
          angle: b.angle || 0
        }
      });
    }
    return it.auditObj;
  };

  // Sweep-and-prune on actual 3D AABBs across all buildings in chunk
  const sorted = [...items].sort((a, b) => (a.aabb.minX - b.aabb.minX) || (a.aabb.minZ - b.aabb.minZ));
  const broadphasePairs = new Map();
  let broadphase3dCandidates = 0;

  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i];
    const aMaxX = a.aabb.maxX + 1e-6;
    for (let j = i + 1; j < sorted.length; j++) {
      const b = sorted[j];
      if (b.aabb.minX > aMaxX) break;
      if (!aabbsOverlap3D(a.aabb, b.aabb, 1e-6)) continue;
      broadphase3dCandidates++;
      const pk = a.idx < b.idx ? `${a.idx}:${b.idx}` : `${b.idx}:${a.idx}`;
      broadphasePairs.set(pk, [a, b]);
    }
  }

  // Test all 3D broadphase candidate pairs
  const resultsByPairIdxKey = new Map();
  const solid3dConflicts = [];
  const modelPlanMismatches = [];
  const checkedModelKeys = new Set();

  const ensureModelPlanChecked = (it) => {
    if (checkedModelKeys.has(it.key)) return;
    checkedModelKeys.add(it.key);
    const obj = getAuditObj(it);
    if (obj.modelPlanCheck?.mismatch) {
      modelPlanMismatches.push({
        key: it.key,
        shape: it.shapeKey,
        ...obj.modelPlanCheck
      });
    }
  };

  for (const [pk, [a, b]] of broadphasePairs.entries()) {
    const objA = getAuditObj(a);
    const objB = getAuditObj(b);
    ensureModelPlanChecked(a);
    ensureModelPlanChecked(b);
    const res = testMeshPair3D(objA, objB);
    resultsByPairIdxKey.set(pk, { a, b, res });
    if (res.intersects) {
      solid3dConflicts.push({ pk, a, b, res });
    }
  }

  // Map A02 planned footprint pairs to item indices and explain each one
  const planPairIdxKeys = new Set();
  const explainedPlanPairs = [];

  const findItemForEntry = (entry) => {
    if (entry.stableKey && byKey.has(entry.stableKey)) return byKey.get(entry.stableKey);
    const raw = entry.building || entry;
    return items.find(
      it =>
        Math.abs(it.building.x - raw.x) < 1e-4 &&
        Math.abs(it.building.z - raw.z) < 1e-4 &&
        Math.abs(it.building.w - raw.w) < 1e-4 &&
        Math.abs(it.building.d - raw.d) < 1e-4
    );
  };

  for (let pi = 0; pi < planOverlaps.length; pi++) {
    const ov = planOverlaps[pi];
    const itA = findItemForEntry(ov.a);
    const itB = findItemForEntry(ov.b);
    if (!itA || !itB) continue;

    const pk = itA.idx < itB.idx ? `${itA.idx}:${itB.idx}` : `${itB.idx}:${itA.idx}`;
    planPairIdxKeys.add(pk);

    const objA = getAuditObj(itA);
    const objB = getAuditObj(itB);
    ensureModelPlanChecked(itA);
    ensureModelPlanChecked(itB);

    const cached = resultsByPairIdxKey.get(pk);
    const res = cached ? cached.res : testMeshPair3D(objA, objB);

    const xzOverlap =
      objA.aabb.minX <= objB.aabb.maxX + 1e-6 &&
      objA.aabb.maxX >= objB.aabb.minX - 1e-6 &&
      objA.aabb.minZ <= objB.aabb.maxZ + 1e-6 &&
      objA.aabb.maxZ >= objB.aabb.minZ - 1e-6;
    const yOverlap =
      objA.aabb.minY <= objB.aabb.maxY + 1e-6 &&
      objA.aabb.maxY >= objB.aabb.minY - 1e-6;

    let classification;
    let explanation;
    if (res.contained) {
      classification = 'solid_3d_interpenetration';
      explanation = `Full 3D containment (${res.containment}) between ${itA.shapeKey} and ${itB.shapeKey}.`;
    } else if (res.intersects && res.roofOnlyContact) {
      classification = 'overhang_3d_interpenetration';
      explanation = `3D roof/eave overhang collision (${res.intersectingTriPairs} tri pairs, roof/eave only; walls remain inset).`;
    } else if (res.intersects) {
      classification = 'solid_3d_interpenetration';
      explanation = `Solid 3D wall/body interpenetration (${res.intersectingTriPairs} intersecting tri pairs, maxSeg=${(res.maxSegLength / WORLD_SCALE).toFixed(3)}m).`;
    } else if (res.status === 'review_required') {
      classification = 'review_required';
      explanation = `Unverified 3D contact (${res.reviewReasons.join(', ')}).`;
    } else if (xzOverlap && !yOverlap) {
      classification = 'vertical_separation';
      explanation = `2D planned footprints & mesh XZ overlap, but buildings are vertically separated on terrain slope.`;
    } else {
      classification = 'plan_only_inset_clearance';
      const fillA = objA.modelPlanCheck ? `${(objA.modelPlanCheck.widthFillRatio * 100).toFixed(0)}%x${(objA.modelPlanCheck.depthFillRatio * 100).toFixed(0)}%` : 'inset';
      const fillB = objB.modelPlanCheck ? `${(objB.modelPlanCheck.widthFillRatio * 100).toFixed(0)}%x${(objB.modelPlanCheck.depthFillRatio * 100).toFixed(0)}%` : 'inset';
      explanation = `Plan-only 2D overlap (SAT=${ov.satDepthM.toFixed(4)}m, area=${ov.areaM2.toFixed(4)}m²): actual 3D meshes (${itA.shapeKey} fill ${fillA}, ${itB.shapeKey} fill ${fillB}) do not touch in 3D.`;
    }

    explainedPlanPairs.push({
      pairIndex: pi + 1,
      keyA: itA.key,
      keyB: itB.key,
      shapeA: itA.shapeKey,
      shapeB: itB.shapeKey,
      posA: { x: itA.building.x, z: itA.building.z, w: itA.building.w, d: itA.building.d, h: itA.building.h },
      posB: { x: itB.building.x, z: itB.building.z, w: itB.building.w, d: itB.building.d, h: itB.building.h },
      planSatDepthM: ov.satDepthM,
      planAreaM2: ov.areaM2,
      classification,
      explanation,
      mesh3D: res
    });
  }

  const extra3dConflictsOutsidePlan = solid3dConflicts
    .filter(c => !planPairIdxKeys.has(c.pk))
    .map(c => ({
      keyA: c.a.key,
      keyB: c.b.key,
      shapeA: c.a.shapeKey,
      shapeB: c.b.shapeKey,
      mesh3D: c.res
    }));

  const classificationCounts = {
    solid_3d_interpenetration: 0,
    overhang_3d_interpenetration: 0,
    plan_only_inset_clearance: 0,
    vertical_separation: 0,
    review_required: 0
  };
  for (const p of explainedPlanPairs) {
    classificationCounts[p.classification] = (classificationCounts[p.classification] || 0) + 1;
  }

  if (ownsGeos) {
    for (const g of Object.values(geos)) g.dispose();
  }

  return {
    scannedBuildings: items.length,
    broadphase3dCandidates,
    planOverlapCount: explainedPlanPairs.length,
    classificationCounts,
    explainedPlanPairs,
    extra3dConflictsOutsidePlan,
    modelPlanMismatches
  };
}

/**
 * Audits actual 3D station terminal meshes (`euro_chateau` InstancedMesh) against actual
 * `buildMultiTrackStationComplexGeometry(..., { recordParts: true })` part ranges
 * (canopy_roof, canopy_post, deck_and_platform, viaduct_pier, arched_bay, portal_pier, glass).
 */
export function auditStationComplexMeshes({
  stationStructures,
  stations = [],
  sampleTerrainY,
  archGeos = null,
  includeWardComplexes = false,
  overhangToleranceM = 0.05
}) {
  const ownsGeos = !archGeos;
  const geos = archGeos || createArchitecturalGeometries();
  const stationById = new Map();
  for (const st of stations) stationById.set(st.id, st);

  const terminals = [];
  const complexes = [];
  for (let i = 0; i < (stationStructures || []).length; i++) {
    const s = stationStructures[i];
    if (!s) continue;
    if (s.kind === 'terminal') {
      terminals.push({ structure: s, sourceIndex: i });
    } else if (s.kind === 'station_complex') {
      if (s.isMain || includeWardComplexes) {
        complexes.push(s);
      }
    }
  }

  // Build InstancedMesh for terminals matching RailwayScene.js
  const termGeo = geos.euro_chateau;
  const termInst = terminals.length > 0
    ? new THREE.InstancedMesh(termGeo, new THREE.MeshBasicMaterial(), terminals.length)
    : null;

  const terminalObjs = [];
  for (let i = 0; i < terminals.length; i++) {
    const { structure: t, sourceIndex } = terminals[i];
    const tf = buildTerminalInstanceMatrix(t, sampleTerrainY);
    termInst.setMatrixAt(i, tf.matrix);
    termInst.updateMatrixWorld(true);

    const plannedFp = createStationFootprint({
      x: t.x,
      z: t.z,
      w: t.w,
      d: t.d,
      angle: t.angle || 0
    });
    const obj = extractWorldMeshObject({
      key: `station:${t.stationId ?? sourceIndex}:terminal:${sourceIndex}`,
      mesh: termInst,
      instanceId: i,
      plannedFootprint: plannedFp,
      overhangToleranceM,
      meta: {
        kind: 'terminal',
        stationId: t.stationId ?? null,
        stationName: stationById.get(t.stationId)?.name || t.stationId || `terminal_${i}`,
        x: t.x,
        z: t.z,
        w: t.w,
        d: t.d,
        h: t.h,
        angle: t.angle || 0,
        sourceIndex
      }
    });
    terminalObjs.push(obj);
  }

  // Build actual multi-track station complex geometry with C01 partRanges
  const { frameGeo, glassGeo, partRanges } = buildMultiTrackStationComplexGeometry(
    complexes,
    sampleTerrainY,
    WORLD_SCALE,
    STATION_SHED_HEIGHT_SCALE,
    ELEV_SCALE,
    null,
    { recordParts: true }
  );

  const frameMesh = new THREE.Mesh(frameGeo, new THREE.MeshBasicMaterial());
  const glassMesh = new THREE.Mesh(glassGeo, new THREE.MeshBasicMaterial());
  frameMesh.updateMatrixWorld(true);
  glassMesh.updateMatrixWorld(true);

  const partObjsByStation = new Map();
  const pushRangeObj = (mesh, range) => {
    const obj = extractWorldMeshObject({
      key: range.key || range.partId,
      mesh,
      triRange: { startTri: range.startTri, endTri: range.endTri },
      meta: { ...range }
    });
    let list = partObjsByStation.get(range.stationId);
    if (!list) {
      list = [];
      partObjsByStation.set(range.stationId, list);
    }
    list.push(obj);
  };

  for (const r of (partRanges?.frame || [])) pushRangeObj(frameMesh, r);
  for (const r of (partRanges?.glass || [])) pushRangeObj(glassMesh, r);

  // Test every terminal against all station complex parts (same station + any nearby station via 3D AABB!)
  const allPartObjs = [];
  for (const list of partObjsByStation.values()) {
    for (const p of list) allPartObjs.push(p);
  }

  const conflictingStations = [];
  const cleanControlStations = [];
  const reviewRequiredParts = [];
  const modelPlanMismatches = [];

  for (const termObj of terminalObjs) {
    if (termObj.modelPlanCheck?.mismatch) {
      modelPlanMismatches.push({
        key: termObj.key,
        stationId: termObj.meta.stationId,
        ...termObj.modelPlanCheck
      });
    }

    const hits = [];
    const reviews = [];
    let minAabbGapM = Infinity;

    for (const partObj of allPartObjs) {
      // Track nearest clearance to same-station parts
      if (partObj.meta.stationId === termObj.meta.stationId) {
        const dx = Math.max(0, termObj.aabb.minX - partObj.aabb.maxX, partObj.aabb.minX - termObj.aabb.maxX);
        const dz = Math.max(0, termObj.aabb.minZ - partObj.aabb.maxZ, partObj.aabb.minZ - termObj.aabb.maxZ);
        const gapM = Math.hypot(dx, dz) / WORLD_SCALE;
        if (gapM < minAabbGapM) minAabbGapM = gapM;
      }

      if (!aabbsOverlap3D(termObj.aabb, partObj.aabb, 1e-6)) continue;
      const res = testMeshPair3D(termObj, partObj);
      if (res.intersects) {
        hits.push({
          partKey: partObj.key,
          partType: partObj.meta.partType,
          meshLayer: partObj.meta.meshLayer,
          partStationId: partObj.meta.stationId,
          corridorIdx: partObj.meta.corridorIdx ?? null,
          mesh3D: res
        });
      } else if (res.status === 'review_required') {
        const rev = {
          terminalKey: termObj.key,
          stationId: termObj.meta.stationId,
          partKey: partObj.key,
          partType: partObj.meta.partType,
          meshLayer: partObj.meta.meshLayer,
          reviewReasons: res.reviewReasons
        };
        reviews.push(rev);
        reviewRequiredParts.push(rev);
      }
    }

    const stationSummary = {
      stationId: termObj.meta.stationId,
      stationName: termObj.meta.stationName,
      terminalKey: termObj.key,
      terminalDimsM: { w: termObj.meta.w, d: termObj.meta.d, h: termObj.meta.h },
      focusPointMeters: { wx: termObj.meta.x, wz: termObj.meta.z },
      hitCount: hits.length,
      hitPartTypes: [...new Set(hits.map(h => h.partType))],
      totalIntersectingTriPairs: hits.reduce((s, h) => s + h.mesh3D.intersectingTriPairs, 0),
      hits,
      reviewCount: reviews.length,
      minSameStationAabbGapM: Number.isFinite(minAabbGapM) ? minAabbGapM : null
    };

    if (hits.length > 0) {
      conflictingStations.push(stationSummary);
    } else {
      cleanControlStations.push(stationSummary);
    }
  }

  frameGeo.dispose();
  glassGeo.dispose();
  if (termInst) termInst.material.dispose();
  frameMesh.material.dispose();
  glassMesh.material.dispose();
  if (ownsGeos) {
    for (const g of Object.values(geos)) g.dispose();
  }

  return {
    terminalCount: terminalObjs.length,
    complexCount: complexes.length,
    stationPartCount: allPartObjs.length,
    conflictingStations,
    cleanControlStations,
    reviewRequiredParts,
    modelPlanMismatches
  };
}
