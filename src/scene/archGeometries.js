import * as THREE from 'three';

/**
 * Gongbi / Jiehua + Futuristic Modernist 3D Architectural Typologies & Ribbon-Glass Shader
 *
 * Combines restrained, low-saturation Xuan-paper ivory & pine-soot ink outlines (铁线描)
 * with rich horizontal AND vertical architectural diversity:
 *   - Classical & heritage horizontal-ribbon blocks (mansard, 3-bay townhouse, corner pavilion,
 *     grand tiered station/civic hall, 4-wing courtyard compound)
 *   - Futuristic horizontal continuous ribbon-window slabs (curtain block, twin-wing atrium,
 *     deep-slab panoramic residence, cruciform loggia block, chamfered octagon, L-plan block,
 *     stepped cantilevered terrace block, staggered wide-slot complex)
 *   - Futuristic vertical-fin / vertical-ribbon towers (uninterrupted vertical fin shaft,
 *     asymmetric vertical-vs-horizontal blade pair)
 *   - Minimalist pitched-roof residential houses (一戸建て) with asymmetric horizontal ribbon glazing
 *
 * Zero mid-facade horizontal beams/belt-courses crossing any window!
 *
 * Every unit geometry is normalized strictly inside x,z in [-0.5, 0.5], y in [0, 1]
 * with per-vertex `aPartMask` and analytical `aFaceUV` (`vec3(u, v, fanMode)`):
 *   0.00 = Classical / heritage facade with sleek horizontal ribbon strips
 *   0.12 = Detached small house facade (asymmetric horizontal ribbon strips + timber Genkan)
 *   0.14 = 3-bay terraced shophouse facade (clean horizontal ribbon glazing, no crossing visor)
 *   0.22 = Futuristic continuous horizontal wrap-around ribbon curtain wall
 *   0.28 = Futuristic deep-slab cantilevered horizontal ribbon residence
 *   0.30 = Futuristic vertical-fin / continuous vertical ribbon-glass tower
 *   0.32 = Futuristic staggered wide-slot horizontal ribbon complex
 *   0.38 = Ground plinth / corner pilaster / top parapet wall trim (never mid-wall!)
 *   0.55 = Recessed rooftop stone terrace / courtyard deck (Jiehua stone paver grid)
 *   1.00 = Pitched clay-tile roof / overhanging eave / dark ink-slate parapet coping / canopy
 */

function mergeNonIndexedParts(parts) {
  let totalVerts = 0;
  const converted = [];
  for (const { geo, mask } of parts) {
    const g = geo.index ? geo.toNonIndexed() : geo;
    g.computeVertexNormals();
    totalVerts += g.getAttribute('position').count;
    converted.push({ g, mask });
  }

  const posOut = new Float32Array(totalVerts * 3);
  const normOut = new Float32Array(totalVerts * 3);
  const maskOut = new Float32Array(totalVerts);
  const faceUvOut = new Float32Array(totalVerts * 3);

  let offset = 0;
  for (const { g, mask } of converted) {
    const p = g.getAttribute('position');
    const n = g.getAttribute('normal');
    const fuv = g.getAttribute('aFaceUV');
    posOut.set(p.array, offset * 3);
    normOut.set(n.array, offset * 3);
    if (fuv && fuv.itemSize === 3) {
      faceUvOut.set(fuv.array, offset * 3);
    } else {
      for (let i = 0; i < p.count; i++) {
        faceUvOut[(offset + i) * 3] = 0.5;
        faceUvOut[(offset + i) * 3 + 1] = 0.5;
        faceUvOut[(offset + i) * 3 + 2] = 0.0;
      }
    }
    for (let i = 0; i < p.count; i++) {
      maskOut[offset + i] = mask;
    }
    offset += p.count;
    g.dispose();
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(posOut, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(normOut, 3));
  out.setAttribute('aPartMask', new THREE.BufferAttribute(maskOut, 1));
  out.setAttribute('aFaceUV', new THREE.BufferAttribute(faceUvOut, 3));
  return out;
}

const RECT_QUAD_UV3 = [
  0, 0, 0,  1, 0, 0,  1, 1, 0,
  0, 0, 0,  1, 1, 0,  0, 1, 0
];

function pushRectQuad(tris, uvs, a, b, c, d) {
  tris.push(...a, ...b, ...c, ...a, ...c, ...d);
  uvs.push(...RECT_QUAD_UV3);
}

/**
 * Emits a centroid-fanned convex polygon (k >= 3 vertices in CCW outward order).
 * aFaceUV = (edgeT, altitudeFrac, 1.0) guarantees exact screen-pixel perpendicular
 * edge distance v / fwidth(v) on triangles, trapezoids, hipped roofs & octagons
 * with zero internal diagonal artifacts.
 */
function pushConvexPolyFan(tris, uvs, pts) {
  const n = pts.length;
  if (n < 3) return;
  let mx = 0, my = 0, mz = 0;
  for (let i = 0; i < n; i++) {
    mx += pts[i][0];
    my += pts[i][1];
    mz += pts[i][2];
  }
  mx /= n;
  my /= n;
  mz /= n;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    tris.push(mx, my, mz, a[0], a[1], a[2], b[0], b[1], b[2]);
    uvs.push(0.5, 1.0, 1.0,  0.0, 0.0, 1.0,  1.0, 0.0, 1.0);
  }
}

function makePartFromBuffers(tris, uvs, mask) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(tris), 3));
  geo.setAttribute('aFaceUV', new THREE.BufferAttribute(new Float32Array(uvs), 3));
  geo.computeVertexNormals();
  return { geo, mask };
}

/**
 * 5-face bottomless rectangular box helper (10 triangles) with exact [0..1]x[0..1] `aFaceUV` per face.
 */
function makeBoxPart(w, h, d, cx, y0, cz, mask = 0.0) {
  const hw = w * 0.5;
  const hd = d * 0.5;
  const x0 = cx - hw;
  const x1 = cx + hw;
  const z0 = cz - hd;
  const z1 = cz + hd;
  const y1 = y0 + h;

  const tris = [];
  const uvs = [];
  // +Z front
  pushRectQuad(tris, uvs, [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]);
  // -Z back
  pushRectQuad(tris, uvs, [x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]);
  // +X right
  pushRectQuad(tris, uvs, [x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]);
  // -X left
  pushRectQuad(tris, uvs, [x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]);
  // +Y top
  pushRectQuad(tris, uvs, [x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]);
  return makePartFromBuffers(tris, uvs, mask);
}

/**
 * Straight bottomless extruded polygon prism from y0..y1 with exact `aFaceUV` on all vertical facets & top cap.
 */
function makeStraightPrismPart(pts2D, y0, y1, mask = 0.22, cxOff = 0, czOff = 0, scaleXZ = 1.0) {
  const n = pts2D.length;
  const tris = [];
  const uvs = [];
  const ringTop = [];
  for (let i = 0; i < n; i++) {
    const ax = cxOff + pts2D[i][0] * scaleXZ;
    const az = czOff + pts2D[i][1] * scaleXZ;
    const bx = cxOff + pts2D[(i + 1) % n][0] * scaleXZ;
    const bz = czOff + pts2D[(i + 1) % n][1] * scaleXZ;
    pushRectQuad(tris, uvs, [ax, y0, az], [bx, y0, bz], [bx, y1, bz], [ax, y1, az]);
    ringTop.push([ax, y1, az]);
  }
  let area2 = 0;
  for (let i = 0; i < n; i++) {
    const [xA, zA] = ringTop[i];
    const [xB, zB] = ringTop[(i + 1) % n];
    area2 += xA * zB - xB * zA;
  }
  const capPts = area2 > 0 ? [...ringTop].reverse() : ringTop;
  pushConvexPolyFan(tris, uvs, capPts);
  return makePartFromBuffers(tris, uvs, mask);
}

/**
 * Extruded polygon frustum roof / skirt from base scale `s0` at `y0` to top scale `s1` at `y1`.
 */
function makePolygonFrustumRoofPart(pts2D, y0, y1, s0, s1, cxOff = 0, czOff = 0, mask = 1.0) {
  const n = pts2D.length;
  const tris = [];
  const uvs = [];
  const topRing = [];
  const botRing = [];
  for (let i = 0; i < n; i++) {
    const ax0 = cxOff + pts2D[i][0] * s0;
    const az0 = czOff + pts2D[i][1] * s0;
    const bx0 = cxOff + pts2D[(i + 1) % n][0] * s0;
    const bz0 = czOff + pts2D[(i + 1) % n][1] * s0;

    const ax1 = cxOff + pts2D[i][0] * s1;
    const az1 = czOff + pts2D[i][1] * s1;
    const bx1 = cxOff + pts2D[(i + 1) % n][0] * s1;
    const bz1 = czOff + pts2D[(i + 1) % n][1] * s1;

    pushConvexPolyFan(tris, uvs, [[ax0, y0, az0], [bx0, y0, bz0], [bx1, y1, bz1], [ax1, y1, az1]]);
    botRing.push([ax0, y0, az0]);
    topRing.push([ax1, y1, az1]);
  }
  let area2 = 0;
  for (let i = 0; i < n; i++) {
    const [xA, zA] = pts2D[i];
    const [xB, zB] = pts2D[(i + 1) % n];
    area2 += xA * zB - xB * zA;
  }
  if (s1 > 0.02) {
    pushConvexPolyFan(tris, uvs, area2 > 0 ? [...topRing].reverse() : topRing);
  }
  pushConvexPolyFan(tris, uvs, area2 > 0 ? botRing : [...botRing].reverse());
  return makePartFromBuffers(tris, uvs, mask);
}

/**
 * 4-sloped hipped or mansard pyramid frustum roof from y0..y1 with exact centroid-fanned trapezoid UVs.
 */
function makeHippedRoofPart(bx, bz, tx, tz, y0, y1, cx = 0, cz = 0, mask = 1.0) {
  const hx0 = bx * 0.5;
  const hz0 = bz * 0.5;
  const hx1 = Math.max(0.008, tx * 0.5);
  const hz1 = Math.max(0.008, tz * 0.5);

  const b0 = [cx - hx0, y0, cz - hz0];
  const b1 = [cx + hx0, y0, cz - hz0];
  const b2 = [cx + hx0, y0, cz + hz0];
  const b3 = [cx - hx0, y0, cz + hz0];

  const t0 = [cx - hx1, y1, cz - hz1];
  const t1 = [cx + hx1, y1, cz - hz1];
  const t2 = [cx + hx1, y1, cz + hz1];
  const t3 = [cx - hx1, y1, cz + hz1];

  const tris = [];
  const uvs = [];
  pushConvexPolyFan(tris, uvs, [b0, t0, t1, b1]); // -Z slope
  pushConvexPolyFan(tris, uvs, [b1, t1, t2, b2]); // +X slope
  pushConvexPolyFan(tris, uvs, [b2, t2, t3, b3]); // +Z slope
  pushConvexPolyFan(tris, uvs, [b3, t3, t0, b0]); // -X slope
  if (tx > 0.02 && tz > 0.02) {
    pushRectQuad(tris, uvs, t3, t2, t1, t0);
  }
  pushRectQuad(tris, uvs, b0, b1, b2, b3);
  return makePartFromBuffers(tris, uvs, mask);
}

/**
 * Analytical overhanging 2-slope Jiehua pitched gable roof with triangular gable end walls,
 * bargeboard fascias, and raised central ridge beam.
 */
function makeGableRoofWithWalls(wallW, wallD, eaveW, eaveD, yEave, yPeak, cx = 0, cz = 0, wallMask = 0.12) {
  const parts = [];
  const hw = wallW * 0.5;
  const hd = wallD * 0.5;
  const yTopWall = yPeak - 0.012;

  const wTris = [];
  const wUvs = [];
  pushConvexPolyFan(wTris, wUvs, [
    [cx - hw, yEave, cz + hd],
    [cx + hw, yEave, cz + hd],
    [cx, yTopWall, cz + hd]
  ]);
  pushConvexPolyFan(wTris, wUvs, [
    [cx + hw, yEave, cz - hd],
    [cx - hw, yEave, cz - hd],
    [cx, yTopWall, cz - hd]
  ]);
  parts.push(makePartFromBuffers(wTris, wUvs, wallMask));

  const ehw = eaveW * 0.5;
  const ehd = eaveD * 0.5;
  const yDrop = yEave - 0.018;
  const thick = 0.028;

  const rTris = [];
  const rUvs = [];

  const L0F = [cx - ehw, yDrop, cz + ehd];
  const L0B = [cx - ehw, yDrop, cz - ehd];
  const L1F = [cx - ehw, yDrop + thick, cz + ehd];
  const L1B = [cx - ehw, yDrop + thick, cz - ehd];

  const P0F = [cx, yPeak - 0.008, cz + ehd];
  const P0B = [cx, yPeak - 0.008, cz - ehd];
  const P1F = [cx, yPeak - 0.008 + thick, cz + ehd];
  const P1B = [cx, yPeak - 0.008 + thick, cz - ehd];

  const R0F = [cx + ehw, yDrop, cz + ehd];
  const R0B = [cx + ehw, yDrop, cz - ehd];
  const R1F = [cx + ehw, yDrop + thick, cz + ehd];
  const R1B = [cx + ehw, yDrop + thick, cz - ehd];

  pushRectQuad(rTris, rUvs, L1B, L1F, P1F, P1B);
  pushRectQuad(rTris, rUvs, P1F, R1F, R1B, P1B);
  pushRectQuad(rTris, rUvs, L0F, L0B, P0B, P0F);
  pushRectQuad(rTris, rUvs, P0B, R0B, R0F, P0F);
  pushRectQuad(rTris, rUvs, L0B, L0F, L1F, L1B);
  pushRectQuad(rTris, rUvs, R0F, R0B, R1B, R1F);
  pushRectQuad(rTris, rUvs, L0F, P0F, P1F, L1F);
  pushRectQuad(rTris, rUvs, P0F, R0F, R1F, P1F);
  pushRectQuad(rTris, rUvs, P0B, L0B, L1B, P1B);
  pushRectQuad(rTris, rUvs, R0B, P0B, P1B, R1B);
  parts.push(makePartFromBuffers(rTris, rUvs, 1.0));

  const ridgeW = Math.min(0.044, eaveW * 0.11);
  parts.push(makeBoxPart(ridgeW, 0.024, eaveD * 1.01, cx, yPeak + thick - 0.016, cz, 1.0));

  return parts;
}

/**
 * Clean hollow perimeter rooftop parapet wall + slim ink-slate coping
 * enclosing a recessed stone-paved roof terrace (aPartMask = 0.55).
 */
function makePerimeterRoofCrown(w, d, yDeck, parH = 0.032, wallT = 0.038, cx = 0, cz = 0, cornerPosts = false) {
  const parts = [];
  parts.push(makeBoxPart(Math.max(0.08, w - wallT * 1.5), 0.014, Math.max(0.08, d - wallT * 1.5), cx, yDeck - 0.012, cz, 0.55));

  const zOff = (d - wallT) * 0.5;
  const xOff = (w - wallT) * 0.5;
  const innerD = Math.max(0.04, d - wallT * 2);

  parts.push(makeBoxPart(w, parH, wallT, cx, yDeck, cz + zOff, 0.38));
  parts.push(makeBoxPart(w, parH, wallT, cx, yDeck, cz - zOff, 0.38));
  parts.push(makeBoxPart(wallT, parH, innerD, cx - xOff, yDeck, cz, 0.38));
  parts.push(makeBoxPart(wallT, parH, innerD, cx + xOff, yDeck, cz, 0.38));

  const copT = wallT * 1.18;
  const copH = 0.010;
  const yCop = yDeck + parH;
  parts.push(makeBoxPart(w + 0.010, copH, copT, cx, yCop, cz + zOff, 1.0));
  parts.push(makeBoxPart(w + 0.010, copH, copT, cx, yCop, cz - zOff, 1.0));
  parts.push(makeBoxPart(copT, copH, innerD + 0.008, cx - xOff, yCop, cz, 1.0));
  parts.push(makeBoxPart(copT, copH, innerD + 0.008, cx + xOff, yCop, cz, 1.0));

  if (cornerPosts) {
    const postS = wallT * 1.32;
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        parts.push(makeBoxPart(postS, copH + 0.008, postS, cx + sx * xOff, yCop, cz + sz * zOff, 1.0));
      }
    }
  }
  return parts;
}

/**
 * Sleek futuristic flat-roofed recessed sky-pavilion + cantilevered canopy
 * (replaces old clunky hipped mini-pavilions on modern buildings).
 */
function makeModernSkyPavilion(w, d, yBase, h = 0.044, cx = 0, cz = 0, facadeMask = 0.22) {
  return [
    makeBoxPart(w, h, d, cx, yBase, cz, facadeMask),
    makeBoxPart(w + 0.06, 0.014, d + 0.06, cx, yBase + h, cz, 1.0)
  ];
}

/**
 * Corner structural pilasters framing a classical/heritage block.
 */
function makeCornerPilasters(w, d, y0, h, pilS = 0.046, cx = 0, cz = 0, mask = 0.38) {
  const parts = [];
  const xOff = w * 0.5 - pilS * 0.38;
  const zOff = d * 0.5 - pilS * 0.38;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      parts.push(makeBoxPart(pilS, h, pilS, cx + sx * xOff, y0, cz + sz * zOff, mask));
    }
  }
  return parts;
}

export function createArchitecturalGeometries() {
  // === 5 HERITAGE & CIVIC BLOCKS (Sleek horizontal ribbon windows, ZERO mid-wall beams!) ===

  // 1. euro_mansard: Classical Mansard Block (no mid-wall belt course!)
  const euroMansard = mergeNonIndexedParts([
    makeBoxPart(0.92, 0.13, 0.88, 0, 0.00, 0, 0.38),
    makeBoxPart(0.94, 0.018, 0.90, 0, 0.13, 0, 0.38),
    makeBoxPart(0.90, 0.58, 0.86, 0, 0.148, 0, 0.00),
    ...makeCornerPilasters(0.90, 0.86, 0.148, 0.58, 0.046, 0, 0, 0.38),
    makeBoxPart(0.96, 0.028, 0.92, 0, 0.728, 0, 0.38),
    makeHippedRoofPart(0.98, 0.94, 0.56, 0.52, 0.756, 0.95, 0, 0, 1.0),
    makeBoxPart(0.52, 0.016, 0.48, 0, 0.945, 0, 0.55),
    makeBoxPart(0.08, 0.052, 0.08, -0.17, 0.94, +0.10, 0.38),
    makeBoxPart(0.095, 0.014, 0.095, -0.17, 0.988, +0.10, 1.0),
    makeBoxPart(0.08, 0.048, 0.08, +0.17, 0.94, -0.10, 0.38),
    makeBoxPart(0.095, 0.014, 0.095, +0.17, 0.984, -0.10, 1.0)
  ]);

  // 2. euro_row_gables: 3-Bay Terraced Shophouse / Gabled Townhouse Row (removed 1st-floor visor crossing windows!)
  const rowParts = [
    makeBoxPart(0.94, 0.07, 0.88, 0, 0.00, 0, 0.38),
    ...makeCornerPilasters(0.93, 0.87, 0.07, 0.60, 0.040, 0, 0, 0.38)
  ];
  const bayCenters = [-0.315, 0.0, 0.315];
  const bayEaves = [0.68, 0.72, 0.66];
  const bayPeaks = [0.95, 0.99, 0.93];
  for (let b = 0; b < 3; b++) {
    const bx = bayCenters[b];
    rowParts.push(makeBoxPart(0.30, bayEaves[b] - 0.07, 0.86, bx, 0.07, 0, 0.14));
    rowParts.push(...makeGableRoofWithWalls(0.30, 0.86, 0.335, 0.93, bayEaves[b], bayPeaks[b], bx, 0, 0.14));
  }
  for (const px of [-0.158, +0.158]) {
    rowParts.push(makeBoxPart(0.026, 0.70, 0.89, px, 0.00, 0, 0.38));
  }
  const euroRowGables = mergeNonIndexedParts(rowParts);

  // 3. euro_turret_corner: Double-Eave Corner Pavilion Block
  const pavOctPts = [
    [-0.08,  0.19], [ 0.08,  0.19],
    [ 0.19,  0.08], [ 0.19, -0.08],
    [ 0.08, -0.19], [-0.08, -0.19],
    [-0.19, -0.08], [-0.19,  0.08]
  ];
  const euroTurretCorner = mergeNonIndexedParts([
    makeBoxPart(0.84, 0.12, 0.82, -0.04, 0.00, -0.04, 0.38),
    makeBoxPart(0.82, 0.52, 0.80, -0.04, 0.12, -0.04, 0.00),
    ...makeCornerPilasters(0.82, 0.80, 0.12, 0.52, 0.044, -0.04, -0.04, 0.38),
    makeBoxPart(0.88, 0.026, 0.86, -0.04, 0.64, -0.04, 0.38),
    makeHippedRoofPart(0.90, 0.88, 0.34, 0.24, 0.666, 0.84, -0.04, -0.04, 1.0),
    makeBoxPart(0.36, 0.024, 0.05, -0.04, 0.835, -0.04, 1.0),
    makeStraightPrismPart(pavOctPts, 0.00, 0.68, 0.00, 0.26, 0.25, 1.0),
    makePolygonFrustumRoofPart(pavOctPts, 0.675, 0.735, 1.18, 0.84, 0.26, 0.25, 1.0),
    makeStraightPrismPart(pavOctPts, 0.73, 0.845, 0.00, 0.26, 0.25, 0.82),
    makePolygonFrustumRoofPart(pavOctPts, 0.84, 0.975, 1.05, 0.08, 0.26, 0.25, 1.0),
    makeBoxPart(0.036, 0.032, 0.036, 0.26, 0.968, 0.25, 1.0)
  ]);

  // 4. euro_chateau: Grand Tiered Hipped Station & Civic Hall
  const euroChateau = mergeNonIndexedParts([
    makeBoxPart(0.94, 0.13, 0.80, 0, 0.00, 0, 0.38),
    makeBoxPart(0.38, 0.28, 0.10, 0, 0.00, 0.41, 0.38),
    makeHippedRoofPart(0.44, 0.16, 0.24, 0.04, 0.28, 0.35, 0, 0.41, 1.0),
    makeBoxPart(0.90, 0.44, 0.74, 0, 0.13, 0, 0.00),
    ...makeCornerPilasters(0.90, 0.74, 0.13, 0.44, 0.048, 0, 0, 0.38),
    makeBoxPart(0.95, 0.026, 0.79, 0, 0.57, 0, 0.38),
    makeHippedRoofPart(0.98, 0.83, 0.58, 0.44, 0.595, 0.72, 0, 0, 1.0),
    makeBoxPart(0.24, 0.54, 0.78, -0.34, 0.13, 0, 0.00),
    makeHippedRoofPart(0.30, 0.84, 0.08, 0.38, 0.67, 0.80, -0.34, 0, 1.0),
    makeBoxPart(0.04, 0.024, 0.40, -0.34, 0.795, 0, 1.0),
    makeBoxPart(0.24, 0.54, 0.78, +0.34, 0.13, 0, 0.00),
    makeHippedRoofPart(0.30, 0.84, 0.08, 0.38, 0.67, 0.80, +0.34, 0, 1.0),
    makeBoxPart(0.04, 0.024, 0.40, +0.34, 0.795, 0, 1.0),
    makeBoxPart(0.48, 0.15, 0.44, 0, 0.70, 0, 0.00),
    makeBoxPart(0.52, 0.024, 0.48, 0, 0.85, 0, 0.38),
    makeHippedRoofPart(0.58, 0.54, 0.22, 0.08, 0.872, 0.975, 0, 0, 1.0),
    makeBoxPart(0.26, 0.028, 0.048, 0, 0.972, 0, 1.0)
  ]);

  // 5. euro_courtyard: 4-Wing Hollow Courtyard Compound
  const euroCourtyard = mergeNonIndexedParts([
    makeBoxPart(0.46, 0.03, 0.46, 0, 0.00, 0, 0.55),
    makeBoxPart(0.94, 0.11, 0.26, 0, 0.00,  0.34, 0.38),
    makeBoxPart(0.92, 0.61, 0.25, 0, 0.11,  0.34, 0.00),
    makeBoxPart(0.96, 0.024, 0.28, 0, 0.72, 0.34, 0.38),
    makeHippedRoofPart(0.98, 0.32, 0.68, 0.04, 0.744, 0.95, 0, 0.34, 1.0),
    makeBoxPart(0.70, 0.024, 0.042, 0, 0.946, 0.34, 1.0),

    makeBoxPart(0.94, 0.11, 0.26, 0, 0.00, -0.34, 0.38),
    makeBoxPart(0.92, 0.61, 0.25, 0, 0.11, -0.34, 0.00),
    makeBoxPart(0.96, 0.024, 0.28, 0, 0.72, -0.34, 0.38),
    makeHippedRoofPart(0.98, 0.32, 0.68, 0.04, 0.744, 0.95, 0, -0.34, 1.0),
    makeBoxPart(0.70, 0.024, 0.042, 0, 0.946, -0.34, 1.0),

    makeBoxPart(0.26, 0.11, 0.44, -0.34, 0.00, 0, 0.38),
    makeBoxPart(0.25, 0.61, 0.44, -0.34, 0.11, 0, 0.00),
    makeBoxPart(0.28, 0.024, 0.46, -0.34, 0.72, 0, 0.38),
    makeHippedRoofPart(0.32, 0.52, 0.04, 0.42, 0.744, 0.94, -0.34, 0, 1.0),
    makeBoxPart(0.042, 0.024, 0.44, -0.34, 0.936, 0, 1.0),

    makeBoxPart(0.26, 0.11, 0.44,  0.34, 0.00, 0, 0.38),
    makeBoxPart(0.25, 0.61, 0.44,  0.34, 0.11, 0, 0.00),
    makeBoxPart(0.28, 0.024, 0.46,  0.34, 0.72, 0, 0.38),
    makeHippedRoofPart(0.32, 0.52, 0.04, 0.42, 0.744, 0.94,  0.34, 0, 1.0),
    makeBoxPart(0.042, 0.024, 0.44,  0.34, 0.936, 0, 1.0)
  ]);

  // === 10 FUTURISTIC MODERNIST URBAN TYPOLOGIES (HORIZONTAL + VERTICAL + STEPPED + STAGGERED!) ===

  // 6. jp_curtain_tower: Sleek Continuous Horizontal Ribbon-Window Tower (ZERO mid-wall beam or cross-bars!)
  const jpCurtainTower = mergeNonIndexedParts([
    makeBoxPart(0.90, 0.11, 0.88, 0, 0.00, 0, 0.38),
    makeBoxPart(0.90, 0.78, 0.88, 0, 0.11, 0, 0.22),
    makeBoxPart(0.94, 0.020, 0.92, 0, 0.89, 0, 0.38),
    ...makePerimeterRoofCrown(0.90, 0.88, 0.91, 0.028, 0.036, 0, 0, false),
    ...makeModernSkyPavilion(0.46, 0.38, 0.91, 0.046, -0.06, -0.05, 0.22)
  ]);

  // 7. jp_twin_fins: Interlocking Twin-Wing Atrium Block (sleek flat cantilevered skyboxes, clean ribbons)
  const jpTwinFins = mergeNonIndexedParts([
    // Left taller horizontal-ribbon wing
    makeBoxPart(0.45, 0.11, 0.88, -0.215, 0.00, +0.02, 0.38),
    makeBoxPart(0.45, 0.80, 0.88, -0.215, 0.11, +0.02, 0.22),
    makeBoxPart(0.47, 0.018, 0.90, -0.215, 0.91, +0.02, 0.38),
    ...makePerimeterRoofCrown(0.45, 0.88, 0.928, 0.026, 0.034, -0.215, +0.02, false),
    ...makeModernSkyPavilion(0.24, 0.36, 0.928, 0.042, -0.215, +0.02, 0.22),
    // Right stepped vertical-fin wing (horizontal + vertical contrast in one complex!)
    makeBoxPart(0.45, 0.11, 0.88, +0.215, 0.00, -0.02, 0.38),
    makeBoxPart(0.45, 0.72, 0.88, +0.215, 0.11, -0.02, 0.30),
    makeBoxPart(0.47, 0.018, 0.90, +0.215, 0.83, -0.02, 0.38),
    ...makePerimeterRoofCrown(0.45, 0.88, 0.848, 0.026, 0.034, +0.215, -0.02, false),
    // Central recessed glass atrium link
    makeBoxPart(0.14, 0.81, 0.66, 0.00, 0.00, 0.00, 0.22),
    makeBoxPart(0.16, 0.018, 0.68, 0.00, 0.81, 0.00, 1.0)
  ]);

  // 8. jp_mansion_slab: Futuristic Deep-Slab Panoramic Horizontal Ribbon Residence
  // (Removed mid-wall beam at y=0.50 & center cross-bars — uninterrupted sleek panoramic glazing!)
  const jpMansionSlab = mergeNonIndexedParts([
    makeBoxPart(0.92, 0.10, 0.82, 0.00, 0.00, 0, 0.38),
    makeBoxPart(0.32, 0.018, 0.10, 0.00, 0.10, 0.44, 1.0), // Entrance canopy
    makeBoxPart(0.92, 0.80, 0.82, 0.00, 0.10, 0, 0.28),
    makeBoxPart(0.95, 0.020, 0.85, 0.00, 0.90, 0, 0.38),
    ...makePerimeterRoofCrown(0.92, 0.82, 0.92, 0.028, 0.036, 0, 0, false),
    ...makeModernSkyPavilion(0.38, 0.30, 0.92, 0.042, 0.10, -0.08, 0.28)
  ]);

  // 9. jp_tower_mansion: Cruciform Corner-Loggia Residence (horizontal ribbon + modern crown)
  const jpTowerMansion = mergeNonIndexedParts([
    makeBoxPart(0.84, 0.11, 0.84, 0, 0.00, 0, 0.38),
    makeBoxPart(0.76, 0.78, 0.76, 0, 0.11, 0, 0.22),
    makeBoxPart(0.90, 0.78, 0.54, 0, 0.11, 0, 0.28),
    makeBoxPart(0.54, 0.78, 0.90, 0, 0.11, 0, 0.28),
    makeBoxPart(0.82, 0.022, 0.82, 0, 0.89, 0, 0.38),
    ...makePerimeterRoofCrown(0.78, 0.78, 0.912, 0.028, 0.036, 0, 0, false),
    ...makeModernSkyPavilion(0.38, 0.38, 0.912, 0.046, 0, 0, 0.22)
  ]);

  // 10. jp_chamfer_oct: Chamfered-Corner Futuristic Octagon (removed mid-wall belt ring!)
  const octPts = [
    [-0.30,  0.44], [ 0.30,  0.44],
    [ 0.44,  0.30], [ 0.44, -0.30],
    [ 0.30, -0.44], [-0.30, -0.44],
    [-0.44, -0.30], [-0.44,  0.30]
  ];
  const jpChamferOct = mergeNonIndexedParts([
    makeStraightPrismPart(octPts, 0.00, 0.12, 0.38, 0, 0, 1.02),
    makeStraightPrismPart(octPts, 0.12, 0.89, 0.22, 0, 0, 1.00),
    makeStraightPrismPart(octPts, 0.89, 0.922, 1.0, 0, 0, 1.03),
    makeStraightPrismPart(octPts, 0.91, 0.928, 0.55, 0, 0, 0.88),
    makeStraightPrismPart(octPts, 0.928, 0.976, 0.30, 0, 0, 0.50),
    makeStraightPrismPart(octPts, 0.976, 0.992, 1.0, 0, 0, 0.55)
  ]);

  // 11. jp_l_tower: Balanced L-Plan Corner Complex (clean ribbons + flat cantilevered skybox)
  const jpLTower = mergeNonIndexedParts([
    makeBoxPart(0.92, 0.11, 0.52,  0.00, 0.00,  0.19, 0.38),
    makeBoxPart(0.52, 0.11, 0.44, -0.20, 0.00, -0.23, 0.38),
    makeBoxPart(0.92, 0.78, 0.52,  0.00, 0.11,  0.19, 0.22),
    makeBoxPart(0.52, 0.78, 0.44, -0.20, 0.11, -0.23, 0.22),
    makeBoxPart(0.95, 0.020, 0.55,  0.00, 0.89,  0.19, 0.38),
    makeBoxPart(0.55, 0.020, 0.47, -0.20, 0.89, -0.23, 0.38),
    ...makePerimeterRoofCrown(0.92, 0.52, 0.91, 0.028, 0.036,  0.00,  0.19, false),
    ...makePerimeterRoofCrown(0.52, 0.44, 0.91, 0.028, 0.036, -0.20, -0.23, false),
    ...makeModernSkyPavilion(0.30, 0.28, 0.91, 0.044, -0.20, +0.16, 0.22)
  ]);

  // 12. jp_vert_fin_tower (NEW): Sleek Vertical-Fin / Continuous Vertical Ribbon-Glass Tower
  const jpVertFinTower = mergeNonIndexedParts([
    makeBoxPart(0.88, 0.10, 0.86, 0, 0.00, 0, 0.38),
    makeBoxPart(0.88, 0.80, 0.86, 0, 0.10, 0, 0.30),
    makeBoxPart(0.92, 0.022, 0.90, 0, 0.90, 0, 0.38),
    ...makePerimeterRoofCrown(0.88, 0.86, 0.922, 0.026, 0.034, 0, 0, false),
    ...makeModernSkyPavilion(0.52, 0.42, 0.922, 0.048, 0.04, 0.00, 0.30)
  ]);

  // 13. jp_vert_blade_pair (NEW): Asymmetric Vertical-Blade + Horizontal-Ribbon Duo Complex
  const jpVertBladePair = mergeNonIndexedParts([
    // Tall slim vertical-fin blade slab on rear/left
    makeBoxPart(0.54, 0.10, 0.88, -0.18, 0.00,  0.00, 0.38),
    makeBoxPart(0.54, 0.82, 0.88, -0.18, 0.10,  0.00, 0.30),
    makeBoxPart(0.58, 0.022, 0.92, -0.18, 0.92, 0.00, 1.0),
    makeBoxPart(0.46, 0.014, 0.80, -0.18, 0.94, 0.00, 0.55),
    // Lower wide cantilevered horizontal-ribbon wing on front/right
    makeBoxPart(0.44, 0.09, 0.72, +0.25, 0.00, +0.06, 0.38),
    makeBoxPart(0.44, 0.56, 0.72, +0.25, 0.09, +0.06, 0.22),
    makeBoxPart(0.48, 0.020, 0.76, +0.25, 0.65, +0.06, 1.0),
    makeBoxPart(0.38, 0.014, 0.64, +0.25, 0.67, +0.06, 0.55)
  ]);

  // 14. jp_stepped_ribbon (NEW): 3-Tier Cantilevered Stepped Horizontal Ribbon Block
  const jpSteppedRibbon = mergeNonIndexedParts([
    // Ground plinth
    makeBoxPart(0.92, 0.09, 0.86, 0.00, 0.00, 0.00, 0.38),
    // Tier 1: broad base horizontal slab
    makeBoxPart(0.92, 0.33, 0.86, 0.00, 0.09, 0.00, 0.28),
    makeBoxPart(0.95, 0.018, 0.89, 0.00, 0.42, 0.00, 1.0),
    makeBoxPart(0.86, 0.012, 0.80, 0.00, 0.436, 0.00, 0.55),
    // Tier 2: slightly offset cantilevered mid volume
    makeBoxPart(0.76, 0.27, 0.70, -0.05, 0.436, +0.04, 0.22),
    makeBoxPart(0.80, 0.018, 0.74, -0.05, 0.706, +0.04, 1.0),
    makeBoxPart(0.70, 0.012, 0.64, -0.05, 0.722, +0.04, 0.55),
    // Tier 3: crown studio volume with flat overhanging canopy
    makeBoxPart(0.56, 0.22, 0.54, +0.06, 0.722, -0.04, 0.32),
    makeBoxPart(0.62, 0.020, 0.60, +0.06, 0.942, -0.04, 1.0)
  ]);

  // 15. jp_slot_complex (NEW): Staggered Wide-Slot Interlocking Modernist Complex
  const jpSlotComplex = mergeNonIndexedParts([
    // Main front-shifted staggered slot volume
    makeBoxPart(0.90, 0.10, 0.68, 0.00, 0.00, +0.11, 0.38),
    makeBoxPart(0.90, 0.78, 0.68, 0.00, 0.10, +0.11, 0.32),
    makeBoxPart(0.94, 0.020, 0.72, 0.00, 0.88, +0.11, 0.38),
    ...makePerimeterRoofCrown(0.90, 0.68, 0.90, 0.024, 0.032, 0.00, +0.11, false),
    // Offset taller rear accent box (vertical-ribbon texture contrast)
    makeBoxPart(0.56, 0.10, 0.42, +0.14, 0.00, -0.24, 0.38),
    makeBoxPart(0.56, 0.84, 0.42, +0.14, 0.10, -0.24, 0.30),
    makeBoxPart(0.60, 0.020, 0.46, +0.14, 0.94, -0.24, 1.0),
    makeBoxPart(0.48, 0.014, 0.34, +0.14, 0.958, -0.24, 0.55)
  ]);

  // === 3 MINIMALIST PITCHED-ROOF RESIDENTIAL HOUSES (Removed all mid-wall bars at y=0.35!) ===

  // 16. ikkodate_gable: Overhanging Pitched Gable House with asymmetric horizontal ribbon glazing
  const ikkodateGable = mergeNonIndexedParts([
    makeBoxPart(0.87, 0.08, 0.85, 0, 0.00, 0, 0.38),
    makeBoxPart(0.84, 0.57, 0.82, 0, 0.08, 0, 0.12),
    makeBoxPart(0.26, 0.022, 0.10, 0, 0.27, 0.44, 1.0), // Front Genkan porch eave
    ...makeGableRoofWithWalls(0.84, 0.82, 0.97, 0.95, 0.65, 0.97, 0, 0, 0.12)
  ]);

  // 17. ikkodate_hip: Overhanging 4-Slope Hipped-Roof House with horizontal ribbon glazing
  const ikkodateHip = mergeNonIndexedParts([
    makeBoxPart(0.87, 0.08, 0.87, 0, 0.00, 0, 0.38),
    makeBoxPart(0.84, 0.57, 0.84, 0, 0.08, 0, 0.12),
    makeBoxPart(0.26, 0.022, 0.10, 0, 0.27, 0.45, 1.0),
    makeHippedRoofPart(0.98, 0.98, 0.32, 0.08, 0.64, 0.97, 0, 0, 1.0),
    makeBoxPart(0.36, 0.028, 0.052, 0, 0.966, 0, 1.0)
  ]);

  // 18. ikkodate_shed: Stepped Double-Gable Courtyard House (no mid-wall bar!)
  const ikkodateShed = mergeNonIndexedParts([
    makeBoxPart(0.58, 0.08, 0.85, -0.14, 0.00, 0.02, 0.38),
    makeBoxPart(0.56, 0.58, 0.82, -0.14, 0.08, 0.02, 0.12),
    ...makeGableRoofWithWalls(0.56, 0.82, 0.67, 0.93, 0.66, 0.97, -0.14, 0.02, 0.12),
    makeBoxPart(0.36, 0.08, 0.72, +0.26, 0.00, -0.04, 0.38),
    makeBoxPart(0.34, 0.39, 0.70, +0.26, 0.08, -0.04, 0.12),
    makeHippedRoofPart(0.43, 0.80, 0.10, 0.34, 0.465, 0.70, +0.26, -0.04, 1.0),
    makeBoxPart(0.042, 0.024, 0.36, +0.26, 0.695, -0.04, 1.0)
  ]);

  return {
    euro_mansard: euroMansard,
    euro_row_gables: euroRowGables,
    euro_turret_corner: euroTurretCorner,
    euro_chateau: euroChateau,
    euro_courtyard: euroCourtyard,
    jp_curtain_tower: jpCurtainTower,
    jp_twin_fins: jpTwinFins,
    jp_mansion_slab: jpMansionSlab,
    jp_tower_mansion: jpTowerMansion,
    jp_chamfer_oct: jpChamferOct,
    jp_l_tower: jpLTower,
    jp_vert_fin_tower: jpVertFinTower,
    jp_vert_blade_pair: jpVertBladePair,
    jp_stepped_ribbon: jpSteppedRibbon,
    jp_slot_complex: jpSlotComplex,
    ikkodate_gable: ikkodateGable,
    ikkodate_hip: ikkodateHip,
    ikkodate_shed: ikkodateShed
  };
}

/**
 * Shared default building environment uniforms (mutated in-place by RailwayScene time/weather loop)
 */
export function createBuildingEnvUniforms() {
  return {
    uNightFactor: { value: 0.0 },
    uTimeSec: { value: 0.0 },
    uSkyReflectColor: { value: new THREE.Color(0x567b9c) }
  };
}

/**
 * Gongbi / Jiehua + Futuristic Ribbon-Glass Architectural Material (LOD 0):
 * - True unrotated physical-meter local coordinates (vScaledPos) across any street angle.
 * - Layered daytime ribbon-glass depth: deep cobalt-slate cavity, upper lintel drop shadow,
 *   subtle diagonal sky specular sheen, slim pale lower sill, near-field hairline seams only.
 * - Zero boxy square windows, zero mid-wall beams, zero vertical picket balustrades!
 * - Distinct horizontal continuous ribbon (0.22), deep-slab panoramic ribbon (0.28),
 *   vertical-fin continuous glass slots (0.30), and staggered wide-slot ribbons (0.32).
 * - Crisp screen-space derivative-calibrated pine-soot ink outlines (铁线描).
 */
export function createArchitecturalBuildingMaterial({
  vertexColors = false,
  useAttrUnitY = false,
  envUniforms = null
} = {}) {
  const env = envUniforms || createBuildingEnvUniforms();
  const mat = new THREE.MeshLambertMaterial({ color: 0xffffff, vertexColors });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uNightFactor = env.uNightFactor;
    shader.uniforms.uTimeSec = env.uTimeSec;
    shader.uniforms.uSkyReflectColor = env.uSkyReflectColor;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute float aPartMask;
        attribute vec3 aRoofColor;
        attribute vec3 aFaceUV;
        ${useAttrUnitY ? 'attribute float aUnitY;' : ''}
        varying float vPartMask;
        varying vec3 vRoofCol;
        varying vec3 vFaceUV;
        varying float vUnitY;
        varying vec3 vObjPosArch;
        varying vec3 vScaledPos;
        varying vec3 vInstScale;
        varying vec3 vWorldPosArch;
        varying vec3 vObjNormArch;
        varying float vInstSeed;
        varying float vBldgHWorld;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vPartMask = aPartMask;
        vRoofCol = aRoofColor;
        vFaceUV = aFaceUV;
        vUnitY = ${useAttrUnitY ? 'aUnitY' : 'position.y'};
        vObjPosArch = position;
        vObjNormArch = normal;
        vec4 wpArch = vec4(transformed, 1.0);
        vec3 instSc = vec3(0.24, 0.35, 0.24);
        #ifdef USE_INSTANCING
          wpArch = instanceMatrix * wpArch;
          instSc = vec3(
            length(instanceMatrix[0].xyz),
            length(instanceMatrix[1].xyz),
            length(instanceMatrix[2].xyz)
          );
          vec3 instOrig = (modelMatrix * vec4(instanceMatrix[3].xyz, 1.0)).xyz;
          vInstSeed = fract(sin(dot(instOrig.xz, vec2(12.9898, 78.233))) * 43758.5453);
          vBldgHWorld = instSc.y;
        #else
          vInstSeed = 0.37;
          vBldgHWorld = 0.35;
        #endif
        vInstScale = instSc;
        vScaledPos = position * instSc;
        vWorldPosArch = (modelMatrix * wpArch).xyz;`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uNightFactor;
        uniform float uTimeSec;
        uniform vec3 uSkyReflectColor;
        varying float vPartMask;
        varying vec3 vRoofCol;
        varying vec3 vFaceUV;
        varying float vUnitY;
        varying vec3 vObjPosArch;
        varying vec3 vScaledPos;
        varying vec3 vInstScale;
        varying vec3 vWorldPosArch;
        varying vec3 vObjNormArch;
        varying float vInstSeed;
        varying float vBldgHWorld;

        float archHash2(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
        }

        // Layered daytime futuristic ribbon-glass shading (deep cobalt-slate cavity,
        // upper lintel drop-shadow, clean vertical sky gradient, slim pale lower sill — zero diagonal streaks)
        vec3 evalRibbonGlass(float uFrac, float vFrac, float bandId, float seed, float fineVis, vec3 skyCol) {
          float topShadow = smoothstep(0.58, 0.98, vFrac);
          float roomMod = 0.91 + 0.13 * archHash2(vec2(floor(uFrac * 3.0 + bandId * 1.7), bandId + seed * 41.3));
          vec3 deepCavity = mix(vec3(0.12, 0.17, 0.23), vec3(0.06, 0.09, 0.13), topShadow);
          vec3 glassCol = deepCavity * roomMod;
          float skyGrad = smoothstep(0.10, 0.64, 1.0 - vFrac) * (1.0 - topShadow * 0.70);
          vec3 skyTint = mix(vec3(0.36, 0.48, 0.60), skyCol, 0.42);
          glassCol = mix(glassCol, skyTint, skyGrad * (0.24 + 0.08 * fineVis));
          float lowSill = 1.0 - smoothstep(0.0, 0.10, vFrac);
          glassCol = mix(glassCol, vec3(0.58, 0.64, 0.69), lowSill * 0.30);
          return glassCol;
        }`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        vec3 archEmissive = vec3(0.0);
        vec3 wallBaseCol = diffuseColor.rgb;
        // Pine-soot Gongbi charcoal ink (松烟墨色)
        vec3 pineInkCol = mix(vec3(0.115, 0.112, 0.110), vRoofCol * 0.22, 0.22);

        bool isTrimPart = (vPartMask > 0.35 && vPartMask < 0.46);
        bool isRoofDeck = (vPartMask > 0.48 && vPartMask < 0.62);
        bool isRoofPart = (vPartMask > 0.85);

        if (isTrimPart) {
          diffuseColor.rgb = mix(wallBaseCol * 0.90, vRoofCol * 1.18 + vec3(0.08), 0.30);
        } else if (isRoofDeck) {
          diffuseColor.rgb = mix(wallBaseCol * 0.86, vec3(0.79, 0.77, 0.73), 0.52);
        } else if (isRoofPart) {
          diffuseColor.rgb = vRoofCol;
        }

        // 1. Subtle grounding wash
        float baseAO = mix(0.82, 1.0, smoothstep(0.0, 0.20, vUnitY));
        diffuseColor.rgb *= baseAO;

        // Subtle Xuan-paper fiber warmth (attenuated at distance)
        {
          float grainDist = max(fwidth(vWorldPosArch.x), fwidth(vWorldPosArch.z));
          float grainFade = 1.0 - smoothstep(0.035, 0.18, grainDist);
          if (grainFade > 0.01) {
            float paperA = archHash2(floor(vWorldPosArch.xz * 4.5 + vec2(vWorldPosArch.y * 4.5, vInstSeed * 19.0)));
            float paperB = archHash2(floor(vWorldPosArch.xz * 18.0 + vec2(vWorldPosArch.y * 20.0, 3.7)));
            float paperWash = 0.972 + (paperA - 0.5) * 0.042 + (paperB - 0.5) * 0.020;
            diffuseColor.rgb *= mix(1.0, paperWash, grainFade * 0.80);
          }
        }

        // 2. Roof Tile Courses & Recessed Rooftop Stone-Paver Grid
        if (isRoofPart) {
          float horizN = length(vObjNormArch.xz);
          if (horizN > 0.14) {
            vec2 slopeDir = vObjNormArch.xz / horizN;
            float tileAcrossU = vScaledPos.x * (-slopeDir.y) + vScaledPos.z * slopeDir.x;
            float tilePitch = 0.0058;
            float tileCoord = tileAcrossU / tilePitch;
            float fwTile = fwidth(tileCoord);
            float tileVis = 1.0 - smoothstep(0.22, 0.62, fwTile);
            if (tileVis > 0.01) {
              float ribWave = sin(tileCoord * 6.2831853);
              float ribLine = smoothstep(0.45, 0.92, ribWave);
              float valleyInk = smoothstep(0.55, 0.95, -ribWave);
              vec3 litTile = diffuseColor.rgb * 1.07 + vec3(0.018);
              vec3 ribAdjusted = mix(diffuseColor.rgb, litTile, ribLine * 0.55);
              ribAdjusted = mix(ribAdjusted, pineInkCol, valleyInk * 0.34);
              diffuseColor.rgb = mix(diffuseColor.rgb, ribAdjusted, tileVis);
            }
            if (vFaceUV.z > 0.5) {
              float nearOuter = 1.0 - smoothstep(0.0, 0.24, vFaceUV.y);
              diffuseColor.rgb = mix(diffuseColor.rgb, pineInkCol, nearOuter * 0.12);
            }
          } else {
            diffuseColor.rgb *= 0.97;
          }
        } else if (isRoofDeck) {
          float perimU = min(vFaceUV.x, 1.0 - vFaceUV.x);
          float perimV = min(vFaceUV.y, 1.0 - vFaceUV.y);
          float perimWash = 1.0 - smoothstep(0.0, 0.22, min(perimU, perimV));
          diffuseColor.rgb *= (1.0 - perimWash * 0.18);

          vec2 paverCoord = vScaledPos.xz / 0.024;
          float fwPaver = max(fwidth(paverCoord.x), fwidth(paverCoord.y));
          float paverVis = 1.0 - smoothstep(0.16, 0.45, fwPaver);
          if (paverVis > 0.01) {
            vec2 pf = abs(fract(paverCoord) - 0.5);
            float jLine = smoothstep(0.46 - fwPaver * 0.8, 0.495, max(pf.x, pf.y));
            diffuseColor.rgb = mix(diffuseColor.rgb, pineInkCol, jLine * paverVis * 0.26);
          }
        }

        // 3. Futuristic Horizontal & Vertical Ribbon-Window Facades
        float isVerticalWall = (1.0 - smoothstep(0.16, 0.42, abs(vObjNormArch.y))) * (1.0 - step(0.35, vPartMask));

        if (isVerticalWall > 0.01) {
          if (vFaceUV.z < 0.5) {
            float topWash = smoothstep(0.88, 1.0, vFaceUV.y);
            float sideWash = 1.0 - smoothstep(0.0, 0.08, min(vFaceUV.x, 1.0 - vFaceUV.x));
            diffuseColor.rgb *= (1.0 - topWash * 0.08 - sideWash * 0.03);
          }

          bool isSmallHouse    = (vPartMask > 0.08 && vPartMask < 0.16);
          bool isCurtainRibbon = (vPartMask > 0.18 && vPartMask < 0.25);
          bool isDeepSlabRib   = (vPartMask > 0.25 && vPartMask < 0.292);
          bool isVertFinTower  = (vPartMask >= 0.292 && vPartMask < 0.312);
          bool isSlotComplex   = (vPartMask >= 0.312 && vPartMask < 0.35);

          if (isSmallHouse) {
            // === DETACHED HOUSES & 3-BAY SHOPHOUSES: Asymmetric Futuristic Horizontal Ribbon Windows ===
            float fwY = fwidth(vUnitY);
            float winDetailVis = 1.0 - smoothstep(0.16, 0.42, fwY);
            float fineVis = 1.0 - smoothstep(0.03, 0.12, fwY);
            bool xFacing = abs(vObjNormArch.x) > 0.5;
            float uNorm = vFaceUV.x;
            float sideId = xFacing ? (vObjNormArch.x > 0.0 ? 1.0 : 2.0) : (vObjNormArch.z > 0.0 ? 0.0 : 3.0);

            // Asymmetric wide horizontal ribbon strip per floor (64%..84% width)
            float shift1 = (archHash2(vec2(vInstSeed * 29.0, sideId * 7.1)) - 0.5) * 0.12;
            float shift2 = (archHash2(vec2(vInstSeed * 43.0, sideId * 11.3 + 2.0)) - 0.5) * 0.12;
            float halfW1 = 0.34 + 0.06 * archHash2(vec2(vInstSeed * 17.0, sideId));
            float halfW2 = 0.36 + 0.06 * archHash2(vec2(vInstSeed * 31.0, sideId + 5.0));

            float inF1Y = smoothstep(0.16, 0.18, vUnitY) * (1.0 - smoothstep(0.28, 0.30, vUnitY));
            float inF2Y = smoothstep(0.42, 0.44, vUnitY) * (1.0 - smoothstep(0.55, 0.57, vUnitY));
            float inF1X = smoothstep(0.5 - halfW1 + shift1, 0.52 - halfW1 + shift1, uNorm) *
                          (1.0 - smoothstep(0.48 + halfW1 + shift1, 0.5 + halfW1 + shift1, uNorm));
            float inF2X = smoothstep(0.5 - halfW2 + shift2, 0.52 - halfW2 + shift2, uNorm) *
                          (1.0 - smoothstep(0.48 + halfW2 + shift2, 0.5 + halfW2 + shift2, uNorm));

            float inRib1 = inF1Y * inF1X;
            float inRib2 = inF2Y * inF2X;
            float inRibbon = max(inRib1, inRib2);

            // Timber Genkan door accent on front +Z ground floor for detached houses
            float inDoor = (sideId < 0.5 && vPartMask < 0.13)
              ? step(0.08, vUnitY) * (1.0 - step(0.27, vUnitY)) * (1.0 - step(0.065, abs(vObjPosArch.x)))
              : 0.0;

            if (inDoor > 0.5 && winDetailVis > 0.01) {
              vec3 timberCol = vec3(0.28, 0.21, 0.16);
              diffuseColor.rgb = mix(diffuseColor.rgb, timberCol, winDetailVis * 0.92);
            } else if (inRibbon > 0.01) {
              float vFrac = inRib2 >= inRib1
                ? clamp((vUnitY - 0.42) / 0.15, 0.0, 1.0)
                : clamp((vUnitY - 0.16) / 0.14, 0.0, 1.0);
              float fId = inRib2 >= inRib1 ? 2.0 : 1.0;
              vec3 gCol = evalRibbonGlass(uNorm, vFrac, fId + sideId * 4.0, vInstSeed, fineVis, uSkyReflectColor);
              // Hairline vertical glazing seam only up close
              float seam = (1.0 - smoothstep(0.0, 0.028, abs(fract(uNorm * 3.0) - 0.5))) * fineVis;
              gCol = mix(gCol, pineInkCol, seam * 0.35);
              diffuseColor.rgb = mix(diffuseColor.rgb, gCol, inRibbon * winDetailVis * 0.96);

              if (uNightFactor > 0.02) {
                float wHash = archHash2(vec2(vInstSeed * 53.1 + sideId * 5.9, fId * 11.3));
                float turnOn = smoothstep(0.12 + wHash * 0.45, 0.28 + wHash * 0.45, uNightFactor);
                float isLit = step(0.36, wHash) * turnOn * inRibbon;
                vec3 lanternWarm = mix(vec3(0.98, 0.78, 0.44), vec3(0.99, 0.89, 0.68), fract(wHash * 7.9));
                archEmissive += lanternWarm * isLit * 0.72;
              }
            }
          } else {
            // Exact rotation-invariant tangent coordinate in physical world units (1 u = 100 m)
            vec2 nXZ = length(vObjNormArch.xz) > 0.05 ? normalize(vObjNormArch.xz) : vec2(0.0, 1.0);
            float faceCoordU = vScaledPos.x * (-nXZ.y) + vScaledPos.z * nXZ.x;
            float localYAboveGround = max(0.0, vScaledPos.y - 0.010);

            if (isVertFinTower) {
              // === FUTURISTIC VERTICAL-FIN / CONTINUOUS VERTICAL RIBBON-GLASS TOWER (0.30) ===
              float finPitch = 0.026; // ~2.6m vertical fin rhythm
              float finCoord = faceCoordU / finPitch + 0.5;
              float fwF = max(1e-4, fwidth(finCoord));
              float finVis = 1.0 - smoothstep(0.45, 0.98, fwF);
              float fineVis = 1.0 - smoothstep(0.08, 0.26, fwF);
              float fFin = fract(finCoord);
              float finId = floor(finCoord);
              float aaF = clamp(fwF * 0.85, 0.015, 0.18);

              // Continuous vertical glass slot (62% glass, 38% crisp pale vertical fin) from plinth to crown
              float inSlot = smoothstep(0.19 - aaF, 0.19 + aaF, fFin) * (1.0 - smoothstep(0.81 - aaF, 0.81 + aaF, fFin));
              // Clean outer margin frame so corners stay solid
              float sideMargin = smoothstep(0.02, 0.05, vFaceUV.x) * (1.0 - smoothstep(0.95, 0.98, vFaceUV.x));
              float endMargin = smoothstep(0.01, 0.03, vFaceUV.y) * (1.0 - smoothstep(0.97, 0.99, vFaceUV.y));
              float slotOpen = inSlot * sideMargin * endMargin;

              float storyCoord = localYAboveGround / 0.038;
              float fStory = fract(storyCoord);
              float floorId = floor(storyCoord);

              if (finVis > 0.01) {
                vec3 gCol = evalRibbonGlass(fFin, vFaceUV.y, floorId * 0.5 + finId, vInstSeed, fineVis, uSkyReflectColor);
                // Subtle internal floor-slab shadow deep behind continuous vertical glass (never cuts outside fin!)
                float floorTint = (1.0 - smoothstep(0.0, 0.10, fStory)) * 0.28 * fineVis;
                gCol *= (1.0 - floorTint);
                // Slim ink edge right along the fin recess
                float finEdge = smoothstep(0.14 - aaF, 0.17, fFin) * (1.0 - smoothstep(0.83, 0.86 + aaF, fFin)) - inSlot;
                vec3 finStone = mix(wallBaseCol * 1.02, vec3(0.90, 0.91, 0.92), 0.25);
                vec3 composed = mix(finStone, gCol, slotOpen * 0.97);
                composed = mix(composed, pineInkCol, clamp(finEdge, 0.0, 1.0) * sideMargin * endMargin * 0.62);
                diffuseColor.rgb = mix(diffuseColor.rgb * 0.96, composed, finVis);
              } else {
                diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.24, 0.30, 0.36), 0.28);
              }

              if (uNightFactor > 0.02) {
                float paneMask = finVis > 0.02 ? slotOpen * smoothstep(0.16, 0.24, fStory) * (1.0 - smoothstep(0.82, 0.90, fStory)) : 0.44;
                float rRand = archHash2(vec2(finId + vInstSeed * 37.3, floorId + vInstSeed * 71.1));
                float turnOn = smoothstep(0.12 + rRand * 0.44, 0.28 + rRand * 0.44, uNightFactor);
                float isLit = step(0.42, rRand) * turnOn;
                vec3 glowCol = mix(vec3(0.94, 0.97, 1.0), vec3(0.99, 0.88, 0.68), step(0.55, fract(rRand * 5.7)));
                archEmissive += glowCol * (isLit * paneMask * 0.80);
              }
            } else {
              // === HORIZONTAL RIBBON-WINDOW FAMILIES: 0.22 / 0.28 / 0.32 / 0.00 ===
              float storyH = isCurtainRibbon ? 0.036 : (isDeepSlabRib ? 0.034 : (isSlotComplex ? 0.038 : 0.037));
              float storyCoord = localYAboveGround / storyH;
              float fwS = max(1e-4, fwidth(storyCoord));
              float detailVis = 1.0 - smoothstep(0.45, 0.98, fwS);
              float fineVis = 1.0 - smoothstep(0.08, 0.26, fwS);
              float fStory = fract(storyCoord);
              float floorId = floor(storyCoord);
              float aaS = clamp(fwS * 0.85, 0.014, 0.16);

              float paneBot = isCurtainRibbon ? 0.22 : (isDeepSlabRib ? 0.30 : (isSlotComplex ? 0.28 : 0.30));
              float paneTop = isCurtainRibbon ? 0.88 : (isDeepSlabRib ? 0.88 : (isSlotComplex ? 0.82 : 0.80));

              // Clean uninterrupted horizontal ribbon across face (88%-92% width on modern towers!)
              float uMin = isCurtainRibbon ? 0.025 : (isDeepSlabRib ? 0.035 : (isSlotComplex ? 0.04 : 0.06));
              float uMax = 1.0 - uMin;
              if (isSlotComplex) {
                // Staggered alternating wide panoramic slots per floor
                float alt = mod(floorId, 2.0);
                float shift = (alt < 0.5 ? -0.04 : 0.04) + (archHash2(vec2(floorId, vInstSeed * 23.0)) - 0.5) * 0.05;
                uMin = clamp(0.04 + shift, 0.02, 0.16);
                uMax = clamp(0.92 + shift, 0.82, 0.98);
              }

              float inWinY = smoothstep(paneBot - aaS, paneBot + aaS, fStory) * (1.0 - smoothstep(paneTop - aaS, paneTop + aaS, fStory));
              float inWinX = smoothstep(uMin, uMin + 0.018, vFaceUV.x) * (1.0 - smoothstep(uMax - 0.018, uMax, vFaceUV.x));
              float winOpen = inWinY * inWinX;

              if (detailVis > 0.01) {
                float vFrac = clamp((fStory - paneBot) / max(0.01, paneTop - paneBot), 0.0, 1.0);
                vec3 gCol = evalRibbonGlass(faceCoordU * 14.0, vFrac, floorId, vInstSeed, fineVis, uSkyReflectColor);

                // Ultra-thin near-field vertical glazing seams only up close (no bulky mullions!)
                float seamPitch = isCurtainRibbon ? 0.042 : (isDeepSlabRib ? 0.048 : 0.052);
                float seamCoord = faceCoordU / seamPitch;
                float fwSeam = max(1e-4, fwidth(seamCoord));
                float seamLine = (1.0 - smoothstep(0.0, max(0.025, fwSeam * 0.9), abs(fract(seamCoord) - 0.5))) * fineVis;
                gCol = mix(gCol, pineInkCol, seamLine * 0.32);

                // Crisp slim horizontal edge ink along window sill & lintel
                float lintelInk = (1.0 - smoothstep(0.0, max(0.026, fwS * 1.1), abs(fStory - paneTop))) * inWinX;
                float sillInk   = (1.0 - smoothstep(0.0, max(0.026, fwS * 1.1), abs(fStory - paneBot))) * inWinX;

                // Subtle horizontal slab shade on spandrels for deep-slab panoramic residences
                vec3 spandrelCol = wallBaseCol;
                if (isDeepSlabRib) {
                  float slabLip = smoothstep(0.0, 0.24, fStory);
                  spandrelCol = mix(wallBaseCol * 0.92, wallBaseCol * 1.03, slabLip);
                }

                vec3 composed = mix(spandrelCol, gCol, winOpen * 0.97);
                composed = mix(composed, pineInkCol, max(lintelInk * 0.68, sillInk * 0.45));
                diffuseColor.rgb = mix(diffuseColor.rgb * 0.96, composed, detailVis);
              } else {
                diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.24, 0.30, 0.36), isCurtainRibbon ? 0.26 : 0.18);
              }

              if (uNightFactor > 0.02) {
                float paneMask = detailVis > 0.02 ? winOpen : 0.48;
                float zoneId = floor(faceCoordU / 0.09);
                float floorRand = archHash2(vec2(floorId, vInstSeed * 91.7));
                float zoneRand  = archHash2(vec2(zoneId, floorId + vInstSeed * 37.3));
                float litProb = (floorRand < 0.24) ? 0.88 : (floorRand < 0.56 && zoneRand < 0.48) ? 0.72 : 0.0;
                float turnOn = smoothstep(0.10 + floorRand * 0.42, 0.26 + floorRand * 0.42, uNightFactor);
                vec3 lanternCol = isCurtainRibbon
                  ? mix(vec3(0.99, 0.90, 0.72), vec3(0.91, 0.96, 1.0), step(0.62, zoneRand))
                  : mix(vec3(0.99, 0.80, 0.46), vec3(0.99, 0.90, 0.70), fract(zoneRand * 7.1));
                archEmissive += lanternCol * (litProb * turnOn * paneMask * 0.78);
              }
            }
          }
        }

        // 4. Gongbi "Iron-Wire" Structural Edge Outlines (工笔铁线描)
        {
          float inkAlpha = 0.0;
          if (vFaceUV.z < 0.5) {
            float fwU = max(1e-4, fwidth(vFaceUV.x));
            float fwV = max(1e-4, fwidth(vFaceUV.y));
            float pxSpanU = 1.0 / fwU;
            float pxSpanV = 1.0 / fwV;
            float dPxU = min(vFaceUV.x, 1.0 - vFaceUV.x) / fwU;
            float dPxV = min(vFaceUV.y, 1.0 - vFaceUV.y) / fwV;
            float strokeU = (1.0 - smoothstep(0.32, 1.32, dPxU)) * smoothstep(3.2, 8.5, pxSpanU);
            float strokeV = (1.0 - smoothstep(0.32, 1.32, dPxV)) * smoothstep(2.6, 7.5, pxSpanV);
            inkAlpha = max(strokeU, strokeV);
          } else {
            float fwE = max(1e-4, fwidth(vFaceUV.y));
            float pxAlt = 1.0 / fwE;
            float dPxE = vFaceUV.y / fwE;
            inkAlpha = (1.0 - smoothstep(0.30, 1.30, dPxE)) * smoothstep(2.2, 6.5, pxAlt);
          }

          float normCrease = clamp(length(fwidth(vObjNormArch)) * 0.38, 0.0, 0.32);
          float totalInk = clamp(max(inkAlpha * 0.72, normCrease), 0.0, 0.78);
          diffuseColor.rgb = mix(diffuseColor.rgb, pineInkCol, totalInk);
        }

        // 5. Subtle Rooftop Aviation Obstruction Beacons on tall hub landmarks (> 48m) at night
        if (uNightFactor > 0.22 && vBldgHWorld > 0.48 && vUnitY > 0.955) {
          float cornerDist = max(abs(vObjPosArch.x), abs(vObjPosArch.z));
          if (cornerDist > 0.38 && abs(abs(vObjPosArch.x) - abs(vObjPosArch.z)) < 0.08) {
            float blink = 0.55 + 0.45 * sin(uTimeSec * 2.6 + vInstSeed * 25.1);
            archEmissive += vec3(1.0, 0.18, 0.12) * (blink * smoothstep(0.22, 0.55, uNightFactor) * 0.95);
          }
        }`
      )
      .replace(
        '#include <opaque_fragment>',
        `outgoingLight += archEmissive;
        #include <opaque_fragment>`
      );
  };
  mat.customProgramCacheKey = () => `arch-gongbi-ribbon-v6-${vertexColors ? 1 : 0}-${useAttrUnitY ? 1 : 0}`;
  return mat;
}

/**
 * 5-face bottomless box geometry (10 triangles) for Mid/Far spatial chunk LODs.
 */
export function createLodBuildingBoxGeometry() {
  const hw = 0.45;
  const hd = 0.44;
  const pos = new Float32Array([
    -hw, 0,  hd,   hw, 0,  hd,   hw, 1,  hd,
    -hw, 0,  hd,   hw, 1,  hd,  -hw, 1,  hd,
     hw, 0, -hd,  -hw, 0, -hd,  -hw, 1, -hd,
     hw, 0, -hd,  -hw, 1, -hd,   hw, 1, -hd,
     hw, 0,  hd,   hw, 0, -hd,   hw, 1, -hd,
     hw, 0,  hd,   hw, 1, -hd,   hw, 1,  hd,
    -hw, 0, -hd,  -hw, 0,  hd,  -hw, 1,  hd,
    -hw, 0, -hd,  -hw, 1,  hd,  -hw, 1, -hd,
    -hw, 1,  hd,   hw, 1,  hd,   hw, 1, -hd,
    -hw, 1,  hd,   hw, 1, -hd,  -hw, 1, -hd
  ]);
  const norm = new Float32Array([
    0, 0, 1,  0, 0, 1,  0, 0, 1,  0, 0, 1,  0, 0, 1,  0, 0, 1,
    0, 0,-1,  0, 0,-1,  0, 0,-1,  0, 0,-1,  0, 0,-1,  0, 0,-1,
    1, 0, 0,  1, 0, 0,  1, 0, 0,  1, 0, 0,  1, 0, 0,  1, 0, 0,
   -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0,
    0, 1, 0,  0, 1, 0,  0, 1, 0,  0, 1, 0,  0, 1, 0,  0, 1, 0
  ]);
  const mask = new Float32Array(30);
  for (let i = 24; i < 30; i++) mask[i] = 1.0;

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  geo.setAttribute('aPartMask', new THREE.BufferAttribute(mask, 1));
  return geo;
}

/**
 * Lightweight Mid/Far LOD Gongbi building material (zero fwidth() derivative math).
 */
export function createLodBuildingMaterial(envUniforms = null) {
  const env = envUniforms || createBuildingEnvUniforms();
  const mat = new THREE.MeshLambertMaterial({ color: 0xffffff });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uNightFactor = env.uNightFactor;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute float aPartMask;
        attribute vec3 aRoofColor;
        varying float vPartMask;
        varying vec3 vRoofCol;
        varying float vBaseAO;
        varying vec3 vLodWorldPos;
        varying float vLodSeed;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vPartMask = aPartMask;
        vRoofCol = aRoofColor;
        float topWash = 1.0 - 0.10 * smoothstep(0.82, 1.0, position.y);
        vBaseAO = mix(0.80, 1.0, smoothstep(0.0, 0.26, position.y)) * topWash;
        vec4 wpLod = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          wpLod = instanceMatrix * wpLod;
          vLodSeed = fract(sin(dot(instanceMatrix[3].xz, vec2(12.9898, 78.233))) * 43758.5453);
        #else
          vLodSeed = 0.5;
        #endif
        vLodWorldPos = (modelMatrix * wpLod).xyz;`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uNightFactor;
        varying float vPartMask;
        varying vec3 vRoofCol;
        varying float vBaseAO;
        varying vec3 vLodWorldPos;
        varying float vLodSeed;`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        diffuseColor.rgb = mix(diffuseColor.rgb * 0.96, vRoofCol, clamp(vPartMask, 0.0, 1.0)) * vBaseAO;
        vec3 lodNightGlow = vec3(0.0);
        if (uNightFactor > 0.02 && vPartMask < 0.5) {
          float fy = floor(vLodWorldPos.y * 23.0);
          float fx = floor((vLodWorldPos.x + vLodWorldPos.z) * 28.0);
          float h = fract(sin(fx * 127.1 + fy * 311.7 + vLodSeed * 73.1) * 43758.5453);
          float on = step(0.46, h) * smoothstep(0.10 + h * 0.4, 0.35 + h * 0.4, uNightFactor);
          vec3 glowCol = mix(vec3(0.99, 0.80, 0.45), vec3(0.95, 0.91, 0.78), step(0.74, h));
          lodNightGlow = glowCol * (on * 0.58);
        }`
      )
      .replace(
        '#include <opaque_fragment>',
        `outgoingLight += lodNightGlow;
        #include <opaque_fragment>`
      );
  };
  mat.customProgramCacheKey = () => 'arch-lod-gongbi-v3';
  return mat;
}

/**
 * Builds two lightweight merged 3D BufferGeometries ({ frameGeo, glassGeo }) for ALL
 * railway stations in a Crystal Palace / modern European glass-and-steel train-shed style.
 */
export function buildMultiTrackStationComplexGeometry(
  stationComplexes,
  sampleTerrainY,
  worldScale,
  bldgHScale,
  elevScale = 0.0128,
  trackQuery = null
) {
  const fPos = [];
  const fNorm = [];
  const fCol = [];

  const gPos = [];
  const gNorm = [];

  const steelDark = new THREE.Color(0x36434f);
  const steelMid = new THREE.Color(0x526475);
  const steelLight = new THREE.Color(0x7c8f9f);
  const frameTint = new THREE.Color();

  const pushTriTo = (posOut, normOut, colOut, a, b, c, ox, oy, oz, col) => {
    const abx = b[0] - a[0];
    const aby = b[1] - a[1];
    const abz = b[2] - a[2];
    const acx = c[0] - a[0];
    const acy = c[1] - a[1];
    const acz = c[2] - a[2];
    let nx = aby * acz - abz * acy;
    let ny = abz * acx - abx * acz;
    let nz = abx * acy - aby * acx;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-9) return;
    nx /= len;
    ny /= len;
    nz /= len;

    let p1 = b;
    let p2 = c;
    if (nx * ox + ny * oy + nz * oz < 0) {
      nx = -nx;
      ny = -ny;
      nz = -nz;
      p1 = c;
      p2 = b;
    }

    posOut.push(a[0], a[1], a[2], p1[0], p1[1], p1[2], p2[0], p2[1], p2[2]);
    normOut.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
    if (colOut && col) {
      colOut.push(col.r, col.g, col.b, col.r, col.g, col.b, col.r, col.g, col.b);
    }
  };

  const pushFrameQuad = (a, b, c, d, ox, oy, oz, col) => {
    pushTriTo(fPos, fNorm, fCol, a, b, c, ox, oy, oz, col);
    pushTriTo(fPos, fNorm, fCol, a, c, d, ox, oy, oz, col);
  };

  const pushGlassQuad = (a, b, c, d, ox, oy, oz) => {
    pushTriTo(gPos, gNorm, null, a, b, c, ox, oy, oz, null);
    pushTriTo(gPos, gNorm, null, a, c, d, ox, oy, oz, null);
  };

  const pushOrientedSteelBox = (
    cx, cz, ux, uz, rx, rz,
    d0, d1, w0, w1, y0, y1, col
  ) => {
    const pt = (d, w, y) => [cx + ux * d + rx * w, y, cz + uz * d + rz * w];
    const bFL = pt(d1, w0, y0);
    const bFR = pt(d1, w1, y0);
    const bBR = pt(d0, w1, y0);
    const bBL = pt(d0, w0, y0);

    const tFL = pt(d1, w0, y1);
    const tFR = pt(d1, w1, y1);
    const tBR = pt(d0, w1, y1);
    const tBL = pt(d0, w0, y1);

    pushFrameQuad(bFL, bFR, tFR, tFL, ux, 0, uz, col);
    pushFrameQuad(bFR, bBR, tBR, tFR, rx, 0, rz, col);
    pushFrameQuad(bBR, bBL, tBL, tBR, -ux, 0, -uz, col);
    pushFrameQuad(bBL, bFL, tFL, tBL, -rx, 0, -rz, col);
    pushFrameQuad(tBL, tFL, tFR, tBR, 0, 1, 0, col);
    pushFrameQuad(bBL, bBR, bFR, bFL, 0, -1, 0, col);
  };

  const pushSlopedSteelBeam = (
    cx, cz, ux, uz, rx, rz,
    d0, d1, wA, yA, wB, yB, thickY, col
  ) => {
    const pt = (d, w, y) => [cx + ux * d + rx * w, y, cz + uz * d + rz * w];
    const bA0 = pt(d0, wA, yA);
    const bA1 = pt(d1, wA, yA);
    const bB0 = pt(d0, wB, yB);
    const bB1 = pt(d1, wB, yB);

    const tA0 = pt(d0, wA, yA + thickY);
    const tA1 = pt(d1, wA, yA + thickY);
    const tB0 = pt(d0, wB, yB + thickY);
    const tB1 = pt(d1, wB, yB + thickY);

    pushFrameQuad(tA0, tA1, tB1, tB0, 0, 1, 0, col);
    pushFrameQuad(bA0, bB0, bB1, bA1, 0, -1, 0, col);
    pushFrameQuad(bA1, bB1, tB1, tA1, ux, 0, uz, col);
    pushFrameQuad(bB0, bA0, tA0, tB0, -ux, 0, -uz, col);
  };

  for (let si = 0; si < stationComplexes.length; si++) {
    const sc = stationComplexes[si];
    const arms = sc.arms || [];
    if (arms.length === 0) continue;

    const cx = sc.x * worldScale;
    const cz = sc.z * worldScale;

    const centerTerrY = Math.max(0.012, sampleTerrainY(cx, cz));

    if (sc.isSubwayEntrance) {
      const ang = arms[0]?.angle || 0;
      const ux = Math.sin(ang);
      const uz = Math.cos(ang);
      const rx = Math.cos(ang);
      const rz = -Math.sin(ang);
      const halfL = 6.2 * worldScale;
      const halfW = 4.6 * worldScale;
      const baseY = centerTerrY - 0.012;
      const wallTopY = centerTerrY + 4.0 * bldgHScale;
      const roofTopY = wallTopY + 0.65 * bldgHScale;
      const colW = Math.max(0.42 * worldScale, 0.0042);

      pushOrientedSteelBox(cx, cz, ux, uz, rx, rz, -halfL, +halfL, -halfW, +halfW, baseY, centerTerrY + 0.45 * bldgHScale, steelMid);
      pushOrientedSteelBox(cx, cz, ux, uz, rx, rz, -halfL * 1.12, +halfL * 1.12, -halfW * 1.12, +halfW * 1.12, wallTopY, roofTopY, steelDark);
      for (const sd of [-1, 1]) {
        for (const sw of [-1, 1]) {
          const d0 = sd * (halfL - colW);
          const d1 = sd * halfL;
          const w0 = sw * (halfW - colW);
          const w1 = sw * halfW;
          pushOrientedSteelBox(
            cx, cz, ux, uz, rx, rz,
            Math.min(d0, d1), Math.max(d0, d1),
            Math.min(w0, w1), Math.max(w0, w1),
            baseY, wallTopY, steelDark
          );
        }
      }
      const pt = (d, w, y) => [cx + ux * d + rx * w, y, cz + uz * d + rz * w];
      const yG0 = centerTerrY + 0.45 * bldgHScale;
      const yG1 = wallTopY;
      pushGlassQuad(pt(-halfL, -halfW, yG0), pt(+halfL, -halfW, yG0), pt(+halfL, -halfW, yG1), pt(-halfL, -halfW, yG1), -rx, 0, -rz);
      pushGlassQuad(pt(+halfL, +halfW, yG0), pt(-halfL, +halfW, yG0), pt(-halfL, +halfW, yG1), pt(+halfL, +halfW, yG1), rx, 0, rz);
      pushGlassQuad(pt(-halfL, +halfW, yG0), pt(-halfL, -halfW, yG0), pt(-halfL, -halfW, yG1), pt(-halfL, +halfW, yG1), -ux, 0, -uz);
      pushGlassQuad(pt(+halfL, -halfW, yG0), pt(+halfL, +halfW, yG0), pt(+halfL, +halfW, yG1), pt(+halfL, -halfW, yG1), ux, 0, uz);
      continue;
    }

    let maxGroundY = centerTerrY;
    for (let ai = 0; ai < arms.length; ai++) {
      const arm = arms[ai];
      const tipX = cx + Math.sin(arm.angle) * arm.lenM * worldScale;
      const tipZ = cz + Math.cos(arm.angle) * arm.lenM * worldScale;
      const midX = (cx + tipX) * 0.5;
      const midZ = (cz + tipZ) * 0.5;
      maxGroundY = Math.max(maxGroundY, sampleTerrainY(midX, midZ), sampleTerrainY(tipX, tipZ));
    }

    const isMain = Boolean(sc.isMain);
    let maxRelElevM = Number.isFinite(sc.maxRailRelElevM) ? sc.maxRailRelElevM : 0;
    for (let ai = 0; ai < arms.length; ai++) {
      if (Number.isFinite(arms[ai].railRelElevM)) {
        maxRelElevM = Math.max(maxRelElevM, arms[ai].railRelElevM);
      }
    }
    if (maxRelElevM <= 0) {
      maxRelElevM = sc.hasElevated ? 8.0 : 1.6;
    }

    const baseMinClear = sc.hasElevated ? 0.138 : isMain ? 0.098 : 0.084;
    const clearH = Math.max(baseMinClear, (maxRelElevM + 5.4) * elevScale);
    let maxArmLenU = 0.45;
    for (let ai = 0; ai < arms.length; ai++) {
      maxArmLenU = Math.max(maxArmLenU, (arms[ai].lenM || 85) * worldScale + 0.18);
    }
    const maxNearbyRailY = trackQuery?.maxRailYInRadius
      ? trackQuery.maxRailYInRadius(cx, cz, maxArmLenU)
      : -Infinity;
    const yEave = Math.max(maxGroundY + clearH, Number.isFinite(maxNearbyRailY) ? maxNearbyRailY + 0.066 : -Infinity);
    const vaultRise = (isMain ? 3.2 : 2.1) * bldgHScale;

    frameTint.copy(steelDark).lerp(steelMid, (si % 3) * 0.18);

    const isClearOfAllTrackThroats = (px, pz, skipArmIdx = -1, yBot = -Infinity, yTop = Infinity) => {
      const dx = px - cx;
      const dz = pz - cz;
      const skipArm = skipArmIdx >= 0 ? arms[skipArmIdx] : null;
      const skipUx = skipArm ? Math.sin(skipArm.angle) : 0;
      const skipUz = skipArm ? Math.cos(skipArm.angle) : 0;
      const skipRelM = skipArm && Number.isFinite(skipArm.railRelElevM)
        ? skipArm.railRelElevM
        : (sc.hasElevated ? 8.0 : 1.6);

      for (let k = 0; k < arms.length; k++) {
        if (k === skipArmIdx) continue;
        const ak = arms[k];
        const ukx = Math.sin(ak.angle);
        const ukz = Math.cos(ak.angle);
        const akRelM = Number.isFinite(ak.railRelElevM) ? ak.railRelElevM : (sc.hasElevated ? 8.0 : 1.6);

        if (skipArm && Math.abs(ukx * skipUx + ukz * skipUz) > 0.96 && Math.abs(akRelM - skipRelM) < 2.5) {
          continue;
        }

        const akDeckY = maxGroundY + (akRelM - 0.8) * elevScale;
        const akTopY = maxGroundY + (akRelM + 4.4) * elevScale;
        if (yTop <= akDeckY || yBot >= akTopY) continue;

        const rkx = Math.cos(ak.angle);
        const rkz = -Math.sin(ak.angle);
        const alongU = dx * ukx + dz * ukz;
        const latU = Math.abs(dx * rkx + dz * rkz);
        const throatHalfU = ak.widthM * 0.45 * worldScale;
        if (alongU > -0.02 && alongU < (ak.lenM + 2.5) * worldScale && latU < throatHalfU) {
          return false;
        }
      }
      return true;
    };

    for (let ai = 0; ai < arms.length; ai++) {
      const arm = arms[ai];
      const ux = Math.sin(arm.angle);
      const uz = Math.cos(arm.angle);
      const rx = Math.cos(arm.angle);
      const rz = -Math.sin(arm.angle);

      const lenU = arm.lenM * worldScale;
      const halfWU = (arm.widthM * 0.5) * worldScale;
      const yEps = ai * 0.00045;
      const yArmEave = yEave + yEps;
      const yArmMid = yArmEave + vaultRise * 0.68;
      const yArmRidge = yArmEave + vaultRise;

      const armRelM = Number.isFinite(arm.railRelElevM) ? arm.railRelElevM : (sc.hasElevated ? 8.0 : 1.6);
      const isElevArm = armRelM >= 3.8;
      const armDeckBotY = maxGroundY + Math.max(0.024, (armRelM - 1.2) * elevScale);

      const colW = Math.max(0.45 * worldScale, 0.0048);
      const colD = Math.max(0.55 * worldScale, 0.0058);
      const beamH = Math.max(0.42 * bldgHScale, 0.0052);
      const purlinW = colW * 0.72;
      const purlinH = beamH * 0.78;

      const bayCount = Math.max(2, Math.round(arm.lenM / 7.5));
      const bayLenU = lenU / bayCount;

      for (let bi = 0; bi <= bayCount; bi++) {
        const dCenter = bi * bayLenU;
        const d0 = Math.max(0, dCenter - colD * 0.5);
        const d1 = Math.min(lenU, dCenter + colD * 0.5);

        for (const side of [-1, 1]) {
          const wOuter = side * halfWU;
          const wInner = side * (halfWU - colW);
          const w0 = Math.min(wInner, wOuter);
          const w1 = Math.max(wInner, wOuter);

          const px = cx + ux * dCenter + rx * wOuter;
          const pz = cz + uz * dCenter + rz * wOuter;
          const gY = Math.max(0.003, sampleTerrainY(px, pz)) - 0.012;

          let colBotY = null;
          const colCheckRad = Math.max(colW, colD) * 0.65 + 0.006;
          const clearActualCol = (yB, yT) =>
            !trackQuery?.isBoxClearOfTracks || trackQuery.isBoxClearOfTracks(px, pz, colCheckRad, yB, yT);
          if (isClearOfAllTrackThroats(px, pz, ai, gY, yArmEave) && clearActualCol(gY, yArmEave)) {
            colBotY = gY;
          } else if (isElevArm && isClearOfAllTrackThroats(px, pz, ai, armDeckBotY, yArmEave) && clearActualCol(armDeckBotY, yArmEave)) {
            colBotY = armDeckBotY;
          }
          if (colBotY !== null && yArmEave > colBotY + 0.008) {
            pushOrientedSteelBox(
              cx, cz, ux, uz, rx, rz,
              d0, d1, w0, w1,
              colBotY, yArmEave + beamH,
              frameTint
            );
          }
        }

        pushOrientedSteelBox(
          cx, cz, ux, uz, rx, rz,
          d0, d1, -halfWU, +halfWU,
          yArmEave, yArmEave + beamH * 0.75,
          frameTint
        );

        const midW = halfWU * 0.52;
        pushSlopedSteelBeam(cx, cz, ux, uz, rx, rz, d0, d1, -halfWU, yArmEave, -midW, yArmMid, beamH * 0.85, frameTint);
        pushSlopedSteelBeam(cx, cz, ux, uz, rx, rz, d0, d1, -midW, yArmMid, 0, yArmRidge, beamH * 0.85, steelLight);
        pushSlopedSteelBeam(cx, cz, ux, uz, rx, rz, d0, d1, 0, yArmRidge, +midW, yArmMid, beamH * 0.85, steelLight);
        pushSlopedSteelBeam(cx, cz, ux, uz, rx, rz, d0, d1, +midW, yArmMid, +halfWU, yArmEave, beamH * 0.85, frameTint);
      }

      const midW = halfWU * 0.52;
      const purlinSpecs = [
        { w: -halfWU + purlinW * 0.5, y: yArmEave, col: frameTint },
        { w: +halfWU - purlinW * 0.5, y: yArmEave, col: frameTint },
        { w: -midW, y: yArmMid, col: steelMid },
        { w: +midW, y: yArmMid, col: steelMid },
        { w: 0, y: yArmRidge, col: steelLight }
      ];
      for (const p of purlinSpecs) {
        pushOrientedSteelBox(
          cx, cz, ux, uz, rx, rz,
          0, lenU, p.w - purlinW * 0.5, p.w + purlinW * 0.5,
          p.y, p.y + purlinH,
          p.col
        );
      }

      const pt = (d, w, y) => [cx + ux * d + rx * w, y, cz + uz * d + rz * w];
      const glassRoofLift = beamH * 0.52;
      for (let bi = 0; bi < bayCount; bi++) {
        const d0 = bi * bayLenU;
        const d1 = (bi + 1) * bayLenU;
        const dMid = (d0 + d1) * 0.5;

        const roofPts = [
          [-halfWU, yArmEave + glassRoofLift],
          [-midW, yArmMid + glassRoofLift],
          [0, yArmRidge + glassRoofLift],
          [+midW, yArmMid + glassRoofLift],
          [+halfWU, yArmEave + glassRoofLift]
        ];
        for (let r = 0; r < 4; r++) {
          const [wA, yA] = roofPts[r];
          const [wB, yB] = roofPts[r + 1];
          pushGlassQuad(
            pt(d0, wA, yA),
            pt(d1, wA, yA),
            pt(d1, wB, yB),
            pt(d0, wB, yB),
            0, 1, 0
          );
        }

        for (const side of [-1, 1]) {
          const wGlass = side * (halfWU - colW * 0.5);
          const mx = cx + ux * dMid + rx * wGlass;
          const mz = cz + uz * dMid + rz * wGlass;
          const gY = Math.max(0.005, sampleTerrainY(mx, mz));
          const bayWallClearActual = (yB, yT) => {
            if (!trackQuery?.isBoxClearOfTracks) return true;
            for (const dSample of [d0 + bayLenU * 0.16, dMid, d1 - bayLenU * 0.16]) {
              const sx = cx + ux * dSample + rx * wGlass;
              const sz = cz + uz * dSample + rz * wGlass;
              if (!trackQuery.isBoxClearOfTracks(sx, sz, bayLenU * 0.24 + 0.005, yB, yT)) return false;
            }
            return true;
          };
          const wallBotY = (isClearOfAllTrackThroats(mx, mz, ai, gY, yArmEave) && bayWallClearActual(gY + 0.006, yArmEave))
            ? gY + 0.006
            : (isElevArm && isClearOfAllTrackThroats(mx, mz, ai, armDeckBotY, yArmEave) && bayWallClearActual(armDeckBotY, yArmEave) ? armDeckBotY : null);

          if (wallBotY !== null && yArmEave > wallBotY + 0.015) {
            pushGlassQuad(
              pt(d0, wGlass, wallBotY),
              pt(d1, wGlass, wallBotY),
              pt(d1, wGlass, yArmEave),
              pt(d0, wGlass, yArmEave),
              side * rx, 0, side * rz
            );
            const yMidBar = wallBotY + (yArmEave - wallBotY) * 0.52;
            pushOrientedSteelBox(
              cx, cz, ux, uz, rx, rz,
              d0, d1, wGlass - purlinW * 0.35, wGlass + purlinW * 0.35,
              yMidBar - purlinH * 0.32, yMidBar + purlinH * 0.32,
              steelMid
            );
            pushOrientedSteelBox(
              cx, cz, ux, uz, rx, rz,
              d0, d1, wGlass - purlinW * 0.45, wGlass + purlinW * 0.45,
              wallBotY, wallBotY + purlinH * 0.65,
              frameTint
            );
          }
        }
      }
    }
  }

  const frameGeo = new THREE.BufferGeometry();
  frameGeo.setAttribute('position', new THREE.Float32BufferAttribute(fPos, 3));
  frameGeo.setAttribute('normal', new THREE.Float32BufferAttribute(fNorm, 3));
  frameGeo.setAttribute('color', new THREE.Float32BufferAttribute(fCol, 3));

  const glassGeo = new THREE.BufferGeometry();
  glassGeo.setAttribute('position', new THREE.Float32BufferAttribute(gPos, 3));
  glassGeo.setAttribute('normal', new THREE.Float32BufferAttribute(gNorm, 3));

  return { frameGeo, glassGeo };
}
