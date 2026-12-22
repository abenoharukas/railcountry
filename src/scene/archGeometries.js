import * as THREE from 'three';

/**
 * CityRT-Caliber Hand-Inked Architectural Miniature 3D Typologies & Shader System
 *
 * Combines warm sun-washed plaster/cream/oat/celadon/terracotta pigments, luminous sky-aqua &
 * celadon horizontal/vertical ribbon glazing, rich rooftop life (green rooftop gardens, shrubs,
 * helipad `H` decks, off-center cream elevator penthouses, twin brushed-metal HVAC units),
 * ground-floor commercial lobby/shopfront glazing, cool violet-slate shadow contrast (#3B3550),
 * and crisp dark-sepia architectural ink outlines (#2A2320).
 *
 * Invariants:
 *   - Zero mid-facade horizontal belt-courses/beams cutting across windows.
 *   - Zero boxy square punched windows.
 *   - Zero diagonal reflection streaks (`斜条纹`) on glass.
 *   - Every unit geometry is normalized inside x,z in [-0.5, 0.5], y in [0, 1].
 *
 * Per-vertex `aPartMask` encoding:
 *   0.00 = Classical / heritage plaster facade with sleek horizontal ribbon glazing
 *   0.12 = Detached small house facade (asymmetric horizontal ribbon strips + walnut Genkan door)
 *   0.14 = 3-bay terraced shophouse facade (horizontal ribbon glazing + shopfront header)
 *   0.20 = Japanese recessed-balcony mansion facade (deep balcony shadow + celadon glass rail)
 *   0.22 = Futuristic continuous horizontal wrap-around sky-aqua ribbon curtain wall
 *   0.26 = Luminous high-glazing commercial atrium / faceted curtain wall
 *   0.28 = Futuristic deep-slab cantilevered panoramic horizontal ribbon residence
 *   0.30 = Futuristic vertical-fin / continuous vertical aqua-ribbon tower
 *   0.32 = Futuristic staggered wide-slot horizontal ribbon complex
 *   0.36 = Ground-floor commercial lobby & shopfront plinth (aqua lobby glass + muted awning accent)
 *   0.38 = Solid plaster/stone trim, corner pilaster, parapet wall & light-cream elevator penthouse
 *   0.55 = Recessed light oat-stone rooftop terrace deck (stone paver grid + perimeter AO)
 *   0.60 = Lush rooftop garden lawn / terrace turf (#86A85E botanical turf)
 *   0.62 = Sculpted rooftop garden shrub / miniature rooftop tree foliage (#6F944A)
 *   0.64 = Brushed silver-slate rooftop HVAC chiller unit (#9EA5AB with louver detail)
 *   0.68 = Analytical rooftop helipad deck (#6B7178 pad with crisp ivory circle + 'H' marking)
 *   1.00 = Pitched tile/slate/copper roof or slim architectural roof cap (tinted by `aRoofColor`)
 *
 * Per-vertex `aFaceUV` (`vec3(u, v, mode)`):
 *   mode = 0.0: Rectangular quad face (`u,v in [0..1]`, ink outlines on all 4 edges)
 *   mode = 1.0: Centroid-fanned convex polygon (`v = altitudeFrac`, ink outline on outer perimeter edge)
 *   mode = 2.0: Smooth curved/rounded-corner vertical wall (`u` = continuous perimeter wrap,
 *               `v in [0..1]` vertical span -> horizontal top/bottom ink edges + smooth radial normals,
 *               zero internal vertical facet lines!)
 */

function mergeNonIndexedParts(parts) {
  let totalVerts = 0;
  const converted = [];
  for (const { geo, mask, keepNormals } of parts) {
    const g = geo.index ? geo.toNonIndexed() : geo;
    if (!keepNormals || !g.getAttribute('normal')) {
      g.computeVertexNormals();
    }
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
 * Smooth rounded-rectangle extruded prism (`y0..y1`) for CityRT futurist curved-corner architecture.
 * Uses smooth radial normals along rounded corners and `aFaceUV.z = 2.0` so continuous horizontal
 * ribbon windows wrap 360 deg seamlessly around curved corners with zero vertical facet lines!
 */
function makeRoundedPrismPart(w, d, radius, y0, y1, mask = 0.22, cx = 0, cz = 0, cornerSegs = 4) {
  const hw = w * 0.5;
  const hd = d * 0.5;
  const r = Math.min(radius, hw * 0.92, hd * 0.92);
  const ix = hw - r;
  const iz = hd - r;

  // Build CCW ring in XZ (so outward normal is +radial and top cap faces +Y)
  // Corners in CCW order when viewed from +Y (X right, Z down-screen):
  // (+ix, +iz) angle 0..PI/2? Wait: cross((0,1,0), dir) -> for dir from (xA,zA) to (xB,zB):
  // InmakeBoxPart +Z front goes (-hw, +hd) -> (+hw, +hd), +X right goes (+hw, +hd) -> (+hw, -hd),
  // -Z back goes (+hw, -hd) -> (-hw, -hd), -X left goes (-hw, -hd) -> (-hw, +hd).
  const ring = [];
  const corners = [
    { ox: +ix, oz: +iz, a0: 0.5 * Math.PI, a1: 0.0 },            // front-right (+X, +Z)
    { ox: +ix, oz: -iz, a0: 0.0,           a1: -0.5 * Math.PI }, // back-right (+X, -Z)
    { ox: -ix, oz: -iz, a0: -0.5 * Math.PI, a1: -Math.PI },      // back-left (-X, -Z)
    { ox: -ix, oz: +iz, a0: Math.PI,       a1: 0.5 * Math.PI }   // front-left (-X, +Z)
  ];
  for (let c = 0; c < 4; c++) {
    const { ox, oz, a0, a1 } = corners[c];
    for (let s = 0; s <= cornerSegs; s++) {
      const t = s / cornerSegs;
      const ang = a0 + (a1 - a0) * t;
      const nx = Math.cos(ang);
      const nz = Math.sin(ang);
      ring.push({
        x: cx + ox + nx * r,
        z: cz + oz + nz * r,
        nx,
        nz
      });
    }
  }

  const n = ring.length;
  let perim = 0;
  const cumLen = [0];
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    perim += Math.hypot(b.x - a.x, b.z - a.z);
    cumLen.push(perim);
  }
  const invPerim = 1.0 / Math.max(1e-5, perim);

  const tris = [];
  const norms = [];
  const uvs = [];

  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    const segLen = cumLen[i + 1] - cumLen[i];
    if (segLen < 1e-6) continue;
    const u0 = cumLen[i] * invPerim * 4.0;
    const u1 = cumLen[i + 1] * invPerim * 4.0;

    // Flat straight side vs curved corner normal
    const isStraight = Math.abs(a.nx - b.nx) < 1e-3 && Math.abs(a.nz - b.nz) < 1e-3;
    const fnx = isStraight ? a.nx : a.nx;
    const fnz = isStraight ? a.nz : a.nz;
    const bnx = isStraight ? a.nx : b.nx;
    const bnz = isStraight ? a.nz : b.nz;

    // Tri 1: (a,y0) -> (b,y0) -> (b,y1)
    tris.push(a.x, y0, a.z,  b.x, y0, b.z,  b.x, y1, b.z);
    norms.push(fnx, 0, fnz,  bnx, 0, bnz,   bnx, 0, bnz);
    uvs.push(u0, 0, 2.0,     u1, 0, 2.0,    u1, 1, 2.0);

    // Tri 2: (a,y0) -> (b,y1) -> (a,y1)
    tris.push(a.x, y0, a.z,  b.x, y1, b.z,  a.x, y1, a.z);
    norms.push(fnx, 0, fnz,  bnx, 0, bnz,   fnx, 0, fnz);
    uvs.push(u0, 0, 2.0,     u1, 1, 2.0,    u0, 1, 2.0);
  }

  // Top cap (+Y normal, mode = 1.0 perimeter ink outline)
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    if (Math.hypot(b.x - a.x, b.z - a.z) < 1e-6) continue;
    tris.push(cx, y1, cz,  a.x, y1, a.z,  b.x, y1, b.z);
    norms.push(0, 1, 0,    0, 1, 0,       0, 1, 0);
    uvs.push(0.5, 1.0, 1.0,  0.0, 0.0, 1.0,  1.0, 0.0, 1.0);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(tris), 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(norms), 3));
  geo.setAttribute('aFaceUV', new THREE.BufferAttribute(new Float32Array(uvs), 3));
  return { geo, mask, keepNormals: true };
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
 * Extruded polygon frustum from base scale `s0` at `y0` to top scale `s1` at `y1`.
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
 * 4-sloped hipped or tapered frustum volume from `bx x bz` at `y0` to `tx x tz` at `y1`.
 * Uses rectangular `aFaceUV` (`mode = 0.0`) on the 4 sloped faces when used for architectural
 * sloped glass facades (`mask < 0.85`), or centroid fan (`mode = 1.0`) for roofs.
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
  if (mask < 0.5) {
    // Architectural sloped facade (e.g. A-frame glass atrium): clean [0..1]x[0..1] quad UVs!
    pushRectQuad(tris, uvs, b1, b0, t0, t1); // -Z back
    pushRectQuad(tris, uvs, b2, b1, t1, t2); // +X right
    pushRectQuad(tris, uvs, b3, b2, t2, t3); // +Z front
    pushRectQuad(tris, uvs, b0, b3, t3, t0); // -X left
  } else {
    pushConvexPolyFan(tris, uvs, [b0, t0, t1, b1]); // -Z slope
    pushConvexPolyFan(tris, uvs, [b1, t1, t2, b2]); // +X slope
    pushConvexPolyFan(tris, uvs, [b2, t2, t3, b3]); // +Z slope
    pushConvexPolyFan(tris, uvs, [b3, t3, t0, b0]); // -X slope
  }
  if (tx > 0.02 && tz > 0.02) {
    pushRectQuad(tris, uvs, t3, t2, t1, t0);
  }
  if (mask >= 0.85) {
    pushRectQuad(tris, uvs, b0, b1, b2, b3);
  }
  return makePartFromBuffers(tris, uvs, mask);
}

/**
 * Overhanging 2-slope pitched gable roof with triangular gable end walls & ridge beam.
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
 * Clean hollow perimeter rooftop parapet wall in light warm plaster/stone (`0.38`) enclosing
 * either a recessed oat-stone roof deck (`0.55`) or a lush rooftop garden lawn (`0.60`).
 * Eliminates dark-grey flat roof caps!
 */
function makePerimeterRoofCrown(w, d, yDeck, parH = 0.028, wallT = 0.034, cx = 0, cz = 0, deckMask = 0.55) {
  const parts = [];
  parts.push(
    makeBoxPart(
      Math.max(0.08, w - wallT * 1.5),
      0.014,
      Math.max(0.08, d - wallT * 1.5),
      cx,
      yDeck - 0.010,
      cz,
      deckMask
    )
  );

  const zOff = (d - wallT) * 0.5;
  const xOff = (w - wallT) * 0.5;
  const innerD = Math.max(0.04, d - wallT * 2);

  parts.push(makeBoxPart(w, parH, wallT, cx, yDeck, cz + zOff, 0.38));
  parts.push(makeBoxPart(w, parH, wallT, cx, yDeck, cz - zOff, 0.38));
  parts.push(makeBoxPart(wallT, parH, innerD, cx - xOff, yDeck, cz, 0.38));
  parts.push(makeBoxPart(wallT, parH, innerD, cx + xOff, yDeck, cz, 0.38));

  const copT = wallT * 1.14;
  const copH = 0.007;
  const yCop = yDeck + parH;
  parts.push(makeBoxPart(w + 0.008, copH, copT, cx, yCop, cz + zOff, 0.55));
  parts.push(makeBoxPart(w + 0.008, copH, copT, cx, yCop, cz - zOff, 0.55));
  parts.push(makeBoxPart(copT, copH, innerD + 0.006, cx - xOff, yCop, cz, 0.55));
  parts.push(makeBoxPart(copT, copH, innerD + 0.006, cx + xOff, yCop, cz, 0.55));

  return parts;
}

/**
 * CityRT Rooftop Life Helper 1: Compact off-center light-cream elevator penthouse (`0.38` + `0.55` top)
 * paired with twin brushed-metal HVAC chiller units (`0.64`).
 */
function makeRooftopPenthouseAndHvac(w, d, yBase, h = 0.052, cx = -0.14, cz = -0.12, hvacX = 0.16, hvacZ = 0.10) {
  return [
    makeBoxPart(w, h, d, cx, yBase, cz, 0.38),
    makeBoxPart(w + 0.022, 0.009, d + 0.022, cx, yBase + h, cz, 0.55),
    makeBoxPart(0.10, 0.026, 0.075, hvacX, yBase, hvacZ - 0.055, 0.64),
    makeBoxPart(0.10, 0.026, 0.075, hvacX, yBase, hvacZ + 0.055, 0.64)
  ];
}

function makeSmoothFoliageEllipsoidPart(rx, ry, rz, px, py, pz, mask = 0.62) {
  const unit = new THREE.IcosahedronGeometry(1.0, 1);
  const g = unit.index ? unit.toNonIndexed() : unit;
  const pos = g.attributes.position;
  const count = pos.count;
  const norms = new Float32Array(count * 3);
  const fuv = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const ux = pos.getX(i);
    const uy = pos.getY(i);
    const uz = pos.getZ(i);
    pos.setXYZ(i, px + ux * rx, py + uy * ry, pz + uz * rz);
    const nx = ux / Math.max(1e-4, rx);
    const ny = uy / Math.max(1e-4, ry);
    const nz = uz / Math.max(1e-4, rz);
    const nl = Math.hypot(nx, ny, nz) || 1.0;
    norms[i * 3] = nx / nl;
    norms[i * 3 + 1] = ny / nl;
    norms[i * 3 + 2] = nz / nl;
    // mode = 2.0 with constant v = 0.5 -> crisp outer silhouette ink ONLY, zero internal facet lines!
    fuv[i * 3] = 0.5;
    fuv[i * 3 + 1] = 0.5;
    fuv[i * 3 + 2] = 2.0;
  }
  g.setAttribute('normal', new THREE.BufferAttribute(norms, 3));
  g.setAttribute('aFaceUV', new THREE.BufferAttribute(fuv, 3));
  return { geo: g, mask, keepNormals: true };
}

/**
 * CityRT Rooftop Life Helper 2: Smooth organic multi-puff miniature rooftop tree (`0.62` crown + slim trunk).
 */
function makeRooftopShrubPuff(rx, ry, yBase, cx, cz) {
  const trunkH = ry * 0.42;
  return [
    makeBoxPart(rx * 0.24, trunkH, rx * 0.24, cx, yBase, cz, 0.64),
    makeSmoothFoliageEllipsoidPart(rx * 0.96, ry * 0.56, rx * 0.94, cx, yBase + trunkH + ry * 0.34, cz, 0.62),
    makeSmoothFoliageEllipsoidPart(rx * 0.64, ry * 0.42, rx * 0.62, cx + rx * 0.44, yBase + trunkH + ry * 0.24, cz + rx * 0.22, 0.62)
  ];
}

/**
 * CityRT Rooftop Life Helper 3: Raised rooftop helipad `(H)` deck (`0.68`).
 */
function makeRooftopHelipad(size, yBase, cx = 0.08, cz = 0.06) {
  return [
    makeBoxPart(size + 0.03, 0.008, size + 0.03, cx, yBase, cz, 0.38),
    makeBoxPart(size, 0.008, size, cx, yBase + 0.008, cz, 0.68)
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

  // 1. euro_mansard: Classical Mansard Block with ground-floor shopfront plinth
  const euroMansard = mergeNonIndexedParts([
    makeBoxPart(0.92, 0.14, 0.88, 0, 0.00, 0, 0.36),
    makeBoxPart(0.94, 0.016, 0.90, 0, 0.14, 0, 0.38),
    makeBoxPart(0.90, 0.58, 0.86, 0, 0.156, 0, 0.00),
    ...makeCornerPilasters(0.90, 0.86, 0.156, 0.58, 0.044, 0, 0, 0.38),
    makeBoxPart(0.96, 0.026, 0.92, 0, 0.736, 0, 0.38),
    makeHippedRoofPart(0.98, 0.94, 0.56, 0.52, 0.762, 0.95, 0, 0, 1.0),
    makeBoxPart(0.52, 0.016, 0.48, 0, 0.945, 0, 0.55),
    makeBoxPart(0.08, 0.050, 0.08, -0.17, 0.94, +0.10, 0.38),
    makeBoxPart(0.08, 0.046, 0.08, +0.17, 0.94, -0.10, 0.38)
  ]);

  // 2. euro_row_gables: 3-Bay Terraced Shophouse / Gabled Townhouse Row
  const rowParts = [
    makeBoxPart(0.94, 0.14, 0.88, 0, 0.00, 0, 0.36),
    ...makeCornerPilasters(0.93, 0.87, 0.14, 0.53, 0.038, 0, 0, 0.38)
  ];
  const bayCenters = [-0.315, 0.0, 0.315];
  const bayEaves = [0.68, 0.72, 0.66];
  const bayPeaks = [0.95, 0.99, 0.93];
  for (let b = 0; b < 3; b++) {
    const bx = bayCenters[b];
    rowParts.push(makeBoxPart(0.30, bayEaves[b] - 0.14, 0.86, bx, 0.14, 0, 0.14));
    rowParts.push(...makeGableRoofWithWalls(0.30, 0.86, 0.335, 0.93, bayEaves[b], bayPeaks[b], bx, 0, 0.14));
  }
  for (const px of [-0.158, +0.158]) {
    rowParts.push(makeBoxPart(0.024, 0.70, 0.89, px, 0.00, 0, 0.38));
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
    makeBoxPart(0.84, 0.13, 0.82, -0.04, 0.00, -0.04, 0.36),
    makeBoxPart(0.82, 0.51, 0.80, -0.04, 0.13, -0.04, 0.00),
    ...makeCornerPilasters(0.82, 0.80, 0.13, 0.51, 0.042, -0.04, -0.04, 0.38),
    makeBoxPart(0.88, 0.024, 0.86, -0.04, 0.64, -0.04, 0.38),
    makeHippedRoofPart(0.90, 0.88, 0.34, 0.24, 0.664, 0.84, -0.04, -0.04, 1.0),
    makeBoxPart(0.36, 0.022, 0.05, -0.04, 0.835, -0.04, 1.0),
    makeStraightPrismPart(pavOctPts, 0.00, 0.68, 0.00, 0.26, 0.25, 1.0),
    makePolygonFrustumRoofPart(pavOctPts, 0.675, 0.735, 1.18, 0.84, 0.26, 0.25, 1.0),
    makeStraightPrismPart(pavOctPts, 0.73, 0.845, 0.00, 0.26, 0.25, 0.82),
    makePolygonFrustumRoofPart(pavOctPts, 0.84, 0.975, 1.05, 0.08, 0.26, 0.25, 1.0),
    makeBoxPart(0.036, 0.030, 0.036, 0.26, 0.968, 0.25, 1.0)
  ]);

  // 4. euro_chateau: Grand Tiered Hipped Station & Civic Hall
  const euroChateau = mergeNonIndexedParts([
    makeBoxPart(0.94, 0.14, 0.80, 0, 0.00, 0, 0.36),
    makeBoxPart(0.38, 0.28, 0.10, 0, 0.00, 0.41, 0.38),
    makeHippedRoofPart(0.44, 0.16, 0.24, 0.04, 0.28, 0.35, 0, 0.41, 1.0),
    makeBoxPart(0.90, 0.43, 0.74, 0, 0.14, 0, 0.00),
    ...makeCornerPilasters(0.90, 0.74, 0.14, 0.43, 0.046, 0, 0, 0.38),
    makeBoxPart(0.95, 0.024, 0.79, 0, 0.57, 0, 0.38),
    makeHippedRoofPart(0.98, 0.83, 0.58, 0.44, 0.594, 0.72, 0, 0, 1.0),
    makeBoxPart(0.24, 0.53, 0.78, -0.34, 0.14, 0, 0.00),
    makeHippedRoofPart(0.30, 0.84, 0.08, 0.38, 0.67, 0.80, -0.34, 0, 1.0),
    makeBoxPart(0.04, 0.024, 0.40, -0.34, 0.795, 0, 1.0),
    makeBoxPart(0.24, 0.53, 0.78, +0.34, 0.14, 0, 0.00),
    makeHippedRoofPart(0.30, 0.84, 0.08, 0.38, 0.67, 0.80, +0.34, 0, 1.0),
    makeBoxPart(0.04, 0.024, 0.40, +0.34, 0.795, 0, 1.0),
    makeBoxPart(0.48, 0.15, 0.44, 0, 0.70, 0, 0.00),
    makeBoxPart(0.52, 0.024, 0.48, 0, 0.85, 0, 0.38),
    makeHippedRoofPart(0.58, 0.54, 0.22, 0.08, 0.872, 0.975, 0, 0, 1.0),
    makeBoxPart(0.26, 0.026, 0.046, 0, 0.972, 0, 1.0)
  ]);

  // 5. euro_courtyard: 4-Wing Hollow Courtyard Compound with lush green inner garden
  const euroCourtyard = mergeNonIndexedParts([
    makeBoxPart(0.46, 0.032, 0.46, 0, 0.00, 0, 0.60),
    ...makeRooftopShrubPuff(0.08, 0.065, 0.032, -0.09, -0.06),
    ...makeRooftopShrubPuff(0.07, 0.055, 0.032, +0.10, +0.08),
    makeBoxPart(0.94, 0.13, 0.26, 0, 0.00,  0.34, 0.36),
    makeBoxPart(0.92, 0.59, 0.25, 0, 0.13,  0.34, 0.00),
    makeBoxPart(0.96, 0.024, 0.28, 0, 0.72, 0.34, 0.38),
    makeHippedRoofPart(0.98, 0.32, 0.68, 0.04, 0.744, 0.95, 0, 0.34, 1.0),

    makeBoxPart(0.94, 0.13, 0.26, 0, 0.00, -0.34, 0.36),
    makeBoxPart(0.92, 0.59, 0.25, 0, 0.13, -0.34, 0.00),
    makeBoxPart(0.96, 0.024, 0.28, 0, 0.72, -0.34, 0.38),
    makeHippedRoofPart(0.98, 0.32, 0.68, 0.04, 0.744, 0.95, 0, -0.34, 1.0),

    makeBoxPart(0.26, 0.13, 0.44, -0.34, 0.00, 0, 0.36),
    makeBoxPart(0.25, 0.59, 0.44, -0.34, 0.13, 0, 0.00),
    makeBoxPart(0.28, 0.024, 0.46, -0.34, 0.72, 0, 0.38),
    makeHippedRoofPart(0.32, 0.52, 0.04, 0.42, 0.744, 0.94, -0.34, 0, 1.0),

    makeBoxPart(0.26, 0.13, 0.44,  0.34, 0.00, 0, 0.36),
    makeBoxPart(0.25, 0.59, 0.44,  0.34, 0.13, 0, 0.00),
    makeBoxPart(0.28, 0.024, 0.46,  0.34, 0.72, 0, 0.38),
    makeHippedRoofPart(0.32, 0.52, 0.04, 0.42, 0.744, 0.94,  0.34, 0, 1.0)
  ]);

  // === 16 CITYRT FUTURISTIC & JAPANESE URBAN TYPOLOGIES (Zero dark flat roof slabs!) ===

  // 6. jp_curtain_tower: Sleek Continuous Horizontal Ribbon Tower + Rooftop Helipad & Cream Penthouse
  const jpCurtainTower = mergeNonIndexedParts([
    makeBoxPart(0.90, 0.11, 0.88, 0, 0.00, 0, 0.36),
    makeBoxPart(0.90, 0.78, 0.88, 0, 0.11, 0, 0.22),
    makeBoxPart(0.93, 0.018, 0.91, 0, 0.89, 0, 0.38),
    ...makePerimeterRoofCrown(0.90, 0.88, 0.908, 0.026, 0.034, 0, 0, 0.55),
    ...makeRooftopPenthouseAndHvac(0.24, 0.22, 0.908, 0.054, -0.22, -0.20, -0.22, +0.16),
    ...makeRooftopHelipad(0.38, 0.908, +0.14, +0.04)
  ]);

  // 7. jp_twin_fins: Interlocking Twin-Wing Atrium Block + Lush Rooftop Garden & Light Penthouse
  const jpTwinFins = mergeNonIndexedParts([
    makeBoxPart(0.45, 0.11, 0.88, -0.215, 0.00, +0.02, 0.36),
    makeBoxPart(0.45, 0.80, 0.88, -0.215, 0.11, +0.02, 0.22),
    makeBoxPart(0.47, 0.016, 0.90, -0.215, 0.91, +0.02, 0.38),
    ...makePerimeterRoofCrown(0.45, 0.88, 0.926, 0.024, 0.032, -0.215, +0.02, 0.55),
    ...makeRooftopPenthouseAndHvac(0.20, 0.24, 0.926, 0.050, -0.215, -0.18, -0.215, +0.20),
    makeBoxPart(0.45, 0.11, 0.88, +0.215, 0.00, -0.02, 0.36),
    makeBoxPart(0.45, 0.72, 0.88, +0.215, 0.11, -0.02, 0.30),
    makeBoxPart(0.47, 0.016, 0.90, +0.215, 0.83, -0.02, 0.38),
    ...makePerimeterRoofCrown(0.45, 0.88, 0.846, 0.024, 0.032, +0.215, -0.02, 0.60),
    ...makeRooftopShrubPuff(0.075, 0.048, 0.848, +0.215, -0.16),
    ...makeRooftopShrubPuff(0.085, 0.055, 0.848, +0.215, +0.14),
    makeBoxPart(0.14, 0.81, 0.66, 0.00, 0.00, 0.00, 0.26),
    makeBoxPart(0.16, 0.016, 0.68, 0.00, 0.81, 0.00, 0.55)
  ]);

  // 8. jp_mansion_slab: Futuristic Deep-Slab Panoramic Horizontal Ribbon Residence + Rooftop Garden
  const jpMansionSlab = mergeNonIndexedParts([
    makeBoxPart(0.92, 0.11, 0.82, 0.00, 0.00, 0, 0.36),
    makeBoxPart(0.32, 0.016, 0.10, 0.00, 0.11, 0.44, 0.38),
    makeBoxPart(0.92, 0.79, 0.82, 0.00, 0.11, 0, 0.28),
    makeBoxPart(0.95, 0.018, 0.85, 0.00, 0.90, 0, 0.38),
    ...makePerimeterRoofCrown(0.92, 0.82, 0.918, 0.026, 0.034, 0, 0, 0.55),
    makeBoxPart(0.38, 0.014, 0.48, +0.18, 0.918, 0.02, 0.60),
    ...makeRooftopShrubPuff(0.075, 0.048, 0.930, +0.18, -0.10),
    ...makeRooftopShrubPuff(0.085, 0.054, 0.930, +0.20, +0.12),
    ...makeRooftopPenthouseAndHvac(0.24, 0.22, 0.918, 0.052, -0.20, -0.14, -0.18, +0.18)
  ]);

  // 9. jp_tower_mansion: Cruciform Corner-Loggia Residence + Rooftop Garden & Off-Center Penthouse
  const jpTowerMansion = mergeNonIndexedParts([
    makeBoxPart(0.84, 0.11, 0.84, 0, 0.00, 0, 0.36),
    makeBoxPart(0.76, 0.78, 0.76, 0, 0.11, 0, 0.22),
    makeBoxPart(0.90, 0.78, 0.54, 0, 0.11, 0, 0.28),
    makeBoxPart(0.54, 0.78, 0.90, 0, 0.11, 0, 0.28),
    makeBoxPart(0.82, 0.020, 0.82, 0, 0.89, 0, 0.38),
    ...makePerimeterRoofCrown(0.78, 0.78, 0.91, 0.026, 0.034, 0, 0, 0.55),
    makeBoxPart(0.46, 0.012, 0.24, 0.00, 0.91, +0.17, 0.60),
    ...makeRooftopPenthouseAndHvac(0.24, 0.24, 0.91, 0.052, -0.12, -0.12, +0.16, -0.12),
    ...makeRooftopShrubPuff(0.078, 0.054, 0.920, +0.14, +0.17),
    ...makeRooftopShrubPuff(0.068, 0.048, 0.920, -0.14, +0.17)
  ]);

  // 10. jp_chamfer_oct: Chamfered-Corner Futuristic Octagon + Warm Stone Terrace & Glass Skylight
  const octPts = [
    [-0.30,  0.44], [ 0.30,  0.44],
    [ 0.44,  0.30], [ 0.44, -0.30],
    [ 0.30, -0.44], [-0.30, -0.44],
    [-0.44, -0.30], [-0.44,  0.30]
  ];
  const jpChamferOct = mergeNonIndexedParts([
    makeStraightPrismPart(octPts, 0.00, 0.12, 0.36, 0, 0, 1.02),
    makeStraightPrismPart(octPts, 0.12, 0.89, 0.22, 0, 0, 1.00),
    makeStraightPrismPart(octPts, 0.89, 0.918, 0.38, 0, 0, 1.03),
    makeStraightPrismPart(octPts, 0.918, 0.934, 0.55, 0, 0, 0.90),
    makeStraightPrismPart(octPts, 0.934, 0.978, 0.26, 0, 0, 0.44),
    makeStraightPrismPart(octPts, 0.978, 0.992, 0.38, 0, 0, 0.48),
    makeBoxPart(0.10, 0.024, 0.08, -0.24, 0.934, +0.18, 0.64),
    makeBoxPart(0.10, 0.024, 0.08, +0.24, 0.934, -0.18, 0.64)
  ]);

  // 11. jp_l_tower: Balanced L-Plan Corner Complex + Rooftop Garden Wing & Stone Terrace Wing
  const jpLTower = mergeNonIndexedParts([
    makeBoxPart(0.92, 0.11, 0.52,  0.00, 0.00,  0.19, 0.36),
    makeBoxPart(0.52, 0.11, 0.44, -0.20, 0.00, -0.23, 0.36),
    makeBoxPart(0.92, 0.78, 0.52,  0.00, 0.11,  0.19, 0.22),
    makeBoxPart(0.52, 0.78, 0.44, -0.20, 0.11, -0.23, 0.22),
    makeBoxPart(0.95, 0.018, 0.55,  0.00, 0.89,  0.19, 0.38),
    makeBoxPart(0.55, 0.018, 0.47, -0.20, 0.89, -0.23, 0.38),
    ...makePerimeterRoofCrown(0.92, 0.52, 0.908, 0.026, 0.034,  0.00,  0.19, 0.55),
    ...makePerimeterRoofCrown(0.52, 0.44, 0.908, 0.026, 0.034, -0.20, -0.23, 0.60),
    ...makeRooftopPenthouseAndHvac(0.22, 0.20, 0.908, 0.050, -0.22, +0.18, +0.18, +0.19),
    ...makeRooftopShrubPuff(0.08, 0.050, 0.91, -0.20, -0.23)
  ]);

  // 12. jp_vert_fin_tower: Sleek Vertical-Fin / Continuous Vertical Aqua-Ribbon Tower + Helipad
  const jpVertFinTower = mergeNonIndexedParts([
    makeBoxPart(0.88, 0.11, 0.86, 0, 0.00, 0, 0.36),
    makeBoxPart(0.88, 0.79, 0.86, 0, 0.11, 0, 0.30),
    makeBoxPart(0.91, 0.020, 0.89, 0, 0.90, 0, 0.38),
    ...makePerimeterRoofCrown(0.88, 0.86, 0.92, 0.026, 0.034, 0, 0, 0.55),
    ...makeRooftopPenthouseAndHvac(0.22, 0.22, 0.92, 0.052, -0.20, -0.18, -0.20, +0.16),
    ...makeRooftopHelipad(0.38, 0.92, +0.14, +0.02)
  ]);

  // 13. jp_vert_blade_pair: Asymmetric Vertical-Blade + Horizontal-Ribbon Duo with Green Lower Roof
  const jpVertBladePair = mergeNonIndexedParts([
    makeBoxPart(0.54, 0.11, 0.88, -0.18, 0.00,  0.00, 0.36),
    makeBoxPart(0.54, 0.81, 0.88, -0.18, 0.11,  0.00, 0.30),
    ...makePerimeterRoofCrown(0.54, 0.88, 0.92, 0.024, 0.032, -0.18, 0.00, 0.55),
    ...makeRooftopPenthouseAndHvac(0.20, 0.22, 0.92, 0.048, -0.18, -0.20, -0.18, +0.18),
    makeBoxPart(0.44, 0.10, 0.72, +0.25, 0.00, +0.06, 0.36),
    makeBoxPart(0.44, 0.55, 0.72, +0.25, 0.10, +0.06, 0.22),
    ...makePerimeterRoofCrown(0.44, 0.72, 0.65, 0.024, 0.030, +0.25, +0.06, 0.60),
    ...makeRooftopShrubPuff(0.08, 0.054, 0.652, +0.25, -0.08),
    ...makeRooftopShrubPuff(0.075, 0.048, 0.652, +0.25, +0.18)
  ]);

  // 14. jp_stepped_ribbon: 3-Tier Cantilevered Stepped Horizontal Ribbon Block with Stone & Planter Terraces
  const jpSteppedRibbon = mergeNonIndexedParts([
    makeBoxPart(0.92, 0.10, 0.86, 0.00, 0.00, 0.00, 0.36),
    makeBoxPart(0.92, 0.32, 0.86, 0.00, 0.10, 0.00, 0.28),
    makeBoxPart(0.95, 0.018, 0.89, 0.00, 0.42, 0.00, 0.38),
    makeBoxPart(0.88, 0.014, 0.82, 0.00, 0.436, 0.00, 0.60),
    ...makeRooftopShrubPuff(0.064, 0.048, 0.448, +0.34, -0.26),
    makeBoxPart(0.74, 0.27, 0.68, -0.05, 0.442, +0.04, 0.22),
    makeBoxPart(0.78, 0.018, 0.72, -0.05, 0.712, +0.04, 0.38),
    makeBoxPart(0.70, 0.014, 0.64, -0.05, 0.728, +0.04, 0.55),
    makeBoxPart(0.54, 0.20, 0.52, +0.04, 0.734, -0.03, 0.32),
    ...makePerimeterRoofCrown(0.54, 0.52, 0.934, 0.022, 0.030, +0.04, -0.03, 0.55),
    ...makeRooftopPenthouseAndHvac(0.18, 0.18, 0.934, 0.044, -0.06, -0.10, +0.14, +0.06)
  ]);

  // 15. jp_slot_complex: Staggered Wide-Slot Interlocking Modernist Complex
  const jpSlotComplex = mergeNonIndexedParts([
    makeBoxPart(0.90, 0.11, 0.68, 0.00, 0.00, +0.11, 0.36),
    makeBoxPart(0.90, 0.77, 0.68, 0.00, 0.11, +0.11, 0.32),
    makeBoxPart(0.93, 0.018, 0.71, 0.00, 0.88, +0.11, 0.38),
    ...makePerimeterRoofCrown(0.90, 0.68, 0.898, 0.024, 0.032, 0.00, +0.11, 0.55),
    makeBoxPart(0.32, 0.012, 0.36, -0.22, 0.898, +0.14, 0.60),
    ...makeRooftopShrubPuff(0.076, 0.052, 0.908, -0.22, +0.14),
    makeBoxPart(0.56, 0.11, 0.42, +0.14, 0.00, -0.24, 0.36),
    makeBoxPart(0.56, 0.83, 0.42, +0.14, 0.11, -0.24, 0.30),
    ...makePerimeterRoofCrown(0.56, 0.42, 0.94, 0.022, 0.030, +0.14, -0.24, 0.55),
    makeBoxPart(0.10, 0.024, 0.08, +0.14, 0.94, -0.24, 0.64)
  ]);

  // 16. fut_rounded_terrace (NEW CityRT Signature): 4-Tier Rounded-Corner Stepped Ziggurat with Green Garden Terraces & Helipad!
  const futRoundedTerrace = mergeNonIndexedParts([
    makeRoundedPrismPart(0.94, 0.90, 0.18, 0.00, 0.11, 0.36, 0, 0, 4),
    // Tier 1
    makeRoundedPrismPart(0.94, 0.90, 0.18, 0.11, 0.34, 0.22, 0, 0, 4),
    makeRoundedPrismPart(0.96, 0.92, 0.19, 0.34, 0.358, 0.38, 0, 0, 4),
    makeRoundedPrismPart(0.90, 0.86, 0.17, 0.358, 0.372, 0.60, 0, 0, 4),
    ...makeRooftopShrubPuff(0.062, 0.048, 0.370, +0.35, +0.26),
    ...makeRooftopShrubPuff(0.060, 0.045, 0.370, -0.35, -0.24),
    // Tier 2
    makeRoundedPrismPart(0.78, 0.74, 0.16, 0.366, 0.58, 0.22, -0.02, +0.01, 4),
    makeRoundedPrismPart(0.80, 0.76, 0.17, 0.58, 0.598, 0.38, -0.02, +0.01, 4),
    makeRoundedPrismPart(0.74, 0.70, 0.15, 0.598, 0.612, 0.60, -0.02, +0.01, 4),
    ...makeRooftopShrubPuff(0.058, 0.045, 0.610, -0.28, +0.20),
    // Tier 3 (warm stone terrace break)
    makeRoundedPrismPart(0.62, 0.58, 0.14, 0.606, 0.80, 0.22, -0.03, +0.02, 4),
    makeRoundedPrismPart(0.64, 0.60, 0.15, 0.80, 0.818, 0.38, -0.03, +0.02, 4),
    makeRoundedPrismPart(0.58, 0.54, 0.13, 0.818, 0.832, 0.55, -0.03, +0.02, 4),
    // Tier 4 Crown + Helipad on stone & garden ring
    makeRoundedPrismPart(0.46, 0.44, 0.12, 0.826, 0.955, 0.22, -0.03, +0.02, 4),
    makeRoundedPrismPart(0.48, 0.46, 0.125, 0.955, 0.972, 0.38, -0.03, +0.02, 4),
    makeRoundedPrismPart(0.42, 0.40, 0.11, 0.972, 0.985, 0.60, -0.03, +0.02, 4),
    ...makeRooftopHelipad(0.24, 0.980, -0.03, +0.02)
  ]);

  // 17. fut_oval_ribbon (NEW CityRT Signature): Smooth Capsule/Rounded-Corner Wrap-Around Aqua-Ribbon Building with Inset Rooftop Park!
  const futOvalRibbon = mergeNonIndexedParts([
    makeRoundedPrismPart(0.92, 0.84, 0.25, 0.00, 0.11, 0.36, 0, 0, 5),
    makeRoundedPrismPart(0.92, 0.84, 0.25, 0.11, 0.89, 0.22, 0, 0, 5),
    makeRoundedPrismPart(0.95, 0.87, 0.26, 0.89, 0.916, 0.38, 0, 0, 5),
    makeRoundedPrismPart(0.86, 0.78, 0.23, 0.916, 0.928, 0.55, 0, 0, 5),
    makeRoundedPrismPart(0.68, 0.58, 0.18, 0.926, 0.938, 0.60, +0.04, +0.02, 5),
    makeRoundedPrismPart(0.24, 0.20, 0.06, 0.928, 0.980, 0.38, -0.18, -0.10, 3),
    ...makeRooftopShrubPuff(0.088, 0.058, 0.936, +0.16, +0.08),
    ...makeRooftopShrubPuff(0.072, 0.048, 0.936, +0.04, -0.14),
    ...makeRooftopShrubPuff(0.068, 0.046, 0.936, -0.04, +0.16)
  ]);

  // 18. fut_aframe_atrium (NEW CityRT Signature): Tapered 4-Sided Panoramic Aqua-Glass Atrium with Slim Corner A-Frame Ribs!
  const futAframeAtrium = mergeNonIndexedParts([
    makeBoxPart(0.92, 0.11, 0.86, 0, 0.00, 0, 0.36),
    // Tapered 4-sided sloped panoramic aqua-glass atrium body (ALL 4 faces open to glass!)
    makeHippedRoofPart(0.90, 0.84, 0.52, 0.74, 0.11, 0.91, 0, 0, 0.26),
    // Crisp horizontal sky-lobby terrace belt & 4 slim corner A-frame structural fins
    makeBoxPart(0.75, 0.018, 0.82, 0, 0.50, 0, 0.38),
    makeHippedRoofPart(0.08, 0.86, 0.07, 0.76, 0.11, 0.915,  0.00, 0, 0.38),
    ...makePerimeterRoofCrown(0.54, 0.76, 0.91, 0.026, 0.032, 0, 0, 0.55),
    makeBoxPart(0.24, 0.012, 0.24, 0, 0.912, -0.18, 0.60),
    ...makeRooftopShrubPuff(0.072, 0.050, 0.922, 0, -0.18),
    ...makeRooftopHelipad(0.28, 0.912, 0, +0.14)
  ]);

  // 19. jp_skybridge_portal (NEW CityRT Signature): Twin Broad Towers Joined by Elevated Skybridge Portal & Crown Ring!
  const jpSkybridgePortal = mergeNonIndexedParts([
    // Shared ground podium lobby with open central portal breezeway
    makeBoxPart(0.34, 0.11, 0.84, -0.28, 0.00, 0, 0.36),
    makeBoxPart(0.34, 0.11, 0.84, +0.28, 0.00, 0, 0.36),
    // Left & Right broad shafts ( below skybridge )
    makeBoxPart(0.34, 0.61, 0.82, -0.28, 0.11, 0, 0.22),
    makeBoxPart(0.34, 0.61, 0.82, +0.28, 0.11, 0, 0.22),
    // Elevated Skybridge Atrium spanning across y = 0.72..0.90!
    makeBoxPart(0.92, 0.020, 0.84, 0, 0.72, 0, 0.38),
    makeBoxPart(0.90, 0.17, 0.78, 0, 0.74, 0, 0.26),
    makeBoxPart(0.93, 0.018, 0.82, 0, 0.91, 0, 0.38),
    ...makePerimeterRoofCrown(0.90, 0.78, 0.928, 0.024, 0.032, 0, 0, 0.55),
    makeRoundedPrismPart(0.36, 0.36, 0.16, 0.928, 0.952, 0.60, -0.18, 0, 4),
    ...makeRooftopShrubPuff(0.075, 0.048, 0.950, -0.18, 0),
    ...makeRooftopHelipad(0.32, 0.928, +0.20, 0)
  ]);

  // 20. metro_diagrid_glass (NEW CityRT Signature): Faceted Crystal Curtain-Wall Commercial Block!
  const crystalPts = [
    [-0.36,  0.44], [ 0.36,  0.44],
    [ 0.46,  0.22], [ 0.46, -0.22],
    [ 0.36, -0.44], [-0.36, -0.44],
    [-0.46, -0.22], [-0.46,  0.22]
  ];
  const metroDiagridGlass = mergeNonIndexedParts([
    makeStraightPrismPart(crystalPts, 0.00, 0.13, 0.36, 0, 0, 0.96),
    makeStraightPrismPart(crystalPts, 0.13, 0.88, 0.26, 0, 0, 1.00),
    makeStraightPrismPart(crystalPts, 0.88, 0.912, 0.38, 0, 0, 1.03),
    makeStraightPrismPart(crystalPts, 0.912, 0.928, 0.55, 0, 0, 0.92),
    ...makeRooftopPenthouseAndHvac(0.22, 0.20, 0.928, 0.048, -0.18, -0.12, -0.18, +0.16),
    ...makeRooftopHelipad(0.34, 0.928, +0.14, +0.02)
  ]);

  // 21. jp_balcony_mansion (NEW CityRT Japanese Benchmark): Authentic Recessed-Balcony Japanese Mansion with 1F Shopfronts!
  const jpBalconyMansion = mergeNonIndexedParts([
    makeBoxPart(0.94, 0.13, 0.78, 0, 0.00, 0, 0.36),
    makeBoxPart(0.96, 0.016, 0.82, 0, 0.13, 0, 0.38),
    makeBoxPart(0.92, 0.76, 0.76, 0, 0.146, 0, 0.20),
    // Crisp side shear-wall cheeks framing the continuous balcony bays
    makeBoxPart(0.036, 0.76, 0.80, -0.45, 0.146, 0, 0.38),
    makeBoxPart(0.036, 0.76, 0.80, +0.45, 0.146, 0, 0.38),
    ...makePerimeterRoofCrown(0.94, 0.78, 0.906, 0.028, 0.034, 0, 0, 0.55),
    ...makeRooftopPenthouseAndHvac(0.22, 0.24, 0.906, 0.064, -0.22, -0.10, +0.20, +0.06)
  ]);

  // === 3 MINIMALIST PITCHED-ROOF RESIDENTIAL HOUSES (Zero mid-wall bars!) ===

  // 22. ikkodate_gable: Overhanging Pitched Gable House with asymmetric horizontal ribbon glazing
  const ikkodateGable = mergeNonIndexedParts([
    makeBoxPart(0.87, 0.08, 0.85, 0, 0.00, 0, 0.38),
    makeBoxPart(0.84, 0.57, 0.82, 0, 0.08, 0, 0.12),
    makeBoxPart(0.26, 0.022, 0.10, 0, 0.27, 0.44, 1.0),
    ...makeGableRoofWithWalls(0.84, 0.82, 0.97, 0.95, 0.65, 0.97, 0, 0, 0.12)
  ]);

  // 23. ikkodate_hip: Overhanging 4-Slope Hipped-Roof House with horizontal ribbon glazing
  const ikkodateHip = mergeNonIndexedParts([
    makeBoxPart(0.87, 0.08, 0.87, 0, 0.00, 0, 0.38),
    makeBoxPart(0.84, 0.57, 0.84, 0, 0.08, 0, 0.12),
    makeBoxPart(0.26, 0.022, 0.10, 0, 0.27, 0.45, 1.0),
    makeHippedRoofPart(0.98, 0.98, 0.32, 0.08, 0.64, 0.97, 0, 0, 1.0),
    makeBoxPart(0.36, 0.028, 0.052, 0, 0.966, 0, 1.0)
  ]);

  // 24. ikkodate_shed: Stepped Double-Gable Courtyard House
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
    fut_rounded_terrace: futRoundedTerrace,
    fut_oval_ribbon: futOvalRibbon,
    fut_aframe_atrium: futAframeAtrium,
    jp_skybridge_portal: jpSkybridgePortal,
    metro_diagrid_glass: metroDiagridGlass,
    jp_balcony_mansion: jpBalconyMansion,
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
    uSkyReflectColor: { value: new THREE.Color(0x8bb8cc) }
  };
}

/**
 * CityRT-Caliber Hand-Inked Architectural Miniature Building Material (LOD 0):
 * - Calibrated linear-space luminous sky-aqua / celadon / slate-cerulean glass (`evalRibbonGlass`)
 *   with crisp `#2A2320` window frames, bright `#F6F1E4` ivory sills, subtle per-room interior
 *   blind/curtain variation, daytime sky-reflection lift, and ZERO diagonal streaks (`斜条纹`).
 * - Rich rooftop rendering: lush rooftop gardens (`0.60`), sculpted green shrubs (`0.62`),
 *   analytical `(H)` helipads (`0.68`), brushed-metal louvered HVAC chillers (`0.64`),
 *   and light oat-stone paver terraces (`0.55`).
 * - Ground-floor (`0.36`) commercial lobby glazing & muted CityRT shopfront awnings.
 * - Post-lighting cool violet-slate shadow contrast (`#3B3550`) on shaded/cast-shadowed faces
 *   + crisp dark-sepia (`#2A2320`) structural ink outlines.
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
        varying vec3 vWorldNormArch;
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
        vec3 wnArch = normal;
        vec3 instSc = vec3(0.24, 0.35, 0.24);
        #ifdef USE_INSTANCING
          wpArch = instanceMatrix * wpArch;
          wnArch = mat3(instanceMatrix) * wnArch;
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
        vWorldPosArch = (modelMatrix * wpArch).xyz;
        vWorldNormArch = normalize(mat3(modelMatrix) * wnArch);`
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
        varying vec3 vWorldNormArch;
        varying float vInstSeed;
        varying float vBldgHWorld;

        float archHash2(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
        }

        // CityRT Luminous Sky-Aqua / Celadon / Slate-Cerulean Architectural Glass (Linear RGB!)
        // Clean vertical sky-elevation gradient + upper lintel overhang drop-shadow + subtle interior
        // room/curtain warmth + bright ivory lower sill — ZERO diagonal streaks!
        vec3 evalRibbonGlass(float uRoomCoord, float vFrac, float bandId, float seed, float fineVis, vec3 skyCol) {
          // Rich CityRT gouache architectural glass: celadon-teal (#6EA6AE), cerulean-slate (#6B9AB4), or deep aqua (#5E8E9E)
          vec3 midAqua = seed < 0.44
            ? vec3(0.185, 0.415, 0.455)
            : (seed < 0.78 ? vec3(0.180, 0.365, 0.485) : vec3(0.150, 0.295, 0.395));
          vec3 topLintelShadow = midAqua * vec3(0.38, 0.45, 0.52);
          vec3 lowHorizonSky = mix(midAqua * 1.55 + vec3(0.04, 0.08, 0.09), skyCol * 0.82 + vec3(0.09, 0.19, 0.22), 0.32);

          float topDrop = smoothstep(0.64, 0.98, vFrac);
          float skyLift = smoothstep(0.06, 0.74, 1.0 - vFrac) * (1.0 - topDrop * 0.68);

          vec3 glassCol = mix(midAqua, topLintelShadow, topDrop);
          glassCol = mix(glassCol, lowHorizonSky, skyLift * (0.54 + 0.14 * fineVis));

          // Subtle per-room interior depth & occasional warm cream window blind (~20% of rooms)
          float rHash = archHash2(vec2(floor(uRoomCoord), bandId + floor(seed * 53.0)));
          float roomMod = 0.90 + 0.18 * rHash;
          glassCol *= roomMod;
          if (rHash > 0.79) {
            float blindDrop = smoothstep(0.35, 0.52, vFrac);
            glassCol = mix(glassCol, vec3(0.58, 0.54, 0.45), blindDrop * 0.32 * fineVis);
          }

          // Crisp bright ivory lower window sill (#F6F1E4 -> linear ~0.88, 0.84, 0.75)
          float lowSill = 1.0 - smoothstep(0.0, 0.11, vFrac);
          glassCol = mix(glassCol, vec3(0.88, 0.84, 0.75), lowSill * (0.48 + 0.20 * fineVis));
          return glassCol;
        }

        vec3 pickCityRtAwningColor(float h) {
          // CityRT muted shopfront accents in linear RGB: terracotta #C95B4B, indigo #5C7FA3, matcha #6F8F5E, ochre #E2B858
          if (h < 0.27) return vec3(0.575, 0.108, 0.072);
          if (h < 0.54) return vec3(0.108, 0.218, 0.372);
          if (h < 0.78) return vec3(0.162, 0.278, 0.112);
          return vec3(0.760, 0.485, 0.098);
        }`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        vec3 archEmissive = vec3(0.0);
        vec3 wallBaseCol = diffuseColor.rgb;
        // CityRT Dark-Sepia Hand-Inked Line Color (#2A2320 sRGB -> linear vec3(0.023, 0.017, 0.014))
        vec3 sepiaInkCol = vec3(0.024, 0.018, 0.015);
        float glassReflectMask = 0.0;
        vec3 glassSkyBase = vec3(0.0);
        float postOutlineInk = 0.0;

        bool isShopPlinth = (vPartMask > 0.345 && vPartMask < 0.370);
        bool isTrimPart   = (vPartMask >= 0.370 && vPartMask < 0.460);
        bool isRoofDeck   = (vPartMask > 0.480 && vPartMask < 0.580);
        bool isRoofGarden = (vPartMask >= 0.580 && vPartMask < 0.610);
        bool isRoofShrub  = (vPartMask >= 0.610 && vPartMask < 0.630);
        bool isRoofHvac   = (vPartMask >= 0.630 && vPartMask < 0.660);
        bool isHelipad    = (vPartMask >= 0.660 && vPartMask < 0.720);
        bool isRoofPart   = (vPartMask > 0.850);

        if (isTrimPart || isShopPlinth) {
          // Warm oat/stone plaster trim (never muddy grey!)
          diffuseColor.rgb = mix(wallBaseCol * 0.94, vec3(0.72, 0.67, 0.59), 0.24);
        } else if (isRoofDeck) {
          // Light warm concrete / oat terrace deck (#D8D0C3 -> linear ~0.68, 0.62, 0.53)
          diffuseColor.rgb = mix(wallBaseCol * 0.88, vec3(0.66, 0.61, 0.53), 0.62);
        } else if (isRoofGarden) {
          // Warm CityRT botanical olive-meadow rooftop lawn (#7A9D53)
          float gMottle = archHash2(floor(vWorldPosArch.xz * 26.0));
          diffuseColor.rgb = mix(vec3(0.165, 0.295, 0.082), vec3(0.235, 0.380, 0.120), gMottle);
        } else if (isRoofShrub) {
          // Smooth multi-puff rooftop miniature tree foliage with warm crown highlight & cool under-AO
          float upShade = clamp(0.45 + 0.55 * vObjNormArch.y, 0.0, 1.0);
          diffuseColor.rgb = mix(vec3(0.105, 0.215, 0.058), vec3(0.245, 0.395, 0.115), upShade);
        } else if (isRoofHvac) {
          // Brushed silver-slate mechanical unit (#9FA5AA -> linear ~0.35, 0.38, 0.41)
          diffuseColor.rgb = vec3(0.36, 0.39, 0.42);
        } else if (isHelipad) {
          // Slate-asphalt helipad deck (#6B7075 -> linear ~0.15, 0.165, 0.18)
          diffuseColor.rgb = vec3(0.155, 0.168, 0.182);
        } else if (isRoofPart) {
          diffuseColor.rgb = vRoofCol;
        }

        // 1. Subtle ground ambient occlusion & warm paper plaster micro-texture
        float baseAO = mix(0.86, 1.0, smoothstep(0.0, 0.18, vUnitY));
        diffuseColor.rgb *= baseAO;

        {
          float grainDist = max(fwidth(vWorldPosArch.x), fwidth(vWorldPosArch.z));
          float grainFade = 1.0 - smoothstep(0.035, 0.18, grainDist);
          if (grainFade > 0.01 && !isHelipad) {
            float paperA = archHash2(floor(vWorldPosArch.xz * 4.5 + vec2(vWorldPosArch.y * 4.5, vInstSeed * 19.0)));
            float paperB = archHash2(floor(vWorldPosArch.xz * 18.0 + vec2(vWorldPosArch.y * 20.0, 3.7)));
            float paperWash = 0.974 + (paperA - 0.5) * 0.044 + (paperB - 0.5) * 0.020;
            diffuseColor.rgb *= mix(1.0, paperWash, grainFade * 0.82);
          }
        }

        // 2. Roofs, Terraces, Rooftop Gardens, Louvered HVAC Units & Analytical (H) Helipads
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
              vec3 litTile = diffuseColor.rgb * 1.09 + vec3(0.016);
              vec3 ribAdjusted = mix(diffuseColor.rgb, litTile, ribLine * 0.55);
              ribAdjusted = mix(ribAdjusted, sepiaInkCol, valleyInk * 0.34);
              diffuseColor.rgb = mix(diffuseColor.rgb, ribAdjusted, tileVis);
            }
            if (vFaceUV.z > 0.5) {
              float nearOuter = 1.0 - smoothstep(0.0, 0.22, vFaceUV.y);
              diffuseColor.rgb = mix(diffuseColor.rgb, sepiaInkCol, nearOuter * 0.14);
            }
          }
        } else if (isRoofDeck || isRoofGarden) {
          if (vFaceUV.z < 0.5) {
            float perimU = min(vFaceUV.x, 1.0 - vFaceUV.x);
            float perimV = min(vFaceUV.y, 1.0 - vFaceUV.y);
            float perimWash = 1.0 - smoothstep(0.0, 0.18, min(perimU, perimV));
            diffuseColor.rgb *= (1.0 - perimWash * 0.18);
          }
          if (isRoofDeck) {
            vec2 paverCoord = vScaledPos.xz / 0.024;
            float fwPaver = max(fwidth(paverCoord.x), fwidth(paverCoord.y));
            float paverVis = 1.0 - smoothstep(0.16, 0.45, fwPaver);
            if (paverVis > 0.01) {
              vec2 pf = abs(fract(paverCoord) - 0.5);
              float jLine = smoothstep(0.46 - fwPaver * 0.8, 0.495, max(pf.x, pf.y));
              diffuseColor.rgb = mix(diffuseColor.rgb, sepiaInkCol, jLine * paverVis * 0.22);
            }
          } else {
            // Subtle garden stone stepping path border
            vec2 gCoord = vScaledPos.xz / 0.032;
            float fwG = max(fwidth(gCoord.x), fwidth(gCoord.y));
            float gVis = 1.0 - smoothstep(0.18, 0.48, fwG);
            if (gVis > 0.01) {
              float tuft = archHash2(floor(gCoord * 2.2));
              diffuseColor.rgb *= (0.93 + 0.14 * tuft);
            }
          }
        } else if (isRoofHvac && abs(vObjNormArch.y) < 0.4) {
          // Dark louvered grille on HVAC side panels
          float inGrille = step(0.14, vFaceUV.x) * (1.0 - step(0.86, vFaceUV.x)) *
                           step(0.18, vFaceUV.y) * (1.0 - step(0.84, vFaceUV.y));
          float louver = step(0.45, fract(vFaceUV.y * 5.0));
          diffuseColor.rgb = mix(diffuseColor.rgb, sepiaInkCol * 1.8, inGrille * (0.45 + 0.35 * louver));
        } else if (isHelipad && vObjNormArch.y > 0.7) {
          // Analytical CityRT Helipad Circle + 'H' Marking (#F6F1E4 -> linear ~0.88, 0.84, 0.75)
          vec2 hp = (vFaceUV.xy - 0.5) * 2.0;
          float hr = length(hp);
          float aaH = clamp(max(fwidth(hp.x), fwidth(hp.y)) * 1.15, 0.018, 0.14);
          float ringMark = smoothstep(0.66 - aaH, 0.66 + aaH, hr) * (1.0 - smoothstep(0.76 - aaH, 0.76 + aaH, hr));
          float legL = (1.0 - smoothstep(0.068 - aaH, 0.068 + aaH, abs(hp.x + 0.23))) * (1.0 - smoothstep(0.35 - aaH, 0.35 + aaH, abs(hp.y)));
          float legR = (1.0 - smoothstep(0.068 - aaH, 0.068 + aaH, abs(hp.x - 0.23))) * (1.0 - smoothstep(0.35 - aaH, 0.35 + aaH, abs(hp.y)));
          float barH = (1.0 - smoothstep(0.24 - aaH, 0.24 + aaH, abs(hp.x))) * (1.0 - smoothstep(0.062 - aaH, 0.062 + aaH, abs(hp.y)));
          float hMark = clamp(max(ringMark, max(max(legL, legR), barH)), 0.0, 1.0);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.88, 0.84, 0.75), hMark * 0.94);
        }

        // 3. Ground-Floor Commercial Lobby & CityRT Shopfront Awning Plinths (aPartMask == 0.36)
        if (isShopPlinth && abs(vObjNormArch.y) < 0.38 && vBldgHWorld > 0.105) {
          vec2 nXZ = length(vObjNormArch.xz) > 0.05 ? normalize(vObjNormArch.xz) : vec2(0.0, 1.0);
          float faceCoordU = vScaledPos.x * (-nXZ.y) + vScaledPos.z * nXZ.x;
          float fwV = max(1e-4, fwidth(vFaceUV.y));
          float shopVis = 1.0 - smoothstep(0.32, 0.78, fwV);
          if (shopVis > 0.01) {
            bool isCurved = vFaceUV.z > 1.5;
            float sideM = isCurved ? 1.0 : smoothstep(0.05, 0.08, vFaceUV.x) * (1.0 - smoothstep(0.92, 0.95, vFaceUV.x));
            float bayCoord = faceCoordU / 0.055;
            float bayId = floor(bayCoord);
            float fBay = fract(bayCoord);
            float bayPillar = 1.0 - smoothstep(0.0, 0.07, min(fBay, 1.0 - fBay));
            float inGlassY = smoothstep(0.04, 0.08, vFaceUV.y) * (1.0 - smoothstep(0.72, 0.76, vFaceUV.y));
            float inAwningY = smoothstep(0.75, 0.79, vFaceUV.y) * (1.0 - smoothstep(0.90, 0.94, vFaceUV.y));
            float shopOpen = sideM * (1.0 - bayPillar * 0.85);

            vec3 lobbyGlass = evalRibbonGlass(bayCoord, clamp(vFaceUV.y / 0.74, 0.0, 1.0), -1.0, vInstSeed, shopVis, uSkyReflectColor);
            float awningRoll = archHash2(vec2(vInstSeed * 67.3, bayId * 0.35));
            bool hasColorAwning = vInstSeed > 0.32;
            vec3 awningCol = hasColorAwning
              ? pickCityRtAwningColor(fract(vInstSeed * 3.7 + awningRoll * 0.35))
              : vec3(0.24, 0.17, 0.12);

            vec3 shopCol = diffuseColor.rgb;
            shopCol = mix(shopCol, lobbyGlass, inGlassY * shopOpen * 0.94);
            shopCol = mix(shopCol, awningCol, inAwningY * shopOpen * 0.90);
            float frameInk = max(
              (1.0 - smoothstep(0.0, 0.04, abs(vFaceUV.y - 0.75))) * sideM,
              bayPillar * inGlassY * sideM * 0.55
            );
            shopCol = mix(shopCol, sepiaInkCol, clamp(frameInk, 0.0, 1.0) * 0.72);
            diffuseColor.rgb = mix(diffuseColor.rgb, shopCol, shopVis);
            glassReflectMask = max(glassReflectMask, inGlassY * shopOpen * shopVis);
            glassSkyBase = lobbyGlass;

            if (uNightFactor > 0.02) {
              float shopLit = step(0.22, awningRoll) * smoothstep(0.08, 0.30, uNightFactor);
              archEmissive += vec3(1.0, 0.86, 0.58) * (shopLit * inGlassY * shopOpen * shopVis * 0.82);
            }
          }
        }

        // 4. Futuristic Horizontal, Vertical, Curved, Atrium & Balcony Ribbon-Window Facades
        float isFacadeWall = (1.0 - smoothstep(0.45, 0.78, abs(vObjNormArch.y))) * (1.0 - step(0.345, vPartMask));

        if (isFacadeWall > 0.01) {
          if (vFaceUV.z < 0.5) {
            float topWash = smoothstep(0.90, 1.0, vFaceUV.y);
            float sideWash = 1.0 - smoothstep(0.0, 0.06, min(vFaceUV.x, 1.0 - vFaceUV.x));
            diffuseColor.rgb *= (1.0 - topWash * 0.06 - sideWash * 0.025);
          }

          bool isSmallHouse    = (vPartMask > 0.08 && vPartMask < 0.16);
          bool isBalconyMans   = (vPartMask >= 0.18 && vPartMask < 0.21);
          bool isCurtainRibbon = (vPartMask >= 0.21 && vPartMask < 0.245);
          bool isAtriumCrystal = (vPartMask >= 0.245 && vPartMask < 0.270);
          bool isDeepSlabRib   = (vPartMask >= 0.270 && vPartMask < 0.292);
          bool isVertFinTower  = (vPartMask >= 0.292 && vPartMask < 0.312);
          bool isSlotComplex   = (vPartMask >= 0.312 && vPartMask < 0.345);
          bool isSmoothCurve   = (vFaceUV.z > 1.5);

          if (isSmallHouse) {
            // === DETACHED HOUSES & 3-BAY SHOPHOUSES: Asymmetric Horizontal Ribbon Windows ===
            float fwY = fwidth(vUnitY);
            float winDetailVis = 1.0 - smoothstep(0.16, 0.42, fwY);
            float fineVis = 1.0 - smoothstep(0.03, 0.12, fwY);
            bool xFacing = abs(vObjNormArch.x) > 0.5;
            float uNorm = vFaceUV.x;
            float sideId = xFacing ? (vObjNormArch.x > 0.0 ? 1.0 : 2.0) : (vObjNormArch.z > 0.0 ? 0.0 : 3.0);

            float shift1 = (archHash2(vec2(vInstSeed * 29.0, sideId * 7.1)) - 0.5) * 0.12;
            float shift2 = (archHash2(vec2(vInstSeed * 43.0, sideId * 11.3 + 2.0)) - 0.5) * 0.12;
            float halfW1 = 0.34 + 0.06 * archHash2(vec2(vInstSeed * 17.0, sideId));
            float halfW2 = 0.36 + 0.06 * archHash2(vec2(vInstSeed * 31.0, sideId + 5.0));

            float inF1Y = smoothstep(0.16, 0.18, vUnitY) * (1.0 - smoothstep(0.29, 0.31, vUnitY));
            float inF2Y = smoothstep(0.42, 0.44, vUnitY) * (1.0 - smoothstep(0.56, 0.58, vUnitY));
            float inF1X = smoothstep(0.5 - halfW1 + shift1, 0.52 - halfW1 + shift1, uNorm) *
                          (1.0 - smoothstep(0.48 + halfW1 + shift1, 0.5 + halfW1 + shift1, uNorm));
            float inF2X = smoothstep(0.5 - halfW2 + shift2, 0.52 - halfW2 + shift2, uNorm) *
                          (1.0 - smoothstep(0.48 + halfW2 + shift2, 0.5 + halfW2 + shift2, uNorm));

            float inRib1 = inF1Y * inF1X;
            float inRib2 = inF2Y * inF2X;
            float inRibbon = max(inRib1, inRib2);

            float inDoor = (sideId < 0.5 && vPartMask < 0.13)
              ? step(0.08, vUnitY) * (1.0 - step(0.27, vUnitY)) * (1.0 - step(0.065, abs(vObjPosArch.x)))
              : 0.0;

            if (inDoor > 0.5 && winDetailVis > 0.01) {
              diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.26, 0.14, 0.08), winDetailVis * 0.92);
            } else if (inRibbon > 0.01) {
              float vFrac = inRib2 >= inRib1
                ? clamp((vUnitY - 0.42) / 0.15, 0.0, 1.0)
                : clamp((vUnitY - 0.16) / 0.14, 0.0, 1.0);
              float fId = inRib2 >= inRib1 ? 2.0 : 1.0;
              vec3 gCol = evalRibbonGlass(uNorm * 3.0, vFrac, fId + sideId * 4.0, vInstSeed, fineVis, uSkyReflectColor);
              float seam = (1.0 - smoothstep(0.0, 0.030, abs(fract(uNorm * 3.0) - 0.5))) * fineVis;
              gCol = mix(gCol, sepiaInkCol, seam * 0.42);
              // Crisp dark-sepia frame border around house ribbon window
              float bdrY = 1.0 - smoothstep(0.0, 0.09, min(vFrac, 1.0 - vFrac));
              gCol = mix(gCol, sepiaInkCol, bdrY * 0.48);
              diffuseColor.rgb = mix(diffuseColor.rgb, gCol, inRibbon * winDetailVis * 0.96);
              glassReflectMask = inRibbon * winDetailVis;
              glassSkyBase = gCol;

              if (uNightFactor > 0.02) {
                float wHash = archHash2(vec2(vInstSeed * 53.1 + sideId * 5.9, fId * 11.3));
                float turnOn = smoothstep(0.12 + wHash * 0.45, 0.28 + wHash * 0.45, uNightFactor);
                float isLit = step(0.36, wHash) * turnOn * inRibbon;
                vec3 lanternWarm = mix(vec3(0.98, 0.78, 0.44), vec3(0.99, 0.89, 0.68), fract(wHash * 7.9));
                archEmissive += lanternWarm * isLit * 0.74;
              }
            }
          } else {
            vec2 nXZ = length(vObjNormArch.xz) > 0.05 ? normalize(vObjNormArch.xz) : vec2(0.0, 1.0);
            float faceCoordU = isSmoothCurve
              ? vFaceUV.x * (0.5 * (vInstScale.x + vInstScale.z))
              : (vScaledPos.x * (-nXZ.y) + vScaledPos.z * nXZ.x);
            float localYAboveGround = max(0.0, vScaledPos.y - 0.010);

            if (isVertFinTower) {
              // === FUTURISTIC VERTICAL-FIN / CONTINUOUS VERTICAL AQUA-RIBBON TOWER (0.30) ===
              float finPitch = 0.026;
              float finCoord = faceCoordU / finPitch + 0.5;
              float fwF = max(1e-4, fwidth(finCoord));
              float finVis = 1.0 - smoothstep(0.45, 0.98, fwF);
              float fineVis = 1.0 - smoothstep(0.08, 0.26, fwF);
              float fFin = fract(finCoord);
              float finId = floor(finCoord);
              float aaF = clamp(fwF * 0.85, 0.015, 0.18);

              float inSlot = smoothstep(0.17 - aaF, 0.17 + aaF, fFin) * (1.0 - smoothstep(0.83 - aaF, 0.83 + aaF, fFin));
              float sideMargin = smoothstep(0.02, 0.05, vFaceUV.x) * (1.0 - smoothstep(0.95, 0.98, vFaceUV.x));
              float endMargin = smoothstep(0.01, 0.03, vFaceUV.y) * (1.0 - smoothstep(0.97, 0.99, vFaceUV.y));
              float slotOpen = inSlot * sideMargin * endMargin;

              float storyCoord = localYAboveGround / 0.038;
              float fStory = fract(storyCoord);
              float floorId = floor(storyCoord);

              if (finVis > 0.01) {
                vec3 gCol = evalRibbonGlass(finId, fStory, floorId * 0.5 + finId, vInstSeed, fineVis, uSkyReflectColor);
                float floorSlabLine = (1.0 - smoothstep(0.0, 0.09, fStory)) * 0.34 * fineVis;
                gCol = mix(gCol, sepiaInkCol, floorSlabLine * 0.55);
                float finEdge = smoothstep(0.12 - aaF, 0.16, fFin) * (1.0 - smoothstep(0.84, 0.88 + aaF, fFin)) - inSlot;
                vec3 finStone = wallBaseCol * 1.03;
                vec3 composed = mix(finStone, gCol, slotOpen * 0.97);
                composed = mix(composed, sepiaInkCol, clamp(finEdge, 0.0, 1.0) * sideMargin * endMargin * 0.70);
                diffuseColor.rgb = mix(diffuseColor.rgb, composed, finVis);
                glassReflectMask = slotOpen * finVis;
                glassSkyBase = gCol;
              } else {
                diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.24, 0.42, 0.48), 0.42);
              }

              if (uNightFactor > 0.02) {
                float paneMask = finVis > 0.02 ? slotOpen * smoothstep(0.14, 0.22, fStory) * (1.0 - smoothstep(0.84, 0.92, fStory)) : 0.44;
                float rRand = archHash2(vec2(finId + vInstSeed * 37.3, floorId + vInstSeed * 71.1));
                float turnOn = smoothstep(0.12 + rRand * 0.44, 0.28 + rRand * 0.44, uNightFactor);
                float isLit = step(0.42, rRand) * turnOn;
                vec3 glowCol = mix(vec3(0.94, 0.97, 1.0), vec3(1.0, 0.86, 0.62), step(0.50, fract(rRand * 5.7)));
                archEmissive += glowCol * (isLit * paneMask * 0.82);
              }
            } else if (isBalconyMans) {
              // === CITYRT JAPANESE RECESSED-BALCONY MANSION (0.20) ===
              float storyH = 0.033;
              float storyCoord = localYAboveGround / storyH;
              float fwS = max(1e-4, fwidth(storyCoord));
              float detailVis = 1.0 - smoothstep(0.45, 0.98, fwS);
              float fineVis = 1.0 - smoothstep(0.08, 0.26, fwS);
              float fStory = fract(storyCoord);
              float floorId = floor(storyCoord);
              float aaS = clamp(fwS * 0.85, 0.015, 0.16);

              // Each floor: [0.00..0.20] cream slab lip, [0.20..0.54] frosted celadon glass balcony rail,
              // [0.54..0.94] deep shadowed recessed balcony ceiling & sliding window!
              float inRailY = smoothstep(0.20 - aaS, 0.20 + aaS, fStory) * (1.0 - smoothstep(0.54 - aaS, 0.54 + aaS, fStory));
              float inRecessY = smoothstep(0.54 - aaS, 0.54 + aaS, fStory) * (1.0 - smoothstep(0.94 - aaS, 0.94 + aaS, fStory));
              float inBayX = smoothstep(0.03, 0.05, vFaceUV.x) * (1.0 - smoothstep(0.95, 0.97, vFaceUV.x));

              float unitCoord = faceCoordU / 0.056;
              float unitId = floor(unitCoord);
              float fUnit = fract(unitCoord);
              float partWall = (1.0 - smoothstep(0.0, max(0.045, fwidth(unitCoord) * 0.9), min(fUnit, 1.0 - fUnit))) * fineVis;

              if (detailVis > 0.01) {
                vec3 railGlass = mix(vec3(0.32, 0.52, 0.55), vec3(0.48, 0.66, 0.68), smoothstep(0.20, 0.52, fStory));
                vec3 recessGlass = evalRibbonGlass(unitCoord * 2.0, clamp((fStory - 0.54) / 0.40, 0.0, 1.0), floorId, vInstSeed, fineVis, uSkyReflectColor) * 0.62;
                vec3 bCol = wallBaseCol;
                bCol = mix(bCol, railGlass, inRailY * inBayX * (1.0 - partWall * 0.85) * 0.95);
                bCol = mix(bCol, recessGlass, inRecessY * inBayX * (1.0 - partWall * 0.90) * 0.96);
                // Crisp ink lines on balcony slab, handrail bar, and partition fins
                float railTopInk = (1.0 - smoothstep(0.0, max(0.028, fwS * 1.1), abs(fStory - 0.54))) * inBayX;
                float slabBotInk = (1.0 - smoothstep(0.0, max(0.028, fwS * 1.1), abs(fStory - 0.20))) * inBayX;
                bCol = mix(bCol, sepiaInkCol, clamp(max(max(railTopInk * 0.72, slabBotInk * 0.55), partWall * (inRailY + inRecessY) * inBayX * 0.55), 0.0, 1.0));
                diffuseColor.rgb = mix(diffuseColor.rgb, bCol, detailVis);
                glassReflectMask = (inRailY * 0.85 + inRecessY * 0.55) * inBayX * detailVis;
                glassSkyBase = railGlass;
              } else {
                diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.30, 0.44, 0.48), 0.32);
              }

              if (uNightFactor > 0.02) {
                float uRand = archHash2(vec2(unitId + vInstSeed * 41.0, floorId * 13.7));
                float turnOn = smoothstep(0.10 + uRand * 0.45, 0.28 + uRand * 0.45, uNightFactor);
                float isLit = step(0.38, uRand) * turnOn * (inRecessY + inRailY * 0.45) * inBayX;
                archEmissive += vec3(1.0, 0.83, 0.50) * (isLit * 0.78);
              }
            } else {
              // === HORIZONTAL RIBBON & CRYSTAL ATRIUM FAMILIES: 0.22 / 0.26 / 0.28 / 0.32 / 0.00 ===
              float storyH = isAtriumCrystal ? 0.040 : (isCurtainRibbon ? 0.036 : (isDeepSlabRib ? 0.034 : (isSlotComplex ? 0.038 : 0.037)));
              float storyCoord = localYAboveGround / storyH;
              float fwS = max(1e-4, fwidth(storyCoord));
              float detailVis = 1.0 - smoothstep(0.45, 0.98, fwS);
              float fineVis = 1.0 - smoothstep(0.08, 0.26, fwS);
              float fStory = fract(storyCoord);
              float floorId = floor(storyCoord);
              float aaS = clamp(fwS * 0.85, 0.014, 0.16);

              float paneBot = isAtriumCrystal ? 0.14 : (isCurtainRibbon ? 0.22 : (isDeepSlabRib ? 0.28 : (isSlotComplex ? 0.28 : 0.30)));
              float paneTop = isAtriumCrystal ? 0.92 : (isCurtainRibbon ? 0.88 : (isDeepSlabRib ? 0.88 : (isSlotComplex ? 0.83 : 0.80)));

              float uMin = isSmoothCurve ? 0.0 : (isAtriumCrystal ? 0.025 : (isCurtainRibbon ? 0.030 : (isDeepSlabRib ? 0.035 : (isSlotComplex ? 0.04 : 0.06))));
              float uMax = 1.0 - uMin;
              if (isSlotComplex && !isSmoothCurve) {
                float alt = mod(floorId, 2.0);
                float shift = (alt < 0.5 ? -0.04 : 0.04) + (archHash2(vec2(floorId, vInstSeed * 23.0)) - 0.5) * 0.05;
                uMin = clamp(0.04 + shift, 0.02, 0.16);
                uMax = clamp(0.92 + shift, 0.82, 0.98);
              }

              float inWinY = smoothstep(paneBot - aaS, paneBot + aaS, fStory) * (1.0 - smoothstep(paneTop - aaS, paneTop + aaS, fStory));
              float inWinX = isSmoothCurve
                ? 1.0
                : smoothstep(uMin, uMin + 0.018, vFaceUV.x) * (1.0 - smoothstep(uMax - 0.018, uMax, vFaceUV.x));
              float winOpen = inWinY * inWinX;

              if (detailVis > 0.01) {
                float seamPitch = isAtriumCrystal ? 0.038 : (isCurtainRibbon ? 0.042 : (isDeepSlabRib ? 0.048 : 0.052));
                float seamCoord = faceCoordU / seamPitch;
                float vFrac = clamp((fStory - paneBot) / max(0.01, paneTop - paneBot), 0.0, 1.0);
                vec3 gCol = evalRibbonGlass(seamCoord, vFrac, floorId, vInstSeed, fineVis, uSkyReflectColor);

                // Crisp dark-sepia vertical window mullions (subtle at mid-range, sharp up close)
                float fwSeam = max(1e-4, fwidth(seamCoord));
                float mullionVis = 1.0 - smoothstep(0.14, 0.38, fwSeam);
                float seamLine = (1.0 - smoothstep(0.0, max(0.032, fwSeam * 0.95), abs(fract(seamCoord) - 0.5))) * mullionVis;
                gCol = mix(gCol, sepiaInkCol, seamLine * (isAtriumCrystal ? 0.55 : 0.44));

                // Crisp dark-sepia horizontal lintel & sill ink framing every ribbon band
                float lintelInk = (1.0 - smoothstep(0.0, max(0.028, fwS * 1.15), abs(fStory - paneTop))) * inWinX;
                float sillInk   = (1.0 - smoothstep(0.0, max(0.028, fwS * 1.15), abs(fStory - paneBot))) * inWinX;

                vec3 spandrelCol = wallBaseCol;
                if (isDeepSlabRib || isSmoothCurve) {
                  float slabLip = smoothstep(0.0, 0.22, fStory);
                  spandrelCol = mix(wallBaseCol * 0.90, wallBaseCol * 1.04, slabLip);
                }

                vec3 composed = mix(spandrelCol, gCol, winOpen * 0.97);
                composed = mix(composed, sepiaInkCol, max(lintelInk * 0.76, sillInk * 0.58));
                diffuseColor.rgb = mix(diffuseColor.rgb, composed, detailVis);
                glassReflectMask = winOpen * detailVis;
                glassSkyBase = gCol;
              } else {
                diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.25, 0.45, 0.50), (isCurtainRibbon || isAtriumCrystal) ? 0.46 : 0.30);
              }

              if (uNightFactor > 0.02) {
                float paneMask = detailVis > 0.02 ? winOpen : 0.48;
                float zoneId = floor(faceCoordU / 0.085);
                float floorRand = archHash2(vec2(floorId, vInstSeed * 91.7));
                float zoneRand  = archHash2(vec2(zoneId, floorId + vInstSeed * 37.3));
                float litProb = (floorRand < 0.26) ? 0.90 : (floorRand < 0.58 && zoneRand < 0.50) ? 0.74 : 0.0;
                float turnOn = smoothstep(0.10 + floorRand * 0.42, 0.26 + floorRand * 0.42, uNightFactor);
                vec3 lanternCol = (isCurtainRibbon || isAtriumCrystal)
                  ? mix(vec3(1.0, 0.88, 0.66), vec3(0.88, 0.96, 1.0), step(0.60, zoneRand))
                  : mix(vec3(1.0, 0.80, 0.46), vec3(1.0, 0.90, 0.70), fract(zoneRand * 7.1));
                archEmissive += lanternCol * (litProb * turnOn * paneMask * 0.80);
              }
            }
          }
        }

        // Daytime sky-reflection bounce on architectural glass so shaded facades never turn dead black!
        if (glassReflectMask > 0.01 && uNightFactor < 0.98) {
          archEmissive += glassSkyBase * (glassReflectMask * (1.0 - uNightFactor) * 0.16);
        }

        // 5. CityRT Hand-Inked Structural Outlines (#2A2320)
        {
          float inkAlpha = 0.0;
          if (vFaceUV.z < 0.5) {
            // Sharp-edged architectural quad: outline all 4 edges
            float fwU = max(1e-4, fwidth(vFaceUV.x));
            float fwV = max(1e-4, fwidth(vFaceUV.y));
            float pxSpanU = 1.0 / fwU;
            float pxSpanV = 1.0 / fwV;
            float dPxU = min(vFaceUV.x, 1.0 - vFaceUV.x) / fwU;
            float dPxV = min(vFaceUV.y, 1.0 - vFaceUV.y) / fwV;
            float strokeU = (1.0 - smoothstep(0.42, 1.52, dPxU)) * smoothstep(3.0, 8.0, pxSpanU);
            float strokeV = (1.0 - smoothstep(0.42, 1.52, dPxV)) * smoothstep(2.4, 7.0, pxSpanV);
            inkAlpha = max(strokeU, strokeV);
          } else if (vFaceUV.z < 1.5) {
            // Centroid-fanned polygon cap/roof slope: outline outer perimeter edge only
            float fwE = max(1e-4, fwidth(vFaceUV.y));
            float pxAlt = 1.0 / fwE;
            float dPxE = vFaceUV.y / fwE;
            inkAlpha = (1.0 - smoothstep(0.40, 1.48, dPxE)) * smoothstep(2.2, 6.2, pxAlt);
          } else {
            // Smooth curved/rounded-corner vertical wall (mode = 2.0):
            // Outline top & bottom horizontal terrace ledges + grazing curved silhouette!
            float fwV = max(1e-4, fwidth(vFaceUV.y));
            float pxSpanV = 1.0 / fwV;
            float dPxV = min(vFaceUV.y, 1.0 - vFaceUV.y) / fwV;
            float strokeV = (1.0 - smoothstep(0.42, 1.52, dPxV)) * smoothstep(2.4, 7.0, pxSpanV);
            vec3 viewDirW = normalize(cameraPosition - vWorldPosArch);
            float ndv = abs(dot(viewDirW, normalize(vWorldNormArch)));
            float fwNdv = max(0.015, fwidth(ndv));
            float silInk = (1.0 - smoothstep(0.14, 0.14 + fwNdv * 1.9, ndv)) * smoothstep(4.0, 10.0, pxSpanV);
            inkAlpha = max(strokeV, silInk * 0.90);
          }

          float normCrease = (vFaceUV.z > 1.5)
            ? 0.0
            : clamp(length(fwidth(vObjNormArch)) * 0.44, 0.0, 0.42);
          float totalInk = clamp(max(inkAlpha * 0.86, normCrease), 0.0, 0.90);
          diffuseColor.rgb = mix(diffuseColor.rgb, sepiaInkCol, totalInk);
          postOutlineInk = totalInk;
        }

        // 6. Subtle Rooftop Aviation Obstruction Beacons on tall hub landmarks (> 48m) at night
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
        `// CityRT Cool Violet-Slate Shadow Wash (#3B3550) on cast-shadowed & shaded faces
        if (uNightFactor < 0.85) {
          float directLum = dot(reflectedLight.directDiffuse, vec3(0.3333));
          float baseLum = max(0.035, dot(diffuseColor.rgb, vec3(0.3333)));
          float sunLitFrac = clamp(directLum / (baseLum * 0.46), 0.0, 1.0);
          float shadowAmt = (1.0 - sunLitFrac) * (1.0 - uNightFactor);
          vec3 coolShadowTint = outgoingLight * vec3(0.70, 0.72, 0.94) + vec3(0.004, 0.003, 0.012);
          outgoingLight = mix(outgoingLight, coolShadowTint, shadowAmt * 0.80);
        }
        outgoingLight += archEmissive;
        // Preserve crisp dark-sepia ink outlines across bright sunlit edges & roof ridges
        outgoingLight = mix(outgoingLight, vec3(0.022, 0.016, 0.013), postOutlineInk * (0.78 - uNightFactor * 0.40));
        #include <opaque_fragment>`
      );
  };
  mat.customProgramCacheKey = () => `arch-cityrt-ribbon-v9-${vertexColors ? 1 : 0}-${useAttrUnitY ? 1 : 0}`;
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
 * Lightweight Mid/Far LOD CityRT building material (zero fwidth() derivative math).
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
        float topWash = 1.0 - 0.08 * smoothstep(0.82, 1.0, position.y);
        vBaseAO = mix(0.82, 1.0, smoothstep(0.0, 0.24, position.y)) * topWash;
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
        vec3 wallTint = mix(diffuseColor.rgb, vec3(0.26, 0.45, 0.50), 0.18);
        diffuseColor.rgb = mix(wallTint, vRoofCol, clamp(vPartMask, 0.0, 1.0)) * vBaseAO;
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
  mat.customProgramCacheKey = () => 'arch-lod-cityrt-v4';
  return mat;
}

/**
 * Builds two lightweight merged 3D BufferGeometries ({ frameGeo, glassGeo }) for ALL
 * railway stations in a warm hand-inked architectural glass-and-steel train-shed style.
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

  const steelDark = new THREE.Color(0x2e2a28);
  const steelMid = new THREE.Color(0x4b5660);
  const steelLight = new THREE.Color(0x7d929e);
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

    const baseMinClear = sc.hasElevated ? 0.145 : isMain ? 0.105 : 0.090;
    const clearH = Math.max(baseMinClear, (maxRelElevM + 5.8) * elevScale);
    let maxArmLenU = 0.45;
    for (let ai = 0; ai < arms.length; ai++) {
      maxArmLenU = Math.max(maxArmLenU, (arms[ai].lenM || 85) * worldScale + 0.18);
    }
    const maxNearbyRailY = trackQuery?.maxRailYInRadius
      ? trackQuery.maxRailYInRadius(cx, cz, maxArmLenU)
      : -Infinity;
    const yEave = Math.max(maxGroundY + clearH, Number.isFinite(maxNearbyRailY) ? maxNearbyRailY + 0.074 : -Infinity);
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

    // Check if this station complex has crossing/non-parallel arms.
    // For ANY overlapping/crossing multi-level hub, build ONE unified circular glass-and-steel
    // dome strictly ABOVE the highest track (yEave) so NO lower roof ever slices into an upper track.
    let isCrossingHub = false;
    for (let a = 0; a < arms.length && !isCrossingHub; a++) {
      for (let b = a + 1; b < arms.length; b++) {
        if (Math.abs(Math.sin(arms[a].angle - arms[b].angle)) > 0.25) {
          isCrossingHub = true;
          break;
        }
      }
    }

    if (isCrossingHub) {
      let maxExtentM = 28;
      for (let ai = 0; ai < arms.length; ai++) {
        const a = arms[ai];
        maxExtentM = Math.max(maxExtentM, Math.min(72, (a.lenM || 45) * 0.72 + (a.widthM || 18) * 0.25));
      }
      const domeRadU = maxExtentM * worldScale;
      const domeRiseU = Math.min(0.24, Math.max(0.088, domeRadU * 0.34));
      const segs = 16;
      const rings = 3;
      const ribW = Math.max(0.48 * worldScale, 0.0052);
      const ribH = Math.max(0.46 * bldgHScale, 0.0058);

      // Build spherical/circular dome shell & radial steel ribs strictly at y >= yEave
      const ringPt = (ringIdx, segIdx) => {
        const phi = (ringIdx / rings) * (Math.PI * 0.44);
        const r = domeRadU * Math.cos(phi);
        const y = yEave + domeRiseU * Math.sin(phi);
        const theta = (segIdx / segs) * Math.PI * 2;
        return [cx + Math.cos(theta) * r, y, cz + Math.sin(theta) * r];
      };

      // Glass dome quads (never drops below yEave!)
      for (let ri = 0; ri < rings; ri++) {
        for (let si2 = 0; si2 < segs; si2++) {
          const p00 = ringPt(ri, si2);
          const p01 = ringPt(ri, (si2 + 1) % segs);
          const p10 = ringPt(ri + 1, si2);
          const p11 = ringPt(ri + 1, (si2 + 1) % segs);
          pushGlassQuad(p00, p01, p11, p10, 0, 1, 0);
        }
      }
      // Top oculus cap
      const topCenter = [cx, yEave + domeRiseU, cz];
      for (let si2 = 0; si2 < segs; si2++) {
        const pA = ringPt(rings, si2);
        const pB = ringPt(rings, (si2 + 1) % segs);
        pushTriTo(gPos, gNorm, null, pA, pB, topCenter, 0, 1, 0, null);
      }

      // Perimeter ring beam + latitude rings + radial arch ribs (all strictly >= yEave)
      for (let ri = 0; ri <= rings; ri++) {
        const phi = (ri / rings) * (Math.PI * 0.44);
        const r = domeRadU * Math.cos(phi);
        const y = yEave + domeRiseU * Math.sin(phi);
        const ringCol = ri === 0 ? frameTint : ri === rings ? steelLight : steelMid;
        for (let si2 = 0; si2 < segs; si2++) {
          const th0 = (si2 / segs) * Math.PI * 2;
          const th1 = ((si2 + 1) / segs) * Math.PI * 2;
          const ax = cx + Math.cos(th0) * r, az = cz + Math.sin(th0) * r;
          const bx = cx + Math.cos(th1) * r, bz = cz + Math.sin(th1) * r;
          const segLen = Math.hypot(bx - ax, bz - az) || 1;
          const mx = (ax + bx) * 0.5, mz = (az + bz) * 0.5;
          const ux = (bx - ax) / segLen, uz = (bz - az) / segLen;
          pushOrientedSteelBox(mx, mz, ux, uz, -uz, ux, -segLen * 0.5, segLen * 0.5, -ribW * 0.5, ribW * 0.5, y, y + ribH, ringCol);
        }
      }

      for (let si2 = 0; si2 < segs; si2 += 2) {
        const theta = (si2 / segs) * Math.PI * 2;
        const ux = Math.cos(theta), uz = Math.sin(theta);
        const rx = -uz, rz = ux;
        for (let ri = 0; ri < rings; ri++) {
          const phi0 = (ri / rings) * (Math.PI * 0.44);
          const phi1 = ((ri + 1) / rings) * (Math.PI * 0.44);
          const d0 = domeRadU * Math.cos(phi0);
          const y0 = yEave + domeRiseU * Math.sin(phi0);
          const d1 = domeRadU * Math.cos(phi1);
          const y1 = yEave + domeRiseU * Math.sin(phi1);
          pushSlopedSteelBeam(cx, cz, rx, rz, ux, uz, -ribW * 0.5, ribW * 0.5, d0, y0, d1, y1, ribH * 0.9, steelMid);
        }
      }

      // Perimeter support columns ONLY where 100% clear of ALL track running envelopes
      const colW = Math.max(0.55 * worldScale, 0.0056);
      const colCheckRad = colW * 0.8 + 0.008;
      for (let si2 = 0; si2 < segs; si2++) {
        const theta = (si2 / segs) * Math.PI * 2;
        const px = cx + Math.cos(theta) * domeRadU;
        const pz = cz + Math.sin(theta) * domeRadU;
        const gY = Math.max(0.003, sampleTerrainY(px, pz)) - 0.012;
        const clearActualCol = !trackQuery?.isBoxClearOfTracks || trackQuery.isBoxClearOfTracks(px, pz, colCheckRad, gY, yEave);
        if (clearActualCol && isClearOfAllTrackThroats(px, pz, -1, gY, yEave)) {
          pushOrientedSteelBox(
            px, pz, Math.cos(theta), Math.sin(theta), -Math.sin(theta), Math.cos(theta),
            -colW * 0.5, colW * 0.5, -colW * 0.5, colW * 0.5,
            gY, yEave + ribH, frameTint
          );
        }
      }
      continue;
    }

    // Single-corridor / parallel station: sleek vaulted train shed running cleanly along the track
    // using the UNIFIED high yEave strictly above ALL tracks passing through the station.
    for (let ai = 0; ai < arms.length; ai++) {
      const arm = arms[ai];
      const ux = Math.sin(arm.angle);
      const uz = Math.cos(arm.angle);
      const rx = Math.cos(arm.angle);
      const rz = -Math.sin(arm.angle);

      const lenU = arm.lenM * worldScale;
      const halfWU = (arm.widthM * 0.5) * worldScale;
      const yEps = ai * 0.00045;

      const armRelM = Number.isFinite(arm.railRelElevM) ? arm.railRelElevM : (sc.hasElevated ? 8.0 : 1.6);
      const isElevArm = armRelM >= 3.8;
      const yArmEave = yEave + yEps;
      const yArmMid = yArmEave + vaultRise * 0.68;
      const yArmRidge = yArmEave + vaultRise;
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
