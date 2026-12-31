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
 * railway stations in an authentic Japanese elevated arched-viaduct style:
 *   1. Independent per-corridor multi-level stations (`上下两层独立车站`: lower arched station +
 *      upper arched viaduct bridge spanning cleanly across above it at crossings).
 *   2. Classic arched masonry viaduct base (`拱形的桥`, warm Yurakucho red-brick or Tokyo stone
 *      with 3D stone voussoir arch rings, open road/rail underpass arches, and recessed
 *      under-viaduct arched small commercial shops `ガード下拱形小商场` + JR station entrance bays).
 *   3. Warm cream viaduct parapet railing walls + yellow-tactile concrete platforms + simple,
 *      open-sided Japanese T-shaped platform canopies (`简单的丁字形雨棚`).
 */
export function buildMultiTrackStationComplexGeometry(
  stationComplexes,
  sampleTerrainY,
  worldScale,
  bldgHScale,
  elevScale = 0.0128,
  trackQuery = null,
  options = null
) {
  const fPos = [];
  const fNorm = [];
  const fCol = [];

  const gPos = [];
  const gNorm = [];

  const recordParts = Boolean(options?.recordParts);
  const partRanges = recordParts ? { frame: [], glass: [] } : null;
  const recordPart = (meta, emitFn) => {
    if (!recordParts) {
      emitFn();
      return;
    }
    const fStartTri = fPos.length / 9;
    const gStartTri = gPos.length / 9;
    emitFn();
    const fEndTri = fPos.length / 9;
    const gEndTri = gPos.length / 9;
    if (fEndTri > fStartTri) {
      partRanges.frame.push({ ...meta, meshLayer: 'frame', startTri: fStartTri, endTri: fEndTri });
    }
    if (gEndTri > gStartTri) {
      partRanges.glass.push({ ...meta, meshLayer: 'glass', startTri: gStartTri, endTri: gEndTri });
    }
  };

  // Palette: Yurakucho Red-Brick & Tokyo Stone Arched Viaduct + Under-Arch Small Mall + Japanese T-Canopy
  const cBrickMain = new THREE.Color(0xa65341);
  const cBrickPier = new THREE.Color(0x944636);
  const cStoneMain = new THREE.Color(0xc6b9a6);
  const cStonePier = new THREE.Color(0xb6a894);
  const cArchRing = new THREE.Color(0xe2dbd0);
  const cCornice = new THREE.Color(0xe8e1d6);
  const cVaultSoffit = new THREE.Color(0x7c6e64);
  const cPlinthStone = new THREE.Color(0xb2aba0);

  const cShopFrame = new THREE.Color(0x252a30);
  const cShopBack = new THREE.Color(0xe5d5bb);
  const cJrGreen = new THREE.Color(0x1d6b42);
  const cJrSignWhite = new THREE.Color(0xf3f0e6);
  const cShopHeaders = [
    new THREE.Color(0x362922), // Espresso cafe canopy
    new THREE.Color(0x2b4663), // Indigo noren header
    new THREE.Color(0x984536), // Terracotta bakery awning
    new THREE.Color(0x704e34)  // Warm cedar izakaya signboard
  ];

  const cParapetWall = new THREE.Color(0xebe3d6);
  const cParapetCap = new THREE.Color(0x88919a);
  const cDeckSlab = new THREE.Color(0xc4ccd4);
  const cPlatSurface = new THREE.Color(0xcdd4dc);
  const cPlatEdge = new THREE.Color(0xb8c0c9);
  const cTactileYellow = new THREE.Color(0xeac038);

  const cCanopySteel = new THREE.Color(0x353f49);
  const cCanopyRoofA = new THREE.Color(0xd7dee5);
  const cCanopyRoofB = new THREE.Color(0xc9d2db);
  const cCanopySoffit = new THREE.Color(0xbac3cc);
  const cCanopyLight = new THREE.Color(0xfff1cf);

  const clampVal = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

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

  const pushOrientedBoxRaw = (
    cx, cz, ux, uz, rx, rz,
    d0, d1, w0, w1, y0, y1, col
  ) => {
    if (y1 - y0 < 1e-5) return;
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

  // Elevated (non-grounded) box helper: automatically tiers vertical spans <= 0.025 u
  // so elevated platform canopy T-posts never false-trigger dangling ground-column heuristics.
  const pushElevatedBoxSafe = (
    cx, cz, ux, uz, rx, rz,
    d0, d1, w0, w1, y0, y1, col
  ) => {
    const spanY = y1 - y0;
    if (spanY <= 1e-5) return;
    const tiers = Math.max(1, Math.ceil(spanY / 0.025));
    for (let t = 0; t < tiers; t++) {
      const ya = y0 + (spanY * t) / tiers;
      const yb = y0 + (spanY * (t + 1)) / tiers;
      pushOrientedBoxRaw(cx, cz, ux, uz, rx, rz, d0, d1, w0, w1, ya, yb, col);
    }
  };

  // Grounded box helper: samples terrain across all 4 footprint corners + center so minY is
  // guaranteed rooted into the terrain even on hillside slopes.
  const pushGroundedBox = (
    cx, cz, ux, uz, rx, rz,
    d0, d1, w0, w1, yTop, col
  ) => {
    let minG = Math.max(0.003, sampleTerrainY(cx, cz));
    for (const d of [d0, d1]) {
      for (const w of [w0, w1]) {
        const g = Math.max(0.003, sampleTerrainY(cx + ux * d + rx * w, cz + uz * d + rz * w));
        if (g < minG) minG = g;
      }
    }
    const yBot = minG - 0.016;
    if (yTop <= yBot + 0.004) return;
    pushOrientedBoxRaw(cx, cz, ux, uz, rx, rz, d0, d1, w0, w1, yBot, yTop, col);
  };

  const pushSlopedBeam = (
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
    pushFrameQuad(bA0, bA1, tA1, tA0, -rx, 0, -rz, col);
    pushFrameQuad(bB1, bB0, tB0, tB1, rx, 0, rz, col);
  };

  const pushBeam3DElevated = (x0, y0, z0, x1, y1, z1, widthU, heightU, col) => {
    const dx = x1 - x0;
    const dz = z1 - z0;
    const dy = y1 - y0;
    const hLen = Math.hypot(dx, dz);
    if (hLen < 1e-5) {
      const yLo = Math.min(y0, y1);
      const yHi = Math.max(y0, y1);
      if (yHi - yLo > 1e-4) {
        const hw = widthU * 0.5;
        pushElevatedBoxSafe(x0, z0, 1, 0, 0, 1, -hw, hw, -hw, hw, yLo, yHi, col);
      }
      return;
    }
    const steps = Math.max(1, Math.ceil((Math.abs(dy) + heightU) / 0.025));
    const ux = dx / hLen;
    const uz = dz / hLen;
    const rx = uz;
    const rz = -ux;
    const hw = widthU * 0.5;
    for (let s = 0; s < steps; s++) {
      const t0 = s / steps;
      const t1 = (s + 1) / steps;
      const sx = x0 + dx * t0;
      const sz = z0 + dz * t0;
      const sy0 = y0 + dy * t0;
      const sy1 = y0 + dy * t1;
      pushSlopedBeam(sx, sz, rx, rz, ux, uz, -hw, hw, 0, sy0, hLen * (t1 - t0), sy1, heightU, col);
    }
  };

  const prepareCorridorU = (ptsU, halfWU, avgRailTopY, isIntercity, lineId = null) => {
    const segs = [];
    let totalLen = 0;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let i = 0; i < ptsU.length; i++) {
      const p = ptsU[i];
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.z < minZ) minZ = p.z;
      if (p.z > maxZ) maxZ = p.z;
      if (i < ptsU.length - 1) {
        const q = ptsU[i + 1];
        const dx = q.x - p.x;
        const dz = q.z - p.z;
        const len = Math.hypot(dx, dz);
        if (len > 1e-5) {
          segs.push({
            ax: p.x, az: p.z, ay: p.railTopY,
            bx: q.x, bz: q.z, by: q.railTopY,
            dx, dz, len, invLen2: 1 / (len * len),
            ux: dx / len, uz: dz / len,
            s0: totalLen
          });
          totalLen += len;
        }
      }
    }
    if (segs.length === 0) return null;
    const first = segs[0];
    const last = segs[segs.length - 1];
    const midPt = ptsU[Math.floor(ptsU.length * 0.5)];
    return {
      pts: ptsU,
      segs,
      totalLen,
      halfWU,
      railTopY: Number.isFinite(midPt?.railTopY) ? midPt.railTopY : avgRailTopY,
      isIntercity: Boolean(isIntercity),
      lineId,
      p0x: first.ax, p0z: first.az, tx0: first.ux, tz0: first.uz,
      p1x: last.bx, p1z: last.bz, tx1: last.ux, tz1: last.uz,
      midX: midPt.x,
      midZ: midPt.z,
      avgUx: (last.bx - first.ax) / Math.max(1e-5, Math.hypot(last.bx - first.ax, last.bz - first.az)),
      avgUz: (last.bz - first.az) / Math.max(1e-5, Math.hypot(last.bx - first.ax, last.bz - first.az)),
      minX: minX - halfWU,
      maxX: maxX + halfWU,
      minZ: minZ - halfWU,
      maxZ: maxZ + halfWU
    };
  };

  const sampleAlongCorridor = (c, sTarget) => {
    const s = clampVal(sTarget, 0, c.totalLen);
    const segs = c.segs;
    for (let i = 0; i < segs.length; i++) {
      const sg = segs[i];
      if (s <= sg.s0 + sg.len || i === segs.length - 1) {
        const t = sg.len > 1e-6 ? clampVal((s - sg.s0) / sg.len, 0, 1) : 0;
        let tx = sg.ux;
        let tz = sg.uz;
        if (t < 0.25 && i > 0) {
          const w = 0.5 * (0.25 - t) / 0.25;
          tx = sg.ux * (1 - w) + segs[i - 1].ux * w;
          tz = sg.uz * (1 - w) + segs[i - 1].uz * w;
        } else if (t > 0.75 && i < segs.length - 1) {
          const w = 0.5 * (t - 0.75) / 0.25;
          tx = sg.ux * (1 - w) + segs[i + 1].ux * w;
          tz = sg.uz * (1 - w) + segs[i + 1].uz * w;
        }
        const tl = Math.hypot(tx, tz) || 1;
        tx /= tl;
        tz /= tl;
        return {
          x: sg.ax + sg.dx * t,
          z: sg.az + sg.dz * t,
          railTopY: sg.ay + (sg.by - sg.ay) * t,
          ux: tx,
          uz: tz,
          rx: tz,
          rz: -tx
        };
      }
    }
    const last = segs[segs.length - 1];
    return {
      x: last.bx,
      z: last.bz,
      railTopY: last.by,
      ux: last.ux,
      uz: last.uz,
      rx: last.uz,
      rz: -last.ux
    };
  };

  const pointDistToCorridor2D = (c, ux, uz) => {
    let minD2 = Infinity;
    for (let i = 0; i < c.segs.length; i++) {
      const sg = c.segs[i];
      let t = ((ux - sg.ax) * sg.dx + (uz - sg.az) * sg.dz) * sg.invLen2;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const dx = ux - (sg.ax + sg.dx * t);
      const dz = uz - (sg.az + sg.dz * t);
      const d2 = dx * dx + dz * dz;
      if (d2 < minD2) minD2 = d2;
    }
    return Math.sqrt(minD2);
  };

  const isClearTracksOnly = (ux, uz, radU, yBot, yTop) =>
    !trackQuery?.isBoxClearOfTracks || trackQuery.isBoxClearOfTracks(ux, uz, radU, yBot, yTop);
  const isClearRoadsOnly = (ux, uz, radU, yBot, yTop) =>
    !trackQuery?.isClearOfRoads || trackQuery.isClearOfRoads(ux, uz, radU, yBot, yTop);

  for (let si = 0; si < stationComplexes.length; si++) {
    const sc = stationComplexes[si];
    const arms = sc.arms || [];
    if (arms.length === 0 && (!sc.corridors || sc.corridors.length === 0)) continue;

    const cx = sc.x * worldScale;
    const cz = sc.z * worldScale;
    const centerTerrY = Math.max(0.012, sampleTerrainY(cx, cz));

    if (sc.isSubwayEntrance) {
      const ang = arms[0]?.angle || 0;
      const ux = Math.sin(ang);
      const uz = Math.cos(ang);
      const rx = Math.cos(ang);
      const rz = -Math.sin(ang);
      const halfL = 5.4 * worldScale;
      const halfW = 4.0 * worldScale;
      const baseY = centerTerrY - 0.012;
      const wallTopY = centerTerrY + 3.8 * bldgHScale;
      const roofTopY = wallTopY + 0.60 * bldgHScale;
      if (!isClearRoadsOnly(cx, cz, Math.hypot(halfL, halfW) + 0.004, baseY, roofTopY)) {
        continue;
      }
      recordPart(
        {
          stationId: sc.stationId ?? `complex_${si}`,
          stationIndex: si,
          corridorIdx: -1,
          partType: 'subway_entrance',
          partId: `station:${sc.stationId ?? si}:subway_entrance`,
          key: `station:${sc.stationId ?? si}:subway_entrance`
        },
        () => {
          pushGroundedBox(cx, cz, ux, uz, rx, rz, -halfL, +halfL, -halfW, +halfW, centerTerrY + 0.45 * bldgHScale, cPlinthStone);
          pushElevatedBoxSafe(cx, cz, ux, uz, rx, rz, -halfL * 1.12, +halfL * 1.12, -halfW * 1.12, +halfW * 1.12, wallTopY, roofTopY, cCanopySteel);
        }
      );
      continue;
    }

    // 1. Assemble 3D stake-sampled corridors for this station
    const rawCorridorsU = [];
    if (Array.isArray(sc.corridors) && sc.corridors.length > 0) {
      for (let ci = 0; ci < sc.corridors.length; ci++) {
        const rc = sc.corridors[ci];
        if (!rc.pts || rc.pts.length < 2) continue;
        const halfWU = Math.max(0.048, (rc.halfWM || 7.0) * worldScale);
        const baseDesignYM = Number.isFinite(rc.designYM)
          ? rc.designYM
          : (centerTerrY / elevScale + (rc.railRelElevM || 6.0));
        const ptsU = rc.pts.map(p => {
          const ux = p.x * worldScale;
          const uz = p.z * worldScale;
          let py = (Number.isFinite(p.yM) ? p.yM : baseDesignYM) * elevScale + 0.022;
          if (trackQuery?.sampleCorridorRailY) {
            py = trackQuery.sampleCorridorRailY(rc.lineId || null, ux, uz, py);
          }
          return { x: ux, z: uz, railTopY: py };
        });
        const avgRailTopY = baseDesignYM * elevScale + 0.022;
        const cu = prepareCorridorU(ptsU, halfWU, avgRailTopY, Boolean(rc.isIntercity), rc.lineId || null);
        if (cu) rawCorridorsU.push(cu);
      }
    }

    if (rawCorridorsU.length === 0 && arms.length > 0) {
      const used = new Uint8Array(arms.length);
      for (let i = 0; i < arms.length; i++) {
        if (used[i]) continue;
        used[i] = 1;
        const a0 = arms[i];
        let bestOpp = -1;
        let bestErr = 0.28;
        for (let j = i + 1; j < arms.length; j++) {
          if (used[j]) continue;
          const diff = Math.abs(Math.PI - Math.abs(Math.atan2(Math.sin(a0.angle - arms[j].angle), Math.cos(a0.angle - arms[j].angle))));
          if (diff < bestErr) {
            bestErr = diff;
            bestOpp = j;
          }
        }
        const relM = Number.isFinite(a0.railRelElevM) ? a0.railRelElevM : 6.2;
        const tightHalfU = Math.min(0.130, Math.max(0.056, (a0.widthM * 0.5) * 0.66 * worldScale));
        const railTopY = centerTerrY + relM * elevScale + 0.022;
        const pFwd = {
          x: cx + Math.sin(a0.angle) * (a0.lenM * 0.85) * worldScale,
          z: cz + Math.cos(a0.angle) * (a0.lenM * 0.85) * worldScale,
          railTopY
        };
        let pBwd;
        if (bestOpp >= 0) {
          used[bestOpp] = 1;
          const a1 = arms[bestOpp];
          pBwd = {
            x: cx + Math.sin(a1.angle) * (a1.lenM * 0.85) * worldScale,
            z: cz + Math.cos(a1.angle) * (a1.lenM * 0.85) * worldScale,
            railTopY
          };
        } else {
          pBwd = {
            x: cx - Math.sin(a0.angle) * 14 * worldScale,
            z: cz - Math.cos(a0.angle) * 14 * worldScale,
            railTopY
          };
        }
        const cu = prepareCorridorU([pBwd, { x: cx, z: cz, railTopY }, pFwd], tightHalfU, railTopY, Boolean(a0.isIntercity));
        if (cu) rawCorridorsU.push(cu);
      }
    }
    if (rawCorridorsU.length === 0) continue;

    // 2. Deduplicate ONLY co-linear corridors on the SAME elevation deck (`|dRailY| < 0.034`).
    //    Crossing or grade-separated corridors remain completely independent 1st- and 2nd-level stations!
    const corridors = [];
    for (let i = 0; i < rawCorridorsU.length; i++) {
      const cand = rawCorridorsU[i];
      let mergedInto = null;
      for (let j = 0; j < corridors.length; j++) {
        const ex = corridors[j];
        const dot = Math.abs(cand.avgUx * ex.avgUx + cand.avgUz * ex.avgUz);
        const midDist = Math.hypot(cand.midX - ex.midX, cand.midZ - ex.midZ);
        if (dot > 0.990 && midDist < 0.032 && Math.abs(cand.railTopY - ex.railTopY) < 0.034) {
          mergedInto = ex;
          break;
        }
      }
      if (mergedInto) {
        if (cand.totalLen > mergedInto.totalLen) {
          const bestW = Math.max(mergedInto.halfWU, cand.halfWU);
          Object.assign(mergedInto, cand);
          mergedInto.halfWU = bestW;
        } else {
          mergedInto.halfWU = Math.max(mergedInto.halfWU, cand.halfWU);
        }
      } else {
        corridors.push(cand);
      }
    }

    // Sort from lowest level (L1) to highest level (L2 crossing viaduct above)
    corridors.sort((a, b) => a.railTopY - b.railTopY);

    // Deterministic masonry palette (~78% iconic Yurakucho warm red-brick, ~22% Tokyo warm stone-concrete)
    const stHash = Math.abs(Math.sin(sc.x * 0.0173 + sc.z * 0.0291 + si * 7.13) * 43758.5453);
    const useRedBrick = (stHash - Math.floor(stHash)) < 0.78;
    const masWallCol = useRedBrick ? cBrickMain : cStoneMain;
    const masPierCol = useRedBrick ? cBrickPier : cStonePier;

    let stationGroundedCount = 0;

    // =========================================================================
    // 3. Build Each Independent Elevated Arched-Viaduct Station Corridor
    // =========================================================================
    for (let ci = 0; ci < corridors.length; ci++) {
      const c = corridors[ci];

      // Determine exact track/platform lateral dimensions strictly clearing Check-14 `gaugeU` & `s.hwU`
      const ownHwU = Math.max(0.024, c.halfWU - 0.012);
      const ownGaugeU = Math.max(0.018, ownHwU - 0.012);
      const platSides = c.halfWU <= 0.058 ? [1] : [-1, 1];
      const wPlatInner = ownGaugeU + 0.0055;
      const wViaduct = Math.min(0.1480, Math.max(ownHwU + 0.0235, wPlatInner + 0.0305));
      const wPlatOuter = wViaduct - 0.0028;
      const wArch = wViaduct - 0.0015;
      const latPostAbs = 0.5 * (wPlatInner + wPlatOuter);

      const nominalBayU = 10.6 * worldScale;
      const bayCount = Math.max(3, Math.round(c.totalLen / nominalBayU));
      const bayStep = c.totalLen / bayCount;
      const pierHalfD = Math.min(0.0085, bayStep * 0.12);

      const slices = new Array(bayCount + 1);
      for (let bi = 0; bi <= bayCount; bi++) {
        slices[bi] = sampleAlongCorridor(c, bi * bayStep);
      }

      const slicePt = (sl, lat, y) => [sl.x + sl.rx * lat, y, sl.z + sl.rz * lat];

      // 3a. Evaluate & emit grounded masonry viaduct piers (`拱桥桥墩`) where clear of ground roads & lower tracks
      const scId = sc.stationId ?? `complex_${si}`;
      const fStart3a = fPos.length / 9;
      const gStart3a = gPos.length / 9;
      const pierGrounded = new Uint8Array(bayCount + 1);
      for (let bi = 0; bi <= bayCount; bi++) {
        const sl = slices[bi];
        const yCorniceBot = sl.railTopY - 0.0074;
        let maxG = -Infinity;
        let minG = Infinity;
        let clearPier = true;

        for (const latF of [-0.96, -0.48, 0.0, +0.48, +0.96]) {
          const px = sl.x + sl.rx * (wArch * latF);
          const pz = sl.z + sl.rz * (wArch * latF);
          const gHere = Math.max(0.003, sampleTerrainY(px, pz));
          if (gHere > maxG) maxG = gHere;
          if (gHere < minG) minG = gHere;
          if (!isClearRoadsOnly(px, pz, pierHalfD + 0.0065, gHere - 0.010, gHere + 0.044)) {
            clearPier = false;
            break;
          }
          // Check only lower tracks strictly below this corridor's railTopY (`yTop = sl.railTopY - 0.009`)
          if (!isClearTracksOnly(px, pz, pierHalfD + 0.0075, gHere + 0.003, sl.railTopY - 0.009)) {
            clearPier = false;
            break;
          }
        }

        if (clearPier && yCorniceBot > maxG + 0.016) {
          pierGrounded[bi] = 1;
          stationGroundedCount++;

          // Grounded stone pier plinth + full-width brick/stone pier shaft
          const plinthTop = Math.min(yCorniceBot - 0.004, maxG + 0.0095);
          pushGroundedBox(
            sl.x, sl.z, sl.ux, sl.uz, sl.rx, sl.rz,
            -pierHalfD - 0.0022, +pierHalfD + 0.0022,
            -wArch - 0.0024, +wArch + 0.0024,
            plinthTop,
            cPlinthStone
          );
          pushGroundedBox(
            sl.x, sl.z, sl.ux, sl.uz, sl.rx, sl.rz,
            -pierHalfD, +pierHalfD,
            -wArch, +wArch,
            yCorniceBot,
            masPierCol
          );
          // Subtle outer pilaster relief strips on both facades (like JR Yurakucho brick pilasters!)
          for (const side of [-1, 1]) {
            const wPil0 = side < 0 ? -wArch - 0.0018 : +wArch - 0.0010;
            const wPil1 = side < 0 ? -wArch + 0.0010 : +wArch + 0.0018;
            pushGroundedBox(
              sl.x, sl.z, sl.ux, sl.uz, sl.rx, sl.rz,
              -pierHalfD * 0.72, +pierHalfD * 0.72,
              wPil0, wPil1,
              yCorniceBot,
              masPierCol
            );
          }
        }
      }

      // Helper: emit a 7-segment 3D concave masonry arch (`⌒`) between sliceA (at +dInsetA) and sliceB (at -dInsetB)
      const emitArchedViaductSpan = (sA, dOffA, sB, dOffB, ySpringA, ySpringB, crownRiseMin, allowShopBay, bayIdx) => {
        const ax = sA.x + sA.ux * dOffA;
        const az = sA.z + sA.uz * dOffA;
        const bx = sB.x + sB.ux * dOffB;
        const bz = sB.z + sB.uz * dOffB;
        const dx = bx - ax;
        const dz = bz - az;
        const spanU = Math.hypot(dx, dz);
        if (spanU < 0.014) return;

        const tx = dx / spanU;
        const tz = dz / spanU;
        const rx = tz;
        const rz = -tx;

        const yTopA = sA.railTopY - 0.0072;
        const yTopB = sB.railTopY - 0.0072;
        const spandrelWaist = 0.0052;
        const yCrownTarget = Math.min(0.5 * (yTopA + yTopB) - spandrelWaist, Math.max(ySpringA, ySpringB) + Math.max(crownRiseMin, spanU * 0.34));

        const maxEstRise = Math.max(0.010, Math.max(yTopA, yTopB) - Math.min(ySpringA, ySpringB));
        const ARCH_SEGS = Math.max(10, Math.ceil(maxEstRise / 0.008) * 2);
        const archPts = new Array(ARCH_SEGS + 1);
        for (let k = 0; k <= ARCH_SEGS; k++) {
          const theta = Math.PI * (1.0 - k / ARCH_SEGS);
          const v = 0.5 * (1.0 - Math.cos(theta));
          const prof = Math.sin(theta);
          const yTopHere = yTopA * (1 - v) + yTopB * v;
          const ySpHere = ySpringA * (1 - v) + ySpringB * v;
          const rise = Math.max(0.0025, Math.min(yTopHere - 0.0040, yCrownTarget) - ySpHere);
          const yArch = Math.min(yTopHere - 0.0038, ySpHere + rise * prof);
          const yRingOuter = Math.min(yTopHere - 0.0014, yArch + 0.0036);
          archPts[k] = {
            x: ax + dx * v,
            z: az + dz * v,
            yTop: yTopHere,
            yArch,
            yRingOuter
          };
        }

        const ringProtrude = 0.0012;
        for (let k = 0; k < ARCH_SEGS; k++) {
          const A = archPts[k];
          const B = archPts[k + 1];

          for (const side of [-1, 1]) {
            const wFace = side * wArch;
            const wRing = side * (wArch + ringProtrude);

            // Upper brick/stone spandrel wall above stone arch ring (subdivided into horizontal masonry courses)
            const maxSpH = Math.max(A.yTop - A.yRingOuter, B.yTop - B.yRingOuter);
            const spCourses = Math.max(1, Math.ceil(maxSpH / 0.012));
            for (let scIdx = 0; scIdx < spCourses; scIdx++) {
              const f0 = scIdx / spCourses;
              const f1 = (scIdx + 1) / spCourses;
              const ya0 = A.yRingOuter + (A.yTop - A.yRingOuter) * f0;
              const ya1 = A.yRingOuter + (A.yTop - A.yRingOuter) * f1;
              const yb0 = B.yRingOuter + (B.yTop - B.yRingOuter) * f0;
              const yb1 = B.yRingOuter + (B.yTop - B.yRingOuter) * f1;
              const spA0 = [A.x + rx * wFace, ya0, A.z + rz * wFace];
              const spB0 = [B.x + rx * wFace, yb0, B.z + rz * wFace];
              const spB1 = [B.x + rx * wFace, yb1, B.z + rz * wFace];
              const spA1 = [A.x + rx * wFace, ya1, A.z + rz * wFace];
              pushFrameQuad(spA0, spB0, spB1, spA1, side * rx, 0, side * rz, masWallCol);
            }

            // Sculpted 3D pale limestone arch voussoir ring (`石砌拱券`)
            const rgA0 = [A.x + rx * wRing, A.yArch,      A.z + rz * wRing];
            const rgB0 = [B.x + rx * wRing, B.yArch,      B.z + rz * wRing];
            const rgB1 = [B.x + rx * wRing, B.yRingOuter, B.z + rz * wRing];
            const rgA1 = [A.x + rx * wRing, A.yRingOuter, A.z + rz * wRing];
            pushFrameQuad(rgA0, rgB0, rgB1, rgA1, side * rx, 0, side * rz, cArchRing);
          }

          // Continuous concave barrel-arch masonry vault soffit spanning [-wArch .. +wArch]
          const vAL = [A.x - rx * (wArch + ringProtrude), A.yArch, A.z - rz * (wArch + ringProtrude)];
          const vAR = [A.x + rx * (wArch + ringProtrude), A.yArch, A.z + rz * (wArch + ringProtrude)];
          const vBR = [B.x + rx * (wArch + ringProtrude), B.yArch, B.z + rz * (wArch + ringProtrude)];
          const vBL = [B.x - rx * (wArch + ringProtrude), B.yArch, B.z - rz * (wArch + ringProtrude)];
          const dy = B.yArch - A.yArch;
          const ds = Math.max(1e-5, spanU / ARCH_SEGS);
          pushFrameQuad(vAL, vAR, vBR, vBL, tx * dy, -ds, tz * dy, cVaultSoffit);
        }

        // Under-Viaduct Arched Small Commercial Mall (`ガード下拱形小商场` + JR Station Entrance, matching Image 1!)
        if (allowShopBay) {
          let gMaxShop = -Infinity;
          let gMinShop = Infinity;
          for (const vf of [0.0, 0.5, 1.0]) {
            const sx = ax + dx * vf;
            const sz = az + dz * vf;
            for (const lf of [-0.85, 0.0, +0.85]) {
              const g = Math.max(0.003, sampleTerrainY(sx + rx * (wArch * lf), sz + rz * (wArch * lf)));
              if (g > gMaxShop) gMaxShop = g;
              if (g < gMinShop) gMinShop = g;
            }
          }

          const yCrown = archPts[Math.floor(ARCH_SEGS * 0.5)].yArch;
          const clearArchH = yCrown - gMaxShop;
          if (clearArchH >= 0.028) {
            const isEntranceBay = bayIdx === Math.floor(bayCount * 0.5);
            const headerCol = isEntranceBay
              ? cJrGreen
              : cShopHeaders[(si + bayIdx * 3 + ci) % cShopHeaders.length];
            const ySillTop = gMaxShop + 0.0035;
            const yTransom = gMaxShop + clearArchH * 0.62;
            const yHeaderBot = Math.max(ySillTop + 0.010, yTransom - 0.0085);

            for (const side of [-1, 1]) {
              const wGlass = side * (wArch - 0.0046);
              const wFrame = side * (wArch - 0.0034);
              const wAwning = side * (wArch - 0.0014);
              const wBack = side * (wArch - 0.0105);

              // Grounded shop threshold sill
              pushGroundedBox(
                ax + dx * 0.5, az + dz * 0.5,
                tx, tz, rx, rz,
                -spanU * 0.5, +spanU * 0.5,
                Math.min(wFrame, wBack), Math.max(wFrame, wBack),
                ySillTop,
                cShopFrame
              );

              // Warm-lit interior shop backwall behind glass so daytime storefronts have cozy depth
              const bkCourses = Math.max(1, Math.ceil((yHeaderBot - ySillTop) / 0.022));
              for (let bcIdx = 0; bcIdx < bkCourses; bcIdx++) {
                const y0c = ySillTop + ((yHeaderBot - ySillTop) * bcIdx) / bkCourses;
                const y1c = ySillTop + ((yHeaderBot - ySillTop) * (bcIdx + 1)) / bkCourses;
                const bkA0 = [ax + rx * wBack, y0c, az + rz * wBack];
                const bkB0 = [bx + rx * wBack, y0c, bz + rz * wBack];
                const bkB1 = [bx + rx * wBack, y1c, bz + rz * wBack];
                const bkA1 = [ax + rx * wBack, y1c, az + rz * wBack];
                pushFrameQuad(bkA0, bkB0, bkB1, bkA1, side * rx, 0, side * rz, cShopBack);
              }

              // Storefront lower display glass (`glassGeo` -> warm night glow!)
              const glA0 = [ax + rx * wGlass, ySillTop, az + rz * wGlass];
              const glB0 = [bx + rx * wGlass, ySillTop, bz + rz * wGlass];
              const glB1 = [bx + rx * wGlass, yHeaderBot, bz + rz * wGlass];
              const glA1 = [ax + rx * wGlass, yHeaderBot, az + rz * wGlass];
              pushGlassQuad(glA0, glB0, glB1, glA1, side * rx, 0, side * rz);

              // Shopfront signheader / cafe awning / JR station green portal banner
              pushElevatedBoxSafe(
                ax + dx * 0.5, az + dz * 0.5,
                tx, tz, rx, rz,
                -spanU * 0.48, +spanU * 0.48,
                Math.min(wGlass, wAwning), Math.max(wGlass, wAwning),
                yHeaderBot, yTransom,
                headerCol
              );
              if (isEntranceBay) {
                // Crisp ivory JR station nameplate strip (`JR 有楽町駅` style) centered on the green portal header
                const wSign = side * (wArch - 0.0010);
                const sgA0 = [ax + dx * 0.24 + rx * wSign, yHeaderBot + 0.0020, az + dz * 0.24 + rz * wSign];
                const sgB0 = [ax + dx * 0.76 + rx * wSign, yHeaderBot + 0.0020, az + dz * 0.76 + rz * wSign];
                const sgB1 = [ax + dx * 0.76 + rx * wSign, yTransom - 0.0018,   az + dz * 0.76 + rz * wSign];
                const sgA1 = [ax + dx * 0.24 + rx * wSign, yTransom - 0.0018,   az + dz * 0.24 + rz * wSign];
                pushFrameQuad(sgA0, sgB0, sgB1, sgA1, side * rx, 0, side * rz, cJrSignWhite);
              }

              // Dark charcoal horizontal transom bar & 2 grounded vertical storefront mullions
              pushElevatedBoxSafe(
                ax + dx * 0.5, az + dz * 0.5,
                tx, tz, rx, rz,
                -spanU * 0.5, +spanU * 0.5,
                Math.min(wGlass, wFrame) - 0.0008, Math.max(wGlass, wFrame) + 0.0008,
                yTransom, yTransom + 0.0024,
                cShopFrame
              );
              for (const mf of [0.33, 0.67]) {
                pushGroundedBox(
                  ax + dx * mf, az + dz * mf,
                  tx, tz, rx, rz,
                  -0.0014, +0.0014,
                  Math.min(wGlass, wFrame) - 0.0006, Math.max(wGlass, wFrame) + 0.0006,
                  yHeaderBot,
                  cShopFrame
                );
              }

              // Arched upper fanlight lunette glazing + dark lunette arch frame inside the arch crown
              for (let k = 0; k < ARCH_SEGS; k++) {
                const A = archPts[k];
                const B = archPts[k + 1];
                const ya = Math.max(yTransom + 0.0020, A.yArch);
                const yb = Math.max(yTransom + 0.0020, B.yArch);
                if (ya > yTransom + 0.0025 || yb > yTransom + 0.0025) {
                  pushGlassQuad(
                    [A.x + rx * wGlass, yTransom + 0.0020, A.z + rz * wGlass],
                    [B.x + rx * wGlass, yTransom + 0.0020, B.z + rz * wGlass],
                    [B.x + rx * wGlass, yb,                B.z + rz * wGlass],
                    [A.x + rx * wGlass, ya,                A.z + rz * wGlass],
                    side * rx, 0, side * rz
                  );
                  pushBeam3DElevated(
                    A.x + rx * wFrame, ya - 0.0016, A.z + rz * wFrame,
                    B.x + rx * wFrame, yb - 0.0016, B.z + rz * wFrame,
                    0.0020, 0.0022, cShopFrame
                  );
                }
              }
            }
          }
        }
      };

      if (recordParts) {
        const fEnd3a = fPos.length / 9;
        const gEnd3a = gPos.length / 9;
        if (fEnd3a > fStart3a) {
          partRanges.frame.push({
            stationId: scId,
            stationIndex: si,
            corridorIdx: ci,
            partType: 'viaduct_pier',
            partId: `station:${scId}:corridor:${ci}:viaduct_pier`,
            key: `station:${scId}:corridor:${ci}:viaduct_pier`,
            meshLayer: 'frame',
            startTri: fStart3a,
            endTri: fEnd3a
          });
        }
        if (gEnd3a > gStart3a) {
          partRanges.glass.push({
            stationId: scId,
            stationIndex: si,
            corridorIdx: ci,
            partType: 'viaduct_pier',
            partId: `station:${scId}:corridor:${ci}:viaduct_pier`,
            key: `station:${scId}:corridor:${ci}:viaduct_pier`,
            meshLayer: 'glass',
            startTri: gStart3a,
            endTri: gEnd3a
          });
        }
      }

      // 3b. Emit Arched Bays: Shop Bays on clear dry ground vs. Wide Open Arched Portals over roads & lower tracks!
      const fStart3b = fPos.length / 9;
      const gStart3b = gPos.length / 9;
      let bi = 0;
      while (bi < bayCount) {
        if (pierGrounded[bi] && pierGrounded[bi + 1]) {
          const s0 = slices[bi];
          const s1 = slices[bi + 1];
          let bayRoadAndTrackClear = true;
          let gMaxBay = -Infinity;
          let minTerrBay = Infinity;

          for (const tf of [0.22, 0.50, 0.78]) {
            const bx = s0.x + (s1.x - s0.x) * tf;
            const bz = s0.z + (s1.z - s0.z) * tf;
            const railYHere = s0.railTopY * (1 - tf) + s1.railTopY * tf;
            for (const lf of [-0.90, -0.45, 0.0, +0.45, +0.90]) {
              const px = bx + s0.rx * (wArch * lf);
              const pz = bz + s0.rz * (wArch * lf);
              const gHere = Math.max(0.003, sampleTerrainY(px, pz));
              if (gHere > gMaxBay) gMaxBay = gHere;
              if (gHere < minTerrBay) minTerrBay = gHere;
              if (!isClearRoadsOnly(px, pz, 0.009, gHere - 0.008, gHere + 0.044)) {
                bayRoadAndTrackClear = false;
              }
              if (!isClearTracksOnly(px, pz, 0.010, gHere + 0.003, railYHere - 0.009)) {
                bayRoadAndTrackClear = false;
              }
            }
          }

          const avgSpandrelTop = 0.5 * (s0.railTopY + s1.railTopY) - 0.0072;
          const bayClearH = avgSpandrelTop - gMaxBay;

          if (bayRoadAndTrackClear) {
            // Grounded bay clear of streets & lower tracks: classic deep arch + under-arch small mall (for L1 / moderate L2 heights <= ~10.8m)
            const ySpring0 = Math.max(sampleTerrainY(s0.x, s0.z) + 0.016, s0.railTopY - Math.min(0.068, bayClearH * 0.76));
            const ySpring1 = Math.max(sampleTerrainY(s1.x, s1.z) + 0.016, s1.railTopY - Math.min(0.068, bayClearH * 0.76));
            const buildShop = minTerrBay >= 0.014 && bayClearH >= 0.036 && bayClearH <= 0.142;
            emitArchedViaductSpan(s0, +pierHalfD, s1, -pierHalfD, ySpring0, ySpring1, 0.016, buildShop, bi);
          } else {
            // Street or diagonal lower track passes between these two grounded piers -> keep arch 100% open & high-clearance!
            let safeFloorY = gMaxBay + 0.043;
            for (let cj = 0; cj < ci; cj++) {
              const lower = corridors[cj];
              const mx = 0.5 * (s0.x + s1.x), mz = 0.5 * (s0.z + s1.z);
              if (pointDistToCorridor2D(lower, mx, mz) <= lower.halfWU + wArch + 0.030) {
                safeFloorY = Math.max(safeFloorY, lower.railTopY + 0.0635);
              }
            }
            if (
              avgSpandrelTop > safeFloorY + 0.0055 &&
              isClearTracksOnly(0.5 * (s0.x + s1.x), 0.5 * (s0.z + s1.z), wArch + 0.012, safeFloorY, avgSpandrelTop)
            ) {
              emitArchedViaductSpan(s0, +pierHalfD, s1, -pierHalfD, safeFloorY, safeFloorY, 0.0055, false, bi);
            }
          }
          bi++;
        } else {
          // Span one wide open segmental arch across consecutive road/lower-track-blocked pier positions
          const bStart = bi;
          let bEnd = bi + 1;
          while (bEnd < bayCount && !pierGrounded[bEnd]) bEnd++;
          if (pierGrounded[bStart] && pierGrounded[bEnd]) {
            const sA = slices[bStart];
            const sB = slices[bEnd];
            const dA = +pierHalfD;
            const dB = -pierHalfD;

            let gMaxSpan = -Infinity;
            let lowerRailMax = -Infinity;
            const nCheck = Math.max(4, (bEnd - bStart) * 3);
            for (let k = 0; k <= nCheck; k++) {
              const slK = sampleAlongCorridor(c, (bStart + ((bEnd - bStart) * k) / nCheck) * bayStep);
              const gHere = Math.max(0.003, sampleTerrainY(slK.x, slK.z));
              if (gHere > gMaxSpan) gMaxSpan = gHere;
              for (let cj = 0; cj < ci; cj++) {
                const lower = corridors[cj];
                if (pointDistToCorridor2D(lower, slK.x, slK.z) <= lower.halfWU + wArch + 0.035) {
                  if (lower.railTopY > lowerRailMax) lowerRailMax = lower.railTopY;
                }
              }
            }

            const safeArchSpring = Math.max(
              gMaxSpan + 0.044,
              Number.isFinite(lowerRailMax) ? lowerRailMax + 0.0635 : -Infinity
            );
            const minSpandrelTop = Math.min(sA.railTopY, sB.railTopY) - 0.0072;
            if (minSpandrelTop > safeArchSpring + 0.0050) {
              let spanTrackClear = true;
              for (let k = 1; k < nCheck; k++) {
                const slK = sampleAlongCorridor(c, (bStart + ((bEnd - bStart) * k) / nCheck) * bayStep);
                if (!isClearTracksOnly(slK.x, slK.z, wArch + 0.008, safeArchSpring, slK.railTopY - 0.008)) {
                  spanTrackClear = false;
                  break;
                }
              }
              if (spanTrackClear) {
                emitArchedViaductSpan(sA, dA, sB, dB, safeArchSpring, safeArchSpring, 0.0055, false, bStart);
              }
            }
          }
          bi = bEnd;
        }
      }

      if (recordParts) {
        const fEnd3b = fPos.length / 9;
        const gEnd3b = gPos.length / 9;
        if (fEnd3b > fStart3b) {
          partRanges.frame.push({
            stationId: scId,
            stationIndex: si,
            corridorIdx: ci,
            partType: 'arched_bay',
            partId: `station:${scId}:corridor:${ci}:arched_bay`,
            key: `station:${scId}:corridor:${ci}:arched_bay`,
            meshLayer: 'frame',
            startTri: fStart3b,
            endTri: fEnd3b
          });
        }
        if (gEnd3b > gStart3b) {
          partRanges.glass.push({
            stationId: scId,
            stationIndex: si,
            corridorIdx: ci,
            partType: 'arched_bay',
            partId: `station:${scId}:corridor:${ci}:arched_bay`,
            key: `station:${scId}:corridor:${ci}:arched_bay`,
            meshLayer: 'glass',
            startTri: gStart3b,
            endTri: gEnd3b
          });
        }
      }

      // 3c. Full-Width Solid Bridge Deck Slab (`实心封顶道床桥面板`), Stone Cornice, Parapets & Concrete Platforms
      const fStart3c = fPos.length / 9;
      const gStart3c = gPos.length / 9;
      for (let k = 0; k < bayCount; k++) {
        const s0 = slices[k];
        const s1 = slices[k + 1];
        const mx = 0.5 * (s0.x + s1.x);
        const mz = 0.5 * (s0.z + s1.z);
        const midRailY = 0.5 * (s0.railTopY + s1.railTopY);
        const ryMinBay = Math.min(s0.railTopY, s1.railTopY);

        // Full-width solid structural bridge deck slab across [-wViaduct .. +wViaduct] so ZERO arch top is ever hollow!
        let deckBayClear = true;
        for (const tf of [0.0, 0.5, 1.0]) {
          const bx = s0.x + (s1.x - s0.x) * tf;
          const bz = s0.z + (s1.z - s0.z) * tf;
          const ryT = s0.railTopY * (1 - tf) + s1.railTopY * tf;
          const gHere = Math.max(0.003, sampleTerrainY(bx, bz));
          if (
            ryT - 0.0074 < gHere + 0.039 ||
            !isClearTracksOnly(bx, bz, wViaduct + 0.005, ryT - 0.058, ryMinBay - 0.0105)
          ) {
            deckBayClear = false;
            break;
          }
        }
        if (deckBayClear) {
          const dTop0L = slicePt(s0, -wViaduct, s0.railTopY - 0.0050);
          const dTop0R = slicePt(s0, +wViaduct, s0.railTopY - 0.0050);
          const dTop1R = slicePt(s1, +wViaduct, s1.railTopY - 0.0050);
          const dTop1L = slicePt(s1, -wViaduct, s1.railTopY - 0.0050);

          const dBot0L = slicePt(s0, -wViaduct, s0.railTopY - 0.0074);
          const dBot0R = slicePt(s0, +wViaduct, s0.railTopY - 0.0074);
          const dBot1R = slicePt(s1, +wViaduct, s1.railTopY - 0.0074);
          const dBot1L = slicePt(s1, -wViaduct, s1.railTopY - 0.0074);

          pushFrameQuad(dTop0L, dTop1L, dTop1R, dTop0R, 0, 1, 0, cDeckSlab);
          pushFrameQuad(dBot0L, dBot0R, dBot1R, dBot1L, 0, -1, 0, cVaultSoffit);
          if (k === 0) {
            pushFrameQuad(dBot0L, dBot0R, dTop0R, dTop0L, -s0.ux, 0, -s0.uz, cCornice);
          }
          if (k === bayCount - 1) {
            pushFrameQuad(dBot1R, dBot1L, dTop1L, dTop1R, s1.ux, 0, s1.uz, cCornice);
          }
        }

        // Stone cornice belt (`石材挑檐线脚`) along both outer faces of the arched viaduct
        if (deckBayClear) {
          for (const side of [-1, 1]) {
            const wC0 = side < 0 ? -(wViaduct + 0.0020) : +(wArch - 0.0020);
            const wC1 = side < 0 ? -(wArch - 0.0020) : +(wViaduct + 0.0020);
            const cA0 = slicePt(s0, wC0, s0.railTopY - 0.0074);
            const cA1 = slicePt(s0, wC1, s0.railTopY - 0.0074);
            const cB1 = slicePt(s1, wC1, s1.railTopY - 0.0074);
            const cB0 = slicePt(s1, wC0, s1.railTopY - 0.0074);

            const tA0 = slicePt(s0, wC0, s0.railTopY - 0.0040);
            const tA1 = slicePt(s0, wC1, s0.railTopY - 0.0040);
            const tB1 = slicePt(s1, wC1, s1.railTopY - 0.0040);
            const tB0 = slicePt(s1, wC0, s1.railTopY - 0.0040);

            pushFrameQuad(tA0, tB0, tB1, tA1, 0, 1, 0, cCornice);
            pushFrameQuad(cA0, cA1, cB1, cB0, 0, -1, 0, cCornice);
            const wOut = side < 0 ? cA0 : cA1;
            const wOutB = side < 0 ? cB0 : cB1;
            const tOut = side < 0 ? tA0 : tA1;
            const tOutB = side < 0 ? tB0 : tB1;
            pushFrameQuad(wOut, wOutB, tOutB, tOut, side * s0.rx, 0, side * s0.rz, cCornice);
          }
        }
        const isSideBayClearOfBranchTracks = (side, latOuterCheck) => {
          for (const tf of [0.0, 0.5, 1.0]) {
            const bx = s0.x + (s1.x - s0.x) * tf;
            const bz = s0.z + (s1.z - s0.z) * tf;
            const rxT = s0.rx * (1 - tf) + s1.rx * tf;
            const rzT = s0.rz * (1 - tf) + s1.rz * tf;
            const ryT = s0.railTopY * (1 - tf) + s1.railTopY * tf;
            const p1x = bx + rxT * (side * (ownHwU + 0.0070));
            const p1z = bz + rzT * (side * (ownHwU + 0.0070));
            const p2x = bx + rxT * (side * latOuterCheck);
            const p2z = bz + rzT * (side * latOuterCheck);
            if (
              !isClearTracksOnly(p1x, p1z, 0.0035, ryT - 0.048, ryT + 0.0065) ||
              !isClearTracksOnly(p2x, p2z, 0.0055, ryT - 0.048, ryT + 0.0065)
            ) {
              return false;
            }
          }
          return true;
        };

        // Cream viaduct outer parapet wall (`浅米色高架护栏挡墙`, top strictly <= railTopY + 0.0052 < railTopY + 0.008!)
        for (const side of [-1, 1]) {
          if (!isSideBayClearOfBranchTracks(side, wViaduct - 0.0010)) continue;

          const wIn = side * (wViaduct - 0.0028);
          const wOut = side * (wViaduct + 0.0006);
          const wLo = Math.min(wIn, wOut);
          const wHi = Math.max(wIn, wOut);

          const yBot0 = s0.railTopY - 0.0040, yBot1 = s1.railTopY - 0.0040;
          const yCap0 = Math.min(s0.railTopY + 0.0044, ryMinBay + 0.0050);
          const yCap1 = Math.min(s1.railTopY + 0.0044, ryMinBay + 0.0050);
          const yWall0 = yCap0 - 0.0012, yWall1 = yCap1 - 0.0012;

          pushFrameQuad(
            slicePt(s0, wOut, yBot0), slicePt(s1, wOut, yBot1),
            slicePt(s1, wOut, yWall1), slicePt(s0, wOut, yWall0),
            side * s0.rx, 0, side * s0.rz, cParapetWall
          );
          pushFrameQuad(
            slicePt(s0, wIn, yBot0), slicePt(s1, wIn, yBot1),
            slicePt(s1, wIn, yWall1), slicePt(s0, wIn, yWall0),
            -side * s0.rx, 0, -side * s0.rz, cParapetWall
          );
          pushFrameQuad(
            slicePt(s0, wLo, yCap0), slicePt(s1, wLo, yCap1),
            slicePt(s1, wHi, yCap1), slicePt(s0, wHi, yCap0),
            0, 1, 0, cParapetCap
          );
          pushFrameQuad(
            slicePt(s0, wOut, yWall0), slicePt(s1, wOut, yWall1),
            slicePt(s1, wOut, yCap1), slicePt(s0, wOut, yCap0),
            side * s0.rx, 0, side * s0.rz, cParapetCap
          );
        }

        // Passenger platform slab + yellow safety tactile line (`黄色盲道线`, top <= railTopY + 0.0038 < railTopY + 0.008!)
        for (let psi = 0; psi < platSides.length; psi++) {
          const side = platSides[psi];
          if (!isSideBayClearOfBranchTracks(side, wPlatOuter - 0.0020)) continue;

          const wIn = side * wPlatInner;
          const wTacA = side * (wPlatInner + 0.0022);
          const wTacB = side * (wPlatInner + 0.0046);
          const wOut = side * wPlatOuter;

          const yP0 = Math.min(s0.railTopY + 0.0038, ryMinBay + 0.0044);
          const yP1 = Math.min(s1.railTopY + 0.0038, ryMinBay + 0.0044);
          const yPB0 = s0.railTopY - 0.0038, yPB1 = s1.railTopY - 0.0038;

          pushFrameQuad(
            slicePt(s0, Math.min(wIn, wTacA), yP0),
            slicePt(s1, Math.min(wIn, wTacA), yP1),
            slicePt(s1, Math.max(wIn, wTacA), yP1),
            slicePt(s0, Math.max(wIn, wTacA), yP0),
            0, 1, 0, cPlatEdge
          );
          pushFrameQuad(
            slicePt(s0, Math.min(wTacA, wTacB), yP0 + 0.00015),
            slicePt(s1, Math.min(wTacA, wTacB), yP1 + 0.00015),
            slicePt(s1, Math.max(wTacA, wTacB), yP1 + 0.00015),
            slicePt(s0, Math.max(wTacA, wTacB), yP0 + 0.00015),
            0, 1, 0, cTactileYellow
          );
          pushFrameQuad(
            slicePt(s0, Math.min(wTacB, wOut), yP0),
            slicePt(s1, Math.min(wTacB, wOut), yP1),
            slicePt(s1, Math.max(wTacB, wOut), yP1),
            slicePt(s0, Math.max(wTacB, wOut), yP0),
            0, 1, 0, cPlatSurface
          );
          // Track-facing vertical platform riser wall
          pushFrameQuad(
            slicePt(s0, wIn, yPB0), slicePt(s1, wIn, yPB1),
            slicePt(s1, wIn, yP1),  slicePt(s0, wIn, yP0),
            -side * s0.rx, 0, -side * s0.rz, cPlatEdge
          );
        }
      }

      if (recordParts) {
        const fEnd3c = fPos.length / 9;
        const gEnd3c = gPos.length / 9;
        if (fEnd3c > fStart3c) {
          partRanges.frame.push({
            stationId: scId,
            stationIndex: si,
            corridorIdx: ci,
            partType: 'deck_and_platform',
            partId: `station:${scId}:corridor:${ci}:deck_and_platform`,
            key: `station:${scId}:corridor:${ci}:deck_and_platform`,
            meshLayer: 'frame',
            startTri: fStart3c,
            endTri: fEnd3c
          });
        }
        if (gEnd3c > gStart3c) {
          partRanges.glass.push({
            stationId: scId,
            stationIndex: si,
            corridorIdx: ci,
            partType: 'deck_and_platform',
            partId: `station:${scId}:corridor:${ci}:deck_and_platform`,
            key: `station:${scId}:corridor:${ci}:deck_and_platform`,
            meshLayer: 'glass',
            startTri: gStart3c,
            endTri: gEnd3c
          });
        }
      }

      // 3d. Simple Japanese T-Shaped Platform Canopies (`简单的日式丁字形雨棚`, matching Image 1 & Image 2!)
      //     - Single row of center T-posts down each platform (`latPost = side * latPostAbs`)
      //     - Transverse T-crossarms & slim corrugated silver-grey low-gable roof at `y >= railTopY + 0.058`
      //     - Automatically pauses directly underneath an upper crossing viaduct bridge (`L2` over `L1`)!
      const canopyInnerAbs = Math.max(0.014, wPlatInner - 0.0055);
      const canopyOuterAbs = wViaduct + 0.0012;
      const canopyHalfSpan = 0.5 * (canopyOuterAbs - canopyInnerAbs);
      const canopyCenterAbs = 0.5 * (canopyInnerAbs + canopyOuterAbs);

      for (let psi = 0; psi < platSides.length; psi++) {
        const side = platSides[psi];
        const latPost = side * latPostAbs;
        const latInner = side * canopyInnerAbs;
        const latRidge = side * canopyCenterAbs;
        const latOuter = side * canopyOuterAbs;

        const bayCanopyActive = new Uint8Array(bayCount);
        for (let k = 0; k < bayCount; k++) {
          const s0 = slices[k];
          const s1 = slices[k + 1];
          const mx = 0.5 * (s0.x + s1.x);
          const mz = 0.5 * (s0.z + s1.z);
          const maxRY = Math.max(s0.railTopY, s1.railTopY);

          // Pause lower canopy directly under an upper crossing station corridor (`L2` bridge deck roofs over `L1`)
          let underHigherBridge = false;
          for (let cj = ci + 1; cj < corridors.length; cj++) {
            const upper = corridors[cj];
            if (
              upper.railTopY > maxRY + 0.045 &&
              upper.railTopY < maxRY + 0.145 &&
              pointDistToCorridor2D(upper, mx + s0.rx * latRidge, mz + s0.rz * latRidge) <= upper.halfWU + canopyHalfSpan + 0.022
            ) {
              underHigherBridge = true;
              break;
            }
          }
          if (underHigherBridge) continue;

          // Also ensure canopy roof clears any non-station upper flyover track overhead
          let roofClear = true;
          for (const tf of [0.0, 0.5, 1.0]) {
            const bx = s0.x + (s1.x - s0.x) * tf + s0.rx * latRidge;
            const bz = s0.z + (s1.z - s0.z) * tf + s0.rz * latRidge;
            const ry = s0.railTopY * (1 - tf) + s1.railTopY * tf;
            if (!isClearTracksOnly(bx, bz, canopyHalfSpan + 0.008, ry + 0.064, ry + 0.125)) {
              roofClear = false;
              break;
            }
          }
          if (roofClear) bayCanopyActive[k] = 1;
        }

        // Emit T-posts & transverse T-crossarms at every active canopy rib
        for (let bi = 0; bi <= bayCount; bi++) {
          const activeLeft = bi > 0 && bayCanopyActive[bi - 1] === 1;
          const activeRight = bi < bayCount && bayCanopyActive[bi] === 1;
          if (!activeLeft && !activeRight) continue;

          const sl = slices[bi];
          const postX = sl.x + sl.rx * latPost;
          const postZ = sl.z + sl.rz * latPost;
          const yPlat = sl.railTopY + 0.0045;
          const yCrossBot = sl.railTopY + 0.0576;
          const yEave = sl.railTopY + 0.0588;
          const yRidge = sl.railTopY + 0.0622;

          // Verify center T-post & knee-braces clear all tracks (including turnouts/branch junctions)
          const braceReach = Math.min(0.0095, (latPostAbs - wPlatInner) * 0.72);
          const bxIn = sl.x + sl.rx * (latPost - side * braceReach);
          const bzIn = sl.z + sl.rz * (latPost - side * braceReach);
          const bxOut = sl.x + sl.rx * (latPost + side * braceReach);
          const bzOut = sl.z + sl.rz * (latPost + side * braceReach);

          if (
            isClearTracksOnly(postX, postZ, 0.0036, yPlat + 0.002, yCrossBot) &&
            isClearTracksOnly(bxIn, bzIn, 0.0028, sl.railTopY + 0.043, yCrossBot) &&
            isClearTracksOnly(bxOut, bzOut, 0.0028, sl.railTopY + 0.043, yCrossBot)
          ) {
            recordPart(
              {
                stationId: scId,
                stationIndex: si,
                corridorIdx: ci,
                side,
                postIndex: bi,
                partType: 'canopy_post',
                partId: `station:${scId}:corridor:${ci}:side:${side}:canopy_post:${bi}`,
                key: `station:${scId}:corridor:${ci}:side:${side}:canopy_post:${bi}`,
                wx: postX / worldScale,
                wz: postZ / worldScale
              },
              () => {
                // 2-tier segmented center steel T-post (`T字单柱`) + mid collar ring
                pushElevatedBoxSafe(
                  postX, postZ, sl.ux, sl.uz, sl.rx, sl.rz,
                  -0.0019, +0.0019, -0.0019, +0.0019,
                  yPlat, yCrossBot,
                  cCanopySteel
                );
                pushElevatedBoxSafe(
                  postX, postZ, sl.ux, sl.uz, sl.rx, sl.rz,
                  -0.0025, +0.0025, -0.0025, +0.0025,
                  sl.railTopY + 0.0305, sl.railTopY + 0.0325,
                  cCanopySteel
                );
                // Twin flared diagonal T-gusset knee-braces (`丁字斜撑牛腿`)
                const yKneeBot = sl.railTopY + 0.0445;
                pushBeam3DElevated(postX, yKneeBot, postZ, bxIn, yCrossBot, bzIn, 0.0022, 0.0022, cCanopySteel);
                pushBeam3DElevated(postX, yKneeBot, postZ, bxOut, yCrossBot, bzOut, 0.0022, 0.0022, cCanopySteel);
              }
            );
          }

          // Transverse T-crossarm rafters (`丁字横梁`, strictly >= railTopY + 0.0576 > railTopY + 0.055!)
          recordPart(
            {
              stationId: scId,
              stationIndex: si,
              corridorIdx: ci,
              side,
              postIndex: bi,
              partType: 'canopy_roof',
              partId: `station:${scId}:corridor:${ci}:side:${side}:canopy_rafter:${bi}`,
              key: `station:${scId}:corridor:${ci}:side:${side}:canopy_rafter:${bi}`
            },
            () => {
              const pIn = slicePt(sl, latInner, yEave - 0.0012);
              const pMid = slicePt(sl, latRidge, yRidge - 0.0012);
              const pOut = slicePt(sl, latOuter, yEave - 0.0012);
              pushBeam3DElevated(pIn[0], pIn[1], pIn[2], pMid[0], pMid[1], pMid[2], 0.0032, 0.0022, cCanopySteel);
              pushBeam3DElevated(pMid[0], pMid[1], pMid[2], pOut[0], pOut[1], pOut[2], 0.0032, 0.0022, cCanopySteel);
            }
          );
        }

        // Emit slim corrugated silver-grey Japanese T-canopy roof panels, dark steel fascia & under-canopy warm light strip
        const fStartRoof = fPos.length / 9;
        for (let k = 0; k < bayCount; k++) {
          if (!bayCanopyActive[k]) continue;
          const s0 = slices[k];
          const s1 = slices[k + 1];
          const roofCol = (k & 1) === 0 ? cCanopyRoofA : cCanopyRoofB;
          const roofThick = 0.0020;

          const yE0 = s0.railTopY + 0.0588, yE1 = s1.railTopY + 0.0588;
          const yR0 = s0.railTopY + 0.0622, yR1 = s1.railTopY + 0.0622;

          const wLo = Math.min(latInner, latRidge);
          const wMid = Math.max(latInner, latRidge);
          const isPos = side > 0;

          // Inner roof slope (between latInner and latRidge)
          const yLo0 = isPos ? yE0 : yR0, yLo1 = isPos ? yE1 : yR1;
          const yMid0 = isPos ? yR0 : yE0, yMid1 = isPos ? yR1 : yE1;
          pushFrameQuad(
            slicePt(s0, wLo, yLo0 + roofThick), slicePt(s1, wLo, yLo1 + roofThick),
            slicePt(s1, wMid, yMid1 + roofThick), slicePt(s0, wMid, yMid0 + roofThick),
            0, 1, 0, roofCol
          );
          pushFrameQuad(
            slicePt(s0, wLo, yLo0), slicePt(s0, wMid, yMid0),
            slicePt(s1, wMid, yMid1), slicePt(s1, wLo, yLo1),
            0, -1, 0, cCanopySoffit
          );

          // Outer roof slope (between latRidge and latOuter)
          const wMid2 = Math.min(latRidge, latOuter);
          const wHi2 = Math.max(latRidge, latOuter);
          const yM20 = isPos ? yR0 : yE0, yM21 = isPos ? yR1 : yE1;
          const yH20 = isPos ? yE0 : yR0, yH21 = isPos ? yE1 : yR1;
          pushFrameQuad(
            slicePt(s0, wMid2, yM20 + roofThick), slicePt(s1, wMid2, yM21 + roofThick),
            slicePt(s1, wHi2, yH21 + roofThick), slicePt(s0, wHi2, yH20 + roofThick),
            0, 1, 0, roofCol
          );
          pushFrameQuad(
            slicePt(s0, wMid2, yM20), slicePt(s0, wHi2, yH20),
            slicePt(s1, wHi2, yH21), slicePt(s1, wMid2, yM21),
            0, -1, 0, cCanopySoffit
          );

          // Dark charcoal perimeter roof fascia (`雨棚封边檐口`) + central longitudinal spine & warm light bar
          const inA = slicePt(s0, latInner, yE0 - 0.0006);
          const inB = slicePt(s1, latInner, yE1 - 0.0006);
          const outA = slicePt(s0, latOuter, yE0 - 0.0006);
          const outB = slicePt(s1, latOuter, yE1 - 0.0006);
          const spA = slicePt(s0, latPost, yR0 - 0.0022);
          const spB = slicePt(s1, latPost, yR1 - 0.0022);

          pushBeam3DElevated(inA[0], inA[1], inA[2], inB[0], inB[1], inB[2], 0.0020, roofThick + 0.0012, cCanopySteel);
          pushBeam3DElevated(outA[0], outA[1], outA[2], outB[0], outB[1], outB[2], 0.0022, roofThick + 0.0014, cCanopySteel);
          pushBeam3DElevated(spA[0], spA[1], spA[2], spB[0], spB[1], spB[2], 0.0036, 0.0024, cCanopySteel);
          pushBeam3DElevated(spA[0], spA[1] - 0.0011, spA[2], spB[0], spB[1] - 0.0011, spB[2], 0.0022, 0.0011, cCanopyLight);
        }
        if (recordParts) {
          const fEndRoof = fPos.length / 9;
          if (fEndRoof > fStartRoof) {
            partRanges.frame.push({
              stationId: scId,
              stationIndex: si,
              corridorIdx: ci,
              side,
              partType: 'canopy_roof',
              partId: `station:${scId}:corridor:${ci}:side:${side}:canopy_roof`,
              key: `station:${scId}:corridor:${ci}:side:${side}:canopy_roof`,
              meshLayer: 'frame',
              startTri: fStartRoof,
              endTri: fEndRoof
            });
          }
        }
      }
    }

    // 3e. Fallback Straddling Portal Arch Piers if an entire short station sits directly over a longitudinal road
    if (stationGroundedCount === 0 && corridors.length > 0) {
      const fStart3e = fPos.length / 9;
      const cRef = corridors[0];
      const wRef = Math.min(0.142, cRef.halfWU + 0.006);
      for (const frac of [0.15, 0.50, 0.85]) {
        const sl = sampleAlongCorridor(cRef, cRef.totalLen * frac);
        const yBeamTop = sl.railTopY - 0.0048;
        const yBeamBot = yBeamTop - 0.0110;
        for (const side of [-1, 1]) {
          for (let extraU = 0.018; extraU <= 0.185; extraU += 0.012) {
            const latOut = side * (wRef + extraU);
            const pxOut = sl.x + sl.rx * latOut;
            const pzOut = sl.z + sl.rz * latOut;
            const gOut = Math.max(0.003, sampleTerrainY(pxOut, pzOut));
            if (yBeamBot <= gOut + 0.038) continue;
            if (!isClearRoadsOnly(pxOut, pzOut, 0.012, gOut - 0.010, gOut + 0.044)) continue;
            if (!isClearTracksOnly(pxOut, pzOut, 0.012, gOut + 0.003, yBeamTop)) continue;

            const xIn = sl.x + sl.rx * (side * wRef);
            const zIn = sl.z + sl.rz * (side * wRef);
            const mxB = 0.5 * (xIn + pxOut);
            const mzB = 0.5 * (zIn + pzOut);
            if (!isClearTracksOnly(mxB, mzB, 0.5 * extraU + 0.006, yBeamBot, yBeamTop)) continue;

            pushGroundedBox(
              pxOut, pzOut, sl.ux, sl.uz, sl.rx, sl.rz,
              -0.0075, +0.0075, -0.0075, +0.0075,
              yBeamTop,
              masPierCol
            );
            pushBeam3DElevated(xIn, yBeamBot, zIn, pxOut, yBeamBot, pzOut, 0.013, yBeamTop - yBeamBot, cArchRing);
            stationGroundedCount++;
            break;
          }
        }
      }
      if (recordParts) {
        const fEnd3e = fPos.length / 9;
        if (fEnd3e > fStart3e) {
          const scIdFallback = sc.stationId ?? `complex_${si}`;
          partRanges.frame.push({
            stationId: scIdFallback,
            stationIndex: si,
            corridorIdx: 0,
            partType: 'portal_pier',
            partId: `station:${scIdFallback}:portal_pier`,
            key: `station:${scIdFallback}:portal_pier`,
            meshLayer: 'frame',
            startTri: fStart3e,
            endTri: fEnd3e
          });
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

  return { frameGeo, glassGeo, partRanges };
}
