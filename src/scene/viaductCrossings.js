import * as THREE from 'three';

/**
 * Multi-Tier Grade-Separated Transport, Pier-to-Pier Concave Crescent Arched Viaducts (`跨墩月牙形连续拱桥`),
 * 100% Connected Road-Rail Crossings (`平交道 / 踏切` & `公跨铁 / 铁跨公`), and Smooth 3D Left-Hand Traffic (`汽车通行`).
 *
 * Standardized Vertical Transport Hierarchy (`WORLD_SCALE = 0.01 -> 1 u = 100 m`, `ELEV_SCALE = 0.0128`):
 * - Tier L-1 (`-6 m .. -29 m`): Underground Metro, downtown Coastal underpasses & mountain/portal cutting trenches.
 * - Tier L0  (`+0.0 m .. +1.1 m`): 100% connected surface street/avenue/highway network, street trams & rural ground railways,
 *   meeting at flush Japanese At-Grade Level Crossings (`踏切 / 平交道`).
 * - Tier L1  (`~+5.6 m`): 1st-level urban railway viaducts (supported by pier-to-pier concave crescent arches `⌒ ⌒ ⌒`)
 *   and highway-over-ground-rail overpasses (`公跨铁`).
 * - Tier L2  (`~+11.4 m`): 2nd-level railway flyovers strictly where two elevated railway lines cross (`L1 x L1`).
 */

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
// 1. TRUE PIER-TO-PIER CONCAVE CRESCENT ARCHED VIADUCT BUILDER
//    (`跨墩月牙形连续拱桥`: 两个桥墩之间形成向上凹进的月牙拱弧 `⌒ ⌒ ⌒`)
// ============================================================================

function ensurePierFrame(p) {
  let tx = p.tx;
  let tz = p.tz;
  if (!Number.isFinite(tx) || !Number.isFinite(tz)) {
    const ang = p.angle || 0;
    tx = Math.sin(ang);
    tz = Math.cos(ang);
  }
  const tl = Math.hypot(tx, tz) || 1;
  tx /= tl;
  tz /= tl;
  return {
    ...p,
    tx,
    tz,
    nx: -tz,
    nz: tx
  };
}

class FastTriBuffer {
  constructor(initTris = 32768) {
    this.capFloats = initTris * 9;
    this.pos = new Float32Array(this.capFloats);
    this.norm = new Float32Array(this.capFloats);
    this.col = new Float32Array(this.capFloats);
    this.len = 0;
  }

  _ensure(extraFloats) {
    if (this.len + extraFloats <= this.capFloats) return;
    let nextCap = this.capFloats * 2;
    while (nextCap < this.len + extraFloats) nextCap *= 2;
    const np = new Float32Array(nextCap);
    const nn = new Float32Array(nextCap);
    const nc = new Float32Array(nextCap);
    np.set(this.pos.subarray(0, this.len));
    nn.set(this.norm.subarray(0, this.len));
    nc.set(this.col.subarray(0, this.len));
    this.pos = np;
    this.norm = nn;
    this.col = nc;
    this.capFloats = nextCap;
  }

  pushTri(a, b, c, ox, oy, oz, r, g, bl) {
    const abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2];
    const acx = c[0] - a[0], acy = c[1] - a[1], acz = c[2] - a[2];
    let nx = aby * acz - abz * acy;
    let ny = abz * acx - abx * acz;
    let nz = abx * acy - aby * acx;
    const l = Math.hypot(nx, ny, nz);
    if (l < 1e-11) return;
    nx /= l; ny /= l; nz /= l;
    let p1 = b, p2 = c;
    if (nx * ox + ny * oy + nz * oz < 0) {
      nx = -nx; ny = -ny; nz = -nz;
      p1 = c; p2 = b;
    }
    const olen = Math.hypot(ox, oy, oz);
    const fnx = olen > 0.5 ? ox / olen : nx;
    const fny = olen > 0.5 ? oy / olen : ny;
    const fnz = olen > 0.5 ? oz / olen : nz;

    this._ensure(9);
    const o = this.len;
    const P = this.pos, N = this.norm, C = this.col;
    P[o] = a[0];  P[o + 1] = a[1];  P[o + 2] = a[2];
    P[o + 3] = p1[0]; P[o + 4] = p1[1]; P[o + 5] = p1[2];
    P[o + 6] = p2[0]; P[o + 7] = p2[1]; P[o + 8] = p2[2];
    N[o] = fnx; N[o + 1] = fny; N[o + 2] = fnz;
    N[o + 3] = fnx; N[o + 4] = fny; N[o + 5] = fnz;
    N[o + 6] = fnx; N[o + 7] = fny; N[o + 8] = fnz;
    C[o] = r; C[o + 1] = g; C[o + 2] = bl;
    C[o + 3] = r; C[o + 4] = g; C[o + 5] = bl;
    C[o + 6] = r; C[o + 7] = g; C[o + 8] = bl;
    this.len = o + 9;
  }

  pushQuad(a, b, c, d, ox, oy, oz, r, g, bl) {
    this.pushTri(a, b, c, ox, oy, oz, r, g, bl);
    this.pushTri(a, c, d, ox, oy, oz, r, g, bl);
  }

  pushOrientedBox(cx, cz, tx, tz, nx, nz, d0, d1, w0, w1, y0, y1, cObj, skipBottom = true, skipTop = false) {
    const r = cObj.r, g = cObj.g, b = cObj.b;
    const pt = (d, w, y) => [cx + tx * d + nx * w, y, cz + tz * d + nz * w];
    const bFL = pt(d1, w0, y0), bFR = pt(d1, w1, y0), bBR = pt(d0, w1, y0), bBL = pt(d0, w0, y0);
    const tFL = pt(d1, w0, y1), tFR = pt(d1, w1, y1), tBR = pt(d0, w1, y1), tBL = pt(d0, w0, y1);
    this.pushQuad(bFL, bFR, tFR, tFL, tx, 0, tz, r, g, b);
    this.pushQuad(bFR, bBR, tBR, tFR, nx, 0, nz, r, g, b);
    this.pushQuad(bBR, bBL, tBL, tBR, -tx, 0, -tz, r, g, b);
    this.pushQuad(bBL, bFL, tFL, tBL, -nx, 0, -nz, r, g, b);
    if (!skipTop) this.pushQuad(tBL, tFL, tFR, tBR, 0, 1, 0, r, g, b);
    if (!skipBottom) this.pushQuad(bBL, bBR, bFR, bFL, 0, -1, 0, r * 0.86, g * 0.86, b * 0.86);
  }

  toGeometry() {
    if (this.len === 0) return null;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos.slice(0, this.len), 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(this.norm.slice(0, this.len), 3));
    geo.setAttribute('color', new THREE.BufferAttribute(this.col.slice(0, this.len), 3));
    geo.computeBoundingSphere();
    return geo;
  }
}

function emitSingleVerticalPierFast(buf, p, cBase, cShaft, cArch, cCap) {
  const h = Math.max(0.024, p.yTop - p.yBot);
  const w = p.w || 0.10;
  const d = p.d || 0.028;
  const plinthH = Math.min(0.009, h * 0.18);
  const capH = Math.min(0.0052, h * 0.10);
  const yPlinthTop = p.yBot + plinthH;
  const yCapBot = p.yTop - capH;
  const yTopFlush = p.yTop + 0.0014;
  const { ux, uz, tx, tz, nx, nz } = p;

  if (!p.straddleRoad) {
    const halfW = w * 0.45;
    const halfD = d * 0.50;
    buf.pushOrientedBox(ux, uz, tx, tz, nx, nz, -halfD - 0.003, +halfD + 0.003, -halfW - 0.003, +halfW + 0.003, p.yBot, yPlinthTop, cBase, true, false);
    buf.pushOrientedBox(ux, uz, tx, tz, nx, nz, -halfD, +halfD, -halfW, +halfW, yPlinthTop, yCapBot, cShaft, true, true);
    buf.pushOrientedBox(ux, uz, tx, tz, nx, nz, -halfD - 0.0022, +halfD + 0.0022, -halfW - 0.0025, +halfW + 0.0025, yCapBot, yTopFlush, cCap, false, true);
  } else {
    const wOut = w * 0.50;
    const wIn = w * 0.35;
    const halfD = d * 0.50;
    const yPortalSpring = Math.max(yPlinthTop + 0.012, yCapBot - Math.min(0.022, h * 0.30));

    for (const s of [-1, 1]) {
      const wa = s < 0 ? -wOut : wIn;
      const wb = s < 0 ? -wIn : wOut;
      buf.pushOrientedBox(ux, uz, tx, tz, nx, nz, -halfD - 0.003, +halfD + 0.003, wa - 0.0025, wb + 0.0025, p.yBot, yPlinthTop, cBase, true, false);
      buf.pushOrientedBox(ux, uz, tx, tz, nx, nz, -halfD, +halfD, wa, wb, yPlinthTop, yCapBot, cShaft, true, true);
    }

    const PORTAL_SEGS = 6;
    const archRise = Math.max(0.003, (yCapBot - 0.002) - yPortalSpring);
    const pt = (dOff, wOff, yVal) => [ux + tx * dOff + nx * wOff, yVal, uz + tz * dOff + nz * wOff];
    for (let i = 0; i < PORTAL_SEGS; i++) {
      const th0 = Math.PI * (1 - i / PORTAL_SEGS);
      const th1 = Math.PI * (1 - (i + 1) / PORTAL_SEGS);
      const x0 = Math.cos(th0) * wIn;
      const x1 = Math.cos(th1) * wIn;
      const y0 = yPortalSpring + Math.sin(th0) * archRise;
      const y1 = yPortalSpring + Math.sin(th1) * archRise;

      buf.pushQuad(pt(+halfD, x0, y0), pt(+halfD, x1, y1), pt(+halfD, x1, yCapBot), pt(+halfD, x0, yCapBot), tx, 0, tz, cShaft.r, cShaft.g, cShaft.b);
      buf.pushQuad(pt(-halfD, x1, y1), pt(-halfD, x0, y0), pt(-halfD, x0, yCapBot), pt(-halfD, x1, yCapBot), -tx, 0, -tz, cShaft.r, cShaft.g, cShaft.b);

      const midTh = 0.5 * (th0 + th1);
      buf.pushQuad(pt(-halfD, x0, y0), pt(+halfD, x0, y0), pt(+halfD, x1, y1), pt(-halfD, x1, y1), -nx * Math.cos(midTh), -Math.sin(midTh), -nz * Math.cos(midTh), cArch.r * 0.94, cArch.g * 0.94, cArch.b * 0.94);
    }

    buf.pushOrientedBox(ux, uz, tx, tz, nx, nz, -halfD - 0.0022, +halfD + 0.0022, -wOut - 0.0025, +wOut + 0.0025, yCapBot, yTopFlush, cCap, false, true);
  }
}

function emitPierToPierCrescentArchSpanFast(buf, P0, P1, cArch, cSoffit, isBoxClearOfTracksFn, roadIndex) {
  const dxCenter = P1.ux - P0.ux;
  const dzCenter = P1.uz - P0.uz;
  const chordU = Math.hypot(dxCenter, dzCenter);
  if (chordU < 0.065 || chordU > 0.78) return;

  const dirX = dxCenter / chordU;
  const dirZ = dzCenter / chordU;
  const t0Sign = P0.tx * dirX + P0.tz * dirZ >= 0 ? 1 : -1;
  const t1Sign = P1.tx * dirX + P1.tz * dirZ >= 0 ? 1 : -1;
  const T0x = P0.tx * t0Sign, T0z = P0.tz * t0Sign;
  const T1x = P1.tx * t1Sign, T1z = P1.tz * t1Sign;
  if (T0x * dirX + T0z * dirZ < 0.35 || T1x * dirX + T1z * dirZ < 0.35) return;

  const d0Half = (P0.d || 0.028) * 0.44;
  const d1Half = (P1.d || 0.028) * 0.44;
  const sx = P0.ux + T0x * d0Half;
  const sz = P0.uz + T0z * d0Half;
  const ex = P1.ux - T1x * d1Half;
  const ez = P1.uz - T1z * d1Half;
  const clearSpanU = Math.hypot(ex - sx, ez - sz);
  if (clearSpanU < 0.032) return;

  const h0 = Math.max(0.024, P0.yTop - P0.yBot);
  const h1 = Math.max(0.024, P1.yTop - P1.yBot);
  const hMin = Math.min(h0, h1);

  const crescentProfile = v => {
    const u = 2.0 * v - 1.0;
    return 0.68 * Math.sqrt(Math.max(0, 1.0 - u * u)) + 0.32 * Math.sin(Math.PI * v);
  };

  const mScale = clearSpanU;
  const evalCurve = v => {
    const v2 = v * v, v3 = v2 * v;
    const h00 = 2 * v3 - 3 * v2 + 1, h10 = v3 - 2 * v2 + v;
    const h01 = -2 * v3 + 3 * v2, h11 = v3 - v2;
    const cx = h00 * sx + h10 * (T0x * mScale) + h01 * ex + h11 * (T1x * mScale);
    const cz = h00 * sz + h10 * (T0z * mScale) + h01 * ez + h11 * (T1z * mScale);
    const dh00 = 6 * v2 - 6 * v, dh10 = 3 * v2 - 4 * v + 1;
    const dh01 = -6 * v2 + 6 * v, dh11 = 3 * v2 - 2 * v;
    let tx = dh00 * sx + dh10 * (T0x * mScale) + dh01 * ex + dh11 * (T1x * mScale);
    let tz = dh00 * sz + dh10 * (T0z * mScale) + dh01 * ez + dh11 * (T1z * mScale);
    const tl = Math.hypot(tx, tz) || 1;
    tx /= tl; tz /= tl;
    return { cx, cz, tx, tz, nx: -tz, nz: tx };
  };

  const maxDrop = Math.min(hMin * 0.74, clearSpanU * 0.50);
  let ySpring0 = Math.max(P0.yBot + 0.010, P0.yTop - maxDrop);
  let ySpring1 = Math.max(P1.yBot + 0.010, P1.yTop - maxDrop);
  const crownWaist = Math.min(0.0058, hMin * 0.10);

  if (roadIndex) {
    const maxRoadY = roadIndex.maxRoadYUnderSegment(sx, sz, ex, ez, 0.035);
    if (Number.isFinite(maxRoadY) && maxRoadY > -Infinity) {
      const minSp = maxRoadY + 0.016;
      if (ySpring0 < minSp) ySpring0 = Math.min(P0.yTop - 0.010, minSp);
      if (ySpring1 < minSp) ySpring1 = Math.min(P1.yTop - 0.010, minSp);
    }
  }

  const evalArchY = (v, sp0, sp1) => {
    const yTopHere = P0.yTop * (1 - v) + P1.yTop * v;
    const yCrown = 0.5 * (P0.yTop + P1.yTop) - crownWaist;
    const baseSp = sp0 * (1 - v) + sp1 * v;
    const rise = Math.max(0.004, yCrown - 0.5 * (sp0 + sp1));
    return Math.min(yTopHere - 0.0028, baseSp + rise * crescentProfile(v));
  };

  const skipId = P0.lineId || P1.lineId || null;
  if (isBoxClearOfTracksFn) {
    let clear = false;
    for (let liftStep = 0; liftStep <= 5; liftStep++) {
      const candSp0 = Math.min(P0.yTop - 0.009, ySpring0 + liftStep * 0.010);
      const candSp1 = Math.min(P1.yTop - 0.009, ySpring1 + liftStep * 0.010);
      let ok = true;
      for (const tv of [0.10, 0.24, 0.38, 0.50, 0.62, 0.76, 0.90]) {
        const f = evalCurve(tv);
        const wHere = (P0.w * (1 - tv) + P1.w * tv) * 0.44;
        if (!isBoxClearOfTracksFn(f.cx, f.cz, wHere + 0.016, evalArchY(tv, candSp0, candSp1) - 0.012, P0.yTop * (1 - tv) + P1.yTop * tv + 0.002, skipId)) {
          ok = false;
          break;
        }
      }
      if (ok) {
        ySpring0 = candSp0;
        ySpring1 = candSp1;
        clear = true;
        break;
      }
    }
    if (!clear) return;
  }

  const dualPortalRibs = Boolean(P0.straddleRoad && P1.straddleRoad);
  const N_SEGS = 9;
  const rings = new Array(N_SEGS + 1);
  for (let k = 0; k <= N_SEGS; k++) {
    const v = k / N_SEGS;
    const f = evalCurve(v);
    rings[k] = {
      ...f,
      wFull: (P0.w || 0.10) * (1 - v) + (P1.w || 0.10) * v,
      yTop: P0.yTop * (1 - v) + P1.yTop * v + 0.0018,
      yArch: evalArchY(v, ySpring0, ySpring1)
    };
  }

  const ribBands = dualPortalRibs ? [[-0.48, -0.35], [+0.35, +0.48]] : [[-0.44, +0.44]];
  for (let bi = 0; bi < ribBands.length; bi++) {
    const [fL, fR] = ribBands[bi];
    for (let k = 0; k < N_SEGS; k++) {
      const A = rings[k], B = rings[k + 1];
      const wAL = A.wFull * fL, wAR = A.wFull * fR;
      const wBL = B.wFull * fL, wBR = B.wFull * fR;

      const aBotL = [A.cx + A.nx * wAL, A.yArch, A.cz + A.nz * wAL];
      const aTopL = [A.cx + A.nx * wAL, A.yTop,  A.cz + A.nz * wAL];
      const bBotL = [B.cx + B.nx * wBL, B.yArch, B.cz + B.nz * wBL];
      const bTopL = [B.cx + B.nx * wBL, B.yTop,  B.cz + B.nz * wBL];

      const aBotR = [A.cx + A.nx * wAR, A.yArch, A.cz + A.nz * wAR];
      const aTopR = [A.cx + A.nx * wAR, A.yTop,  A.cz + A.nz * wAR];
      const bBotR = [B.cx + B.nx * wBR, B.yArch, B.cz + B.nz * wBR];
      const bTopR = [B.cx + B.nx * wBR, B.yTop,  B.cz + B.nz * wBR];

      const avgNx = (A.nx + B.nx) * 0.5, avgNz = (A.nz + B.nz) * 0.5;
      buf.pushQuad(aBotL, bBotL, bTopL, aTopL, -avgNx, 0, -avgNz, cArch.r, cArch.g, cArch.b);
      buf.pushQuad(aTopR, bTopR, bBotR, aBotR, +avgNx, 0, +avgNz, cArch.r, cArch.g, cArch.b);

      const ds = Math.max(1e-5, Math.hypot(B.cx - A.cx, B.cz - A.cz));
      const dy = B.yArch - A.yArch;
      const avgTx = (A.tx + B.tx) * 0.5, avgTz = (A.tz + B.tz) * 0.5;
      buf.pushQuad(aBotL, aBotR, bBotR, bBotL, avgTx * dy, -ds, avgTz * dy, cSoffit.r, cSoffit.g, cSoffit.b);
    }
  }
}

export function buildPierToPierArchedViaductMesh(
  pierChains = [],
  singlePiers = [],
  {
    isBoxClearOfTracksFn = null,
    roadIndex = null,
    tintHex = 0xffffff
  } = {}
) {
  const buf = new FastTriBuffer(65536);

  const cBase = new THREE.Color(0xc4cbd3);
  const cShaft = new THREE.Color(0xe3e8ed);
  const cArch = new THREE.Color(0xd7dde4);
  const cSoffit = new THREE.Color(0xacb5bf);
  const cCap = new THREE.Color(0xeff3f7);

  for (let ci = 0; ci < pierChains.length; ci++) {
    const rawChain = pierChains[ci];
    if (!rawChain || rawChain.length === 0) continue;
    const isClosed = Boolean(rawChain.isClosedLoop);
    const chain = rawChain.map(ensurePierFrame);

    for (let i = 0; i < chain.length; i++) {
      emitSingleVerticalPierFast(buf, chain[i], cBase, cShaft, cArch, cCap);
    }
    for (let i = 0; i < chain.length - 1; i++) {
      emitPierToPierCrescentArchSpanFast(buf, chain[i], chain[i + 1], cArch, cSoffit, isBoxClearOfTracksFn, roadIndex);
    }
    if (isClosed && chain.length >= 3) {
      emitPierToPierCrescentArchSpanFast(buf, chain[chain.length - 1], chain[0], cArch, cSoffit, isBoxClearOfTracksFn, roadIndex);
    }
  }

  for (let si = 0; si < singlePiers.length; si++) {
    emitSingleVerticalPierFast(buf, ensurePierFrame(singlePiers[si]), cBase, cShaft, cArch, cCap);
  }

  const geo = buf.toGeometry();
  if (!geo) return null;

  const mat = new THREE.MeshLambertMaterial({
    color: tintHex,
    vertexColors: true
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.renderOrder = 11;
  return mesh;
}

export function buildInstancedArchedPiers(pierSpecs, tintHex = 0xffffff) {
  return buildPierToPierArchedViaductMesh([], pierSpecs, { tintHex });
}

// ============================================================================
// 2. ROAD CLEARANCE SPATIAL INDEX & STATION-SHED-SAFE PIER SOLVER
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
            if (yBot <= roadY + 0.024 && yTop >= roadY - 0.004) {
              return false;
            }
          }
        }
      }
    }
    return true;
  }

  maxRoadYUnderSegment(ax, az, bx, bz, padU = 0.03) {
    const c0 = Math.floor((Math.min(ax, bx) - padU) / ROAD_GRID_CELL_U);
    const c1 = Math.floor((Math.max(ax, bx) + padU) / ROAD_GRID_CELL_U);
    const r0 = Math.floor((Math.min(az, bz) - padU) / ROAD_GRID_CELL_U);
    const r1 = Math.floor((Math.max(az, bz) + padU) / ROAD_GRID_CELL_U);
    let maxY = -Infinity;
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const bkt = this.grid.get(packGridKey(c, r));
        if (!bkt) continue;
        for (let i = 0; i < bkt.length; i++) {
          const s = bkt[i];
          const ix = segIntersect2D(ax, az, bx, bz, s.ax, s.az, s.bx, s.bz);
          if (ix) {
            const ry = s.yA + (s.yB - s.yA) * ix.u;
            if (ry > maxY) maxY = ry;
          }
        }
      }
    }
    return maxY;
  }

  /**
   * Resolves a pier at `dCenterM` so that:
   * - Prefer solid vertical pier (`wMul === 1.0`, `straddleRoad === false`) nudged cleanly off cross-streets;
   * - Only widen into a twin-column street-straddling portal pier (`straddleRoad === true`) when a road runs
   *   longitudinally underneath AND `!insideShed` (so zero pier ever pokes outside glass station shed walls!);
   * - Strictly clears all roads AND all other railway kinematic envelopes (`isBoxClearOfTracksFn`).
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
    sampleTerrainYFn,
    isInsideStationShedFn = null,
    worldScale = 0.01
  }) {
    const dOffsets = [0, -4, +4, -8, +8, -12, +12];

    // Pass 1: Try clean solid vertical pilaster pier (`straddleRoad = false`, `w = baseW * 0.94`) across small longitudinal nudges
    for (let oi = 0; oi < dOffsets.length; oi++) {
      const candD = dCenterM + dOffsets[oi];
      if (candD < dMinM || candD > dMaxM) continue;
      const frame = sampleAtDFn(candD);
      if (!frame) continue;

      const { ux, uz, yTop, tx, tz } = frame;
      const nx = -tz, nz = tx;
      const yBot = sampleTerrainYFn(ux, uz) - 0.042;
      const h = yTop - yBot;
      if (h <= 0.024) continue;

      const insideShed = isInsideStationShedFn ? Boolean(isInsideStationShedFn(ux / worldScale, uz / worldScale)) : false;
      if (insideShed && lineId !== '__road_overpass__' && lineId !== '__highway__') continue;
      const w = Math.min(0.30, (frame.baseW || baseW) * 0.94);
      const halfSpan = w * 0.45;
      const halfD = d * 0.52;

      // Test center + left + right across the solid pier footprint against all road carriageways & other tracks
      let roadClear = true;
      for (const latF of [-0.85, -0.42, 0, +0.42, +0.85]) {
        const px = ux + nx * (halfSpan * latF);
        const pz = uz + nz * (halfSpan * latF);
        const rad = Math.hypot(halfSpan * 0.24, halfD);
        if (!this.isColumnClearOfRoads(px, pz, rad, yBot, yTop)) {
          roadClear = false;
          break;
        }
      }
      if (!roadClear) continue;

      if (isBoxClearOfTracksFn) {
        let trackClear = true;
        for (const latF of [-0.78, 0, +0.78]) {
          const px = ux + nx * (halfSpan * latF);
          const pz = uz + nz * (halfSpan * latF);
          if (!isBoxClearOfTracksFn(px, pz, Math.hypot(halfSpan * 0.30, halfD) + 0.015, yBot, yTop + 0.010, lineId)) {
            trackClear = false;
            break;
          }
        }
        if (!trackClear) continue;
      }

      return {
        ux,
        uz,
        yTop,
        yBot,
        tx,
        tz,
        nx,
        nz,
        angle: Math.atan2(tx, tz),
        w,
        d,
        straddleRoad: false,
        distM: candD,
        lineId
      };
    }

    // Pass 2: Longitudinal road beneath viaduct (outside glass station sheds ONLY!) -> twin portal legs straddling road
    const wMultipliers = [1.24, 1.46, 1.70];
    for (let oi = 0; oi < dOffsets.length; oi++) {
      const candD = dCenterM + dOffsets[oi];
      if (candD < dMinM || candD > dMaxM) continue;
      const frame = sampleAtDFn(candD);
      if (!frame) continue;

      const { ux, uz, yTop, tx, tz } = frame;
      if (isInsideStationShedFn && isInsideStationShedFn(ux / worldScale, uz / worldScale)) continue;

      const nx = -tz, nz = tx;
      const yBot = sampleTerrainYFn(ux, uz) - 0.042;
      const h = yTop - yBot;
      if (h <= 0.045) continue;

      for (let wi = 0; wi < wMultipliers.length; wi++) {
        const w = Math.min(0.32, (frame.baseW || baseW) * wMultipliers[wi]);
        const legOff = 0.425 * w;
        const legRad = Math.hypot(0.082 * w, 0.52 * d);
        const lx = ux - nx * legOff, lz = uz - nz * legOff;
        const rx = ux + nx * legOff, rz = uz + nz * legOff;

        if (!this.isColumnClearOfRoads(lx, lz, legRad, yBot, yTop)) continue;
        if (!this.isColumnClearOfRoads(rx, rz, legRad, yBot, yTop)) continue;

        if (isBoxClearOfTracksFn) {
          if (!isBoxClearOfTracksFn(lx, lz, legRad + 0.015, yBot, yTop + 0.010, lineId)) continue;
          if (!isBoxClearOfTracksFn(rx, rz, legRad + 0.015, yBot, yTop + 0.010, lineId)) continue;
          const portalLowY = yTop - Math.min(0.026, h * 0.34);
          if (!isBoxClearOfTracksFn(ux, uz, w * 0.36 + 0.012, portalLowY, yTop + 0.010, lineId)) continue;
        }

        return {
          ux,
          uz,
          yTop,
          yBot,
          tx,
          tz,
          nx,
          nz,
          angle: Math.atan2(tx, tz),
          w,
          d,
          straddleRoad: true,
          distM: candD,
          lineId
        };
      }
    }

    return null;
  }
}

/**
 * Samples an ordered chain of piers `[P_0, P_1, ..., P_m]` from end to end of an elevated viaduct span `[i0..i1]`,
 * so `buildPierToPierArchedViaductMesh` connects every consecutive pair `(P_k, P_{k+1})` with a true
 * concave crescent arch (`⌒ ⌒ ⌒`)!
 */
export function sampleViaductSpanArchedPiers({
  stakes,
  i0,
  i1,
  pitchM = 30,
  evalFrameAtStakePairFn,
  d = 0.028,
  lineId,
  roadIndex,
  isBoxClearOfTracksFn,
  sampleTerrainYFn,
  isInsideStationShedFn = null,
  worldScale = 0.01,
  outPierChains = null,
  outPiers = null
}) {
  if (!stakes || i1 <= i0) return null;
  const dStart = stakes[i0].distM ?? 0;
  const dEnd = stakes[i1].distM ?? dStart;
  const spanM = dEnd - dStart;
  if (spanM < 14) return null;

  const isClosedLoop =
    i0 === 0 &&
    i1 === stakes.length - 1 &&
    Math.hypot(stakes[i0].x - stakes[i1].x, stakes[i0].z - stakes[i1].z) < 3.0;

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

  const chain = [];
  chain.isClosedLoop = isClosedLoop;

  if (isClosedLoop) {
    const nBays = Math.max(4, Math.round(spanM / pitchM));
    const stepM = spanM / nBays;
    for (let k = 0; k < nBays; k++) {
      const dCenter = dStart + k * stepM;
      const f0 = sampleAtD(dCenter);
      if (!f0) continue;
      const resolved = roadIndex.resolveArchedPier({
        sampleAtDFn: sampleAtD,
        dCenterM: dCenter,
        dMinM: Math.max(dStart, dCenter - stepM * 0.36),
        dMaxM: Math.min(dEnd, dCenter + stepM * 0.36),
        baseW: f0.baseW,
        d,
        lineId,
        isBoxClearOfTracksFn,
        sampleTerrainYFn,
        isInsideStationShedFn,
        worldScale
      });
      if (resolved) chain.push(resolved);
    }
  } else {
    const endInset = Math.min(4.5, spanM * 0.16);
    const usableM = Math.max(6, spanM - 2 * endInset);
    const nBays = Math.max(1, Math.round(usableM / pitchM));
    const stepM = usableM / nBays;

    for (let k = 0; k <= nBays; k++) {
      const dCenter = dStart + endInset + k * stepM;
      const f0 = sampleAtD(dCenter);
      if (!f0) continue;
      const prevD = chain.length > 0 ? chain[chain.length - 1].distM : dStart;
      const resolved = roadIndex.resolveArchedPier({
        sampleAtDFn: sampleAtD,
        dCenterM: dCenter,
        dMinM: Math.max(dStart + 1.5, prevD + 11, dCenter - stepM * 0.38),
        dMaxM: Math.min(dEnd - 1.5, dCenter + stepM * 0.38),
        baseW: f0.baseW,
        d,
        lineId,
        isBoxClearOfTracksFn,
        sampleTerrainYFn,
        isInsideStationShedFn,
        worldScale
      });
      if (resolved) chain.push(resolved);
    }
  }

  if (chain.length > 0) {
    if (outPierChains) outPierChains.push(chain);
    else if (outPiers) outPiers.push(...chain);
  }
  return chain;
}

// ============================================================================
// 3. 100% CONNECTED, ZERO-CLIFF, ZERO-DEAD-END ROAD-RAIL CROSSING SOLVER
//    (`平交道 / 踏切`, `铁跨公`, `隧道敞口路堑平桥 / 双端完整接地跨线桥`)
// ============================================================================

export function analyzeUrbanRoadRailCrossings({
  avenues = [],
  localStreets = [],
  trackClearGrid,
  sampleTerrainYFn,
  isTerrainCutOutFn,
  isBoxClearOfTracksFn = null,
  isNearAnyStationFn = null,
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
              isTram: Boolean(ts.isTram),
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

    const segUnderViaduct = new Uint8Array(n);
    const segHasAnyTrack = new Uint8Array(n);
    const segTrenchCross = new Uint8Array(n);
    const segTrenchReqY = new Float32Array(n).fill(-Infinity);
    const rawLevelHits = [];

    for (let i = 0; i < n; i++) {
      const s = segments[i];
      const ax = s.x0 * worldScale, az = s.z0 * worldScale;
      const bx = s.x1 * worldScale, bz = s.z1 * worldScale;
      const g0 = Math.max(0.005, sampleTerrainYFn(ax, az)) + yLift;
      const g1 = Math.max(0.005, sampleTerrainYFn(bx, bz)) + yLift;
      const mx = (ax + bx) * 0.5, mz = (az + bz) * 0.5;
      const gMid = Math.max(0.005, sampleTerrainYFn(mx, mz)) + yLift;

      const cut0 = isTerrainCutOutFn(ax, g0, az);
      const cutMid = isTerrainCutOutFn(mx, gMid, mz);
      const cut1 = isTerrainCutOutFn(bx, g1, bz);
      const anyCut = cut0 || cutMid || cut1;

      const hits = queryTrackHitsAlongSeg(ax, az, bx, bz, roadHalfW);
      if (hits.length > 0) segHasAnyTrack[i] = 1;
      if (hits.length === 0 && !anyCut) continue;

      let hasViaductOverhead = false;
      let hasTrenchTrack = anyCut;
      let hasBlockedLowObstacle = false;
      let maxLowRailY = -Infinity;
      const validAtGradeHits = [];

      for (let hi = 0; hi < hits.length; hi++) {
        const h = hits[hi];
        const gHere = Math.max(0.005, sampleTerrainYFn(h.ux, h.uz)) + yLift;
        const cutHere = isTerrainCutOutFn(h.ux, gHere, h.uz);
        const diff = h.railY - gHere;
        const inStation = Boolean(isNearAnyStationFn && isNearAnyStationFn(h.ux, h.uz));

        if ((h.isBridge && diff >= 0.034) || diff >= 0.042) {
          // Tier L1/L2 Railway Viaduct overhead (`铁跨公`): street & cars pass flat on Tier L0 ground underneath!
          hasViaductOverhead = true;
        } else if (cutHere || diff < -0.015) {
          if (h.railY > maxLowRailY) maxLowRailY = h.railY;
          hasTrenchTrack = true;
        } else if (!inStation && !h.isBridge && diff <= 0.0155) {
          // True at-grade Tier-L0 ground railway strictly outside all station/platform zones -> Japanese Level Crossing (`平交道 / 踏切`)!
          validAtGradeHits.push(h);
        } else if (!h.isTram) {
          // Never allow a road or level crossing through a ground-level concrete station platform or semi-elevated embankment!
          hasBlockedLowObstacle = true;
        }
      }

      if (hasViaductOverhead && !hasBlockedLowObstacle) {
        segUnderViaduct[i] = 1;
        continue;
      }

      if (hasTrenchTrack && !hasBlockedLowObstacle) {
        // Road crosses an L-1 tunnel portal cutting trench!
        segTrenchCross[i] = 1;
        // Required bridge roadway elevation to clear the recessed railway (+0.076 u = ~5.6m clear over rail)
        const needY = Number.isFinite(maxLowRailY) && maxLowRailY > -Infinity
          ? maxLowRailY + 0.076
          : Math.max(g0, g1);
        segTrenchReqY[i] = needY;
      } else if (hasBlockedLowObstacle) {
        segHasAnyTrack[i] = 2;
      } else if (validAtGradeHits.length > 0) {
        rawLevelHits.push({ segIdx: i, seg: s, roadHalfW, yLift, isArterial, groundHits: validAtGradeHits });
      }
    }

    const girderThick = isArterial ? 0.016 : 0.013;
    const parapetH = isArterial ? 0.010 : 0.008;
    const isSpanClearOfTracks = (s, y0, y1) => {
      if (!isBoxClearOfTracksFn) return true;
      const ax = s.x0 * worldScale, az = s.z0 * worldScale;
      const bx = s.x1 * worldScale, bz = s.z1 * worldScale;
      const lenM = Math.hypot(s.x1 - s.x0, s.z1 - s.z0);
      const subs = Math.max(1, Math.min(12, Math.ceil(lenM / 10)));
      for (let k = 0; k < subs; k++) {
        const tm = (k + 0.5) / subs;
        const px = ax + (bx - ax) * tm;
        const pz = az + (bz - az) * tm;
        const py = y0 + (y1 - y0) * tm;
        if (!isBoxClearOfTracksFn(px, pz, roadHalfW + 0.015, py - girderThick - 0.003, py + parapetH + 0.003)) {
          return false;
        }
      }
      return true;
    };

    const overpassMap = new Map(); // segIdx -> { seg, y0, y1, g0, g1, roadHalfW, isArterial, chainId }
    const omittedTrenchSegs = new Set();
    let nextChainId = 1;
    const targetRampM = isArterial ? 105 : 85;

    for (let seedIdx = 0; seedIdx < n; seedIdx++) {
      if (!segTrenchCross[seedIdx] || overpassMap.has(seedIdx)) continue;
      const seed = segments[seedIdx];
      const g0 = Math.max(0.005, sampleTerrainYFn(seed.x0 * worldScale, seed.z0 * worldScale)) + yLift;
      const g1 = Math.max(0.005, sampleTerrainYFn(seed.x1 * worldScale, seed.z1 * worldScale)) + yLift;
      const reqY = segTrenchReqY[seedIdx];

      // Case 1: Deep L-1 cutting trench (`reqY <= min(g0, g1) + 0.002`):
      // ONLY emit a flat trench bridge if the terrain underneath is ACTUALLY excavated by a portal cutting trench!
      // If the track is simply an underground subway/tunnel bore deep beneath intact ground (`!hasActualCut`),
      // leave it as a normal ground street so no fake bridge parapets or color seam appear on flat streets!
      if (reqY <= Math.min(g0, g1) + 0.002) {
        let hasActualCut = false;
        const segLenM = Math.hypot(seed.x1 - seed.x0, seed.z1 - seed.z0);
        const cSteps = Math.max(2, Math.ceil(segLenM / 5));
        for (let ck = 1; ck < cSteps; ck++) {
          const ct = ck / cSteps;
          const cx = (seed.x0 + (seed.x1 - seed.x0) * ct) * worldScale;
          const cz = (seed.z0 + (seed.z1 - seed.z0) * ct) * worldScale;
          const cg = Math.max(0.005, sampleTerrainYFn(cx, cz)) + yLift;
          if (isTerrainCutOutFn(cx, cg, cz)) {
            hasActualCut = true;
            break;
          }
        }
        if (!hasActualCut) {
          continue; // Intact surface over deep tunnel: render as regular ground road!
        }
        if (
          !isTerrainCutOutFn(seed.x0 * worldScale, g0, seed.z0 * worldScale) &&
          !isTerrainCutOutFn(seed.x1 * worldScale, g1, seed.z1 * worldScale) &&
          isSpanClearOfTracks(seed, g0, g1)
        ) {
          overpassMap.set(seedIdx, {
            seg: seed,
            y0: g0,
            y1: g1,
            g0,
            g1,
            roadHalfW,
            isArterial,
            chainId: nextChainId++
          });
          continue;
        }
      }

      // Case 2: Shallow trench mouth -> Must form a strict two-sided degree-2 ramp chain touching exact L0 ground at both outer ends!
      const traceRampSide = (startX, startZ, prevX, prevZ) => {
        const steps = [];
        let curX = startX, curZ = startZ;
        let pX = prevX, pZ = prevZ;
        let cumM = 0;

        while (cumM < targetRampM) {
          const ck = vertKey(curX, curZ);
          const inc = adj.get(ck) || [];
          // Interior lifted vertex MUST have degree === 2 so zero side street suffers a vertical cliff tear!
          if (inc.length !== 2) return null;

          let nextEi = -1;
          for (let k = 0; k < inc.length; k++) {
            const cand = inc[k];
            if (cand === seedIdx || steps.some(st => st.ei === cand)) continue;
            nextEi = cand;
          }
          if (nextEi < 0) return null;
          if (overpassMap.has(nextEi) || segUnderViaduct[nextEi] || (segHasAnyTrack[nextEi] && !segTrenchCross[nextEi])) {
            return null;
          }

          const es = segments[nextEi];
          const from0 = Math.hypot(es.x0 - curX, es.z0 - curZ) < 1.5;
          const nxM = from0 ? es.x1 : es.x0;
          const nzM = from0 ? es.z1 : es.z0;

          // Avoid sharp U-turn hairpins on overpass ramps
          const dxIn = curX - pX, dzIn = curZ - pZ;
          const dxOut = nxM - curX, dzOut = nzM - curZ;
          const lIn = Math.hypot(dxIn, dzIn) || 1;
          const lOut = Math.hypot(dxOut, dzOut) || 1;
          if ((dxIn * dxOut + dzIn * dzOut) / (lIn * lOut) < 0.25) return null;

          const segM = lOut;
          steps.push({ ei: nextEi, from0, d0: cumM, d1: cumM + segM });
          cumM += segM;
          pX = curX; pZ = curZ;
          curX = nxM; curZ = nzM;
        }

        // Verify outer touchdown vertex is outside any portal trench cutout
        const gEnd = Math.max(0.005, sampleTerrainYFn(curX * worldScale, curZ * worldScale)) + yLift;
        if (isTerrainCutOutFn(curX * worldScale, gEnd, curZ * worldScale)) return null;
        return { steps, totalM: cumM };
      };

      const sideA = traceRampSide(seed.x0, seed.z0, seed.x1, seed.z1);
      const sideB = traceRampSide(seed.x1, seed.z1, seed.x0, seed.z0);

      if (!sideA || !sideB) {
        omittedTrenchSegs.add(seedIdx);
        continue;
      }

      const plateauY = Math.max(reqY, g0 + 0.012, g1 + 0.012);
      const candEntries = [];
      const evalRampY = (xM, zM, distM, maxM) => {
        const g = Math.max(0.005, sampleTerrainYFn(xM * worldScale, zM * worldScale)) + yLift;
        if (distM >= maxM - 1e-4) return g; // Exact 0.000 lift touchdown at outer ramp endpoint!
        const u = Math.max(0, Math.min(1, distM / maxM));
        const w = 0.5 * (1 + Math.cos(Math.PI * u));
        return g + Math.max(0, plateauY - g) * w;
      };

      // Assemble ordered chain from SideA outer touchdown -> seed -> SideB outer touchdown
      const cid = nextChainId++;
      for (let k = sideA.steps.length - 1; k >= 0; k--) {
        const st = sideA.steps[k];
        const es = segments[st.ei];
        const gA0 = Math.max(0.005, sampleTerrainYFn(es.x0 * worldScale, es.z0 * worldScale)) + yLift;
        const gA1 = Math.max(0.005, sampleTerrainYFn(es.x1 * worldScale, es.z1 * worldScale)) + yLift;
        const yNear = evalRampY(st.from0 ? es.x0 : es.x1, st.from0 ? es.z0 : es.z1, st.d0, sideA.totalM);
        const yFar = evalRampY(st.from0 ? es.x1 : es.x0, st.from0 ? es.z1 : es.z0, st.d1, sideA.totalM);
        candEntries.push({
          ei: st.ei,
          ov: {
            seg: es,
            y0: st.from0 ? yNear : yFar,
            y1: st.from0 ? yFar : yNear,
            g0: gA0,
            g1: gA1,
            roadHalfW,
            isArterial,
            chainId: cid
          }
        });
      }
      candEntries.push({
        ei: seedIdx,
        ov: { seg: seed, y0: plateauY, y1: plateauY, g0, g1, roadHalfW, isArterial, chainId: cid }
      });
      for (let k = 0; k < sideB.steps.length; k++) {
        const st = sideB.steps[k];
        const es = segments[st.ei];
        const gB0 = Math.max(0.005, sampleTerrainYFn(es.x0 * worldScale, es.z0 * worldScale)) + yLift;
        const gB1 = Math.max(0.005, sampleTerrainYFn(es.x1 * worldScale, es.z1 * worldScale)) + yLift;
        const yNear = evalRampY(st.from0 ? es.x0 : es.x1, st.from0 ? es.z0 : es.z1, st.d0, sideB.totalM);
        const yFar = evalRampY(st.from0 ? es.x1 : es.x0, st.from0 ? es.z1 : es.z0, st.d1, sideB.totalM);
        candEntries.push({
          ei: st.ei,
          ov: {
            seg: es,
            y0: st.from0 ? yNear : yFar,
            y1: st.from0 ? yFar : yNear,
            g0: gB0,
            g1: gB1,
            roadHalfW,
            isArterial,
            chainId: cid
          }
        });
      }

      // Verify 100% of sub-quads across the entire bridge chain clear all railway envelopes (zero mid-air culling!)
      let allClear = true;
      for (let k = 0; k < candEntries.length; k++) {
        const { ov } = candEntries[k];
        if (!isSpanClearOfTracks(ov.seg, ov.y0, ov.y1)) {
          allClear = false;
          break;
        }
      }
      if (allClear) {
        for (let k = 0; k < candEntries.length; k++) {
          overpassMap.set(candEntries[k].ei, candEntries[k].ov);
        }
      } else {
        omittedTrenchSegs.add(seedIdx);
      }
    }

    for (let i = 0; i < n; i++) {
      if (segHasAnyTrack[i] === 2) omittedTrenchSegs.add(i);
    }

    const groundSegments = [];
    const overpassSegments = [];
    for (let i = 0; i < n; i++) {
      if (overpassMap.has(i)) {
        overpassSegments.push(overpassMap.get(i));
      } else if (!omittedTrenchSegs.has(i)) {
        groundSegments.push(segments[i]);
      }
    }

    // Finalize deduplicated At-Grade Level Crossings (`平交道 / 踏切`) on ground segments
    const crossings = [];
    for (let li = 0; li < rawLevelHits.length; li++) {
      const item = rawLevelHits[li];
      if (overpassMap.has(item.segIdx) || omittedTrenchSegs.has(item.segIdx)) continue;
      const s = item.seg;
      const ax = s.x0 * worldScale, az = s.z0 * worldScale;
      const bx = s.x1 * worldScale, bz = s.z1 * worldScale;
      const rdx = bx - ax, rdz = bz - az;
      const rLen = Math.hypot(rdx, rdz) || 1e-5;
      const rux = rdx / rLen, ruz = rdz / rLen;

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
        const refH = cl[0];
        const crossSin = Math.abs(rux * refH.ttz - ruz * refH.ttx);
        if (crossSin < 0.36) return;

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
          deckY: maxRY - 0.00028,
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
// 4. 3D ROAD OVERPASS BRIDGE DECKS, ABUTMENTS & PIER-TO-PIER CRESCENT ARCHES
// ============================================================================

export function build3DRoadOverpassesAndPiers({
  overpassSegments = [],
  highwayBridgeRuns = [],
  roadIndex,
  isBoxClearOfTracksFn,
  sampleTerrainYFn,
  isInsideStationShedFn = null,
  worldScale = 0.01
}) {
  const pos = [];
  const norm = [];
  const col = [];
  const pierChains = [];
  const piers = [];

  // Unified CityRT warm charcoal-taupe road asphalt & warm stone curb/parapet palette (`0x5c5753` / `0xd9d1c3`)
  const cAsphaltAve = new THREE.Color(0x5c5753);
  const cAsphaltHwy = new THREE.Color(0x5c5753);
  const cAsphaltLoc = new THREE.Color(0x5c5753);
  const cCurb = new THREE.Color(0xd9d1c3);
  const cGirder = new THREE.Color(0xd0c7b8);
  const cParapet = new THREE.Color(0xdfd8ca);

  const emitBridgeSubQuad = (
    ax, az, ay, bx, bz, by, nx, nz,
    roadHalfW, girderThick, parapetH, cRoad,
    emitStartAbut, emitEndAbut,
    skipParapetLeft = false,
    skipParapetRight = false
  ) => {
    const curbW = 0.0055;
    const deckHalfW = roadHalfW + curbW;
    const terrA = sampleTerrainYFn(ax, az);
    const terrB = sampleTerrainYFn(bx, bz);
    const safeStartAbut = emitStartAbut && (!isBoxClearOfTracksFn || isBoxClearOfTracksFn(ax, az, deckHalfW + 0.022, terrA - 0.005, ay + 0.005));
    const safeEndAbut = emitEndAbut && (!isBoxClearOfTracksFn || isBoxClearOfTracksFn(bx, bz, deckHalfW + 0.022, terrB - 0.005, by + 0.005));
    const botA = safeStartAbut ? Math.min(ay - girderThick, terrA - 0.012) : (ay - girderThick);
    const botB = safeEndAbut ? Math.min(by - girderThick, terrB - 0.012) : (by - girderThick);

    pushQuad(
      pos, norm, col,
      [ax - nx * roadHalfW, ay, az - nz * roadHalfW],
      [bx - nx * roadHalfW, by, bz - nz * roadHalfW],
      [bx + nx * roadHalfW, by, bz + nz * roadHalfW],
      [ax + nx * roadHalfW, ay, az + nz * roadHalfW],
      0, 1, 0, cRoad.r, cRoad.g, cRoad.b
    );

    for (const s of [-1, 1]) {
      const skipPar = s < 0 ? skipParapetLeft : skipParapetRight;
      const effParH = skipPar ? 0 : parapetH;
      const parTopA = ay + effParH;
      const parTopB = by + effParH;
      const wIn = s * roadHalfW;
      const wOut = s * deckHalfW;
      const pA0 = [ax + nx * Math.min(wIn, wOut), parTopA, az + nz * Math.min(wIn, wOut)];
      const pB0 = [bx + nx * Math.min(wIn, wOut), parTopB, bz + nz * Math.min(wIn, wOut)];
      const pB1 = [bx + nx * Math.max(wIn, wOut), parTopB, bz + nz * Math.max(wIn, wOut)];
      const pA1 = [ax + nx * Math.max(wIn, wOut), parTopA, az + nz * Math.max(wIn, wOut)];
      // When crossing another elevated bridge deck (`skipPar`), trim the raised parapet wall flush to deck height
      const topCol = skipPar ? cRoad : cParapet;
      pushQuad(pos, norm, col, pA0, pB0, pB1, pA1, 0, 1, 0, topCol.r, topCol.g, topCol.b);

      if (!skipPar) {
        pushQuad(
          pos, norm, col,
          [ax + nx * wIn, ay, az + nz * wIn],
          [bx + nx * wIn, by, bz + nz * wIn],
          [bx + nx * wIn, parTopB, bz + nz * wIn],
          [ax + nx * wIn, parTopA, az + nz * wIn],
          -nx * s, 0, -nz * s, cCurb.r, cCurb.g, cCurb.b
        );
      }

      pushQuad(
        pos, norm, col,
        [ax + nx * wOut, botA, az + nz * wOut],
        [bx + nx * wOut, botB, bz + nz * wOut],
        [bx + nx * wOut, parTopB, bz + nz * wOut],
        [ax + nx * wOut, parTopA, az + nz * wOut],
        nx * s, 0, nz * s, cGirder.r, cGirder.g, cGirder.b
      );
    }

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
    if (safeStartAbut) {
      pushQuad(
        pos, norm, col,
        [ax - nx * deckHalfW, botA, az - nz * deckHalfW],
        [ax + nx * deckHalfW, botA, az + nz * deckHalfW],
        [ax + nx * deckHalfW, ay, az + nz * deckHalfW],
        [ax - nx * deckHalfW, ay, az - nz * deckHalfW],
        -tx, 0, -tz, cGirder.r, cGirder.g, cGirder.b
      );
    }
    if (safeEndAbut) {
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

  // Collect all sub-quads across urban overpasses & highway bridges first so elevated intersections
  // can automatically open crossing parapets and apply micro height offsets to prevent coplanar deck z-fighting!
  const pendingSubs = [];
  let nextChainOrder = 0;

  // Group urban overpassSegments by chainId into continuous multi-stake bridge polylines!
  const chainsById = new Map();
  for (let i = 0; i < overpassSegments.length; i++) {
    const ov = overpassSegments[i];
    const cid = ov.chainId ?? (-1 - i);
    let list = chainsById.get(cid);
    if (!list) { list = []; chainsById.set(cid, list); }
    list.push(ov);
  }

  for (const [cid, ovList] of chainsById.entries()) {
    const chainOrder = nextChainOrder++;
    const chainKey = `ov:${cid}`;
    const yMicro = (chainOrder % 11) * 0.00024;
    const stakes = [];
    let cumM = 0;
    for (let i = 0; i < ovList.length; i++) {
      const ov = ovList[i];
      const s = ov.seg;
      const ax = s.x0 * worldScale, az = s.z0 * worldScale;
      const bx = s.x1 * worldScale, bz = s.z1 * worldScale;
      const dx = bx - ax, dz = bz - az;
      const lenU = Math.hypot(dx, dz);
      if (lenU < 1e-4) continue;
      const tx = dx / lenU, tz = dz / lenU;
      const nx = -tz, nz = tx;
      const lenM = lenU / worldScale;
      const subs = Math.max(1, Math.min(16, Math.ceil(lenM / 6.5)));
      const girderThick = ov.isArterial ? 0.016 : 0.013;
      const parapetH = ov.isArterial ? 0.010 : 0.008;
      const cRoad = ov.isArterial ? cAsphaltAve : cAsphaltLoc;

      for (let k = 0; k < subs; k++) {
        const t0 = k / subs, t1 = (k + 1) / subs;
        const x0 = ax + dx * t0, z0 = az + dz * t0;
        const x1 = ax + dx * t1, z1 = az + dz * t1;
        const y0 = ov.y0 + (ov.y1 - ov.y0) * t0 + yMicro;
        const y1 = ov.y0 + (ov.y1 - ov.y0) * t1 + yMicro;
        pendingSubs.push({
          chainKey,
          ax: x0, az: z0, ay: y0,
          bx: x1, bz: z1, by: y1,
          nx, nz,
          roadHalfW: ov.roadHalfW,
          girderThick,
          parapetH,
          cRoad,
          emitStartAbut: i === 0 && k === 0,
          emitEndAbut: i === ovList.length - 1 && k === subs - 1
        });
      }

      if (stakes.length === 0) {
        stakes.push({ x: s.x0, z: s.z0, distM: 0, yRoad: ov.y0, tx, tz, ov });
      }
      cumM += lenM;
      stakes.push({ x: s.x1, z: s.z1, distM: cumM, yRoad: ov.y1, tx, tz, ov });
    }

    if (stakes.length >= 2) {
      const ov0 = ovList[0];
      const girderThick = ov0.isArterial ? 0.016 : 0.013;
      const deckFullW = (ov0.roadHalfW + 0.0055) * 1.92;
      sampleViaductSpanArchedPiers({
        stakes,
        i0: 0,
        i1: stakes.length - 1,
        pitchM: 26,
        evalFrameAtStakePairFn: (sA, sB, t) => {
          const ux = (sA.x + (sB.x - sA.x) * t) * worldScale;
          const uz = (sA.z + (sB.z - sA.z) * t) * worldScale;
          const yRoad = sA.yRoad * (1 - t) + sB.yRoad * t;
          let tx = sA.tx + (sB.tx - sA.tx) * t;
          let tz = sA.tz + (sB.tz - sA.tz) * t;
          const tl = Math.hypot(tx, tz) || 1;
          return { ux, uz, yTop: yRoad - girderThick + 0.0015, tx: tx / tl, tz: tz / tl, baseW: deckFullW };
        },
        d: 0.026,
        lineId: '__road_overpass__',
        roadIndex,
        isBoxClearOfTracksFn,
        sampleTerrainYFn,
        isInsideStationShedFn,
        worldScale,
        outPierChains: pierChains
      });
    }
  }

  // 2. Intercity National Highway Overpass Spans (subdivided so junction parapets open cleanly + micro-staggered Y!)
  for (let hi = 0; hi < highwayBridgeRuns.length; hi++) {
    const run = highwayBridgeRuns[hi];
    const { stakes, i0, i1, roadHalfW = 0.056, sampleYFn } = run;
    if (!stakes || i1 <= i0) continue;
    const chainOrder = nextChainOrder++;
    const chainKey = `hwy:${hi}`;
    const yMicro = (chainOrder % 11) * 0.00024;
    const girderThick = 0.020;
    const parapetH = 0.011;
    const deckFullW = (roadHalfW + 0.0055) * 1.92;

    for (let i = i0; i < i1; i++) {
      const a = stakes[i], b = stakes[i + 1];
      const ax = a.x * worldScale, az = a.z * worldScale;
      const bx = b.x * worldScale, bz = b.z * worldScale;
      const dx = bx - ax, dz = bz - az;
      const dl = Math.hypot(dx, dz) || 1e-4;
      const nx = -dz / dl, nz = dx / dl;
      const ay = sampleYFn(a);
      const by = sampleYFn(b);
      const subs = Math.max(1, Math.min(8, Math.ceil((dl / worldScale) / 6.5)));
      for (let k = 0; k < subs; k++) {
        const t0 = k / subs, t1 = (k + 1) / subs;
        pendingSubs.push({
          chainKey,
          ax: ax + dx * t0, az: az + dz * t0, ay: ay + (by - ay) * t0 + yMicro,
          bx: ax + dx * t1, bz: az + dz * t1, by: ay + (by - ay) * t1 + yMicro,
          nx, nz,
          roadHalfW,
          girderThick,
          parapetH,
          cRoad: cAsphaltHwy,
          emitStartAbut: i === i0 && k === 0,
          emitEndAbut: i === i1 - 1 && k === subs - 1
        });
      }
    }

    sampleViaductSpanArchedPiers({
      stakes,
      i0,
      i1,
      pitchM: 30,
      evalFrameAtStakePairFn: (sA, sB, t) => {
        const ux = (sA.x + (sB.x - sA.x) * t) * worldScale;
        const uz = (sA.z + (sB.z - sA.z) * t) * worldScale;
        const yRoad = sampleYFn(sA) * (1 - t) + sampleYFn(sB) * t;
        let tx = sA.tx + (sB.tx - sA.tx) * t;
        let tz = sA.tz + (sB.tz - sA.tz) * t;
        const tl = Math.hypot(tx, tz) || 1;
        return { ux, uz, yTop: yRoad - girderThick + 0.0015, tx: tx / tl, tz: tz / tl, baseW: deckFullW };
      },
      d: 0.030,
      lineId: '__highway__',
      roadIndex,
      isBoxClearOfTracksFn,
      sampleTerrainYFn,
      isInsideStationShedFn,
      worldScale,
      outPierChains: pierChains
    });
  }

  // Spatial index of elevated bridge sub-quads to detect deck-to-deck intersections and suppress blocking parapets
  const CELL = 0.25;
  const subGrid = new Map();
  for (let idx = 0; idx < pendingSubs.length; idx++) {
    const q = pendingSubs[idx];
    const pad = q.roadHalfW + 0.02;
    const c0 = Math.floor((Math.min(q.ax, q.bx) - pad) / CELL);
    const c1 = Math.floor((Math.max(q.ax, q.bx) + pad) / CELL);
    const r0 = Math.floor((Math.min(q.az, q.bz) - pad) / CELL);
    const r1 = Math.floor((Math.max(q.az, q.bz) + pad) / CELL);
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const key = `${c},${r}`;
        let bkt = subGrid.get(key);
        if (!bkt) { bkt = []; subGrid.set(key, bkt); }
        bkt.push(idx);
      }
    }
  }

  const isSideInsideOtherDeck = (q, sideSign) => {
    const vx = q.bx - q.ax, vz = q.bz - q.az;
    for (const t of [0.12, 0.5, 0.88]) {
      const px = q.ax + vx * t + q.nx * (sideSign * q.roadHalfW);
      const pz = q.az + vz * t + q.nz * (sideSign * q.roadHalfW);
      const py = q.ay + (q.by - q.ay) * t;
      const bkt = subGrid.get(`${Math.floor(px / CELL)},${Math.floor(pz / CELL)}`);
      if (!bkt) continue;
      for (let bi = 0; bi < bkt.length; bi++) {
        const o = pendingSubs[bkt[bi]];
        if (o.chainKey === q.chainKey) continue;
        const odx = o.bx - o.ax, odz = o.bz - o.az;
        const ol2 = odx * odx + odz * odz;
        const ot = ol2 > 1e-9 ? Math.max(0, Math.min(1, ((px - o.ax) * odx + (pz - o.az) * odz) / ol2)) : 0;
        const dist = Math.hypot(px - (o.ax + odx * ot), pz - (o.az + odz * ot));
        if (dist <= o.roadHalfW + 0.0065) {
          const oy = o.ay + (o.by - o.ay) * ot;
          if (Math.abs(oy - py) < 0.026) return true;
        }
      }
    }
    return false;
  };

  for (let idx = 0; idx < pendingSubs.length; idx++) {
    const q = pendingSubs[idx];
    const skipL = isSideInsideOtherDeck(q, -1);
    const skipR = isSideInsideOtherDeck(q, 1);
    emitBridgeSubQuad(
      q.ax, q.az, q.ay, q.bx, q.bz, q.by, q.nx, q.nz,
      q.roadHalfW, q.girderThick, q.parapetH, q.cRoad,
      q.emitStartAbut, q.emitEndAbut,
      skipL, skipR
    );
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

  return { bridgeMesh, pierChains, piers };
}

// ============================================================================
// 5. 3D JAPANESE AT-GRADE LEVEL CROSSINGS (`踏切 / 平交道`)
// ============================================================================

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

  for (let i = 0; i < levelCrossings.length; i++) {
    const cr = levelCrossings[i];
    const ch = trackDetailSystem._getChunk(cr.cx, cr.railY, cr.cz);
    const pos = ch.infraPos, norm = ch.infraNorm, col = ch.infraCol;
    const gPos = ch.glowPos, gNorm = ch.glowNorm, gCol = ch.glowCol;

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

    const crossLenAlongTrack = cr.roadHalfW * 2 + 0.012;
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

    const roadLift = cr.isArterial ? 0.024 : 0.018;
    for (const sApproach of [-1, 1]) {
      const ftx = -cr.rux * sApproach;
      const ftz = -cr.ruz * sApproach;
      const fnx = -ftz;
      const fnz = ftx;

      for (const extraStop of [0.016, 0.028, 0.042, 0.056]) {
        const stopDistU = cr.flatHalfU + extraStop;
        const sx = cr.cx + cr.rux * (sApproach * stopDistU);
        const sz = cr.cz + cr.ruz * (sApproach * stopDistU);
        const yRoad = evalGroundRoadY ? evalGroundRoadY(sx, sz, roadLift, 1.0) : cr.deckY;
        const yLine = yRoad + 0.0007;
        if (!isBoxClearOfTracksFn || isBoxClearOfTracksFn(sx, sz, cr.roadHalfW + 0.014, yLine - 0.008, yLine + 0.015)) {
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

  const cBody = new THREE.Color(0xffffff);
  const cGlass = new THREE.Color(0x2a3642);
  const cTire = new THREE.Color(0x1e2226);
  const cHead = new THREE.Color(0xfff6d6);
  const cTail = new THREE.Color(0xe03228);

  pushBox(pos, norm, col, -0.48, +0.48, 0.16, 0.56, -0.50, +0.50, cBody, cBody, false);
  pushBox(pos, norm, col, -0.42, +0.42, 0.56, 0.96, -0.26, +0.24, cBody, cGlass, true);
  for (const sx of [-1, 1]) {
    for (const sz of [-0.31, +0.31]) {
      const x0 = sx < 0 ? -0.51 : +0.36;
      const x1 = sx < 0 ? -0.36 : +0.51;
      pushBox(pos, norm, col, x0, x1, 0.0, 0.24, sz - 0.11, sz + 0.11, cTire, cTire, false);
    }
  }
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

  build({
    highwayPolylines = [],
    avenueGroundSegs = [],
    avenueOverpassSegs = [],
    levelCrossings = [],
    evalGroundRoadY,
    isBoxClearOfTracksFn = null,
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

      const routeCrossings = [];
      if (levelCrossings.length > 0) {
        for (let i = 0; i < pts3D.length - 1; i++) {
          const A = pts3D[i], B = pts3D[i + 1];
          for (let ci = 0; ci < levelCrossings.length; ci++) {
            const cr = levelCrossings[ci];
            if (Math.abs(cr.cx - (A.ux + B.ux) * 0.5) > 0.55 || Math.abs(cr.cz - (A.uz + B.uz) * 0.5) > 0.55) continue;
            const hit = pointToSegDist2D(cr.cx, cr.cz, A.ux, A.uz, B.ux, B.uz);
            if (hit.dist < 0.095) {
              const ay = A.uy + (B.uy - A.uy) * hit.t;
              if (Math.abs(ay - cr.railY) > 0.045) continue;
              const sM = cumM[i] + (cumM[i + 1] - cumM[i]) * hit.t;
              const stopHalfM = (cr.flatHalfU + 0.048) / ws;
              if (!routeCrossings.some(rc => Math.abs(rc.sM - sM) < 28)) {
                routeCrossings.push({ sM, stopHalfM, ux: cr.cx, uz: cr.cz, railY: cr.railY });
              }
            }
          }
        }
      }

      routes.push({ pts: pts3D, cumM, totalM, laneOffsetU, baseSpeedMps: speedMps, isHighway, routeCrossings });
    };

    for (let hi = 0; hi < highwayPolylines.length; hi++) {
      const pts = highwayPolylines[hi];
      if (pts && pts.length >= 2) {
        addPolylineRoute(pts, 0.022, 23.5, true);
      }
    }

    const allAveEdges = [];
    for (let i = 0; i < avenueGroundSegs.length; i++) {
      allAveEdges.push({ s: avenueGroundSegs[i], ov: null });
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

      const evalCarAtS = (sTest, dirTest) => {
        const cum = rt.cumM, pts = rt.pts;
        let idx = 0;
        while (idx < pts.length - 2 && cum[idx + 1] < sTest) idx++;
        const spanM = Math.max(1e-3, cum[idx + 1] - cum[idx]);
        const t = Math.max(0, Math.min(1, (sTest - cum[idx]) / spanM));
        const A = pts[idx], B = pts[idx + 1];
        const dx = (B.ux - A.ux) * dirTest, dz = (B.uz - A.uz) * dirTest;
        const hLen = Math.hypot(dx, dz) || 1e-5;
        const fx = dx / hLen, fz = dz / hLen;
        return {
          ux: A.ux + (B.ux - A.ux) * t + fz * rt.laneOffsetU,
          uy: A.uy + (B.uy - A.uy) * t + 0.0004,
          uz: A.uz + (B.uz - A.uz) * t - fx * rt.laneOffsetU
        };
      };

      for (const dir of [1, -1]) {
        for (let k = 0; k < perDir && this.vehicles.length < MAX_VEHICLES; k++) {
          let sM = ((k + 0.22 + rand() * 0.55) / perDir) * rt.totalM;
          for (let ci = 0; ci < rt.routeCrossings.length; ci++) {
            const rc = rt.routeCrossings[ci];
            const guard = rc.stopHalfM + 12;
            if (Math.abs(sM - rc.sM) < guard) {
              sM = Math.max(12, Math.min(rt.totalM - 12, rc.sM - dir * (guard + 8)));
            }
          }
          if (isBoxClearOfTracksFn) {
            let safeSpawn = false;
            for (let step = 0; step < 10; step++) {
              const candS = Math.max(10, Math.min(rt.totalM - 10, sM + step * 22 * (step % 2 === 0 ? 1 : -1)));
              const cp = evalCarAtS(candS, dir);
              if (isBoxClearOfTracksFn(cp.ux, cp.uz, 0.048, cp.uy - 0.008, cp.uy + 0.036)) {
                sM = candS;
                safeSpawn = true;
                break;
              }
            }
            if (!safeSpawn) continue;
          }
          const kindRoll = rand();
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

  update(dt, trains = [], camPos = null, inRide = false, camDistance = 10) {
    if (!this.instMesh || this.vehicles.length === 0) return;

    const showTraffic = inRide || camDistance <= 165;
    if (this.instMesh.visible !== showTraffic) {
      this.instMesh.visible = showTraffic;
    }
    if (!showTraffic && dt > 0) return;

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

    const visScale = inRide || camDistance <= 14 ? 1.0 : Math.min(2.1, 1.0 + (camDistance - 14) * 0.016);
    const matArr = this.instMesh.instanceMatrix.array;
    const dummy = this._dummy;

    for (let i = 0; i < this.vehicles.length; i++) {
      const v = this.vehicles[i];
      const rt = this.routes[v.routeIdx];
      let targetSpd = v.speedMps;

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
