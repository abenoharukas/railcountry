import * as THREE from 'three';

/**
 * 3D Arched Viaduct Piers (`拱形桥墩`), Road-Rail Grade Separation (`公跨铁立交桥` / `铁跨公`),
 * Authentic Japanese At-Grade Level Crossings (`平交道 / 踏切`), and Smooth 3D Road Traffic (`汽车通行`).
 *
 * Coordinate scales (matching RailwayScene.js):
 * - `WORLD_SCALE = 0.01` (`1 u = 100 m`, `0.01 u = 1 m`)
 * - `ELEV_SCALE  = 0.0128` (`0.0128 u = 1 m` elevation)
 */

const CHUNK_SIZE_U = 80;
const ROAD_GRID_CELL_U = 0.5;

function packGridKey(cx, cz) {
  return ((cx + 16384) << 16) | ((cz + 16384) & 0xffff);
}

function pushTri(pos, norm, col, a, b, c, ox, oy, oz, r, g, bl) {
  const abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2];
  const acx = c[0] - a[0], acy = c[1] - a[1], acz = c[2] - a[2];
  let nx = aby * acz - abz * acy;
  let ny = abz * acx - abx * acz;
  let nz = abx * acy - aby * acx;
  const len = Math.hypot(nx, ny, nz);
  if (len < 1e-11) return;
  nx /= len; ny /= len; nz /= len;

  let p1 = b, p2 = c;
  if (nx * ox + ny * oy + nz * oz < 0) {
    nx = -nx; ny = -ny; nz = -nz;
    p1 = c; p2 = b;
  }
  const olen = Math.hypot(ox, oy, oz);
  const fnx = olen > 0.5 ? ox / olen : nx;
  const fny = olen > 0.5 ? oy / olen : ny;
  const fnz = olen > 0.5 ? oz / olen : nz;

  pos.push(a[0], a[1], a[2], p1[0], p1[1], p1[2], p2[0], p2[1], p2[2]);
  norm.push(fnx, fny, fnz, fnx, fny, fnz, fnx, fny, fnz);
  if (col) col.push(r, g, bl, r, g, bl, r, g, bl);
}

function pushQuad(pos, norm, col, a, b, c, d, ox, oy, oz, r, g, bl) {
  pushTri(pos, norm, col, a, b, c, ox, oy, oz, r, g, bl);
  pushTri(pos, norm, col, a, c, d, ox, oy, oz, r, g, bl);
}

function pushBox(pos, norm, col, x0, x1, y0, y1, z0, z1, cTop, cSide = cTop, skipBottom = false) {
  const rt = cTop.r, gt = cTop.g, bt = cTop.b;
  const rs = cSide.r, gs = cSide.g, bs = cSide.b;
  const b00 = [x0, y0, z0], b10 = [x1, y0, z0], b11 = [x1, y0, z1], b01 = [x0, y0, z1];
  const t00 = [x0, y1, z0], t10 = [x1, y1, z0], t11 = [x1, y1, z1], t01 = [x0, y1, z1];

  pushQuad(pos, norm, col, b01, b11, t11, t01, 0, 0, 1, rs, gs, bs);
  pushQuad(pos, norm, col, b10, b00, t00, t10, 0, 0, -1, rs, gs, bs);
  pushQuad(pos, norm, col, b11, b10, t10, t11, 1, 0, 0, rs, gs, bs);
  pushQuad(pos, norm, col, b00, b01, t01, t00, -1, 0, 0, rs, gs, bs);
  pushQuad(pos, norm, col, t00, t01, t11, t10, 0, 1, 0, rt, gt, bt);
  if (!skipBottom) {
    pushQuad(pos, norm, col, b00, b10, b11, b01, 0, -1, 0, rs * 0.88, gs * 0.88, bs * 0.88);
  }
}

function pushOrientedBox(pos, norm, col, cx, cz, tx, tz, nx, nz, d0, d1, w0, w1, y0, y1, cObj, skipBottom = true) {
  const r = cObj.r, g = cObj.g, b = cObj.b;
  const pt = (d, w, y) => [cx + tx * d + nx * w, y, cz + tz * d + nz * w];
  const bFL = pt(d1, w0, y0), bFR = pt(d1, w1, y0), bBR = pt(d0, w1, y0), bBL = pt(d0, w0, y0);
  const tFL = pt(d1, w0, y1), tFR = pt(d1, w1, y1), tBR = pt(d0, w1, y1), tBL = pt(d0, w0, y1);

  pushQuad(pos, norm, col, bFL, bFR, tFR, tFL, tx, 0, tz, r, g, b);
  pushQuad(pos, norm, col, bFR, bBR, tBR, tFR, nx, 0, nz, r, g, b);
  pushQuad(pos, norm, col, bBR, bBL, tBL, tBR, -tx, 0, -tz, r, g, b);
  pushQuad(pos, norm, col, bBL, bFL, tFL, tBL, -nx, 0, -nz, r, g, b);
  pushQuad(pos, norm, col, tBL, tFL, tFR, tBR, 0, 1, 0, r, g, b);
  if (!skipBottom) {
    pushQuad(pos, norm, col, bBL, bBR, bFR, bFL, 0, -1, 0, r * 0.86, g * 0.86, b * 0.86);
  }
}

function segIntersect2D(ax, az, bx, bz, cx, cz, dx, dz) {
  const rx = bx - ax, rz = bz - az;
  const sx = dx - cx, sz = dz - cz;
  const denom = rx * sz - rz * sx;
  if (Math.abs(denom) < 1e-10) return null;
  const qpx = cx - ax, qpz = cz - az;
  const t = (qpx * sz - qpz * sx) / denom;
  const u = (qpx * rz - qpz * rx) / denom;
  if (t >= -0.02 && t <= 1.02 && u >= -0.02 && u <= 1.02) {
    const tc = Math.max(0, Math.min(1, t));
    const uc = Math.max(0, Math.min(1, u));
    return { t: tc, u: uc, x: ax + rx * tc, z: az + rz * tc };
  }
  return null;
}

function pointToSegDist2D(px, pz, ax, az, bx, bz) {
  const vx = bx - ax, vz = bz - az;
  const lenSq = vx * vx + vz * vz;
  const t = lenSq > 1e-10 ? Math.max(0, Math.min(1, ((px - ax) * vx + (pz - az) * vz) / lenSq)) : 0;
  const qx = ax + vx * t, qz = az + vz * t;
  return { dist: Math.hypot(px - qx, pz - qz), t, qx, qz };
}

// ============================================================================
// 1. 3D ARCHED PORTAL VIADUCT PIER GEOMETRY (`3D 双向拱形高架桥墩`)
// ============================================================================

/**
 * Unit-normalized 3D Arched Portal Viaduct Pier (`x in [-0.5..+0.5]`, `y in [0..1]`, `z column in [-0.5..+0.5]`):
 * - Left & right outer reinforced-concrete pier legs (`x in [-0.50..-0.33]` & `[+0.33..+0.50]`)
 *   with flared foundation plinths (`y in [0..0.14]`).
 * - Wide central 10-segment 3D Transverse Arch Portal (`x in [-0.33..+0.33]`, springing at `y = 0.48`,
 *   crown at `y = 0.82`), allowing roads & cars to pass cleanly through the arch opening!
 * - Sweeping 3D Longitudinal Arch Haunches (`z flaring from +-0.50 at y = 0.54 out to +-1.85 at y = 0.93`)
 *   forming a classic arched viaduct arcade silhouette from side views while keeping ground footprint compact!
 * - Top cantilevered capital bearing crosshead (`y in [0.92..1.00]`) seating flush under the viaduct box girder.
 */
let _cachedArchedPierGeo = null;

export function getArchedViaductPierGeometry() {
  if (_cachedArchedPierGeo) return _cachedArchedPierGeo;

  const pos = [];
  const norm = [];
  const col = [];

  const cBase = new THREE.Color(0xd2d8de);
  const cShaft = new THREE.Color(0xe6ebf0);
  const cArch = new THREE.Color(0xdce2e8);
  const cCap = new THREE.Color(0xedf1f5);

  const xOut = 0.50;
  const xIn = 0.33; // 66% clear central portal opening width!
  const zCol = 0.50;

  const yPlinth = 0.14;
  const ySpring = 0.48;
  const yCrown = 0.82;
  const yCapBot = 0.92;
  const yTop = 1.00;

  // 1. Left & Right Flared Base Plinths + Vertical Pier Columns up to ySpring
  for (const s of [-1, 1]) {
    const xa = s < 0 ? -xOut : xIn;
    const xb = s < 0 ? -xIn : xOut;
    pushBox(pos, norm, col, xa - 0.035, xb + 0.035, 0.0, yPlinth, -zCol - 0.08, zCol + 0.08, cBase, cBase, true);
    pushBox(pos, norm, col, xa, xb, yPlinth, ySpring, -zCol, zCol, cShaft, cShaft, true);
  }

  // 2. Central 10-Segment 3D Transverse Arch Spandrel & Intrados Vault (`y = ySpring .. yCapBot`)
  const ARCH_SEGS = 10;
  const rx = xIn;
  const ry = yCrown - ySpring;

  for (let i = 0; i < ARCH_SEGS; i++) {
    // theta from PI (left springline x = -xIn) down to 0 (right springline x = +xIn)
    const th0 = Math.PI * (1 - i / ARCH_SEGS);
    const th1 = Math.PI * (1 - (i + 1) / ARCH_SEGS);
    const ix0 = Math.cos(th0) * rx;
    const iy0 = ySpring + Math.sin(th0) * ry;
    const ix1 = Math.cos(th1) * rx;
    const iy1 = ySpring + Math.sin(th1) * ry;

    // Outer boundary of this spandrel slice along X (extends out to +-xOut on the two end segments)
    const ox0 = i === 0 ? -xOut : ix0;
    const ox1 = i === ARCH_SEGS - 1 ? +xOut : ix1;

    // Front (+Z) & Back (-Z) spandrel wall quads from arch intrados up to yCapBot
    for (const sz of [1, -1]) {
      const zf = sz * zCol;
      const pA = [ox0, i === 0 ? ySpring : iy0, zf];
      const pB = [ox1, i === ARCH_SEGS - 1 ? ySpring : iy1, zf];
      const pC = [ox1, yCapBot, zf];
      const pD = [ox0, yCapBot, zf];
      pushQuad(pos, norm, col, pA, pB, pC, pD, 0, 0, sz, cShaft.r, cShaft.g, cShaft.b);

      if (i === 0) {
        // Fill triangle between (-xOut, ySpring), (-xIn, ySpring), (-xIn, iy0=ySpring) — handled by column side wall below
      }
    }

    // Smooth curved 3D Arch Intrados Soffit quad (facing inward/downward toward portal center!)
    const midTh = 0.5 * (th0 + th1);
    const inNx = -Math.cos(midTh);
    const inNy = -Math.sin(midTh);
    pushQuad(
      pos, norm, col,
      [ix0, iy0, -zCol],
      [ix0, iy0, +zCol],
      [ix1, iy1, +zCol],
      [ix1, iy1, -zCol],
      inNx, inNy, 0,
      cArch.r * 0.94, cArch.g * 0.94, cArch.b * 0.94
    );
  }

  // Outer left (-xOut) and outer right (+xOut) vertical walls from ySpring to yCapBot
  pushQuad(
    pos, norm, col,
    [-xOut, ySpring, -zCol], [-xOut, ySpring, +zCol], [-xOut, yCapBot, +zCol], [-xOut, yCapBot, -zCol],
    -1, 0, 0, cShaft.r, cShaft.g, cShaft.b
  );
  pushQuad(
    pos, norm, col,
    [+xOut, ySpring, +zCol], [+xOut, ySpring, -zCol], [+xOut, yCapBot, -zCol], [+xOut, yCapBot, +zCol],
    +1, 0, 0, cShaft.r, cShaft.g, cShaft.b
  );

  // 3. Longitudinal Arch Haunches (`纵向拱形翼缘`: curved brackets flaring along +-Z on both outer columns!)
  const HAUNCH_STEPS = 5;
  const zMaxHaunch = 1.82;
  for (const sx of [-1, 1]) {
    const xa = sx < 0 ? -xOut : xIn + 0.02;
    const xb = sx < 0 ? -xIn - 0.02 : xOut;
    for (const sz of [-1, 1]) {
      for (let k = 0; k < HAUNCH_STEPS; k++) {
        const u0 = k / HAUNCH_STEPS;
        const u1 = (k + 1) / HAUNCH_STEPS;
        // Quarter-circle arch profile along Z: at u=0 -> (z=zCol, y=0.54); at u=1 -> (z=zMaxHaunch, y=yCapBot)
        const ang0 = u0 * Math.PI * 0.5;
        const ang1 = u1 * Math.PI * 0.5;
        const z0 = sz * (zCol + (zMaxHaunch - zCol) * Math.sin(ang0));
        const z1 = sz * (zCol + (zMaxHaunch - zCol) * Math.sin(ang1));
        const y0 = 0.54 + (yCapBot - 0.54) * (1 - Math.cos(ang0));
        const y1 = 0.54 + (yCapBot - 0.54) * (1 - Math.cos(ang1));

        // Left & right side faces of longitudinal arch haunch
        pushQuad(
          pos, norm, col,
          [xa, y0, z0], [xa, y1, z1], [xa, yCapBot, z1], [xa, yCapBot, z0],
          -1, 0, 0, cArch.r, cArch.g, cArch.b
        );
        pushQuad(
          pos, norm, col,
          [xb, y0, z0], [xb, yCapBot, z0], [xb, yCapBot, z1], [xb, y1, z1],
          +1, 0, 0, cArch.r, cArch.g, cArch.b
        );
        // Curved underside soffit of longitudinal arch haunch
        pushQuad(
          pos, norm, col,
          [xa, y0, z0], [xb, y0, z0], [xb, y1, z1], [xa, y1, z1],
          0, -Math.cos((ang0 + ang1) * 0.5), sz * Math.sin((ang0 + ang1) * 0.5),
          cArch.r * 0.93, cArch.g * 0.93, cArch.b * 0.93
        );
      }
    }
  }

  // 4. Top Cantilevered Capital Crosshead Beam (`盖梁`: spans full width & haunch length right under box girder)
  pushBox(pos, norm, col, -xOut - 0.03, +xOut + 0.03, yCapBot, yTop, -zMaxHaunch, +zMaxHaunch, cCap, cCap, false);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.computeBoundingSphere();
  _cachedArchedPierGeo = geo;
  return geo;
}

export function buildInstancedArchedPiers(pierSpecs, tintHex = 0xffffff) {
  const geo = getArchedViaductPierGeometry();
  const mat = new THREE.MeshLambertMaterial({
    color: tintHex,
    vertexColors: true
  });
  const inst = new THREE.InstancedMesh(geo, mat, pierSpecs.length);
  const dummy = new THREE.Object3D();
  for (let i = 0; i < pierSpecs.length; i++) {
    const p = pierSpecs[i];
    const h = Math.max(0.032, p.yTop - p.yBot);
    dummy.position.set(p.ux, p.yBot, p.uz);
    dummy.rotation.set(0, p.angle, 0);
    dummy.scale.set(p.w, h, p.d);
    dummy.updateMatrix();
    inst.setMatrixAt(i, dummy.matrix);
  }
  inst.instanceMatrix.needsUpdate = true;
  inst.computeBoundingSphere();
  return inst;
}

// ============================================================================
// 2. ROAD CLEARANCE SPATIAL INDEX & ROAD-AWARE ARCHED PIER SOLVER
// ============================================================================

export class RoadClearanceIndex {
  constructor() {
    this.grid = new Map();
    this.segments = [];
  }

  clear() {
    this.grid.clear();
    this.segments.length = 0;
  }

  addRoadSegment(ax, az, bx, bz, yA, yB, halfW, isBridge = false) {
    const seg = { ax, az, bx, bz, yA, yB, halfW, isBridge };
    this.segments.push(seg);
    const pad = halfW + 0.06;
    const c0 = Math.floor((Math.min(ax, bx) - pad) / ROAD_GRID_CELL_U);
    const c1 = Math.floor((Math.max(ax, bx) + pad) / ROAD_GRID_CELL_U);
    const r0 = Math.floor((Math.min(az, bz) - pad) / ROAD_GRID_CELL_U);
    const r1 = Math.floor((Math.max(az, bz) + pad) / ROAD_GRID_CELL_U);
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const k = packGridKey(c, r);
        let bkt = this.grid.get(k);
        if (!bkt) {
          bkt = [];
          this.grid.set(k, bkt);
        }
        bkt.push(seg);
      }
    }
  }

  /**
   * Returns true if a circular pier column leg at `(ux, uz)` with radius `legRadU` and vertical span `[yBot..yTop]`
   * does NOT block any road carriageway below `yTop`.
   */
  isColumnClearOfRoads(ux, uz, legRadU, yBot, yTop) {
    const pad = legRadU + 0.02;
    const c0 = Math.floor((ux - pad) / ROAD_GRID_CELL_U);
    const c1 = Math.floor((ux + pad) / ROAD_GRID_CELL_U);
    const r0 = Math.floor((uz - pad) / ROAD_GRID_CELL_U);
    const r1 = Math.floor((uz + pad) / ROAD_GRID_CELL_U);
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const bkt = this.grid.get(packGridKey(c, r));
        if (!bkt) continue;
        for (let i = 0; i < bkt.length; i++) {
          const s = bkt[i];
          const hit = pointToSegDist2D(ux, uz, s.ax, s.az, s.bx, s.bz);
          if (hit.dist < s.halfW + legRadU + 0.004) {
            const roadY = s.yA + (s.yB - s.yA) * hit.t;
            // Block pier legs, catenary masts, signal posts & switch motors whose vertical span intersects the road carriageway,
            // while allowing overhead catenary crossbeams/wires (yBot > roadY + 0.024) and viaduct-top masts (yBot > roadY + 0.024)!
            if (yBot <= roadY + 0.024 && yTop >= roadY - 0.004) {
              return false;
            }
          }
        }
      }
    }
    return true;
  }

  /**
   * Resolves an arched portal pier candidate `{ ux, uz, yTop, yBot, tx, tz, baseW, d, lineId }` so that:
   * 1) Both outer column legs (`+-0.415 * w`) are 100% clear of all road carriageways (either as-is, by widening
   *    the arch span `w` so the central 3D arch opening straddles cleanly over a sub-viaduct road, or by nudging
   *    the pier station `+-5..16 m` along `(tx, tz)` off a cross-street!).
   * 2) Both outer column legs AND the upper arch crossbeam clear all other railway tracks (`isBoxClearOfTracksFn`).
   */
  resolveArchedPier({
    sampleAtDFn,
    dCenterM,
    dMinM,
    dMaxM,
    baseW,
    d,
    lineId,
    isBoxClearOfTracksFn,
    sampleTerrainYFn
  }) {
    const dOffsets = [0, -5, +5, -10, +10, -15, +15];
    const wMultipliers = [1.0, 1.22, 1.45, 1.72];

    for (let oi = 0; oi < dOffsets.length; oi++) {
      const candD = dCenterM + dOffsets[oi];
      if (candD < dMinM || candD > dMaxM) continue;
      const frame = sampleAtDFn(candD);
      if (!frame) continue;

      const { ux, uz, yTop, tx, tz } = frame;
      const nx = -tz;
      const nz = tx;
      const yBot = sampleTerrainYFn(ux, uz) - 0.045;
      const h = yTop - yBot;
      if (h <= 0.030) continue;

      for (let wi = 0; wi < wMultipliers.length; wi++) {
        const wMul = wMultipliers[wi];
        if (wMul > 1.02 && h * 0.78 < 0.048) continue; // Only straddle-arch over a road when arch crown headroom >= 3.7m!
        const w = Math.min(0.32, baseW * wMul);
        const legOff = 0.415 * w;
        const legRad = Math.hypot(0.088 * w, 0.52 * d);

        const lx = ux - nx * legOff, lz = uz - nz * legOff;
        const rx = ux + nx * legOff, rz = uz + nz * legOff;

        // 1. Check both column legs against all road carriageways
        if (!this.isColumnClearOfRoads(lx, lz, legRad, yBot, yTop)) continue;
        if (!this.isColumnClearOfRoads(rx, rz, legRad, yBot, yTop)) continue;

        // 2. Check both column legs & upper arch spandrel against all railway kinematic envelopes
        if (isBoxClearOfTracksFn) {
          if (!isBoxClearOfTracksFn(lx, lz, legRad + 0.016, yBot, yTop + 0.012, lineId)) continue;
          if (!isBoxClearOfTracksFn(rx, rz, legRad + 0.016, yBot, yTop + 0.012, lineId)) continue;
          // Upper arch vault & crosshead (`yBot + 0.55*h .. yTop`) spans across center `ux, uz`
          const archLowY = yBot + h * 0.55;
          if (!isBoxClearOfTracksFn(ux, uz, w * 0.36 + 0.014, archLowY, yTop + 0.012, lineId)) continue;
        }

        return {
          ux,
          uz,
          yTop,
          yBot,
          angle: Math.atan2(tx, tz),
          w,
          d,
          lineId
        };
      }
    }
    return null;
  }
}

/**
 * Generates evenly spaced (`~34–40 m` pitch) road-aware 3D Arched Portal Piers along any elevated span `[i0..i1]`.
 */
export function sampleViaductSpanArchedPiers({
  stakes,
  i0,
  i1,
  pitchM = 38,
  evalFrameAtStakePairFn,
  d,
  lineId,
  roadIndex,
  isBoxClearOfTracksFn,
  sampleTerrainYFn,
  outPiers
}) {
  if (!stakes || i1 <= i0) return;
  const dStart = stakes[i0].distM ?? 0;
  const dEnd = stakes[i1].distM ?? dStart;
  const spanM = dEnd - dStart;
  if (spanM < 18) return;

  let cursor = i0;
  const sampleAtD = targetD => {
    while (cursor < i1 - 1 && (stakes[cursor + 1].distM ?? 0) < targetD) cursor++;
    while (cursor > i0 && (stakes[cursor].distM ?? 0) > targetD) cursor--;
    const sA = stakes[cursor];
    const sB = stakes[Math.min(i1, cursor + 1)];
    const segLen = Math.max(1e-3, (sB.distM ?? 0) - (sA.distM ?? 0));
    const t = Math.max(0, Math.min(1, (targetD - (sA.distM ?? 0)) / segLen));
    return evalFrameAtStakePairFn(sA, sB, t, targetD);
  };

  const nBays = Math.max(2, Math.round(spanM / pitchM));
  const actualPitch = spanM / nBays;
  const endMargin = Math.min(10, actualPitch * 0.28);

  for (let k = 1; k < nBays; k++) {
    const dCenter = dStart + k * actualPitch;
    const f0 = sampleAtD(dCenter);
    if (!f0) continue;
    const resolved = roadIndex.resolveArchedPier({
      sampleAtDFn: sampleAtD,
      dCenterM: dCenter,
      dMinM: dStart + endMargin,
      dMaxM: dEnd - endMargin,
      baseW: f0.baseW,
      d,
      lineId,
      isBoxClearOfTracksFn,
      sampleTerrainYFn
    });
    if (resolved) outPiers.push(resolved);
  }
}

// ============================================================================
// 3. ROAD-RAIL CROSSING CLASSIFIER: AT-GRADE LEVEL CROSSINGS (`平交道 / 踏切`)
//    & 3D ROAD OVERPASS BRIDGES (`公跨铁立交桥`)
// ============================================================================

/**
 * Classifies all urban avenues & local streets against `trackClearGrid`:
 * - Clean Underpasses (`铁跨公`, `seg.isBridge` with girder soffit >= 2.3m above ground road): stays ground-draped.
 * - Same-Plane Level Crossings (`平交道 / 踏切`, `!seg.isBridge`, outside portal trenches, `railY - groundRoadY` in `[-0.012..+0.048]`):
 *   records exact level-crossing clusters so ground roads ramp flush to `railY - 0.00030` AND builds 3D Japanese
 *   crossing deck slabs, white stop lines, and black-yellow striped warning signals/gates!
 * - Grade-Separated Road Overpasses (`公跨铁立交桥`, cuttings, portal trenches, or low viaduct approach ramps):
 *   lifts connected road chains (`~145 m` smooth cosine vertical ramps) onto 3D concrete overpass box-girder bridges
 *   supported by 3D arched piers!
 */
export function analyzeUrbanRoadRailCrossings({
  avenues = [],
  localStreets = [],
  trackClearGrid,
  sampleTerrainYFn,
  isTerrainCutOutFn,
  worldScale = 0.01
}) {
  const queryTrackHitsAlongSeg = (ax, az, bx, bz, roadHalfW) => {
    const pad = roadHalfW + 0.05;
    const c0 = Math.floor((Math.min(ax, bx) - pad) / 0.5);
    const c1 = Math.floor((Math.max(ax, bx) + pad) / 0.5);
    const r0 = Math.floor((Math.min(az, bz) - pad) / 0.5);
    const r1 = Math.floor((Math.max(az, bz) + pad) / 0.5);
    const hits = [];
    const seenSegs = new Set();

    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const bkt = trackClearGrid.get(packGridKey(c, r));
        if (!bkt) continue;
        for (let k = 0; k < bkt.length; k++) {
          const ts = bkt[k];
          if (ts.isTunnel || seenSegs.has(ts)) continue;
          const ix = segIntersect2D(ax, az, bx, bz, ts.ax, ts.az, ts.bx, ts.bz);
          if (ix) {
            seenSegs.add(ts);
            const railY = ts.yA + (ts.yB - ts.yA) * ix.u;
            const tdx = ts.bx - ts.ax, tdz = ts.bz - ts.az;
            const tLen = Math.hypot(tdx, tdz) || 1e-4;
            const slopeU = Math.max(-0.22, Math.min(0.22, (ts.yB - ts.yA) / tLen));
            hits.push({
              tRoad: ix.t,
              ux: ix.x,
              uz: ix.z,
              railY,
              slopeU,
              isBridge: Boolean(ts.isBridge),
              halfClearU: ts.halfClearU,
              lineId: ts.lineId,
              ttx: tdx / tLen,
              ttz: tdz / tLen
            });
          }
        }
      }
    }
    hits.sort((a, b) => a.tRoad - b.tRoad);
    return hits;
  };

  // Build vertex adjacency over combined roads so overpass ramps propagate smoothly across connected street segments!
  const vertKey = (xM, zM) => `${Math.round(xM * 2)},${Math.round(zM * 2)}`;

  const processRoadClass = (segments, roadHalfW, yLift, isArterial) => {
    const n = segments.length;
    const adj = new Map();
    for (let i = 0; i < n; i++) {
      const s = segments[i];
      for (const [x, z] of [[s.x0, s.z0], [s.x1, s.z1]]) {
        const k = vertKey(x, z);
        let list = adj.get(k);
        if (!list) { list = []; adj.set(k, list); }
        list.push(i);
      }
    }

    const segNeedsOverpass = new Float32Array(n).fill(-Infinity);
    const segUnderViaduct = new Uint8Array(n);
    const segMaxRailY = new Float32Array(n).fill(-Infinity);
    const rawLevelHits = [];

    for (let i = 0; i < n; i++) {
      const s = segments[i];
      const ax = s.x0 * worldScale, az = s.z0 * worldScale;
      const bx = s.x1 * worldScale, bz = s.z1 * worldScale;
      const mx = (ax + bx) * 0.5, mz = (az + bz) * 0.5;
      const midTerrY = Math.max(0.005, sampleTerrainYFn(mx, mz));
      const midCut = isTerrainCutOutFn(mx, midTerrY + yLift, mz);

      const hits = queryTrackHitsAlongSeg(ax, az, bx, bz, roadHalfW);
      if (hits.length === 0 && !midCut) continue;

      let mustOverpass = midCut;
      let hasViaductOverhead = false;
      let maxNonBridgeRailY = -Infinity;
      let maxAnyRailY = -Infinity;

      for (let hi = 0; hi < hits.length; hi++) {
        const h = hits[hi];
        if (h.railY > maxAnyRailY) maxAnyRailY = h.railY;
        const gY = Math.max(0.005, sampleTerrainYFn(h.ux, h.uz)) + yLift;
        const cutHere = isTerrainCutOutFn(h.ux, gY, h.uz);
        const diff = h.railY - gY;

        if (h.isBridge && diff >= 0.048) {
          // Elevated railway viaduct passes cleanly overhead (`铁跨公`): never lift this street up into the viaduct!
          hasViaductOverhead = true;
        } else {
          if (h.railY > maxNonBridgeRailY) maxNonBridgeRailY = h.railY;
          if (cutHere || diff < -0.012) {
            // Track is in an earthwork/portal cutting below ground road -> road bridges OVER cutting!
            mustOverpass = true;
          } else if (diff > 0.056) {
            // High railway embankment too steep for level crossing -> road bridges OVER railway!
            mustOverpass = true;
          }
        }
      }

      if (hasViaductOverhead) {
        segUnderViaduct[i] = 1;
        mustOverpass = false;
      }
      if (maxAnyRailY > -Infinity) segMaxRailY[i] = maxAnyRailY;

      if (mustOverpass) {
        const refRailY = Number.isFinite(maxNonBridgeRailY) && maxNonBridgeRailY > -Infinity
          ? maxNonBridgeRailY
          : (midTerrY + 0.022);
        // Clear 5.0m contact wire & 6.4m catenary portal beam cleanly (+0.098 u = +7.66m above railY!)
        segNeedsOverpass[i] = Math.max(segNeedsOverpass[i], refRailY + 0.098);
      } else {
        // Group ground-track hits on this segment into clean At-Grade Level Crossings (`平交道 / 踏切`)
        const groundHits = hits.filter(h => !h.isBridge);
        if (groundHits.length > 0) {
          rawLevelHits.push({ segIdx: i, seg: s, roadHalfW, yLift, isArterial, groundHits });
        }
      }
    }

    // Propagate overpass elevation smoothly outward across connected vertices (stopping strictly before any railway underpass or other track!)
    const vertLiftY = new Map();
    const rampLenM = isArterial ? 145 : 110;
    const elevatedSegSet = new Set();

    for (let seedIdx = 0; seedIdx < n; seedIdx++) {
      const reqY = segNeedsOverpass[seedIdx];
      if (reqY <= -Infinity) continue;

      const seed = segments[seedIdx];
      elevatedSegSet.add(seedIdx);
      const q = [];
      for (const [vx, vz] of [[seed.x0, seed.z0], [seed.x1, seed.z1]]) {
        const vk = vertKey(vx, vz);
        if ((vertLiftY.get(vk) ?? -Infinity) < reqY) vertLiftY.set(vk, reqY);
        q.push({ x: vx, z: vz, distM: 0 });
      }

      const visitedV = new Map();
      while (q.length > 0) {
        const cur = q.shift();
        const ck = vertKey(cur.x, cur.z);
        if ((visitedV.get(ck) ?? Infinity) <= cur.distM) continue;
        visitedV.set(ck, cur.distM);

        const inc = adj.get(ck) || [];
        for (let ii = 0; ii < inc.length; ii++) {
          const ei = inc[ii];
          // Never propagate a sloping overpass ramp onto a segment passing under a railway viaduct or across another track!
          if (ei !== seedIdx && (segUnderViaduct[ei] || (segMaxRailY[ei] > -Infinity && segNeedsOverpass[ei] <= -Infinity))) {
            continue;
          }
          const es = segments[ei];
          const at0 = Math.hypot(es.x0 - cur.x, es.z0 - cur.z) < 1.5;
          const nxM = at0 ? es.x1 : es.x0;
          const nzM = at0 ? es.z1 : es.z0;
          const stepM = Math.hypot(nxM - cur.x, nzM - cur.z);
          const nextDist = cur.distM + stepM;
          if (cur.distM < rampLenM) {
            elevatedSegSet.add(ei);
          }
          if (nextDist < rampLenM) {
            const u = nextDist / rampLenM;
            const gNext = Math.max(0.005, sampleTerrainYFn(nxM * worldScale, nzM * worldScale)) + yLift;
            const rampFactor = 0.5 * (1 + Math.cos(Math.PI * u));
            const targetY = gNext + Math.max(0, reqY - gNext) * rampFactor;
            const nk = vertKey(nxM, nzM);
            if (targetY > (vertLiftY.get(nk) ?? -Infinity)) {
              vertLiftY.set(nk, targetY);
            }
            q.push({ x: nxM, z: nzM, distM: nextDist });
          }
        }
      }
    }

    // Partition segments into groundSegments (with level crossings!) vs overpassSegments (3D bridges!)
    const groundSegments = [];
    const overpassSegments = [];
    for (let i = 0; i < n; i++) {
      const s = segments[i];
      if (elevatedSegSet.has(i) && !segUnderViaduct[i]) {
        const k0 = vertKey(s.x0, s.z0);
        const k1 = vertKey(s.x1, s.z1);
        const g0 = Math.max(0.005, sampleTerrainYFn(s.x0 * worldScale, s.z0 * worldScale)) + yLift;
        const g1 = Math.max(0.005, sampleTerrainYFn(s.x1 * worldScale, s.z1 * worldScale)) + yLift;
        let y0 = Math.max(g0, vertLiftY.get(k0) ?? g0);
        let y1 = Math.max(g1, vertLiftY.get(k1) ?? g1);
        // Guarantee full +0.098 u clearance across the entire track-crossing span itself!
        if (segNeedsOverpass[i] > -Infinity) {
          y0 = Math.max(y0, segNeedsOverpass[i]);
          y1 = Math.max(y1, segNeedsOverpass[i]);
        }
        overpassSegments.push({ seg: s, y0, y1, g0, g1, roadHalfW, isArterial });
      } else {
        groundSegments.push(s);
      }
    }

    // Finalize deduplicated At-Grade Level Crossings (`平交道 / 踏切`) on non-elevated ground segments
    const crossings = [];
    for (let li = 0; li < rawLevelHits.length; li++) {
      const item = rawLevelHits[li];
      if (elevatedSegSet.has(item.segIdx)) continue;
      const s = item.seg;
      const ax = s.x0 * worldScale, az = s.z0 * worldScale;
      const bx = s.x1 * worldScale, bz = s.z1 * worldScale;
      const rdx = bx - ax, rdz = bz - az;
      const rLen = Math.hypot(rdx, rdz) || 1e-5;
      const rux = rdx / rLen, ruz = rdz / rLen;

      // Cluster hits along this segment within 26 m (0.26 u) into one unified multi-track level crossing!
      let cluster = [item.groundHits[0]];
      const flushCluster = cl => {
        let sumX = 0, sumZ = 0, maxRY = -Infinity;
        for (const h of cl) { sumX += h.ux; sumZ += h.uz; if (h.railY > maxRY) maxRY = h.railY; }
        const cx = sumX / cl.length;
        const cz = sumZ / cl.length;
        let minProj = 0, maxProj = 0;
        for (const h of cl) {
          const p = (h.ux - cx) * rux + (h.uz - cz) * ruz;
          if (p < minProj) minProj = p;
          if (p > maxProj) maxProj = p;
        }
        // Reject near-parallel tangential grazes (< 24 deg between road and track)
        const refH = cl[0];
        const crossSin = Math.abs(rux * refH.ttz - ruz * refH.ttx);
        if (crossSin < 0.38) return;

        const flatHalfU = Math.max(0.024, Math.max(Math.abs(minProj), Math.abs(maxProj)) + 0.020 / Math.max(0.5, crossSin));
        crossings.push({
          cx,
          cz,
          rux,
          ruz,
          rnx: -ruz,
          rnz: rux,
          ttx: refH.ttx,
          ttz: refH.ttz,
          deckY: maxRY - 0.00028, // Flush with steel rail head top, 1.3mm above gravel ballast crown!
          railY: maxRY,
          roadHalfW,
          isArterial,
          flatHalfU,
          rampU: isArterial ? 0.22 : 0.16,
          tracks: cl.map(h => ({ ux: h.ux, uz: h.uz, railY: h.railY, slopeU: h.slopeU || 0, ttx: h.ttx, ttz: h.ttz, lineId: h.lineId }))
        });
      };

      for (let hi = 1; hi < item.groundHits.length; hi++) {
        const prev = cluster[cluster.length - 1];
        const cur = item.groundHits[hi];
        if (Math.hypot(cur.ux - prev.ux, cur.uz - prev.uz) <= 0.26) {
          cluster.push(cur);
        } else {
          flushCluster(cluster);
          cluster = [cur];
        }
      }
      flushCluster(cluster);
    }

    return { groundSegments, overpassSegments, crossings };
  };

  const aveRes = processRoadClass(avenues, 0.044, 0.024, true);
  const locRes = processRoadClass(localStreets, 0.026, 0.018, false);

  // Deduplicate crossings within 9m (e.g. split road vertex right on a track)
  const allCrossings = [];
  const crossCellU = 0.5;
  const crossGrid = new Map();

  for (const cr of [...aveRes.crossings, ...locRes.crossings]) {
    const gc = Math.floor(cr.cx / crossCellU);
    const gr = Math.floor(cr.cz / crossCellU);
    let dup = false;
    for (let dr = -1; dr <= 1 && !dup; dr++) {
      for (let dc = -1; dc <= 1 && !dup; dc++) {
        const bkt = crossGrid.get(packGridKey(gc + dc, gr + dr));
        if (!bkt) continue;
        for (const o of bkt) {
          if (Math.hypot(o.cx - cr.cx, o.cz - cr.cz) < 0.095) {
            dup = true;
            break;
          }
        }
      }
    }
    if (dup) continue;
    allCrossings.push(cr);

    const reach = cr.flatHalfU + cr.rampU + cr.roadHalfW + 0.06;
    const c0 = Math.floor((cr.cx - reach) / crossCellU);
    const c1 = Math.floor((cr.cx + reach) / crossCellU);
    const r0 = Math.floor((cr.cz - reach) / crossCellU);
    const r1 = Math.floor((cr.cz + reach) / crossCellU);
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const k = packGridKey(c, r);
        let bkt = crossGrid.get(k);
        if (!bkt) { bkt = []; crossGrid.set(k, bkt); }
        bkt.push(cr);
      }
    }
  }

  /**
   * Evaluates exact ground-road elevation at `(ux, uz)` with smooth cosine level-crossing ramps (`平交道坡道`)
   * up to `deckY = railY - 0.00028` so roads NEVER dive underneath gravel ballast or float above steel rails!
   */
  const evalGroundRoadY = (ux, uz, yLift, liftScale = 1.0) => {
    const baseY = Math.max(0.005, sampleTerrainYFn(ux, uz)) + yLift;
    const bkt = crossGrid.get(packGridKey(Math.floor(ux / crossCellU), Math.floor(uz / crossCellU)));
    if (!bkt) return baseY;

    let bestY = baseY;
    let bestWeight = 0;
    for (let i = 0; i < bkt.length; i++) {
      const cr = bkt[i];
      const dx = ux - cr.cx, dz = uz - cr.cz;
      const lat = Math.abs(dx * cr.rnx + dz * cr.rnz);
      if (lat > cr.roadHalfW + 0.032) continue;
      const along = Math.abs(dx * cr.rux + dz * cr.ruz);
      if (along > cr.flatHalfU + cr.rampU) continue;

      const wAlong = along <= cr.flatHalfU
        ? 1.0
        : 0.5 * (1 + Math.cos((Math.PI * (along - cr.flatHalfU)) / cr.rampU));

      let localRailY = cr.railY;
      if (cr.tracks && cr.tracks.length > 0) {
        let wSum = 0;
        let rySum = 0;
        let minNearRY = Infinity;
        for (let ti = 0; ti < cr.tracks.length; ti++) {
          const tk = cr.tracks[ti];
          const tdx = ux - tk.ux, tdz = uz - tk.uz;
          const alongTk = Math.max(-0.08, Math.min(0.08, tdx * tk.ttx + tdz * tk.ttz));
          const tkYHere = tk.railY + alongTk * (tk.slopeU || 0);
          const tnx = -tk.ttz, tnz = tk.ttx;
          const latDist = Math.abs(tdx * tnx + tdz * tnz);
          if (latDist < 0.024 && tkYHere < minNearRY) minNearRY = tkYHere;
          const w = 1.0 / (latDist * latDist + 0.00008);
          wSum += w;
          rySum += tkYHere * w;
        }
        localRailY = wSum > 0 ? rySum / wSum : cr.railY;
        if (minNearRY < Infinity) {
          localRailY = Math.min(localRailY, minNearRY + 0.0015);
        }
      }
      const targetDeckY = (localRailY - 0.00028) - (1.0 - liftScale) * 0.00035;
      if (wAlong > bestWeight) {
        bestWeight = wAlong;
        bestY = baseY + (targetDeckY - baseY) * wAlong;
      }
    }
    return bestY;
  };

  const isNearLevelCrossing = (x0U, z0U, x1U, z1U) => {
    const c0 = Math.floor((Math.min(x0U, x1U) - 0.08) / crossCellU);
    const c1 = Math.floor((Math.max(x0U, x1U) + 0.08) / crossCellU);
    const r0 = Math.floor((Math.min(z0U, z1U) - 0.08) / crossCellU);
    const r1 = Math.floor((Math.max(z0U, z1U) + 0.08) / crossCellU);
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        if (crossGrid.has(packGridKey(c, r))) return true;
      }
    }
    return false;
  };

  return {
    avenueGroundSegs: aveRes.groundSegments,
    avenueOverpassSegs: aveRes.overpassSegments,
    localGroundSegs: locRes.groundSegments,
    localOverpassSegs: locRes.overpassSegments,
    levelCrossings: allCrossings,
    evalGroundRoadY,
    isNearLevelCrossing
  };
}

// ============================================================================
// 4. 3D ROAD OVERPASS BRIDGE DECKS, PARAPETS & ARCHED PIERS (`公跨铁立交桥`)
// ============================================================================

/**
 * Builds merged 3D Concrete Overpass Bridge Box-Girders, Asphalt Roadways, Curbs & Concrete Side Parapets
 * for elevated urban road overpasses (`overpassSegments`) and elevated national highway bridge spans (`highwayBridgeRuns`),
 * plus populates `outPiers` with road-aware & track-clear 3D Arched Overpass Piers!
 */
export function build3DRoadOverpassesAndPiers({
  overpassSegments = [],
  highwayBridgeRuns = [],
  roadIndex,
  isBoxClearOfTracksFn,
  sampleTerrainYFn,
  worldScale = 0.01
}) {
  const pos = [];
  const norm = [];
  const col = [];
  const piers = [];

  const cAsphaltAve = new THREE.Color(0x586068);
  const cAsphaltHwy = new THREE.Color(0x4d555e);
  const cAsphaltLoc = new THREE.Color(0x70777e);
  const cCurb = new THREE.Color(0xd5dce2);
  const cGirder = new THREE.Color(0xc2cad1);
  const cParapet = new THREE.Color(0xd9e0e6);

  const emitBridgeSubQuad = (ax, az, ay, bx, bz, by, nx, nz, roadHalfW, girderThick, parapetH, cRoad, emitStartCap, emitEndCap) => {
    const curbW = 0.0055;
    const deckHalfW = roadHalfW + curbW;
    const botA = ay - girderThick;
    const botB = by - girderThick;
    const parTopA = ay + parapetH;
    const parTopB = by + parapetH;

    // 1. Asphalt roadway surface (+Y)
    pushQuad(
      pos, norm, col,
      [ax - nx * roadHalfW, ay, az - nz * roadHalfW],
      [bx - nx * roadHalfW, by, bz - nz * roadHalfW],
      [bx + nx * roadHalfW, by, bz + nz * roadHalfW],
      [ax + nx * roadHalfW, ay, az + nz * roadHalfW],
      0, 1, 0, cRoad.r, cRoad.g, cRoad.b
    );

    // 2. Left & Right Concrete Parapet Walls (top, inner face, outer girder+parapet fascia) & Box-Girder Soffit
    for (const s of [-1, 1]) {
      const wIn = s * roadHalfW;
      const wOut = s * deckHalfW;
      // Top of parapet
      const pA0 = [ax + nx * Math.min(wIn, wOut), parTopA, az + nz * Math.min(wIn, wOut)];
      const pB0 = [bx + nx * Math.min(wIn, wOut), parTopB, bz + nz * Math.min(wIn, wOut)];
      const pB1 = [bx + nx * Math.max(wIn, wOut), parTopB, bz + nz * Math.max(wIn, wOut)];
      const pA1 = [ax + nx * Math.max(wIn, wOut), parTopA, az + nz * Math.max(wIn, wOut)];
      pushQuad(pos, norm, col, pA0, pB0, pB1, pA1, 0, 1, 0, cParapet.r, cParapet.g, cParapet.b);

      // Inner parapet curb face
      pushQuad(
        pos, norm, col,
        [ax + nx * wIn, ay, az + nz * wIn],
        [bx + nx * wIn, by, bz + nz * wIn],
        [bx + nx * wIn, parTopB, bz + nz * wIn],
        [ax + nx * wIn, parTopA, az + nz * wIn],
        -nx * s, 0, -nz * s, cCurb.r, cCurb.g, cCurb.b
      );

      // Outer full-depth box-girder + parapet fascia
      pushQuad(
        pos, norm, col,
        [ax + nx * wOut, botA, az + nz * wOut],
        [bx + nx * wOut, botB, bz + nz * wOut],
        [bx + nx * wOut, parTopB, bz + nz * wOut],
        [ax + nx * wOut, parTopA, az + nz * wOut],
        nx * s, 0, nz * s, cGirder.r, cGirder.g, cGirder.b
      );
    }

    // Underside box-girder soffit (-Y)
    pushQuad(
      pos, norm, col,
      [ax - nx * deckHalfW, botA, az - nz * deckHalfW],
      [ax + nx * deckHalfW, botA, az + nz * deckHalfW],
      [bx + nx * deckHalfW, botB, bz + nz * deckHalfW],
      [bx - nx * deckHalfW, botB, bz - nz * deckHalfW],
      0, -1, 0, cGirder.r * 0.88, cGirder.g * 0.88, cGirder.b * 0.88
    );

    const dx = bx - ax, dz = bz - az;
    const dl = Math.hypot(dx, dz) || 1;
    const tx = dx / dl, tz = dz / dl;
    if (emitStartCap) {
      pushQuad(
        pos, norm, col,
        [ax - nx * deckHalfW, botA, az - nz * deckHalfW],
        [ax + nx * deckHalfW, botA, az + nz * deckHalfW],
        [ax + nx * deckHalfW, ay, az + nz * deckHalfW],
        [ax - nx * deckHalfW, ay, az - nz * deckHalfW],
        -tx, 0, -tz, cGirder.r, cGirder.g, cGirder.b
      );
    }
    if (emitEndCap) {
      pushQuad(
        pos, norm, col,
        [bx - nx * deckHalfW, botB, bz - nz * deckHalfW],
        [bx - nx * deckHalfW, by, bz - nz * deckHalfW],
        [bx + nx * deckHalfW, by, bz + nz * deckHalfW],
        [bx + nx * deckHalfW, botB, bz + nz * deckHalfW],
        tx, 0, tz, cGirder.r, cGirder.g, cGirder.b
      );
    }
  };

  // 1. Urban Avenue & Local Street Overpass Bridges
  for (let i = 0; i < overpassSegments.length; i++) {
    const ov = overpassSegments[i];
    const s = ov.seg;
    const ax = s.x0 * worldScale, az = s.z0 * worldScale;
    const bx = s.x1 * worldScale, bz = s.z1 * worldScale;
    const dx = bx - ax, dz = bz - az;
    const lenU = Math.hypot(dx, dz);
    if (lenU < 1e-4) continue;
    const tx = dx / lenU, tz = dz / lenU;
    const nx = -tz, nz = tx;

    const lenM = lenU / worldScale;
    const subs = Math.max(1, Math.min(12, Math.ceil(lenM / 12)));
    const girderThick = ov.isArterial ? 0.018 : 0.015;
    const parapetH = ov.isArterial ? 0.011 : 0.009;
    const cRoad = ov.isArterial ? cAsphaltAve : cAsphaltLoc;
    const deckFullW = (ov.roadHalfW + 0.0055) * 1.94;

    for (let k = 0; k < subs; k++) {
      const t0 = k / subs, t1 = (k + 1) / subs;
      const x0 = ax + dx * t0, z0 = az + dz * t0;
      const x1 = ax + dx * t1, z1 = az + dz * t1;
      const y0 = ov.y0 + (ov.y1 - ov.y0) * t0;
      const y1 = ov.y0 + (ov.y1 - ov.y0) * t1;
      if (
        isBoxClearOfTracksFn &&
        !isBoxClearOfTracksFn((x0 + x1) * 0.5, (z0 + z1) * 0.5, ov.roadHalfW + 0.016, Math.min(y0, y1) - girderThick - 0.004, Math.max(y0, y1) + parapetH + 0.004)
      ) {
        continue;
      }
      emitBridgeSubQuad(x0, z0, y0, x1, z1, y1, nx, nz, ov.roadHalfW, girderThick, parapetH, cRoad, k === 0, k === subs - 1);
    }

    // Place 3D Arched Overpass Piers every ~32m where bridge deck clears ground by >= 2.6m (0.034 u)
    const nPiers = Math.max(1, Math.round(lenM / 32));
    for (let pk = 1; pk <= nPiers; pk++) {
      const frac = nPiers === 1 ? 0.5 : pk / (nPiers + 1);
      const dM = frac * lenM;
      const sampleFn = candM => {
        const u = Math.max(0.05, Math.min(0.95, candM / Math.max(1, lenM)));
        const px = ax + dx * u;
        const pz = az + dz * u;
        const py = ov.y0 + (ov.y1 - ov.y0) * u;
        return { ux: px, uz: pz, yTop: py - girderThick + 0.002, tx, tz, baseW: deckFullW };
      };
      const resolved = roadIndex.resolveArchedPier({
        sampleAtDFn: sampleFn,
        dCenterM: dM,
        dMinM: 2,
        dMaxM: Math.max(3, lenM - 2),
        baseW: deckFullW,
        d: 0.030,
        lineId: '__road_overpass__',
        isBoxClearOfTracksFn,
        sampleTerrainYFn
      });
      if (resolved) piers.push(resolved);
    }
  }

  // 2. Intercity National Highway Elevated Overpass Spans (3D box-girder + parapets + dense 34m arched piers)
  for (let hi = 0; hi < highwayBridgeRuns.length; hi++) {
    const run = highwayBridgeRuns[hi];
    const { stakes, i0, i1, roadHalfW = 0.058, sampleYFn } = run;
    if (!stakes || i1 <= i0) continue;
    const girderThick = 0.022;
    const parapetH = 0.012;
    const deckFullW = (roadHalfW + 0.006) * 1.95;

    for (let i = i0; i < i1; i++) {
      const a = stakes[i], b = stakes[i + 1];
      const ax = a.x * worldScale, az = a.z * worldScale;
      const bx = b.x * worldScale, bz = b.z * worldScale;
      const dx = bx - ax, dz = bz - az;
      const dl = Math.hypot(dx, dz) || 1e-4;
      const nx = -dz / dl, nz = dx / dl;
      const ay = sampleYFn(a);
      const by = sampleYFn(b);
      emitBridgeSubQuad(ax, az, ay, bx, bz, by, nx, nz, roadHalfW, girderThick, parapetH, cAsphaltHwy, i === i0, i === i1 - 1);
    }

    sampleViaductSpanArchedPiers({
      stakes,
      i0,
      i1,
      pitchM: 34,
      evalFrameAtStakePairFn: (sA, sB, t) => {
        const ux = (sA.x + (sB.x - sA.x) * t) * worldScale;
        const uz = (sA.z + (sB.z - sA.z) * t) * worldScale;
        const yRoad = sampleYFn(sA) * (1 - t) + sampleYFn(sB) * t;
        let tx = sA.tx + (sB.tx - sA.tx) * t;
        let tz = sA.tz + (sB.tz - sA.tz) * t;
        const tl = Math.hypot(tx, tz) || 1;
        return { ux, uz, yTop: yRoad - girderThick + 0.002, tx: tx / tl, tz: tz / tl, baseW: deckFullW };
      },
      d: 0.034,
      lineId: '__highway__',
      roadIndex,
      isBoxClearOfTracksFn,
      sampleTerrainYFn,
      outPiers: piers
    });
  }

  let bridgeMesh = null;
  if (pos.length > 0) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.computeBoundingSphere();
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
    bridgeMesh = new THREE.Mesh(geo, mat);
    bridgeMesh.renderOrder = 10;
  }

  return { bridgeMesh, piers };
}

// ============================================================================
// 5. 3D JAPANESE AT-GRADE LEVEL CROSSINGS (`踏切 / 平交道`)
// ============================================================================

/**
 * Builds 3D Japanese Railway Level Crossing (`踏切 / 平交道`) geometry into `TrackDetailChunkSystem`:
 * - Flush dark-grey rubber/concrete Anti-Skid Gauge & Shoulder Crossing Slabs (`踏切渡り板`) tucked cleanly
 *   between and outside the dual 3D steel rails so car wheels cross 100% level while steel rail heads glint through!
 * - Crisp White Stop Lines (`停止線`) & Yellow Crossing Edge Warnings across both road approaches!
 * - Iconic Japanese Black-and-Yellow Striped Warning Posts (`踏切警報機`), `✕` St. Andrew's Crossbucks (`踏切警標`),
 *   Twin Red Flashing Lamps (`警報灯`), and Barrier Gate Mechanisms (`遮断機`) placed strictly outside BOTH
 *   `_isBoxClearOfTracks` AND the road carriageway!
 */
export function addLevelCrossings3DToTrackChunks({
  levelCrossings = [],
  trackDetailSystem,
  evalGroundRoadY = null,
  isBoxClearOfTracksFn
}) {
  if (!trackDetailSystem || levelCrossings.length === 0) return;

  const cRubber = new THREE.Color(0x50575f);
  const cConcrete = new THREE.Color(0xc5ccd3);
  const cStopWhite = new THREE.Color(0xf4f7fa);
  const cYellow = new THREE.Color(0xf5c211);
  const cBlack = new THREE.Color(0x202428);
  const cRedLamp = new THREE.Color(0xff2e24);
  const cCrossWhite = new THREE.Color(0xf2f4f7);
  const cBoxGrey = new THREE.Color(0xd2d8de);

  for (let i = 0; i < levelCrossings.length; i++) {
    const cr = levelCrossings[i];
    const ch = trackDetailSystem._getChunk(cr.cx, cr.railY, cr.cz);
    const pos = ch.infraPos, norm = ch.infraNorm, col = ch.infraCol;
    const gPos = ch.glowPos, gNorm = ch.glowNorm, gCol = ch.glowCol;

    // 1. Per-track grade-sloped between-rail gauge plank (`[-0.0054 .. +0.0054]`, inside +-0.00735 steel rails!)
    //    & outer flangeway shoulder concrete aprons tilting smoothly along `tk.slopeU` so hillside crossings stay 100% flush!
    const pushSlopedPlank = (cx, cz, tx, tz, nx, nz, d0, d1, w0, w1, y0Mid, y1Mid, slopeU, cObj) => {
      const r = cObj.r, g = cObj.g, b = cObj.b;
      const pt = (d, w, yMid) => [cx + tx * d + nx * w, yMid + d * slopeU, cz + tz * d + nz * w];
      const bFL = pt(d1, w0, y0Mid), bFR = pt(d1, w1, y0Mid), bBR = pt(d0, w1, y0Mid), bBL = pt(d0, w0, y0Mid);
      const tFL = pt(d1, w0, y1Mid), tFR = pt(d1, w1, y1Mid), tBR = pt(d0, w1, y1Mid), tBL = pt(d0, w0, y1Mid);
      pushQuad(pos, norm, col, bFL, bFR, tFR, tFL, tx, 0, tz, r, g, b);
      pushQuad(pos, norm, col, bFR, bBR, tBR, tFR, nx, 0, nz, r, g, b);
      pushQuad(pos, norm, col, bBR, bBL, tBL, tBR, -tx, 0, -tz, r, g, b);
      pushQuad(pos, norm, col, bBL, bFL, tFL, tBL, -nx, 0, -nz, r, g, b);
      pushQuad(pos, norm, col, tBL, tFL, tFR, tBR, 0, 1, 0, r, g, b);
    };
    const crossLenAlongTrack = (cr.roadHalfW * 2 + 0.012);
    for (let ti = 0; ti < cr.tracks.length; ti++) {
      const tk = cr.tracks[ti];
      const tnx = -tk.ttz, tnz = tk.ttx;
      const ySlabTop = tk.railY - 0.00018;
      const ySlabBot = tk.railY - 0.0035;
      const halfL = crossLenAlongTrack * 0.5;
      const slopeU = tk.slopeU || 0;

      pushSlopedPlank(
        tk.ux, tk.uz, tk.ttx, tk.ttz, tnx, tnz,
        -halfL, +halfL, -0.0054, +0.0054,
        ySlabBot, ySlabTop, slopeU, cRubber
      );
      for (const s of [-1, 1]) {
        pushSlopedPlank(
          tk.ux, tk.uz, tk.ttx, tk.ttz, tnx, tnz,
          -halfL, +halfL,
          Math.min(s * 0.0086, s * 0.0140),
          Math.max(s * 0.0086, s * 0.0140),
          ySlabBot, ySlabTop - 0.00008, slopeU, cConcrete
        );
      }
    }

    // 2. White Road Stop Lines (`停止線`) & Yellow Crossing Caution Strips on both road approaches
    const roadLift = cr.isArterial ? 0.024 : 0.018;
    for (const sApproach of [-1, 1]) {
      const ftx = -cr.rux * sApproach; // facing toward the crossing
      const ftz = -cr.ruz * sApproach;
      const fnx = -ftz; // +fn is right lane, -fn is left approaching lane!
      const fnz = ftx;

      for (const extraStop of [0.016, 0.028, 0.042, 0.056]) {
        const stopDistU = cr.flatHalfU + extraStop;
        const sx = cr.cx + cr.rux * (sApproach * stopDistU);
        const sz = cr.cz + cr.ruz * (sApproach * stopDistU);
        const yRoad = evalGroundRoadY ? evalGroundRoadY(sx, sz, roadLift, 1.0) : cr.deckY;
        const yLine = yRoad + 0.0007;
        if (!isBoxClearOfTracksFn || isBoxClearOfTracksFn(sx, sz, cr.roadHalfW + 0.014, yLine - 0.008, yLine + 0.015)) {
          // Crisp white stop line across left-hand approaching lane (`-roadHalfW*0.92 .. -0.002`) + full-width yellow caution bar
          pushOrientedBox(
            pos, norm, col,
            sx, sz, ftx, ftz, fnx, fnz,
            -0.0026, +0.0026, -cr.roadHalfW * 0.92, -0.0015,
            yRoad - 0.0012, yLine, cStopWhite, true
          );
          pushOrientedBox(
            pos, norm, col,
            sx + ftx * 0.007, sz + ftz * 0.007, ftx, ftz, fnx, fnz,
            -0.0015, +0.0015, -cr.roadHalfW * 0.92, +cr.roadHalfW * 0.92,
            yRoad - 0.0012, yLine - 0.0001, cYellow, true
          );
          break;
        }
      }

      // 3. Japanese Black-and-Yellow Striped Crossing Signal & Barrier Unit (`踏切警報機・遮断機`)
      //    Placed on the left roadside curb of each approach, stepping back cleanly on oblique crossings!
      const postW = -(cr.roadHalfW + 0.0105);
      let px = 0, pz = 0, yPostBase = cr.deckY, placedPost = false;
      for (const extraPost of [0.020, 0.032, 0.046, 0.060, 0.076]) {
        const postDistU = cr.flatHalfU + extraPost;
        const candX = cr.cx + cr.rux * (sApproach * postDistU) + fnx * postW;
        const candZ = cr.cz + cr.ruz * (sApproach * postDistU) + fnz * postW;
        const candY = evalGroundRoadY ? evalGroundRoadY(candX, candZ, roadLift, 1.0) : cr.deckY;
        if (!isBoxClearOfTracksFn || isBoxClearOfTracksFn(candX, candZ, 0.014, candY - 0.010, candY + 0.060)) {
          px = candX; pz = candZ; yPostBase = candY; placedPost = true;
          break;
        }
      }
      if (!placedPost) continue;

      // Alternating Black & Yellow striped mast (6 bands, 4.2m tall)
      const bands = 6;
      for (let b = 0; b < bands; b++) {
        const yb0 = yPostBase - 0.003 + (0.042 * b) / bands;
        const yb1 = yPostBase - 0.003 + (0.042 * (b + 1)) / bands;
        pushOrientedBox(
          pos, norm, col,
          px, pz, ftx, ftz, fnx, fnz,
          -0.0014, +0.0014, -0.0014, +0.0014,
          yb0, yb1, b % 2 === 0 ? cYellow : cBlack, true
        );
      }

      // Gate mechanism box (`遮断機本体`) + Upright Black-Yellow Striped Barrier Boom (`遮断かん`)
      pushOrientedBox(
        pos, norm, col,
        px, pz, ftx, ftz, fnx, fnz,
        -0.0036, +0.0036, -0.0038, +0.0024,
        yPostBase - 0.003, yPostBase + 0.012, cYellow, true
      );
      for (let bb = 0; bb < 5; bb++) {
        const by0 = yPostBase + 0.012 + (0.036 * bb) / 5;
        const by1 = yPostBase + 0.012 + (0.036 * (bb + 1)) / 5;
        pushOrientedBox(
          pos, norm, col,
          px, pz, ftx, ftz, fnx, fnz,
          -0.0009, +0.0009, +0.0016, +0.0032,
          by0, by1, bb % 2 === 0 ? cYellow : cBlack, true
        );
      }

      // Twin Red Warning Lamp Bar (`警報灯`) facing approaching cars (-ftx, -ftz)!
      const yLamp = yPostBase + 0.0275;
      pushOrientedBox(
        pos, norm, col,
        px, pz, ftx, ftz, fnx, fnz,
        -0.0016, +0.0016, -0.0052, +0.0052,
        yLamp - 0.0017, yLamp + 0.0017, cBlack, false
      );
      for (const ls of [-0.0031, +0.0031]) {
        pushOrientedBox(
          gPos, gNorm, gCol,
          px, pz, ftx, ftz, fnx, fnz,
          -0.0024, +0.0024, ls - 0.0015, ls + 0.0015,
          yLamp - 0.0015, yLamp + 0.0015, cRedLamp, false
        );
      }
      // Japanese Yellow/Black `✕` Crossbuck Sign (`踏切警標`) above lamps
      const yCross = yPostBase + 0.0375;
      pushOrientedBox(
        pos, norm, col,
        px, pz, ftx, ftz, fnx, fnz,
        -0.0011, +0.0011, -0.0052, +0.0052,
        yCross - 0.0013, yCross + 0.0013, cYellow, false
      );
      pushOrientedBox(
        pos, norm, col,
        px, pz, ftx, ftz, fnx, fnz,
        -0.0012, +0.0012, -0.0014, +0.0014,
        yCross - 0.0048, yCross + 0.0048, cCrossWhite, false
      );
    }
  }
}

// ============================================================================
// 6. SMOOTH 3D AUTOMOBILE TRAFFIC SYSTEM (`汽车运行系统`)
// ============================================================================

function buildUnitAutomobileGeometry() {
  const pos = [];
  const norm = [];
  const col = [];

  // White = multiplied by per-instance car paint color; dark grey = tires & glass cabin
  const cBody = new THREE.Color(0xffffff);
  const cGlass = new THREE.Color(0x2a3642);
  const cTire = new THREE.Color(0x1e2226);
  const cHead = new THREE.Color(0xfff6d6);
  const cTail = new THREE.Color(0xe03228);

  // Normalized car dimensions: X in [-0.5..+0.5] (width 1.0), Y in [0..1.0] (height 1.0), Z in [-0.5..+0.5] (length 1.0, +Z forward)
  // Lower body hull
  pushBox(pos, norm, col, -0.48, +0.48, 0.16, 0.56, -0.50, +0.50, cBody, cBody, false);
  // Upper greenhouse cabin (tinted windows on sides/front/rear, body-colored roof!)
  pushBox(pos, norm, col, -0.42, +0.42, 0.56, 0.96, -0.26, +0.24, cBody, cGlass, true);
  // Four tires
  for (const sx of [-1, 1]) {
    for (const sz of [-0.31, +0.31]) {
      const x0 = sx < 0 ? -0.51 : +0.36;
      const x1 = sx < 0 ? -0.36 : +0.51;
      pushBox(pos, norm, col, x0, x1, 0.0, 0.24, sz - 0.11, sz + 0.11, cTire, cTire, false);
    }
  }
  // Headlights (+Z) & Taillights (-Z)
  for (const sx of [-0.32, +0.32]) {
    pushBox(pos, norm, col, sx - 0.10, sx + 0.10, 0.30, 0.44, +0.48, +0.515, cHead, cHead, true);
    pushBox(pos, norm, col, sx - 0.11, sx + 0.11, 0.32, 0.45, -0.515, -0.48, cTail, cTail, true);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.computeBoundingSphere();
  return geo;
}

export class RoadTrafficSystem {
  constructor({ worldScale = 0.01 } = {}) {
    this.worldScale = worldScale;
    this.routes = [];
    this.vehicles = [];
    this.instMesh = null;
    this._dummy = new THREE.Object3D();
    this._geo = null;
    this._mat = null;
  }

  dispose() {
    if (this.instMesh) {
      if (this.instMesh.parent) this.instMesh.parent.remove(this.instMesh);
      this._mat?.dispose();
      this._geo?.dispose();
    }
    this.instMesh = null;
    this.routes = [];
    this.vehicles = [];
  }

  /**
   * Builds smooth 3D road traffic routes along National Highways + Stitched Urban Arterial Avenue Corridors,
   * strictly following 3D overpass bridges, ground underpasses beneath arched viaduct piers, and level crossings!
   */
  build({
    highwayPolylines = [],
    avenueGroundSegs = [],
    avenueOverpassSegs = [],
    levelCrossings = [],
    evalGroundRoadY,
    parentGroup
  }) {
    this.dispose();
    const ws = this.worldScale;
    const routes = [];

    const addPolylineRoute = (pts3D, laneOffsetU, speedMps, isHighway) => {
      if (pts3D.length < 2) return;
      const cumM = new Float32Array(pts3D.length);
      let totalM = 0;
      for (let i = 1; i < pts3D.length; i++) {
        totalM += Math.hypot(pts3D[i].ux - pts3D[i - 1].ux, pts3D[i].uz - pts3D[i - 1].uz) / ws;
        cumM[i] = totalM;
      }
      if (totalM < 240) return;

      // Locate any at-grade level crossings along this route so cars stop at white stop lines when trains pass!
      const routeCrossings = [];
      if (!isHighway && levelCrossings.length > 0) {
        for (let i = 0; i < pts3D.length - 1; i++) {
          const A = pts3D[i], B = pts3D[i + 1];
          for (let ci = 0; ci < levelCrossings.length; ci++) {
            const cr = levelCrossings[ci];
            if (Math.abs(cr.cx - (A.ux + B.ux) * 0.5) > 0.45 || Math.abs(cr.cz - (A.uz + B.uz) * 0.5) > 0.45) continue;
            const hit = pointToSegDist2D(cr.cx, cr.cz, A.ux, A.uz, B.ux, B.uz);
            if (hit.dist < 0.045) {
              const sM = cumM[i] + (cumM[i + 1] - cumM[i]) * hit.t;
              const stopHalfM = (cr.flatHalfU + 0.024) / ws;
              if (!routeCrossings.some(rc => Math.abs(rc.sM - sM) < 28)) {
                routeCrossings.push({ sM, stopHalfM, ux: cr.cx, uz: cr.cz, railY: cr.railY });
              }
            }
          }
        }
      }

      routes.push({ pts: pts3D, cumM, totalM, laneOffsetU, baseSpeedMps: speedMps, isHighway, routeCrossings });
    };

    // 1. All 16 Intercity National Highways (including 3D highway-over-rail overpasses!)
    for (let hi = 0; hi < highwayPolylines.length; hi++) {
      const pts = highwayPolylines[hi];
      if (pts && pts.length >= 2) {
        addPolylineRoute(pts, 0.022, 23.5, true);
      }
    }

    // 2. Stitch longest continuous Urban Arterial Avenue corridors (ground + 3D avenue overpasses seamlessly!)
    const allAveEdges = [];
    for (let i = 0; i < avenueGroundSegs.length; i++) {
      const s = avenueGroundSegs[i];
      allAveEdges.push({ s, ov: null });
    }
    for (let i = 0; i < avenueOverpassSegs.length; i++) {
      const ov = avenueOverpassSegs[i];
      allAveEdges.push({ s: ov.seg, ov });
    }

    const vKey = (x, z) => `${Math.round(x * 2)},${Math.round(z * 2)}`;
    const adj = new Map();
    for (let i = 0; i < allAveEdges.length; i++) {
      const { s } = allAveEdges[i];
      for (const [x, z, endIdx] of [[s.x0, s.z0, 0], [s.x1, s.z1, 1]]) {
        const k = vKey(x, z);
        let b = adj.get(k);
        if (!b) { b = []; adj.set(k, b); }
        b.push({ edgeIdx: i, endIdx });
      }
    }

    const used = new Uint8Array(allAveEdges.length);
    const stitchedChains = [];
    for (let i = 0; i < allAveEdges.length; i++) {
      if (used[i]) continue;
      used[i] = 1;
      const e0 = allAveEdges[i];
      const chain = [{ edge: e0, rev: false }];

      // Extend forward cleanly preferring straightest continuation
      const extend = atTail => {
        for (let step = 0; step < 65; step++) {
          const tip = atTail ? chain[chain.length - 1] : chain[0];
          const sTip = tip.edge.s;
          const curX = atTail ? (tip.rev ? sTip.x0 : sTip.x1) : (tip.rev ? sTip.x1 : sTip.x0);
          const curZ = atTail ? (tip.rev ? sTip.z0 : sTip.z1) : (tip.rev ? sTip.z1 : sTip.z0);
          const prevX = atTail ? (tip.rev ? sTip.x1 : sTip.x0) : (tip.rev ? sTip.x0 : sTip.x1);
          const prevZ = atTail ? (tip.rev ? sTip.z1 : sTip.z0) : (tip.rev ? sTip.z0 : sTip.z1);
          const dx0 = curX - prevX, dz0 = curZ - prevZ;
          const l0 = Math.hypot(dx0, dz0) || 1;

          const cands = adj.get(vKey(curX, curZ)) || [];
          let best = null, bestDot = 0.35;
          for (let ci = 0; ci < cands.length; ci++) {
            const c = cands[ci];
            if (used[c.edgeIdx]) continue;
            const cs = allAveEdges[c.edgeIdx].s;
            const nx = c.endIdx === 0 ? cs.x1 : cs.x0;
            const nz = c.endIdx === 0 ? cs.z1 : cs.z0;
            const dx1 = nx - curX, dz1 = nz - curZ;
            const l1 = Math.hypot(dx1, dz1) || 1;
            const dot = (dx0 * dx1 + dz0 * dz1) / (l0 * l1);
            if (dot > bestDot) {
              bestDot = dot;
              best = { edgeIdx: c.edgeIdx, rev: atTail ? (c.endIdx === 1) : (c.endIdx === 0) };
            }
          }
          if (!best) break;
          used[best.edgeIdx] = 1;
          if (atTail) chain.push({ edge: allAveEdges[best.edgeIdx], rev: best.rev });
          else chain.unshift({ edge: allAveEdges[best.edgeIdx], rev: best.rev });
        }
      };
      extend(true);
      extend(false);

      let approxM = 0;
      for (let k = 0; k < chain.length; k++) {
        const s = chain[k].edge.s;
        approxM += Math.hypot(s.x1 - s.x0, s.z1 - s.z0);
      }
      if (approxM >= 320) stitchedChains.push({ chain, approxM });
    }

    stitchedChains.sort((a, b) => b.approxM - a.approxM);
    const maxAveRoutes = Math.min(135, stitchedChains.length);

    for (let ci = 0; ci < maxAveRoutes; ci++) {
      const { chain } = stitchedChains[ci];
      const pts3D = [];
      for (let k = 0; k < chain.length; k++) {
        const { edge, rev } = chain[k];
        const s = edge.s;
        const xA = (rev ? s.x1 : s.x0) * ws, zA = (rev ? s.z1 : s.z0) * ws;
        const xB = (rev ? s.x0 : s.x1) * ws, zB = (rev ? s.z0 : s.z1) * ws;
        const segM = Math.hypot(xB - xA, zB - zA) / ws;
        const subs = Math.max(1, Math.min(8, Math.ceil(segM / 8)));
        for (let sub = (k === 0 ? 0 : 1); sub <= subs; sub++) {
          const t = sub / subs;
          const ux = xA + (xB - xA) * t;
          const uz = zA + (zB - zA) * t;
          let uy;
          if (edge.ov) {
            const yStart = rev ? edge.ov.y1 : edge.ov.y0;
            const yEnd = rev ? edge.ov.y0 : edge.ov.y1;
            uy = yStart + (yEnd - yStart) * t;
          } else {
            uy = evalGroundRoadY(ux, uz, 0.024, 1.0);
          }
          pts3D.push({ ux, uy, uz });
        }
      }
      addPolylineRoute(pts3D, 0.015, 13.8, false);
    }

    this.routes = routes;

    // 3. Spawn ~1,600 balanced left-hand-traffic vehicles across routes, strictly outside level-crossing tracks at t=0!
    const PALETTE = [
      0xf4f6f8, 0xdbe2e9, 0x2b343d, 0x3b6ea5, 0xc83e37,
      0xe6b422, 0x4f796b, 0x76828e, 0xf0ead6, 0x556270
    ];
    const MAX_VEHICLES = 1650;
    let seed = 0x9e3779b9;
    const rand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    for (let ri = 0; ri < routes.length && this.vehicles.length < MAX_VEHICLES; ri++) {
      const rt = routes[ri];
      const spacingM = rt.isHighway ? 420 : 210;
      const perDir = Math.max(1, Math.min(18, Math.floor(rt.totalM / spacingM)));

      for (const dir of [1, -1]) {
        for (let k = 0; k < perDir && this.vehicles.length < MAX_VEHICLES; k++) {
          let sM = ((k + 0.22 + rand() * 0.55) / perDir) * rt.totalM;
          // Ensure initial t=0 spawn never sits inside any level-crossing track zone!
          for (let ci = 0; ci < rt.routeCrossings.length; ci++) {
            const rc = rt.routeCrossings[ci];
            const guard = rc.stopHalfM + 10;
            if (Math.abs(sM - rc.sM) < guard) {
              sM = Math.max(12, Math.min(rt.totalM - 12, rc.sM - dir * (guard + 6)));
            }
          }
          const kindRoll = rand();
          // 0: sedan (4.4x1.82x1.48m), 1: kei/van (3.8x1.70x1.82m), 2: bus/truck (8.2x2.35x2.75m)
          const vType = kindRoll < 0.72 ? 0 : kindRoll < 0.90 ? 1 : 2;
          const lenU = (vType === 2 ? 8.0 : vType === 1 ? 3.9 : 4.45) * ws;
          const widU = (vType === 2 ? 2.35 : vType === 1 ? 1.72 : 1.82) * ws;
          const hgtU = (vType === 2 ? 2.65 : vType === 1 ? 1.78 : 1.48) * ws;
          const colorHex = vType === 2 && rand() < 0.55 ? 0x2e77b5 : PALETTE[Math.floor(rand() * PALETTE.length)];

          this.vehicles.push({
            routeIdx: ri,
            dir,
            sM,
            speedMps: rt.baseSpeedMps * (0.86 + rand() * 0.26),
            curSpeedMps: rt.baseSpeedMps * 0.9,
            lenU,
            widU,
            hgtU,
            colorHex,
            segCursor: 0
          });
        }
      }
    }

    if (this.vehicles.length === 0) return;

    this._geo = buildUnitAutomobileGeometry();
    this._mat = new THREE.MeshLambertMaterial({ vertexColors: true });
    this.instMesh = new THREE.InstancedMesh(this._geo, this._mat, this.vehicles.length);
    this.instMesh.frustumCulled = false;
    this.instMesh.renderOrder = 19;

    const cTmp = new THREE.Color();
    for (let i = 0; i < this.vehicles.length; i++) {
      cTmp.setHex(this.vehicles[i].colorHex);
      this.instMesh.setColorAt(i, cTmp);
    }
    if (this.instMesh.instanceColor) this.instMesh.instanceColor.needsUpdate = true;

    parentGroup.add(this.instMesh);
    this.update(0, [], null, true);
  }

  /**
   * Advances all 3D road vehicles smoothly along 3D overpasses, underpasses & level crossings,
   * automatically stopping behind white level-crossing stop lines whenever any train is within 260 m!
   */
  update(dt, trains = [], camPos = null, inRide = false, camDistance = 10) {
    if (!this.instMesh || this.vehicles.length === 0) return;

    // Hide tiny street cars in macro overview (> 16.5 km) to save GPU fill & keep overview crisp
    const showTraffic = inRide || camDistance <= 165;
    if (this.instMesh.visible !== showTraffic) {
      this.instMesh.visible = showTraffic;
    }
    if (!showTraffic && dt > 0) return;

    // Mark active level crossings that currently have an approaching/passing surface train within ~260m (2.6 u)
    for (let ri = 0; ri < this.routes.length; ri++) {
      const rcs = this.routes[ri].routeCrossings;
      for (let ci = 0; ci < rcs.length; ci++) {
        const rc = rcs[ci];
        let active = false;
        for (let ti = 0; ti < trains.length; ti++) {
          const tr = trains[ti];
          if (tr.inTunnel) continue;
          const hw = tr.headWorld;
          if (!hw) continue;
          const d = Math.hypot(hw.x - rc.ux, hw.z - rc.uz);
          if (d < 2.8 && Math.abs((hw.y ?? rc.railY) - rc.railY) < 0.05) {
            active = true;
            break;
          }
        }
        rc.closed = active;
      }
    }

    // Subtle visibility boost ONLY at medium bird's-eye zoom; strict 1:1 physical scale in ride & close-up!
    const visScale = inRide || camDistance <= 14 ? 1.0 : Math.min(2.1, 1.0 + (camDistance - 14) * 0.016);
    const matArr = this.instMesh.instanceMatrix.array;
    const dummy = this._dummy;

    for (let i = 0; i < this.vehicles.length; i++) {
      const v = this.vehicles[i];
      const rt = this.routes[v.routeIdx];
      let targetSpd = v.speedMps;

      // Smoothly brake before closed level-crossing stop lines (never stop if already on the tracks!)
      for (let ci = 0; ci < rt.routeCrossings.length; ci++) {
        const rc = rt.routeCrossings[ci];
        if (!rc.closed) continue;
        const distToStopM = (rc.sM - v.sM) * v.dir - (rc.stopHalfM + 3.5);
        if (distToStopM >= -1.0 && distToStopM < 46.0) {
          const safe = distToStopM <= 1.2 ? 0 : v.speedMps * (distToStopM / 46.0);
          if (safe < targetSpd) targetSpd = safe;
        }
      }

      if (dt > 0) {
        const rate = targetSpd < v.curSpeedMps ? 14.0 : 5.5;
        v.curSpeedMps += (targetSpd - v.curSpeedMps) * Math.min(1, rate * dt);
        if (v.curSpeedMps < 0.05 && targetSpd === 0) v.curSpeedMps = 0;
        v.sM += v.dir * v.curSpeedMps * dt;
        if (v.sM >= rt.totalM - 4) {
          v.sM = rt.totalM - 4;
          v.dir = -1;
        } else if (v.sM <= 4) {
          v.sM = 4;
          v.dir = 1;
        }
      }

      // Fast cached-cursor polyline interpolation
      const cum = rt.cumM;
      const pts = rt.pts;
      let idx = v.segCursor;
      if (idx >= pts.length - 1) idx = pts.length - 2;
      while (idx < pts.length - 2 && cum[idx + 1] < v.sM) idx++;
      while (idx > 0 && cum[idx] > v.sM) idx--;
      v.segCursor = idx;

      const spanM = Math.max(1e-3, cum[idx + 1] - cum[idx]);
      const t = Math.max(0, Math.min(1, (v.sM - cum[idx]) / spanM));
      const A = pts[idx], B = pts[idx + 1];

      // Cull distant cars (> 5.5 km from camera) to zero scale when camera is known
      const cx = A.ux + (B.ux - A.ux) * t;
      const cz = A.uz + (B.uz - A.uz) * t;
      if (camPos && !inRide && camDistance < 75) {
        if (Math.abs(cx - camPos.x) > 58 || Math.abs(cz - camPos.z) > 58) {
          const o16 = i * 16;
          matArr[o16] = matArr[o16 + 5] = matArr[o16 + 10] = 0;
          matArr[o16 + 12] = cx; matArr[o16 + 13] = -10; matArr[o16 + 14] = cz;
          continue;
        }
      }

      const dx = (B.ux - A.ux) * v.dir;
      const dy = (B.uy - A.uy) * v.dir;
      const dz = (B.uz - A.uz) * v.dir;
      const hLen = Math.hypot(dx, dz) || 1e-5;
      const fx = dx / hLen, fz = dz / hLen;
      // Japanese Left-Hand Traffic (`左側通行`): offset toward left normal `(+fz, -fx)`!
      const lx = fz, lz = -fx;
      const offU = rt.laneOffsetU;
      const cy = A.uy + (B.uy - A.uy) * t + 0.0004;

      dummy.position.set(cx + lx * offU, cy, cz + lz * offU);
      dummy.rotation.order = 'YXZ';
      dummy.rotation.set(-Math.atan2(dy, hLen), Math.atan2(fx, fz), 0);
      dummy.scale.set(v.widU * visScale, v.hgtU * visScale, v.lenU * visScale);
      dummy.updateMatrix();
      this.instMesh.setMatrixAt(i, dummy.matrix);
    }

    this.instMesh.instanceMatrix.needsUpdate = true;
  }
}
