// Japanese-Style Radial-Concentric TOD Urban World Generator
// - Railway-in-the-median twin flanking roads along every urban railway corridor (left & right roads
//   hugging the tracks cleanly, never overlapping rails or stations).
// - Clean radial-spoke + concentric-ring street webs centered on every station (no rigid square grid),
//   with outer-sector mid-spokes so blocks stay compact and 100% of buildings front a road.
// - Strict 2-tier skyline matching real proportions:
//     * Core High-Rise Zone (around each station, ~400m diameter on ward stations / up to 380m radius on hubs):
//       Dense, properly proportioned commercial/office high-rises with steep bell-curve height peak.
//     * Outside Core: 100% low-rise houses (矮房子, 5–9m) dense near the core and tapering smoothly sparser outward.

import { createRNG } from './noise.js';
import { createForestField } from './vegetation.js';
import { PlanarRoadGraph, segToSegDist } from './roadGraph.js';
import { computeLinePassingZones, PASSING_TURNOUT_HALF_M } from './trains.js';

function buildConvexPlazaPolygon(cx, cz, rawPoints) {
  // Deduplicate input points within 5m
  const pts = [];
  for (let i = 0; i < rawPoints.length; i++) {
    const p = rawPoints[i];
    if (!pts.some((q) => Math.hypot(p.x - q.x, p.z - q.z) < 5.0)) {
      pts.push({ x: p.x, z: p.z });
    }
  }
  if (pts.length < 3) return null;

  // Andrew's Monotone Chain 2D Convex Hull
  pts.sort((a, b) => (a.x !== b.x ? a.x - b.x : a.z - b.z));
  const cross = (o, a, b) => (a.x - o.x) * (b.z - o.z) - (a.z - o.z) * (b.x - o.x);
  const lower = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  let hull = lower.concat(upper);

  // Merge any tiny hull edge (< 10m) so every polygon side is a clean straight street
  if (hull.length > 4) {
    const cleaned = [];
    for (let i = 0; i < hull.length; i++) {
      const cur = hull[i];
      if (cleaned.length === 0 || Math.hypot(cur.x - cleaned[cleaned.length - 1].x, cur.z - cleaned[cleaned.length - 1].z) >= 10.0) {
        cleaned.push(cur);
      }
    }
    if (cleaned.length >= 4 && Math.hypot(cleaned[0].x - cleaned[cleaned.length - 1].x, cleaned[0].z - cleaned[cleaned.length - 1].z) < 10.0) {
      cleaned.pop();
    }
    if (cleaned.length >= 3) hull = cleaned;
  }

  let rBound = 0;
  const planes = [];
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i];
    const b = hull[(i + 1) % hull.length];
    const d = Math.hypot(a.x - cx, a.z - cz);
    if (d > rBound) rBound = d;
    const ex = b.x - a.x;
    const ez = b.z - a.z;
    const el = Math.hypot(ex, ez) || 1;
    let nx = -ez / el;
    let nz = ex / el;
    // Orient normal strictly outward from station center (cx, cz)
    if ((a.x - cx) * nx + (a.z - cz) * nz < 0) {
      nx = -nx;
      nz = -nz;
    }
    planes.push({ ax: a.x, az: a.z, nx, nz });
  }

  return { cx, cz, rBound, vertices: hull, planes };
}

function packGridKey(cx, cz) {
  return ((cx + 32768) << 16) | ((cz + 32768) & 0xffff);
}

function pointToSegDistSq(px, pz, x0, z0, x1, z1) {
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

function isInsideConvexPlaza(px, pz, plaza, shrinkM = 0) {
  const lim = plaza.rBound - shrinkM + 2;
  const dx = px - plaza.cx;
  const dz = pz - plaza.cz;
  if (Math.abs(dx) > lim || Math.abs(dz) > lim || dx * dx + dz * dz > lim * lim) return false;
  const planes = plaza.planes;
  for (let i = 0; i < planes.length; i++) {
    const pl = planes[i];
    if ((px - pl.ax) * pl.nx + (pz - pl.az) * pl.nz >= -shrinkM) return false;
  }
  return true;
}

function rayExitOnConvexPlaza(ox, oz, dx, dz, plaza) {
  let bestT = Infinity;
  for (let i = 0; i < plaza.planes.length; i++) {
    const pl = plaza.planes[i];
    const denom = dx * pl.nx + dz * pl.nz;
    if (denom > 1e-6) {
      const t = ((pl.ax - ox) * pl.nx + (pl.az - oz) * pl.nz) / denom;
      if (t > 0 && t < bestT) bestT = t;
    }
  }
  if (!Number.isFinite(bestT)) return { x: ox + dx * 32, z: oz + dz * 32 };
  const hx = ox + dx * bestT;
  const hz = oz + dz * bestT;
  // Snap to polygon corner vertex if within 11m for crisp spiderweb corner joints!
  for (let i = 0; i < plaza.vertices.length; i++) {
    const v = plaza.vertices[i];
    if (Math.hypot(hx - v.x, hz - v.z) <= 11.0) {
      return { x: v.x, z: v.z };
    }
  }
  return { x: hx, z: hz };
}

const DIRS_8 = [
  { dc: 1, dr: 0, len: 1 },
  { dc: -1, dr: 0, len: 1 },
  { dc: 0, dr: 1, len: 1 },
  { dc: 0, dr: -1, len: 1 },
  { dc: 1, dr: 1, len: Math.SQRT2 },
  { dc: 1, dr: -1, len: Math.SQRT2 },
  { dc: -1, dr: 1, len: Math.SQRT2 },
  { dc: -1, dr: -1, len: Math.SQRT2 }
];

export const TOD_CORE_RADIUS_M = 380;

function pointToSegDist(px, pz, x0, z0, x1, z1) {
  const dx = x1 - x0;
  const dz = z1 - z0;
  const lenSq = dx * dx + dz * dz;
  if (lenSq < 1e-6) return Math.hypot(px - x0, pz - z0);
  let t = ((px - x0) * dx + (pz - z0) * dz) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  return Math.hypot(px - (x0 + dx * t), pz - (z0 + dz * t));
}

function segIntersect(ax, az, bx, bz, cx, cz, dx, dz) {
  const rx = bx - ax;
  const rz = bz - az;
  const sx = dx - cx;
  const sz = dz - cz;
  const denom = rx * sz - rz * sx;
  if (Math.abs(denom) < 1e-6) return null;
  const qpx = cx - ax;
  const qpz = cz - az;
  const t = (qpx * sz - qpz * sx) / denom;
  const u = (qpx * rz - qpz * rx) / denom;
  if (t > 0.01 && t < 0.99 && u > 0.01 && u < 0.99) {
    return { t, u, x: ax + rx * t, z: az + rz * t };
  }
  return null;
}

function unsignedCrossingAngle(dx1, dz1, dx2, dz2) {
  const l1 = Math.hypot(dx1, dz1) || 1;
  const l2 = Math.hypot(dx2, dz2) || 1;
  const cos = Math.min(1, Math.abs((dx1 * dx2 + dz1 * dz2) / (l1 * l2)));
  return Math.acos(cos);
}

function pointToOBBDist(px, pz, box) {
  const dx = px - box.x;
  const dz = pz - box.z;
  const localD = dx * box.ux + dz * box.uz;
  const localW = dx * box.rx + dz * box.rz;
  const ex = Math.max(0, Math.abs(localW) - box.halfW);
  const ez = Math.max(0, Math.abs(localD) - box.halfD);
  return Math.hypot(ex, ez);
}

/**
 * Builds a deterministic, strictly convex, strongly NON-CIRCULAR irregular M-sided polygon
 * (M = 6..8 straight facets, elongated ~1.55:1–1.80:1 + off-center forecourt asymmetry)
 * around station `nd`, straddling every outgoing railway ray so closed polygonal street rings
 * wrap 360° around the station ("形式上围成一个圈儿，但是不要是圆，绝不搞成几个断开的扇形").
 */
function buildStationDistrictPolygon(nd, railRaysInput, terrain, rng) {
  const TWO_PI = Math.PI * 2;
  const normAng = (a) => {
    let r = a % TWO_PI;
    return r < 0 ? r + TWO_PI : r;
  };

  // 1. Deduplicate & sort outgoing railway rays in [0, 2*PI)
  const rawRays = (railRaysInput && railRaysInput.length >= 2 ? railRaysInput : [nd.angle, nd.angle + Math.PI])
    .map(normAng)
    .sort((a, b) => a - b);
  const rays = [];
  for (let i = 0; i < rawRays.length; i++) {
    const a = rawRays[i];
    if (
      rays.length === 0 ||
      (a - rays[rays.length - 1] >= 0.30 && TWO_PI - (a - rays[0]) >= 0.30)
    ) {
      rays.push(a);
    }
  }
  if (rays.length === 1) rays.push(normAng(rays[0] + Math.PI));

  const targetM =
    nd.nodeType === 'main_city' ? (rng() < 0.45 ? 13 : 14) :
    nd.nodeType === 'subcenter' ? (rng() < 0.55 ? 11 : 12) :
    nd.nodeType === 'tram_stop' ? 10 :
    (rng() < 0.56 ? 10 : 11);

  // 2. Allocate polygon corner angles across rail-bounded sectors so ring avenues bend organically (~25-32°)
  //    and meet radial spokes at clean ~75-95° intersections without acute splinters!
  const cornerAngles = [];
  const S = rays.length;
  for (let i = 0; i < S; i++) {
    const a0 = rays[i];
    const a1 = rays[(i + 1) % S];
    let span = a1 - a0;
    if (span <= 0) span += TWO_PI;

    if (span < 0.40) {
      continue;
    }
    if (span <= 0.95) {
      const jitter = (rng() - 0.5) * Math.min(0.05, span * 0.07);
      cornerAngles.push(normAng(a0 + span * 0.5 + jitter));
    } else {
      const kSec = Math.max(2, Math.min(7, Math.round((span / TWO_PI) * targetM)));
      const railMargin = Math.min(0.32, span * 0.14);
      const usable = Math.max(0.2, span - 2 * railMargin);
      for (let j = 0; j < kSec; j++) {
        const baseFrac = kSec === 1 ? 0.5 : (j + 0.5) / kSec;
        const maxJit = (usable / kSec) * 0.16;
        const off = railMargin + usable * baseFrac + (rng() - 0.5) * maxJit;
        cornerAngles.push(normAng(a0 + off));
      }
    }
  }

  cornerAngles.sort((a, b) => a - b);
  if (cornerAngles.length < 8) {
    cornerAngles.length = 0;
    const mFallback = 10;
    const base = normAng(nd.angle + 0.31);
    for (let k = 0; k < mFallback; k++) {
      cornerAngles.push(normAng(base + (k / mFallback) * TWO_PI));
    }
    cornerAngles.sort((a, b) => a - b);
  }

  // 3. Sample corners on a gently asymmetric organic ellipse (smooth natural bends, zero razor-sharp wedges)
  const corridorAng = nd.angle + (rng() - 0.5) * 0.34;
  const aAxis = 1.09 + rng() * 0.08;
  const bAxis = 0.88 + rng() * 0.06;

  const sidePosX = nd.x + (nd.nx || 1) * 135;
  const sidePosZ = nd.z + (nd.nz || 0) * 135;
  const sideNegX = nd.x - (nd.nx || 1) * 135;
  const sideNegZ = nd.z - (nd.nz || 0) * 135;
  const hPos = terrain.sampleElevationWorld(sidePosX, sidePosZ);
  const hNeg = terrain.sampleElevationWorld(sideNegX, sideNegZ);
  const scorePos = (hPos > 1.5 && hPos < nd.elevation + 55 ? 1 : -1) - terrain.sampleRiverWorld(sidePosX, sidePosZ);
  const scoreNeg = (hNeg > 1.5 && hNeg < nd.elevation + 55 ? 1 : -1) - terrain.sampleRiverWorld(sideNegX, sideNegZ);
  const prefSide = scorePos >= scoreNeg ? 1 : -1;
  const foreAng = Math.atan2((nd.nx || 1) * prefSide, (nd.nz || 0) * prefSide) + (rng() - 0.5) * 0.65;
  const shiftMag = 0.04 + rng() * 0.04;
  const ox = Math.sin(foreAng) * shiftMag;
  const oz = Math.cos(foreAng) * shiftMag;

  const cosC = Math.cos(corridorAng);
  const sinC = Math.sin(corridorAng);
  const ou = ox * sinC + oz * cosC;
  const ov = ox * cosC - oz * sinC;

  const rawVerts = [];
  for (let k = 0; k < cornerAngles.length; k++) {
    const ang = cornerAngles[k];
    const ux = Math.sin(ang);
    const uz = Math.cos(ang);
    const du = ux * sinC + uz * cosC;
    const dv = ux * cosC - uz * sinC;

    const A = (du * du) / (aAxis * aAxis) + (dv * dv) / (bAxis * bAxis);
    const B = (du * ou) / (aAxis * aAxis) + (dv * ov) / (bAxis * bAxis);
    const C = (ou * ou) / (aAxis * aAxis) + (ov * ov) / (bAxis * bAxis) - 1.0;
    const disc = Math.max(0.01, B * B - A * C);
    const r = (B + Math.sqrt(disc)) / A;
    rawVerts.push({ x: ux * r, z: uz * r, ux, uz, ang, rad: r });
  }

  // Compute outward half-planes & normalize mean support distance so scale R matches catchR/coreR
  const M = rawVerts.length;
  let sumH = 0;
  const rawPlanes = [];
  for (let k = 0; k < M; k++) {
    const a = rawVerts[k];
    const b = rawVerts[(k + 1) % M];
    const ex = b.x - a.x;
    const ez = b.z - a.z;
    const el = Math.hypot(ex, ez) || 1;
    let nx = -ez / el;
    let nz = ex / el;
    if (a.x * nx + a.z * nz < 0) {
      nx = -nx;
      nz = -nz;
    }
    const h = Math.max(0.25, a.x * nx + a.z * nz);
    sumH += h;
    rawPlanes.push({ nx, nz, h });
  }

  const normFactor = 0.94 / (sumH / M);
  let rMaxMul = 0;
  const vertices = rawVerts.map((v) => {
    const rad = v.rad * normFactor;
    if (rad > rMaxMul) rMaxMul = rad;
    return {
      x: v.ux * rad,
      z: v.uz * rad,
      ux: v.ux,
      uz: v.uz,
      ang: v.ang,
      rad
    };
  });
  const planes = rawPlanes.map((p) => {
    const h = p.h * normFactor;
    return { nx: p.nx, nz: p.nz, h, invH: 1.0 / h };
  });

  return { vertices, planes, rMaxMul: Math.max(1.05, rMaxMul), rays };
}

function evalDistrictPolyDist(poly, dx, dz) {
  if (!poly) return Math.hypot(dx, dz);
  const planes = poly.planes;
  let maxD = 0;
  for (let i = 0; i < planes.length; i++) {
    const pl = planes[i];
    const d = (dx * pl.nx + dz * pl.nz) * pl.invH;
    if (d > maxD) maxD = d;
  }
  return maxD;
}

export class UrbanWorldGenerator {
  /**
   * @param {import('./terrain.js').TerrainSystem} terrain
   */
  constructor(terrain) {
    this.terrain = terrain;
  }

  generate(stations, railwayLines, urbanRailData = null) {
    const rng = createRNG(this.terrain.seed + 6180);

    const halfWM = this.terrain.widthM * 0.5;
    const halfHM = this.terrain.heightM * 0.5;

    // 1. Coarse 20m global grid for Intercity Highway A* pathfinder (1=rail, 2=highway)
    const railCellM = 20;
    const railCols = Math.ceil(this.terrain.widthM / railCellM);
    const railRows = Math.ceil(this.terrain.heightM / railCellM);
    const railGrid = new Uint8Array(railCols * railRows);

    const markGlobal = (wx, wz, radM, val) => {
      const c0 = Math.floor((wx - radM + halfWM) / railCellM);
      const c1 = Math.floor((wx + radM + halfWM) / railCellM);
      const r0 = Math.floor((wz - radM + halfHM) / railCellM);
      const r1 = Math.floor((wz + radM + halfHM) / railCellM);
      for (let r = Math.max(0, r0); r <= Math.min(railRows - 1, r1); r++) {
        const rowOff = r * railCols;
        for (let c = Math.max(0, c0); c <= Math.min(railCols - 1, c1); c++) {
          if (railGrid[rowOff + c] < val) railGrid[rowOff + c] = val;
        }
      }
    };

    const markGlobalSeg = (x0, z0, x1, z1, halfWidthM, val) => {
      const len = Math.hypot(x1 - x0, z1 - z0);
      const steps = Math.max(1, Math.ceil(len / 12));
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        markGlobal(x0 + (x1 - x0) * t, z0 + (z1 - z0) * t, halfWidthM, val);
      }
    };

    const sampleRailGrid = (wx, wz) => {
      const c = Math.floor((wx + halfWM) / railCellM);
      const r = Math.floor((wz + halfHM) / railCellM);
      if (c < 0 || c >= railCols || r < 0 || r >= railRows) return 0;
      return railGrid[r * railCols + c];
    };

    // 2. Exact Spatial Hash for ALL Railway Corridors
    const railHashCellM = 140;
    const railSegHash = new Map();
    const allRailSegs = [];
    const registerRailSeg = (x0, z0, x1, z1, halfW, lineId = null, isBridge = false) => {
      const idx = allRailSegs.length;
      const minX = Math.min(x0, x1);
      const maxX = Math.max(x0, x1);
      const minZ = Math.min(z0, z1);
      const maxZ = Math.max(z0, z1);
      allRailSegs.push({ x0, z0, x1, z1, minX, maxX, minZ, maxZ, halfW, lineId, isBridge: Boolean(isBridge) });
      const pad = halfW + 24;
      const c0 = Math.floor((minX - pad) / railHashCellM);
      const c1 = Math.floor((maxX + pad) / railHashCellM);
      const r0 = Math.floor((minZ - pad) / railHashCellM);
      const r1 = Math.floor((maxZ + pad) / railHashCellM);
      for (let cx = c0; cx <= c1; cx++) {
        for (let cz = r0; cz <= r1; cz++) {
          const k = packGridKey(cx, cz);
          let bkt = railSegHash.get(k);
          if (!bkt) {
            bkt = [];
            railSegHash.set(k, bkt);
          }
          bkt.push(idx);
        }
      }
    };

    const isPointClearOfRails = (px, pz, extraRadM) => {
      const pad = extraRadM + 24;
      const c0 = Math.floor((px - pad) / railHashCellM);
      const c1 = Math.floor((px + pad) / railHashCellM);
      const r0 = Math.floor((pz - pad) / railHashCellM);
      const r1 = Math.floor((pz + pad) / railHashCellM);
      for (let cx = c0; cx <= c1; cx++) {
        for (let cz = r0; cz <= r1; cz++) {
          const bkt = railSegHash.get(packGridKey(cx, cz));
          if (!bkt) continue;
          for (let i = 0; i < bkt.length; i++) {
            const rs = allRailSegs[bkt[i]];
            const thresh = rs.halfW + extraRadM;
            if (px < rs.minX - thresh || px > rs.maxX + thresh || pz < rs.minZ - thresh || pz > rs.maxZ + thresh) continue;
            if (pointToSegDistSq(px, pz, rs.x0, rs.z0, rs.x1, rs.z1) < thresh * thresh) {
              return false;
            }
          }
        }
      }
      return true;
    };

    // 3. Reserve ALL Intercity Railways (non-tunnel) & ALL Urban Railways (loop, metro, coastal, tram)
    // Enforce generous >= 5-6m physical clearance beyond outer rails on every track so buildings never clip trains
    const stThroat = new Map();
    for (const st of stations) {
      stThroat.set(st.id, { st, posMaxTc: 0, negMaxTc: 0, maxTc: 2 });
    }
    for (const line of railwayLines) {
      const tc = line.trackSpec.trackCount;
      if (line.fromStation && stThroat.has(line.fromStation.id)) {
        const info = stThroat.get(line.fromStation.id);
        if ((line.throatSignA ?? 1) >= 0) info.posMaxTc = Math.max(info.posMaxTc, tc);
        else info.negMaxTc = Math.max(info.negMaxTc, tc);
        info.maxTc = Math.max(info.maxTc, tc);
      }
      if (line.toStation && stThroat.has(line.toStation.id)) {
        const info = stThroat.get(line.toStation.id);
        if ((line.throatSignB ?? -1) >= 0) info.posMaxTc = Math.max(info.posMaxTc, tc);
        else info.negMaxTc = Math.max(info.negMaxTc, tc);
        info.maxTc = Math.max(info.maxTc, tc);
      }
      const coarseHalfM = tc === 4 ? 34 : tc === 2 ? 25 : 19;
      const baseExactHalfM = tc === 4 ? 18.0 : tc === 2 ? 13.0 : 10.5;
      const passingZones = tc === 2 ? computeLinePassingZones(line, railwayLines) : [];
      for (let i = 0; i < line.stakes.length - 1; i++) {
        const a = line.stakes[i];
        const b = line.stakes[i + 1];
        const midDist = ((a.distM || 0) + (b.distM || 0)) * 0.5;
        const inPassingZone = passingZones.some((z) => Math.abs(midDist - z.distM) <= PASSING_TURNOUT_HALF_M);
        const exactHalfM = inPassingZone ? 18.0 : baseExactHalfM;
        markGlobalSeg(a.x, a.z, b.x, b.z, inPassingZone ? 32 : coarseHalfM, 1);
        if (a.struct !== 'tunnel' || b.struct !== 'tunnel') {
          const segIsBridge = a.struct === 'bridge' && b.struct === 'bridge';
          registerRailSeg(a.x, a.z, b.x, b.z, exactHalfM, line.id || 'intercity', segIsBridge);
        }
      }
    }

    // Reserve dead-end terminal platform stubs opposite single-sided primary stations so no buildings spawn on stub tracks
    for (const info of stThroat.values()) {
      const hasPos = info.posMaxTc > 0;
      const hasNeg = info.negMaxTc > 0;
      if (hasPos === hasNeg) continue;
      const st = info.st;
      const stubSign = hasPos ? -1 : 1;
      const dx = (st.axisDirX ?? 0) * stubSign;
      const dz = (st.axisDirZ ?? 1) * stubSign;
      const stubLenM = (st.tier === '特等枢纽' ? 165 : st.tier === '一等干线站' ? 140 : 112) + 16;
      const exactHalfM = info.maxTc === 4 ? 20.0 : 15.0;
      const endX = st.x + dx * stubLenM;
      const endZ = st.z + dz * stubLenM;
      const baseDesignY = Number.isFinite(st.intercityDesignY) ? st.intercityDesignY : (st.elevation ?? 0) + 5.7;
      const stubIsBridge = baseDesignY - (st.elevation ?? 0) >= 3.6;
      markGlobalSeg(st.x, st.z, endX, endZ, info.maxTc === 4 ? 34 : 26, 1);
      registerRailSeg(st.x, st.z, endX, endZ, exactHalfM, `__stub_${st.id}__`, stubIsBridge);
    }

    if (urbanRailData && urbanRailData.urbanLines) {
      for (const uLine of urbanRailData.urbanLines) {
        const code = uLine.spec.code;
        // Underground Tier L-1 subways (-13..-29m) have ZERO surface footprint — never carve invisible surface road barriers!
        if (code === 'urban_metro') continue;
        const isSingle = (uLine.trackCount || 2) < 2;
        const rowHalfM =
          code === 'urban_loop' ? 9.5 :
          code === 'coastal_rail' ? (isSingle ? 8.0 : 9.5) :
          (isSingle ? 7.0 : 8.2); // urban_tram
        const stakes = uLine.stakes;
        for (let i = 0; i < stakes.length - 1; i++) {
          const a = stakes[i];
          const b = stakes[i + 1];
          if (a.struct === 'tunnel' && b.struct === 'tunnel') continue;
          const segIsBridge = code === 'urban_loop' || (a.struct === 'bridge' && b.struct === 'bridge');
          registerRailSeg(a.x, a.z, b.x, b.z, rowHalfM, uLine.id, segIsBridge);
        }
      }
    }

    // Station oriented bounding boxes (canopies + terminals) spatial hash
    const boxHashCellM = 180;
    const stationBoxHash = new Map();
    const stationBoxesById = new Map();
    const stationBoxes = [];
    const registerStationBox = (x, z, w, d, angle, padM = 3.0, stationId = null) => {
      const ux = Math.sin(angle);
      const uz = Math.cos(angle);
      const rx = Math.cos(angle);
      const rz = -Math.sin(angle);
      const halfW = w * 0.5 + padM;
      const halfD = d * 0.5 + padM;
      const boundR = Math.hypot(halfW, halfD);
      const box = { x, z, ux, uz, rx, rz, halfW, halfD, boundR, stationId };
      const idx = stationBoxes.length;
      stationBoxes.push(box);
      if (stationId) {
        let list = stationBoxesById.get(stationId);
        if (!list) {
          list = [];
          stationBoxesById.set(stationId, list);
        }
        list.push(box);
      }
      const c0 = Math.floor((x - boundR) / boxHashCellM);
      const c1 = Math.floor((x + boundR) / boxHashCellM);
      const r0 = Math.floor((z - boundR) / boxHashCellM);
      const r1 = Math.floor((z + boundR) / boxHashCellM);
      for (let cx = c0; cx <= c1; cx++) {
        for (let cz = r0; cz <= r1; cz++) {
          const k = packGridKey(cx, cz);
          let bkt = stationBoxHash.get(k);
          if (!bkt) {
            bkt = [];
            stationBoxHash.set(k, bkt);
          }
          bkt.push(idx);
        }
      }
    };

    const isPointClearOfStationBoxes = (px, pz, radM) => {
      const c0 = Math.floor((px - radM) / boxHashCellM);
      const c1 = Math.floor((px + radM) / boxHashCellM);
      const r0 = Math.floor((pz - radM) / boxHashCellM);
      const r1 = Math.floor((pz + radM) / boxHashCellM);
      for (let cx = c0; cx <= c1; cx++) {
        for (let cz = r0; cz <= r1; cz++) {
          const bkt = stationBoxHash.get(packGridKey(cx, cz));
          if (!bkt) continue;
          for (let i = 0; i < bkt.length; i++) {
            const box = stationBoxes[bkt[i]];
            const lim = box.boundR + radM;
            const dx = px - box.x;
            const dz = pz - box.z;
            if (Math.abs(dx) > lim || Math.abs(dz) > lim || dx * dx + dz * dz > lim * lim) continue;
            if (pointToOBBDist(px, pz, box) < radM) return false;
          }
        }
      }
      return true;
    };

    // 4. Build Station Platforms, Ekimae Terminal Buildings & Ridership-Driven TOD Node Registry
    const stationStructures = [];
    const stationTrackDirs = new Map();
    const todCircles = [];
    const todPois = [];
    const districts = [];
    const allTodNodes = [];

    // Pre-index intercity & urban line connectivity to compute realistic daily ridership (客流量) per station!
    const stationById = new Map(stations.map((s) => [s.id, s]));
    const intercityDegreeMap = new Map();
    for (const line of railwayLines) {
      for (const sid of [line.fromId, line.toId]) {
        if (sid) intercityDegreeMap.set(sid, (intercityDegreeMap.get(sid) || 0) + 1);
      }
    }
    const urbanLineById = new Map();
    const hubUrbanTrunkCount = new Map();
    if (urbanRailData?.urbanLines) {
      for (const ul of urbanRailData.urbanLines) {
        urbanLineById.set(ul.id, ul);
        if (!ul.isBranch && ul.cityId) {
          hubUrbanTrunkCount.set(ul.cityId, (hubUrbanTrunkCount.get(ul.cityId) || 0) + 1);
        }
      }
    }

    // Helper: Walk exact polyline arc-length (+1 or -1) from (segIdx, tSeg) along railway stakes
    const walkPolylineFromSeg = (stakes, isLoop, segIdx, tSeg, stepM, dir) => {
      const n = stakes.length;
      let cx = stakes[segIdx].x + (stakes[segIdx + 1].x - stakes[segIdx].x) * tSeg;
      let cz = stakes[segIdx].z + (stakes[segIdx + 1].z - stakes[segIdx].z) * tSeg;
      let rem = stepM;
      let i = segIdx;
      if (dir > 0) {
        const dFirst = Math.hypot(stakes[i + 1].x - cx, stakes[i + 1].z - cz);
        if (dFirst >= rem && dFirst > 1e-4) {
          const u = rem / dFirst;
          return { x: cx + (stakes[i + 1].x - cx) * u, z: cz + (stakes[i + 1].z - cz) * u, moved: stepM };
        }
        rem -= dFirst;
        cx = stakes[i + 1].x;
        cz = stakes[i + 1].z;
        i = i + 1;
        let guard = 0;
        while (rem > 0 && guard++ < n) {
          if (i >= n - 1) {
            if (!isLoop) break;
            i = 0;
          }
          const nxPt = stakes[i + 1].x;
          const nzPt = stakes[i + 1].z;
          const sl = Math.hypot(nxPt - cx, nzPt - cz);
          if (sl >= rem && sl > 1e-4) {
            const u = rem / sl;
            return { x: cx + (nxPt - cx) * u, z: cz + (nzPt - cz) * u, moved: stepM };
          }
          rem -= sl;
          cx = nxPt;
          cz = nzPt;
          i++;
        }
        return { x: cx, z: cz, moved: stepM - rem };
      }
      const dFirst = Math.hypot(cx - stakes[i].x, cz - stakes[i].z);
      if (dFirst >= rem && dFirst > 1e-4) {
        const u = rem / dFirst;
        return { x: cx + (stakes[i].x - cx) * u, z: cz + (stakes[i].z - cz) * u, moved: stepM };
      }
      rem -= dFirst;
      cx = stakes[i].x;
      cz = stakes[i].z;
      let guard = 0;
      while (rem > 0 && guard++ < n) {
        if (i <= 0) {
          if (!isLoop) break;
          i = n - 1;
        }
        const pxPt = stakes[i - 1].x;
        const pzPt = stakes[i - 1].z;
        const sl = Math.hypot(cx - pxPt, cz - pzPt);
        if (sl >= rem && sl > 1e-4) {
          const u = rem / sl;
          return { x: cx + (pxPt - cx) * u, z: cz + (pzPt - cz) * u, moved: stepM };
        }
        rem -= sl;
        cx = pxPt;
        cz = pzPt;
        i--;
      }
      return { x: cx, z: cz, moved: stepM - rem };
    };

    // Extract ALL railway track arms passing through or branching at station (sx, sz) so multi-line
    // crossings build X-shaped + fan-concourse stations covering 100% of every track!
    const buildAndRegisterStationComplex = ({
      id,
      x,
      z,
      y,
      isMain,
      isHub = false,
      isMajor = false,
      isTransfer = false,
      tier = 'ward',
      isCoastal = false,
      fallbackAngle = 0
    }) => {
      const rawArms = [];
      let matchedLineCount = 0;

      const closestOnStakes = (stakes, allowTunnel = false) => {
        let bestD = Infinity;
        let bestI = -1;
        let bestT = 0;
        for (let i = 0; i < stakes.length - 1; i++) {
          const a = stakes[i];
          const b = stakes[i + 1];
          if (!allowTunnel && a.struct === 'tunnel' && b.struct === 'tunnel') continue;
          const dx = b.x - a.x;
          const dz = b.z - a.z;
          const l2 = dx * dx + dz * dz;
          let t = l2 > 1e-6 ? ((x - a.x) * dx + (z - a.z) * dz) / l2 : 0;
          if (t < 0) t = 0;
          else if (t > 1) t = 1;
          const d = Math.hypot(x - (a.x + dx * t), z - (a.z + dz * t));
          if (d < bestD) {
            bestD = d;
            bestI = i;
            bestT = t;
          }
        }
        return { bestD, bestI, bestT };
      };

      // 1. Scan all Intercity Railway corridors serving or crossing (x, z)
      for (const line of railwayLines) {
        const servesExplicitly =
          line.fromStation?.id === id ||
          line.toStation?.id === id ||
          Boolean(line.commuterStops?.some((cs) => cs.id === id));
        const hit = closestOnStakes(line.stakes, false);
        if (hit.bestI < 0 || (!servesExplicitly && hit.bestD > 22)) continue;
        if (hit.bestD > 34) continue;

        matchedLineCount++;
        const tc = line.trackSpec?.trackCount || 2;
        const hasFourTracksAtStation = tc === 4 || tc === 2;
        const baseLenM = isMain ? (isHub ? 94 : isMajor ? 78 : 64) : 44;
        const baseWidthM =
          (isMain ? (hasFourTracksAtStation ? 34 : 20) : (hasFourTracksAtStation ? 30 : 18.5)) +
          Math.min(7.0, Math.max(0, hit.bestD - 1.0) * 1.85);
        const sHit0 = line.stakes[hit.bestI];
        const sHit1 = line.stakes[Math.min(line.stakes.length - 1, hit.bestI + 1)];
        const hitDesignY = (sHit0?.designY ?? y + 1.6) * (1 - hit.bestT) + (sHit1?.designY ?? y + 1.6) * hit.bestT;
        const hitTerrY = (sHit0?.terrainY ?? y) * (1 - hit.bestT) + (sHit1?.terrainY ?? y) * hit.bestT;
        const railRelElevM = Math.max(1.2, hitDesignY - hitTerrY);
        const isElev = railRelElevM >= 3.6 || sHit0?.struct === 'bridge' || sHit1?.struct === 'bridge';

        let fwdArm = null;
        let bwdArm = null;
        const pFwd = walkPolylineFromSeg(line.stakes, false, hit.bestI, hit.bestT, baseLenM, +1);
        if (pFwd.moved >= 14) {
          fwdArm = {
            angle: Math.atan2(pFwd.x - x, pFwd.z - z),
            lenM: Math.max(22, Math.min(baseLenM, pFwd.moved)),
            widthM: baseWidthM,
            isElevated: isElev,
            railRelElevM,
            isIntercity: true
          };
          rawArms.push(fwdArm);
        }
        const pBwd = walkPolylineFromSeg(line.stakes, false, hit.bestI, hit.bestT, baseLenM, -1);
        if (pBwd.moved >= 14) {
          bwdArm = {
            angle: Math.atan2(pBwd.x - x, pBwd.z - z),
            lenM: Math.max(22, Math.min(baseLenM, pBwd.moved)),
            widthM: baseWidthM,
            isElevated: isElev,
            railRelElevM,
            isIntercity: true
          };
          rawArms.push(bwdArm);
        }
        // Cover dead-end terminal platform stub on opposite side of primary stations
        if (isMain && ((fwdArm && !bwdArm) || (!fwdArm && bwdArm))) {
          const only = fwdArm || bwdArm;
          rawArms.push({
            angle: only.angle + Math.PI,
            lenM: baseLenM * 0.86,
            widthM: baseWidthM,
            isElevated: isElev,
            railRelElevM,
            isIntercity: true
          });
        }
      }

      // Ensure primary station main axis is always covered (including dead-end stub tracks)
      if (isMain && rawArms.length === 0) {
        const baseLenM = isHub ? 94 : isMajor ? 78 : 64;
        const baseWM = isHub ? 34 : isMajor ? 28 : 22;
        rawArms.push(
          { angle: fallbackAngle, lenM: baseLenM, widthM: baseWM, isElevated: true, railRelElevM: 8.0, isIntercity: true },
          { angle: fallbackAngle + Math.PI, lenM: baseLenM, widthM: baseWM, isElevated: true, railRelElevM: 8.0, isIntercity: true }
        );
      }

      // 2. Scan all Urban / Coastal / Loop / Tram corridors serving or crossing (x, z)
      const uLines = urbanRailData?.urbanLines || [];
      for (const uLine of uLines) {
        const servesExplicitly = Boolean(uLine.stops?.some((s) => s.id === id));
        const hit = closestOnStakes(uLine.stakes, false);
        if (hit.bestI < 0 || (!servesExplicitly && hit.bestD > 18)) continue;
        if (hit.bestD > 28) continue;

        matchedLineCount++;
        const code = uLine.spec?.code || 'urban_metro';
        const sHit0 = uLine.stakes[hit.bestI];
        const sHit1 = uLine.stakes[Math.min(uLine.stakes.length - 1, hit.bestI + 1)];
        const hitDesignY = (sHit0?.designY ?? y + 1.2) * (1 - hit.bestT) + (sHit1?.designY ?? y + 1.2) * hit.bestT;
        const hitTerrY = (sHit0?.terrainY ?? y) * (1 - hit.bestT) + (sHit1?.terrainY ?? y) * hit.bestT;
        if (sHit0?.struct === 'tunnel' || sHit1?.struct === 'tunnel' || (hitDesignY - hitTerrY) < -2.0) continue;
        const railRelElevM = Math.max(0.8, hitDesignY - hitTerrY);
        const isElev = code === 'urban_loop' || railRelElevM >= 3.6 || sHit0?.struct === 'bridge';
        const baseLenM = isMain
          ? (isHub ? 66 : isMajor ? 56 : 46)
          : (isTransfer || tier === 'subcenter' ? 35 : tier === 'commuter_town' ? 36 : tier === 'ward' ? 28 : 18);
        const baseWidthM =
          (code === 'urban_tram' ? 11.4 : 13.8) +
          Math.min(6.5, Math.max(0, hit.bestD - 1.0) * 1.8);

        let fwdArm = null;
        let bwdArm = null;
        const pFwd = walkPolylineFromSeg(uLine.stakes, Boolean(uLine.isLoop), hit.bestI, hit.bestT, baseLenM, +1);
        if (pFwd.moved >= 12) {
          fwdArm = {
            angle: Math.atan2(pFwd.x - x, pFwd.z - z),
            lenM: Math.max(18, Math.min(baseLenM, pFwd.moved)),
            widthM: baseWidthM,
            isElevated: isElev,
            railRelElevM,
            isIntercity: false
          };
          rawArms.push(fwdArm);
        }
        const pBwd = walkPolylineFromSeg(uLine.stakes, Boolean(uLine.isLoop), hit.bestI, hit.bestT, baseLenM, -1);
        if (pBwd.moved >= 12) {
          bwdArm = {
            angle: Math.atan2(pBwd.x - x, pBwd.z - z),
            lenM: Math.max(18, Math.min(baseLenM, pBwd.moved)),
            widthM: baseWidthM,
            isElevated: isElev,
            railRelElevM,
            isIntercity: false
          };
          rawArms.push(bwdArm);
        }
        // Terminal stop on a trunk/branch line: add compact buffer headhouse wing across center
        if (!isMain && ((fwdArm && !bwdArm) || (!fwdArm && bwdArm))) {
          const only = fwdArm || bwdArm;
          rawArms.push({
            angle: only.angle + Math.PI,
            lenM: Math.max(15, baseLenM * 0.52),
            widthM: baseWidthM,
            isElevated: isElev,
            railRelElevM,
            isIntercity: false
          });
        }
      }

      const isSubwayEntrance = !isMain && rawArms.length === 0 && tier !== 'tram_stop';
      if (isSubwayEntrance) {
        // Pure underground subway station: build a compact modern metro entrance pavilion
        // instead of a giant 58m empty glass train hall with no surface tracks!
        registerStationBox(x, z, 11.0, 14.0, fallbackAngle, 1.4, id);
        const complex = {
          kind: 'station_complex',
          stationId: id,
          x,
          z,
          y,
          isMain: false,
          isTransfer,
          isMultiCorridor: false,
          isSubwayEntrance: true,
          hasElevated: false,
          maxRailRelElevM: 0,
          stationStyle: 'flat_box',
          crossingPlan: 'x_box',
          arms: [{ angle: fallbackAngle, lenM: 12.0, widthM: 10.0, isElevated: false, railRelElevM: 0, isIntercity: false }],
          wallColorHex: 0xeeeff2,
          roofColorHex: 0xd7dee5,
          crownColorHex: 0x3b82f6,
          isHighRise: false
        };
        stationStructures.push(complex);
        return complex;
      }

      if (rawArms.length === 0) {
        const defLen = tier === 'tram_stop' ? 19 : 29;
        const defW = tier === 'tram_stop' ? 12.5 : 16.0;
        rawArms.push(
          { angle: fallbackAngle, lenM: defLen, widthM: defW, isElevated: false, railRelElevM: 1.2, isIntercity: false },
          { angle: fallbackAngle + Math.PI, lenM: defLen, widthM: defW, isElevated: false, railRelElevM: 1.2, isIntercity: false }
        );
      }

      // 3. Merge near-parallel arms (< 15 deg / 0.26 rad) into unified wide multi-track platform wings
      const normTwoPi = (a) => {
        let r = a % (Math.PI * 2);
        return r < 0 ? r + Math.PI * 2 : r;
      };
      for (const a of rawArms) a.angle = normTwoPi(a.angle);
      rawArms.sort((a, b) => b.widthM - a.widthM);

      const mergedArms = [];
      for (const cand of rawArms) {
        let hitCluster = null;
        let bestDiff = 0.33;
        for (const m of mergedArms) {
          const diff = Math.abs(Math.atan2(Math.sin(cand.angle - m.angle), Math.cos(cand.angle - m.angle)));
          if (diff < bestDiff) {
            bestDiff = diff;
            hitCluster = m;
          }
        }
        if (hitCluster) {
          const wSum = hitCluster.widthM + cand.widthM;
          const dSigned = Math.atan2(Math.sin(cand.angle - hitCluster.angle), Math.cos(cand.angle - hitCluster.angle));
          hitCluster.angle = normTwoPi(hitCluster.angle + dSigned * (cand.widthM / wSum));
          const spreadM = Math.abs(Math.sin(dSigned)) * Math.min(hitCluster.lenM, cand.lenM) * 1.15;
          hitCluster.widthM = Math.min(44, Math.max(hitCluster.widthM, cand.widthM) + spreadM + 4.8);
          hitCluster.lenM = Math.max(hitCluster.lenM, cand.lenM);
          hitCluster.isElevated = hitCluster.isElevated || cand.isElevated;
          hitCluster.railRelElevM = Math.max(hitCluster.railRelElevM ?? 1.2, cand.railRelElevM ?? 1.2);
          hitCluster.isIntercity = hitCluster.isIntercity || cand.isIntercity;
        } else {
          mergedArms.push({ ...cand });
        }
      }
      mergedArms.sort((a, b) => a.angle - b.angle);

      const hasElevated = mergedArms.some((a) => a.isElevated);
      const maxRailRelElevM = mergedArms.reduce((mx, a) => Math.max(mx, a.railRelElevM ?? 1.2), 1.2);
      const isMultiCorridor = Boolean(isTransfer || matchedLineCount >= 2 || mergedArms.length >= 3);

      // Deterministic per-station architectural style (~82% flat-roofed boxes, ~11% simple pitched, ~7% heritage European!)
      const hSeed = Math.abs(Math.sin(x * 12.9898 + z * 78.233 + mergedArms.length * 41.7) * 43758.5453);
      const styleRoll = hSeed - Math.floor(hSeed);
      const hPlan = Math.abs(Math.sin(x * 39.346 + z * 11.135) * 29183.713);
      const planRoll = hPlan - Math.floor(hPlan);

      let stationStyle;
      if (isMain) {
        stationStyle = styleRoll < 0.36 ? 'flat_box' : styleRoll < 0.75 ? 'flat_stepped' : 'euro_classic';
      } else if (styleRoll < 0.58) {
        stationStyle = 'flat_box';
      } else if (styleRoll < 0.82) {
        stationStyle = 'flat_stepped';
      } else if (styleRoll < 0.93) {
        stationStyle = 'simple_pitched';
      } else {
        stationStyle = 'euro_classic';
      }
      const crossingPlan = planRoll < 0.52 ? 'x_box' : 'joined_fans';
      const isFlatStyle = stationStyle === 'flat_box' || stationStyle === 'flat_stepped';

      // 4. Register exact OBBs for every wing & fan-sector concourse so roads & buildings have ZERO overlap!
      for (const arm of mergedArms) {
        const ux = Math.sin(arm.angle);
        const uz = Math.cos(arm.angle);
        // For ground-level stations (!arm.isElevated), protect the full physical passenger platform length
        // so no road or level crossing ever cuts across a ground station platform!
        const boxLenM = arm.isElevated
          ? arm.lenM
          : Math.max(arm.lenM, arm.isIntercity ? 92 : tier === 'tram_stop' ? 23 : 40);
        const cxArm = x + ux * (boxLenM * 0.5);
        const czArm = z + uz * (boxLenM * 0.5);
        registerStationBox(cxArm, czArm, arm.widthM, boxLenM, arm.angle, 1.4, id);
        if (isMain || tier === 'commuter_town') {
          markGlobalSeg(x, z, x + ux * boxLenM, z + uz * boxLenM, arm.widthM * 0.5 + 8, 1);
        }
      }

      if (mergedArms.length >= 2) {
        for (let ai = 0; ai < mergedArms.length; ai++) {
          const a0 = mergedArms[ai];
          const a1 = mergedArms[(ai + 1) % mergedArms.length];
          let dTheta = a1.angle - a0.angle;
          while (dTheta <= 0) dTheta += Math.PI * 2;
          if (mergedArms.length === 2 && dTheta >= 3.03) continue;

          let fanRadM = 0;
          if (mergedArms.length >= 3 && dTheta <= 2.15) {
            if (crossingPlan === 'joined_fans') {
              const minL = Math.min(a0.lenM, a1.lenM);
              const maxSafeChordM = minL * Math.max(0.46, Math.cos(dTheta * 0.5)) * 0.78;
              fanRadM = Math.min(minL * 0.70, Math.max(Math.max(a0.widthM, a1.widthM) * 0.68, maxSafeChordM));
            } else {
              fanRadM = Math.max(a0.widthM, a1.widthM) * 0.54;
            }
          } else if (dTheta < 3.03) {
            fanRadM =
              mergedArms.length === 2
                ? Math.min(Math.min(a0.lenM, a1.lenM) * 0.72, Math.max(a0.widthM, a1.widthM) * 0.85)
                : Math.max(a0.widthM, a1.widthM) * 0.56;
          }
          if (fanRadM >= 6.0) {
            const midAng = a0.angle + dTheta * 0.5;
            const chordW = Math.min(fanRadM * 1.65, 2 * fanRadM * Math.sin(Math.min(Math.PI * 0.45, dTheta * 0.5)));
            registerStationBox(
              x + Math.sin(midAng) * (fanRadM * 0.52),
              z + Math.cos(midAng) * (fanRadM * 0.52),
              Math.max(10, chordW),
              fanRadM,
              midAng,
              1.4,
              id
            );
          }
        }
      }

      const FLAT_WALLS = [0xeeeff2, 0xe8ecef, 0xf2efe9, 0xebe9e3];
      const FLAT_ROOFS = [0xd7dee5, 0xd0d7de, 0xdfdCD4, 0xcbd3da];
      const palIdx = Math.floor(planRoll * FLAT_WALLS.length) % FLAT_WALLS.length;

      let wallColorHex, roofColorHex, crownColorHex;
      if (isFlatStyle) {
        wallColorHex = FLAT_WALLS[palIdx];
        roofColorHex = FLAT_ROOFS[palIdx];
        crownColorHex = FLAT_ROOFS[(palIdx + 1) % FLAT_ROOFS.length];
      } else if (stationStyle === 'simple_pitched') {
        wallColorHex = 0xf2ede4;
        roofColorHex = isCoastal || styleRoll > 0.88 ? 0xc78369 : 0x6c7782;
        crownColorHex = roofColorHex;
      } else {
        wallColorHex = 0xf3ece0;
        roofColorHex = 0x626f7c;
        crownColorHex = 0x31756c;
      }

      const complex = {
        kind: 'station_complex',
        stationId: id,
        x,
        z,
        y,
        isMain,
        isTransfer,
        isMultiCorridor,
        hasElevated,
        maxRailRelElevM,
        stationStyle,
        crossingPlan,
        arms: mergedArms,
        wallColorHex,
        roofColorHex,
        crownColorHex,
        isHighRise: false
      };
      stationStructures.push(complex);
      return complex;
    };

    // 4a. Primary City Stations
    for (const st of stations) {
      const dirX = st.axisDirX ?? 1;
      const dirZ = st.axisDirZ ?? 0;
      const angle = Math.atan2(dirX, dirZ);
      const isHub = st.tier === '特等枢纽';
      const isMajor = st.tier === '一等干线站';
      const platLenM = isHub ? 188 : isMajor ? 156 : 128;
      const platWidthM = isHub ? 36 : isMajor ? 30 : 24;
      const nx = -dirZ;
      const nz = dirX;

      const icDeg = intercityDegreeMap.get(st.id) || 1;
      const uTrunks = hubUrbanTrunkCount.get(st.id) || 0;
      const ridershipWan = Math.max(8, st.populationWan * (0.62 + 0.16 * icDeg + 0.11 * uTrunks));

      const hubComplex = buildAndRegisterStationComplex({
        id: st.id,
        x: st.x,
        z: st.z,
        y: st.elevation,
        isMain: true,
        isHub,
        isMajor,
        isTransfer: true,
        tier: 'main_city',
        fallbackAngle: angle
      });

      const termW = isHub ? 34 : isMajor ? 28 : 22;
      const termD = isHub ? 86 : isMajor ? 68 : 52;
      const hallOff = platWidthM * 0.5 + termW * 0.5 + 12;
      let hasTerminal = false;
      let termSide = 1;

      for (const side of [1, -1]) {
        const hx = st.x + nx * side * hallOff;
        const hz = st.z + nz * side * hallOff;
        const hElev = this.terrain.sampleElevationWorld(hx, hz);
        const termRad = Math.hypot(termW * 0.5, termD * 0.5) * 0.62;
        if (
          hElev > 1.4 &&
          this.terrain.sampleRiverWorld(hx, hz) < 0.25 &&
          isPointClearOfRails(hx, hz, termRad) &&
          isPointClearOfStationBoxes(hx, hz, termW * 0.52)
        ) {
          hasTerminal = true;
          termSide = side;
          stationStructures.push({
            kind: 'terminal',
            x: hx,
            z: hz,
            y: hElev,
            w: termW,
            d: termD,
            h: Math.min(48, Math.round(Math.min(termW * 1.45, Math.max(20, 16 + ridershipWan * 0.36)))),
            angle,
            colorHex: 0xf2ece0,
            towerColorHex: 0x48525a,
            isHighRise: ridershipWan >= 32,
            stationId: st.id
          });
          markGlobalSeg(
            hx - dirX * (termD * 0.5),
            hz - dirZ * (termD * 0.5),
            hx + dirX * (termD * 0.5),
            hz + dirZ * (termD * 0.5),
            termW * 0.5 + 8,
            1
          );
          registerStationBox(hx, hz, termW, termD, angle, 3.5, st.id);
          break;
        }
      }

      const frontClearOff = hasTerminal && termSide === 1 ? hallOff + termW * 0.5 + 14 : platWidthM * 0.5 + 18;
      const backClearOff = hasTerminal && termSide === -1 ? hallOff + termW * 0.5 + 14 : platWidthM * 0.5 + 18;

      stationTrackDirs.set(st.id, {
        dirX,
        dirZ,
        nx,
        nz,
        angle,
        platLenM,
        platWidthM,
        frontClearOff,
        backClearOff
      });

      const coreR = Math.round(Math.min(380, Math.max(155, 115 + Math.sqrt(ridershipWan) * 23)));
      const catchR = Math.round(Math.min(860, Math.max(500, 390 + Math.sqrt(ridershipWan) * 44)));
      const maxTowerH = Math.min(78, Math.max(26, 17 + Math.pow(ridershipWan, 0.56) * 3.8));

      todCircles.push({
        stationId: st.id,
        stationName: st.name,
        x: st.x,
        z: st.z,
        radiusM: coreR,
        tier: 'main_city'
      });

      districts.push({
        x: st.x,
        z: st.z,
        radiusM: catchR,
        todRadiusM: coreR,
        stationId: st.id
      });

      allTodNodes.push({
        id: st.id,
        name: st.name,
        x: st.x,
        z: st.z,
        elevation: st.elevation,
        populationWan: st.populationWan,
        ridershipWan,
        maxTowerH,
        nodeType: 'main_city',
        hubTier: st.tier,
        archetype: st.archetype,
        angle,
        dirX,
        dirZ,
        nx,
        nz,
        platLenM,
        platWidthM,
        frontClearOff,
        backClearOff,
        stationArms: hubComplex.arms,
        coreR,
        catchR
      });
    }

    // 4b. All Ward Subcenters, Metro Stations, Tram Stops, Branch Villages & Suburban Commuter Towns
    const wardList = urbanRailData?.wardStations || [];
    for (const w of wardList) {
      const isSub = w.tier === 'subcenter';
      const isTown = w.tier === 'commuter_town';
      const isWard = w.tier === 'ward';
      const isTram = w.tier === 'tram_stop';

      const angle = Number.isFinite(w.trackAngle) ? w.trackAngle : 0;
      const dirX = Math.sin(angle);
      const dirZ = Math.cos(angle);
      const nx = -dirZ;
      const nz = dirX;

      const platW = isTown ? 16 : isSub ? 16 : isWard ? 15 : 12;
      const platD = isTown ? 76 : isSub ? 74 : isWard ? 58 : 38;

      const wardComplex = buildAndRegisterStationComplex({
        id: w.id,
        x: w.x,
        z: w.z,
        y: w.elevation,
        isMain: false,
        isTransfer: Boolean(w.isTransfer || (w.lineIds && w.lineIds.length >= 2)),
        tier: w.tier,
        isCoastal: Boolean(w.isCoastal),
        fallbackAngle: angle
      });

      const frontClearOff = platW * 0.5 + 16;
      const backClearOff = platW * 0.5 + 16;

      // Compute realistic daily ridership (万人) from line count, trunk vs branch/tram, & distance to parent city hub!
      const lineIds = w.lineIds || [];
      let trunkCount = 0;
      let branchCount = 0;
      let hasLoopLine = false;
      for (const lid of lineIds) {
        const ul = urbanLineById.get(lid);
        if (!ul) continue;
        if (ul.isBranch || ul.spec?.code === 'urban_tram') branchCount++;
        else trunkCount++;
        if (ul.spec?.code === 'urban_loop') hasLoopLine = true;
      }
      const parentSt = w.cityId ? stationById.get(w.cityId) : null;
      const parentPop = parentSt ? parentSt.populationWan : 26;
      const distToHubM = parentSt ? Math.hypot(w.x - parentSt.x, w.z - parentSt.z) : 4500;
      const hubDecay = Math.exp(-distToHubM / 3800);

      let ridershipWan;
      if (isTram) {
        ridershipWan = 0.7 + hubDecay * 1.6 + rng() * 0.7; // ~0.8 - 2.6万人: village/neighborhood tram stop
      } else if (isTown) {
        const basePop = w.populationWan || 3.5;
        ridershipWan = Math.max(0.9, basePop * (0.22 + rng() * 0.25)); // Many small commuter towns are 1 - 4万人!
      } else if (trunkCount === 0 && branchCount > 0) {
        ridershipWan = 0.9 + hubDecay * 1.7 + rng() * 0.8; // Short branch stop: ~1.0 - 2.8万人
      } else if (isSub || trunkCount >= 2) {
        ridershipWan = (8.5 + trunkCount * 6.5 + branchCount * 2.2) * (0.55 + 0.65 * hubDecay) * (parentPop / 55);
      } else {
        // Single trunk metro or coastal station: busy near big city center, quiet village stop far out!
        const coastalFactor = w.isCoastal && distToHubM > 2800 ? 0.42 : 0.88;
        ridershipWan = (1.1 + 11.5 * hubDecay) * coastalFactor * Math.max(0.45, parentPop / 58) + rng() * 1.1;
      }
      if (hasLoopLine) ridershipWan *= 1.25;
      ridershipWan = Math.max(0.6, +ridershipWan.toFixed(2));

      // Stations under ~4.2万人 ridership have ZERO high-rise tower zone — pure dense 一户建 town/village + low shophouses!
      let coreR = 0;
      let maxTowerH = 15;
      if (ridershipWan >= 4.2) {
        coreR = Math.round(Math.min(235, Math.max(65, 32 + Math.sqrt(ridershipWan) * 30)));
        maxTowerH = Math.min(56, Math.max(18, 11 + Math.pow(ridershipWan, 0.58) * 3.4));
      }
      const catchR = Math.round(
        Math.min(585, Math.max(275, 225 + Math.sqrt(ridershipWan) * 58))
      );

      if ((isSub || isTown) && coreR >= 95) {
        todCircles.push({
          stationId: w.id,
          stationName: w.name,
          x: w.x,
          z: w.z,
          radiusM: coreR,
          tier: w.tier
        });
      }

      districts.push({
        x: w.x,
        z: w.z,
        radiusM: catchR,
        todRadiusM: coreR,
        stationId: w.id
      });

      allTodNodes.push({
        id: w.id,
        name: w.name,
        x: w.x,
        z: w.z,
        elevation: w.elevation,
        populationWan: w.populationWan || ridershipWan,
        ridershipWan,
        maxTowerH,
        nodeType: w.tier,
        hubTier: w.tier,
        archetype: 'plain',
        angle,
        dirX,
        dirZ,
        nx,
        nz,
        platLenM: platD,
        platWidthM: platW,
        frontClearOff,
        backClearOff,
        stationArms: wardComplex.arms,
        coreR,
        catchR
      });
    }

    // 5. Generate Intercity Highways & index in hwyHash
    const highways = this._generateIntercityHighways(stations, stationTrackDirs, sampleRailGrid, markGlobalSeg);

    const hwyCellM = 180;
    const hwyHash = new Map();
    const allHwySegs = [];
    for (const hwy of highways) {
      const pts = hwy.points;
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i];
        const b = pts[i + 1];
        const segIdx = allHwySegs.length;
        const minX = Math.min(a.x, b.x);
        const maxX = Math.max(a.x, b.x);
        const minZ = Math.min(a.z, b.z);
        const maxZ = Math.max(a.z, b.z);
        allHwySegs.push({ x0: a.x, z0: a.z, x1: b.x, z1: b.z, minX, maxX, minZ, maxZ });

        const c0 = Math.floor((minX - 32) / hwyCellM);
        const c1 = Math.floor((maxX + 32) / hwyCellM);
        const r0 = Math.floor((minZ - 32) / hwyCellM);
        const r1 = Math.floor((maxZ + 32) / hwyCellM);
        for (let cx = c0; cx <= c1; cx++) {
          for (let cz = r0; cz <= r1; cz++) {
            const k = packGridKey(cx, cz);
            let bkt = hwyHash.get(k);
            if (!bkt) {
              bkt = [];
              hwyHash.set(k, bkt);
            }
            bkt.push(segIdx);
          }
        }
      }
    }

    const isPointClearOfHighways = (px, pz, padM) => {
      const c0 = Math.floor((px - padM - 16) / hwyCellM);
      const c1 = Math.floor((px + padM + 16) / hwyCellM);
      const r0 = Math.floor((pz - padM - 16) / hwyCellM);
      const r1 = Math.floor((pz + padM + 16) / hwyCellM);
      const padSq = padM * padM;
      for (let cx = c0; cx <= c1; cx++) {
        for (let cz = r0; cz <= r1; cz++) {
          const bkt = hwyHash.get(packGridKey(cx, cz));
          if (!bkt) continue;
          for (let i = 0; i < bkt.length; i++) {
            const h = allHwySegs[bkt[i]];
            if (px < h.minX - padM || px > h.maxX + padM || pz < h.minZ - padM || pz > h.maxZ + padM) continue;
            if (pointToSegDistSq(px, pz, h.x0, h.z0, h.x1, h.z1) < padSq) return false;
          }
        }
      }
      return true;
    };

    // Collect all railway departure ray angles around a station (including crossing transfer lines!)
    const collectStationRailRays = (sx, sz, primaryAngle, scanR = 80) => {
      const rays = [primaryAngle, primaryAngle + Math.PI];
      const c0 = Math.floor((sx - scanR) / railHashCellM);
      const c1 = Math.floor((sx + scanR) / railHashCellM);
      const r0 = Math.floor((sz - scanR) / railHashCellM);
      const r1 = Math.floor((sz + scanR) / railHashCellM);
      for (let cx = c0; cx <= c1; cx++) {
        for (let cz = r0; cz <= r1; cz++) {
          const bkt = railSegHash.get(packGridKey(cx, cz));
          if (!bkt) continue;
          for (let bi = 0; bi < bkt.length; bi++) {
            const rs = allRailSegs[bkt[bi]];
            if (pointToSegDist(sx, sz, rs.x0, rs.z0, rs.x1, rs.z1) > 26) continue;
            for (const endPt of [{ x: rs.x0, z: rs.z0 }, { x: rs.x1, z: rs.z1 }]) {
              const d = Math.hypot(endPt.x - sx, endPt.z - sz);
              if (d >= 26 && d <= scanR) {
                const a = Math.atan2(endPt.x - sx, endPt.z - sz);
                if (!rays.some((ra) => Math.abs(Math.atan2(Math.sin(a - ra), Math.cos(a - ra))) < 0.42)) {
                  rays.push(a);
                }
              }
            }
          }
        }
      }
      return rays;
    };

    // 6. Build Non-Circular Irregular Polygonal District Envelope per Station & Index Spatial Hash
    const districtByStationId = new Map(districts.map((d) => [d.stationId, d]));
    const todCircleByStationId = new Map(todCircles.map((tc) => [tc.stationId, tc]));

    const nodeCellM = 1000;
    const nodeHash = new Map();
    for (const nd of allTodNodes) {
      const isMain = nd.nodeType === 'main_city';
      const stArms = nd.stationArms && nd.stationArms.length > 0 ? nd.stationArms : null;
      nd.railRays = stArms
        ? stArms.map((a) => a.angle)
        : collectStationRailRays(nd.x, nd.z, nd.angle, isMain ? 140 : 84);
      nd.districtPoly = buildStationDistrictPolygon(nd, nd.railRays, this.terrain, rng);
      nd.boundCatchR = Math.ceil(nd.catchR * nd.districtPoly.rMaxMul);

      const distEntry = districtByStationId.get(nd.id);
      if (distEntry) {
        distEntry.boundRadiusM = nd.boundCatchR;
        distEntry.polyPlanes = nd.districtPoly.planes;
      }
      const tcEntry = todCircleByStationId.get(nd.id);
      if (tcEntry) {
        tcEntry.polyVertices = nd.districtPoly.vertices;
      }

      const c0 = Math.floor((nd.x - nd.boundCatchR) / nodeCellM);
      const c1 = Math.floor((nd.x + nd.boundCatchR) / nodeCellM);
      const r0 = Math.floor((nd.z - nd.boundCatchR) / nodeCellM);
      const r1 = Math.floor((nd.z + nd.boundCatchR) / nodeCellM);
      for (let cx = c0; cx <= c1; cx++) {
        for (let cz = r0; cz <= r1; cz++) {
          const k = packGridKey(cx, cz);
          let bkt = nodeHash.get(k);
          if (!bkt) {
            bkt = [];
            nodeHash.set(k, bkt);
          }
          bkt.push(nd);
        }
      }
    }

    /**
     * Strict 2-tier Non-Circular Polygonal TOD evaluation:
     *   zone 2 (High-Rise / Historic Urban Core): inside station's polygonal coreR
     *   zone 1 (Low-Rise Houses): outside coreR up to polygonal catchR — 360° closed non-circular sheet!
     */
    const evaluateTodAtPoint = (bx, bz) => {
      const near = nodeHash.get(packGridKey(Math.floor(bx / nodeCellM), Math.floor(bz / nodeCellM)));
      if (!near) return null;

      let bestZone = 0;
      let bestScore = -1;
      let bestProx = 0;
      let bestNode = null;
      let bestHouseProgress = 1.0;

      for (let i = 0; i < near.length; i++) {
        const nd = near[i];
        const dx = bx - nd.x;
        const dz = bz - nd.z;
        if (Math.abs(dx) > nd.boundCatchR || Math.abs(dz) > nd.boundCatchR) continue;

        const dPoly = evalDistrictPolyDist(nd.districtPoly, dx, dz);
        if (dPoly > nd.catchR) continue;

        const effCoreR = nd.coreR;
        if (effCoreR > 0 && dPoly <= effCoreR) {
          const prox = Math.max(0, 1.0 - dPoly / effCoreR);
          const tierWeight =
            nd.nodeType === 'main_city'
              ? (nd.hubTier === '特等枢纽' ? 2.5 : nd.hubTier === '一等干线站' ? 1.85 : 1.4)
              : nd.nodeType === 'subcenter' ? 1.3
              : nd.nodeType === 'commuter_town' ? 1.05
              : nd.nodeType === 'ward' ? 0.95 : 0.65;
          const score = 100 + tierWeight * (0.35 + Math.pow(prox, 1.25));
          if (2 > bestZone || (bestZone === 2 && score > bestScore)) {
            bestZone = 2;
            bestScore = score;
            bestProx = prox;
            bestNode = nd;
          }
        } else {
          const hp = Math.max(0, Math.min(1, (dPoly - effCoreR) / Math.max(1, nd.catchR - effCoreR)));
          const prox = 1.0 - hp;
          const score = 10 + prox;
          if (hp < bestHouseProgress) bestHouseProgress = hp;
          if (bestZone < 2 && score > bestScore) {
            bestZone = 1;
            bestScore = score;
            bestProx = prox;
            bestNode = nd;
          }
        }
      }

      if (bestZone === 0) return null;
      return {
        zone: bestZone,
        prox: bestProx,
        node: bestNode,
        houseProgress: bestZone === 1 ? bestHouseProgress : 0
      };
    };

    // 7. Planar Topological Road Graph Engine (Strict Zero-Overlap + Polygonal Station Plaza Loops + 360° Closed Polygonal District Webs)
    const roadGraph = new PlanarRoadGraph({
      snapTolM: 5.5,
      nodeCellM: 24,
      edgeCellM: 80,
      minIncidentAngleRad: 0.56,
      minCurbGapM: 3.6
    });

    const isBuildable = (wx, wz, refElev = 140) => {
      if (Math.abs(wx) > halfWM - 110 || Math.abs(wz) > halfHM - 110) return false;
      const h = this.terrain.sampleElevationWorld(wx, wz);
      if (h < 1.3 || h > refElev + 220) return false;
      if (this.terrain.sampleRiverWorld(wx, wz) > 0.35) return false;
      const { c, r } = this.terrain.worldToGrid(wx, wz);
      return this.terrain.slope[this.terrain.idx(c, r)] < 105;
    };

    // Strict ZERO overlap against station halls/ground platforms, ground railways, and intercity highways,
    // while allowing Tier-L0 streets to pass freely UNDERNEATH elevated Tier-L1/L2 railway viaducts (`rs.isBridge`)!
    const isSegClearOfInfra = (
      x0,
      z0,
      x1,
      z1,
      streetHalf,
      { allowRailCrossAngle = 0.62, ownRailLineId = null, allowHighwaySnap = false } = {}
    ) => {
      const len = Math.hypot(x1 - x0, z1 - z0);
      const steps = Math.max(2, Math.ceil(len / 8));
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const sx = x0 + (x1 - x0) * t;
        const sz = z0 + (z1 - z0) * t;
        if (!isPointClearOfStationBoxes(sx, sz, streetHalf + 1.4)) return false;
      }

      const dx = x1 - x0;
      const dz = z1 - z0;

      // 1. Check nearby railway tracks:
      //    - Elevated viaducts (`rs.isBridge`): ground roads pass freely underneath (only forbid near-parallel riding on pier centerline)!
      //    - Ground tracks (`!rs.isBridge`): forbid endpoints sitting on trackbed & require clean crossing angle >= allowRailCrossAngle.
      const rPad = streetHalf + 22;
      const rc0 = Math.floor((Math.min(x0, x1) - rPad) / railHashCellM);
      const rc1 = Math.floor((Math.max(x0, x1) + rPad) / railHashCellM);
      const rr0 = Math.floor((Math.min(z0, z1) - rPad) / railHashCellM);
      const rr1 = Math.floor((Math.max(z0, z1) + rPad) / railHashCellM);
      for (let cx = rc0; cx <= rc1; cx++) {
        for (let cz = rr0; cz <= rr1; cz++) {
          const bkt = railSegHash.get(packGridKey(cx, cz));
          if (!bkt) continue;
          for (let bi = 0; bi < bkt.length; bi++) {
            const rs = allRailSegs[bkt[bi]];
            const isOwnRail = Boolean(ownRailLineId && rs.lineId === ownRailLineId);
            const ang = unsignedCrossingAngle(dx, dz, rs.x1 - rs.x0, rs.z1 - rs.z0);
            if (rs.isBridge && !isOwnRail) {
              if (ang < 0.28) {
                const pierLineClear = Math.min(rs.halfW * 0.72, 7.2) + streetHalf * 0.5;
                if (segToSegDist(x0, z0, x1, z1, rs.x0, rs.z0, rs.x1, rs.z1) < pierLineClear) return false;
              }
              continue;
            }
            const reqClear = rs.halfW + streetHalf + (isOwnRail ? 1.0 : 1.8);
            const trackBedClear = rs.halfW + streetHalf * 0.5 + 1.0;
            const d0 = pointToSegDist(x0, z0, rs.x0, rs.z0, rs.x1, rs.z1);
            const d1 = pointToSegDist(x1, z1, rs.x0, rs.z0, rs.x1, rs.z1);
            if (d0 < trackBedClear || d1 < trackBedClear) return false;

            if (isOwnRail || ang < allowRailCrossAngle) {
              if (d0 < reqClear || d1 < reqClear) return false;
              if (segToSegDist(x0, z0, x1, z1, rs.x0, rs.z0, rs.x1, rs.z1) < reqClear) return false;
            }
          }
        }
      }

      // 2. Check intercity highways (relaxed only on explicit forecourt-to-highway connector spurs)
      if (!allowHighwaySnap) {
        const hPad = streetHalf + 18;
        const hc0 = Math.floor((Math.min(x0, x1) - hPad) / hwyCellM);
        const hc1 = Math.floor((Math.max(x0, x1) + hPad) / hwyCellM);
        const hr0 = Math.floor((Math.min(z0, z1) - hPad) / hwyCellM);
        const hr1 = Math.floor((Math.max(z0, z1) + hPad) / hwyCellM);
        for (let cx = hc0; cx <= hc1; cx++) {
          for (let cz = hr0; cz <= hr1; cz++) {
            const bkt = hwyHash.get(packGridKey(cx, cz));
            if (!bkt) continue;
            for (let bi = 0; bi < bkt.length; bi++) {
              const h = allHwySegs[bkt[bi]];
              const reqHwy = streetHalf + 8.6;
              if (pointToSegDist(x0, z0, h.x0, h.z0, h.x1, h.z1) < reqHwy) return false;
              if (pointToSegDist(x1, z1, h.x0, h.z0, h.x1, h.z1) < reqHwy) return false;
              const dist = segToSegDist(x0, z0, x1, z1, h.x0, h.z0, h.x1, h.z1);
              if (dist < reqHwy) {
                const ang = unsignedCrossingAngle(dx, dz, h.x1 - h.x0, h.z1 - h.z0);
                if (ang < 0.72) return false;
              }
            }
          }
        }
      }

      return true;
    };

    // 7a. FIRST: Build Tight Polygonal Station Plaza Loops ("站前闭环", NOT circular 圆环!) around EVERY Station!
    // - 1-line station -> crisp 4-sided rectangle hugging the platform canopy with 90° track crossings at both ends.
    // - 2-line transfer hub -> tight 6–8-sided chamfered block polygon connecting ALL incoming twin rail-flank roads!
    const TIER_ORDER = { main_city: 0, subcenter: 1, commuter_town: 2, ward: 3, tram_stop: 4 };
    const orderedNodes = [...allTodNodes].sort((a, b) => TIER_ORDER[a.nodeType] - TIER_ORDER[b.nodeType]);

    const plazaCellM = 240;
    const plazaHash = new Map();
    const plazas = [];

    const registerPlaza = (plaza) => {
      const idx = plazas.length;
      plazas.push(plaza);
      const pad = plaza.rBound + 12;
      const c0 = Math.floor((plaza.cx - pad) / plazaCellM);
      const c1 = Math.floor((plaza.cx + pad) / plazaCellM);
      const r0 = Math.floor((plaza.cz - pad) / plazaCellM);
      const r1 = Math.floor((plaza.cz + pad) / plazaCellM);
      for (let cx = c0; cx <= c1; cx++) {
        for (let cz = r0; cz <= r1; cz++) {
          const k = packGridKey(cx, cz);
          let bkt = plazaHash.get(k);
          if (!bkt) {
            bkt = [];
            plazaHash.set(k, bkt);
          }
          bkt.push(idx);
        }
      }
    };

    const isInsideAnyPlaza = (px, pz, shrinkM = 1.6) => {
      const cx = Math.floor(px / plazaCellM);
      const cz = Math.floor(pz / plazaCellM);
      const bkt = plazaHash.get(packGridKey(cx, cz));
      if (!bkt) return false;
      for (let i = 0; i < bkt.length; i++) {
        if (isInsideConvexPlaza(px, pz, plazas[bkt[i]], shrinkM)) return true;
      }
      return false;
    };

    for (let ni = 0; ni < orderedNodes.length; ni++) {
      const nd = orderedNodes[ni];
      const isMain = nd.nodeType === 'main_city';
      const isTram = nd.nodeType === 'tram_stop';

      // If a minor stop sits inside an already-built major station's plaza loop, share that plaza loop
      let enclosing = null;
      for (let pi = 0; pi < plazas.length; pi++) {
        const pl = plazas[pi];
        if (isInsideConvexPlaza(nd.x, nd.z, pl, -22)) {
          enclosing = pl;
          break;
        }
      }
      if (enclosing) {
        nd.sharedPlazaId = enclosing.stationId;
        nd.plazaPoly = enclosing;
        continue;
      }

      const stArms = nd.stationArms && nd.stationArms.length > 0 ? nd.stationArms : null;
      const railRays = stArms
        ? stArms.map((a) => a.angle)
        : collectStationRailRays(nd.x, nd.z, nd.angle, isMain ? 140 : 84);
      nd.railRays = railRays;
      const flankGateW = isMain ? 22.0 : isTram ? 13.5 : 15.0;

      // Gather padded corners of ALL station wing, fan-concourse & terminal boxes belonging to this station
      const hullInput = [];
      const ownBoxes = stationBoxesById.get(nd.id) || [];
      for (let bi = 0; bi < ownBoxes.length; bi++) {
        const box = ownBoxes[bi];
        const padD = box.halfD + 11.5;
        // Tight lateral alignment: single-corridor stations sit at exact ±15.0m (±13.5m tram), 100% flush with rail_flank!
        const padW = Math.max(flankGateW, box.halfW + 6.7);
        for (const su of [-1, 1]) {
          for (const sr of [-1, 1]) {
            hullInput.push({
              x: box.x + box.ux * su * padD + box.rx * sr * padW,
              z: box.z + box.uz * su * padD + box.rz * sr * padW
            });
          }
        }
      }

      // Add perpendicular twin-road gate vertices just outside EVERY track wing portal so every rail_flank plugs straight in!
      for (let ri = 0; ri < railRays.length; ri++) {
        const ga = railRays[ri];
        const armSpec = stArms ? stArms[ri] : null;
        const ux = Math.sin(ga);
        const uz = Math.cos(ga);
        const lx = -uz;
        const lz = ux;
        const effArmLen = armSpec
          ? (armSpec.isElevated
              ? armSpec.lenM
              : Math.max(armSpec.lenM, armSpec.isIntercity ? 94 : isTram ? 24 : 44))
          : (isMain ? 82 : isTram ? 24 : 44);
        const dGate = effArmLen + (isMain ? 15.0 : 13.0);
        const baseGateW = armSpec
          ? Math.max(flankGateW, armSpec.widthM * 0.5 + 8.1)
          : flankGateW;
        let wL = baseGateW;
        let wR = baseGateW;
        for (let step = 0; step < 6; step++) {
          const gLx = nd.x + ux * dGate + lx * wL;
          const gLz = nd.z + uz * dGate + lz * wL;
          if (isPointClearOfRails(gLx, gLz, 7.2) && isPointClearOfHighways(gLx, gLz, 14.0)) break;
          wL += 6.0;
        }
        for (let step = 0; step < 6; step++) {
          const gRx = nd.x + ux * dGate - lx * wR;
          const gRz = nd.z + uz * dGate - lz * wR;
          if (isPointClearOfRails(gRx, gRz, 7.2) && isPointClearOfHighways(gRx, gRz, 14.0)) break;
          wR += 6.0;
        }
        hullInput.push(
          { x: nd.x + ux * dGate + lx * wL, z: nd.z + uz * dGate + lz * wL },
          { x: nd.x + ux * dGate - lx * wR, z: nd.z + uz * dGate - lz * wR }
        );
      }

      // Nudge any hull vertex off curved/branching track centerlines
      for (let hi = 0; hi < hullInput.length; hi++) {
        const hp = hullInput[hi];
        if (isPointClearOfRails(hp.x, hp.z, 7.2) && isPointClearOfHighways(hp.x, hp.z, 14.0)) continue;
        const baseA = Math.atan2(hp.x - nd.x, hp.z - nd.z);
        const baseR = Math.hypot(hp.x - nd.x, hp.z - nd.z);
        let fixed = false;
        for (const dR of [0, 7, 14]) {
          for (const dA of [0.15, -0.15, 0.28, -0.28, 0]) {
            const cxPt = nd.x + Math.sin(baseA + dA) * (baseR + dR);
            const czPt = nd.z + Math.cos(baseA + dA) * (baseR + dR);
            if (isPointClearOfRails(cxPt, czPt, 7.2) && isPointClearOfHighways(cxPt, czPt, 14.0)) {
              hp.x = cxPt;
              hp.z = czPt;
              fixed = true;
              break;
            }
          }
          if (fixed) break;
        }
      }

      const plaza = buildConvexPlazaPolygon(nd.x, nd.z, hullInput);
      if (!plaza) continue;
      plaza.stationId = nd.id;

      // Guarantee 100% closed polygon ring on dry land (never reject own station_loop side against own box!)
      const verts = plaza.vertices;
      const allDry = verts.every((v, idx) => {
        const nxt = verts[(idx + 1) % verts.length];
        return (
          this.terrain.sampleElevationWorld(v.x, v.z) >= 0.6 &&
          this.terrain.sampleElevationWorld((v.x + nxt.x) * 0.5, (v.z + nxt.z) * 0.5) >= 0.6
        );
      });

      let addedEdges = 0;
      for (let k = 0; k < verts.length; k++) {
        const p0 = verts[k];
        const p1 = verts[(k + 1) % verts.length];
        const mx = (p0.x + p1.x) * 0.5;
        const mz = (p0.z + p1.z) * 0.5;
        if (
          !allDry &&
          (this.terrain.sampleElevationWorld(p0.x, p0.z) < 0.6 ||
            this.terrain.sampleElevationWorld(p1.x, p1.z) < 0.6 ||
            this.terrain.sampleElevationWorld(mx, mz) < 0.6)
        ) {
          continue;
        }
        const res = roadGraph.addSegment(p0.x, p0.z, p1.x, p1.z, {
          isArterial: true,
          kind: 'station_loop',
          stationId: nd.id,
          snapEndRadiusM: 7.5,
          minLenM: 5.5,
          nodeMeta: { isPlazaLoop: true, stationId: nd.id },
          isSubSegAllowed: (ax, az, bx, bz) =>
            isPointClearOfHighways((ax + bx) * 0.5, (az + bz) * 0.5, 10.5)
        });
        if (res.added) addedEdges++;
      }

      // Only register keep-out plaza if ALL polygon sides closed completely (prevents open 3-sided U gaps!)
      if (addedEdges === verts.length) {
        nd.plazaPoly = plaza;
        registerPlaza(plaza);
      } else if (addedEdges >= 3) {
        nd.plazaPoly = plaza;
      }
    }

    // 7b. SECOND: Build Continuous Twin Flanking Carriageways ("铁路在中间，道路在两边") along EVERY Urban Rail Corridor!
    // Subdivided at ~15m resolution and running continuously from station to station across all buildable land!
    if (urbanRailData && urbanRailData.urbanLines) {
      for (const uLine of urbanRailData.urbanLines) {
        const stakes = uLine.stakes;
        if (!stakes || stakes.length < 3) continue;
        const code = uLine.spec.code;
        const flankOffM = code === 'urban_tram' ? 13.5 : 15.0;

        // Densify 45m stakes into ~22.5m samples and clip exact plaza entry/exit points onto station_loop!
        const fineSamples = [];
        for (let i = 0; i < stakes.length - 1; i++) {
          const s0 = stakes[i];
          const s1 = stakes[i + 1];
          const span = Math.hypot(s1.x - s0.x, s1.z - s0.z);
          const subs = Math.max(1, Math.round(span / 22.5));
          for (let k = 0; k < subs; k++) {
            const t = k / subs;
            const tx = s0.tx + (s1.tx - s0.tx) * t;
            const tz = s0.tz + (s1.tz - s0.tz) * t;
            const tl = Math.hypot(tx, tz) || 1;
            fineSamples.push({
              x: s0.x + (s1.x - s0.x) * t,
              z: s0.z + (s1.z - s0.z) * t,
              tx: tx / tl,
              tz: tz / tl,
              struct: s0.struct === 'bridge' || s1.struct === 'bridge'
                ? 'bridge'
                : (s0.struct === 'tunnel' && s1.struct === 'tunnel' ? 'tunnel' : 'ground'),
              terrainY: (s0.terrainY || 20) * (1 - t) + (s1.terrainY || 20) * t
            });
          }
        }
        fineSamples.push(stakes[stakes.length - 1]);

        const clipPlazaTransition = (inPt, outPt) => {
          let lo = 0.0;
          let hi = 1.0;
          for (let b = 0; b < 9; b++) {
            const mid = (lo + hi) * 0.5;
            const mx = inPt.x + (outPt.x - inPt.x) * mid;
            const mz = inPt.z + (outPt.z - inPt.z) * mid;
            if (isInsideAnyPlaza(mx, mz, 0.0)) lo = mid;
            else hi = mid;
          }
          return {
            x: inPt.x + (outPt.x - inPt.x) * lo,
            z: inPt.z + (outPt.z - inPt.z) * lo
          };
        };

        for (const side of [1, -1]) {
          let prevPt = null;
          for (let i = 0; i < fineSamples.length; i++) {
            const s = fineSamples[i];
            if (s.struct === 'bridge' || s.struct === 'tunnel') {
              prevPt = null;
              continue;
            }
            const nx = -s.tz;
            const nz = s.tx;
            const curPt = {
              x: s.x + nx * side * flankOffM,
              z: s.z + nz * side * flankOffM
            };

            if (!isBuildable(curPt.x, curPt.z, (s.terrainY || 20) + 75)) {
              prevPt = null;
              continue;
            }

            if (prevPt) {
              const prevInside = isInsideAnyPlaza(prevPt.x, prevPt.z, 0.2);
              const curInside = isInsideAnyPlaza(curPt.x, curPt.z, 0.2);
              if (!(prevInside && curInside)) {
                let segA = prevPt;
                let segB = curPt;
                let crossingLoop = false;
                if (!prevInside && curInside) {
                  segB = clipPlazaTransition(curPt, prevPt);
                  crossingLoop = true;
                } else if (prevInside && !curInside) {
                  segA = clipPlazaTransition(prevPt, curPt);
                  crossingLoop = true;
                }
                roadGraph.addSegment(segA.x, segA.z, segB.x, segB.z, {
                  isArterial: true,
                  kind: 'rail_flank',
                  stopAtFirstHit: crossingLoop,
                  snapEndRadiusM: 19.5,
                  minLenM: 5.5,
                  isSubSegAllowed: (ax, az, bx, bz) => {
                    const mx = (ax + bx) * 0.5;
                    const mz = (az + bz) * 0.5;
                    if (isInsideAnyPlaza(mx, mz, 2.0)) return false;
                    if (!isBuildable(mx, mz, (s.terrainY || 20) + 75)) return false;
                    return isSegClearOfInfra(ax, az, bx, bz, 5.6, {
                      allowRailCrossAngle: 0.65,
                      ownRailLineId: uLine.id
                    });
                  }
                });
              }
            }
            prevPt = curPt;
          }
        }

        // Periodic 90° perpendicular cross-connectors between Left & Right flanking roads along corridors (~210m spacing)
        // PLUS automatic turnaround cross-ties right where ground corridors transition onto bridges or into tunnels!
        let crossAcc = 0;
        for (let i = 1; i < stakes.length - 1; i++) {
          const s = stakes[i];
          const prevStruct = stakes[i - 1].struct;
          const nextStruct = stakes[i + 1].struct;
          const isGround = s.struct !== 'bridge' && s.struct !== 'tunnel';
          const isPortalGround =
            isGround &&
            (prevStruct === 'bridge' || prevStruct === 'tunnel' || nextStruct === 'bridge' || nextStruct === 'tunnel');

          crossAcc += Math.hypot(s.x - stakes[i - 1].x, s.z - stakes[i - 1].z);
          if (!isPortalGround && crossAcc < 210) continue;
          if (!isGround || isInsideAnyPlaza(s.x, s.z, -24)) continue;
          crossAcc = 0;
          const nx = -s.tz;
          const nz = s.tx;
          const lx = s.x + nx * flankOffM;
          const lz = s.z + nz * flankOffM;
          const rx = s.x - nx * flankOffM;
          const rz = s.z - nz * flankOffM;
          roadGraph.addSegment(lx, lz, rx, rz, {
            isArterial: false,
            kind: 'corridor_cross',
            snapEndRadiusM: 12.0,
            minLenM: 16,
            isSubSegAllowed: (ax, az, bx, bz) => {
              const mx = (ax + bx) * 0.5;
              const mz = (az + bz) * 0.5;
              if (isInsideAnyPlaza(mx, mz, 1.8)) return false;
              if (!isBuildable(ax, az) || !isBuildable(bx, bz)) return false;
              return isSegClearOfInfra(ax, az, bx, bz, 3.4, { allowRailCrossAngle: 1.05 });
            }
          });
        }
      }
    }

    // Immediate topological stitch of any rail_flank endpoint within 42m of a station_loop!
    roadGraph.stitchDeadEnds(42, (ax, az, bx, bz) => {
      const mx = (ax + bx) * 0.5;
      const mz = (az + bz) * 0.5;
      if (isInsideAnyPlaza(mx, mz, 2.5)) return false;
      if (!isBuildable(mx, mz, 320)) return false;
      return isPointClearOfHighways(mx, mz, 10.5) && isPointClearOfStationBoxes(mx, mz, 6.2);
    });

    // 8. THIRD: Build 360°-Closed Non-Circular Irregular Polygonal Street Loops ("形式上围成一个圈儿，但是不要是圆，不要搞成扇形!") + Radial Spokes
    const isValidDistrictSeg = (ax, az, bx, bz, isArt, refElev = 140) => {
      const mx = (ax + bx) * 0.5;
      const mz = (az + bz) * 0.5;
      if (isInsideAnyPlaza(mx, mz, 1.5)) return false;
      if (!isBuildable(ax, az, refElev) || !isBuildable(bx, bz, refElev) || !isBuildable(mx, mz, refElev)) {
        return false;
      }
      return isSegClearOfInfra(ax, az, bx, bz, isArt ? 5.6 : 3.4, { allowRailCrossAngle: 0.62 });
    };

    // Push any ring/spoke vertex off railway medians (onto/outside ±15m rail_flank) and off golden highways!
    const nudgePointClearOfInfra = (px, pz, ox, oz) => {
      let x = px;
      let z = pz;
      for (let pass = 0; pass < 2; pass++) {
        const rc0 = Math.floor((x - 28) / railHashCellM);
        const rc1 = Math.floor((x + 28) / railHashCellM);
        const rr0 = Math.floor((z - 28) / railHashCellM);
        const rr1 = Math.floor((z + 28) / railHashCellM);
        for (let cx = rc0; cx <= rc1; cx++) {
          for (let cz = rr0; cz <= rr1; cz++) {
            const bkt = railSegHash.get(packGridKey(cx, cz));
            if (!bkt) continue;
            for (let bi = 0; bi < bkt.length; bi++) {
              const rs = allRailSegs[bkt[bi]];
              const rdx = rs.x1 - rs.x0;
              const rdz = rs.z1 - rs.z0;
              const rLen2 = rdx * rdx + rdz * rdz;
              if (rLen2 < 1e-4) continue;
              let t = ((x - rs.x0) * rdx + (z - rs.z0) * rdz) / rLen2;
              if (t < 0) t = 0;
              else if (t > 1) t = 1;
              const qx = rs.x0 + rdx * t;
              const qz = rs.z0 + rdz * t;
              const d = Math.hypot(x - qx, z - qz);
              const minClear = Math.max(14.8, rs.halfW + 9.2);
              if (d < minClear) {
                const rLen = Math.sqrt(rLen2);
                let nx = -rdz / rLen;
                let nz = rdx / rLen;
                const sideDot = d > 0.4 ? (x - qx) * nx + (z - qz) * nz : (x - ox) * nx + (z - oz) * nz;
                if (sideDot < 0) {
                  nx = -nx;
                  nz = -nz;
                }
                x = qx + nx * minClear;
                z = qz + nz * minClear;
              }
            }
          }
        }

        const hc0 = Math.floor((x - 24) / hwyCellM);
        const hc1 = Math.floor((x + 24) / hwyCellM);
        const hr0 = Math.floor((z - 24) / hwyCellM);
        const hr1 = Math.floor((z + 24) / hwyCellM);
        for (let cx = hc0; cx <= hc1; cx++) {
          for (let cz = hr0; cz <= hr1; cz++) {
            const bkt = hwyHash.get(packGridKey(cx, cz));
            if (!bkt) continue;
            for (let bi = 0; bi < bkt.length; bi++) {
              const h = allHwySegs[bkt[bi]];
              const hdx = h.x1 - h.x0;
              const hdz = h.z1 - h.z0;
              const hLen2 = hdx * hdx + hdz * hdz;
              if (hLen2 < 1e-4) continue;
              let t = ((x - h.x0) * hdx + (z - h.z0) * hdz) / hLen2;
              if (t < 0) t = 0;
              else if (t > 1) t = 1;
              const qx = h.x0 + hdx * t;
              const qz = h.z0 + hdz * t;
              const d = Math.hypot(x - qx, z - qz);
              if (d < 15.2) {
                const hLen = Math.sqrt(hLen2);
                let nx = -hdz / hLen;
                let nz = hdx / hLen;
                if ((x - qx) * nx + (z - qz) * nz < 0) {
                  nx = -nx;
                  nz = -nz;
                }
                x = qx + nx * 15.6;
                z = qz + nz * 15.6;
              }
            }
          }
        }
      }
      return { x, z };
    };

    // Exact symmetric Voronoi ray cap across ALL active stations so Station #1 never invades Station #2's inner rings,
    // while outer rings of adjacent stations (e.g. 霞苑口–琴音台–千鹤桥) overlap ~18m and weld into one continuous belt!
    const activePlazaNodes = orderedNodes.filter((n) => !n.sharedPlazaId && n.plazaPoly);
    const maxVoronoiRayReach = (nd, ux, uz, maxEucR) => {
      let capR = maxEucR;
      const scan = maxEucR + 680;
      const c0 = Math.floor((nd.x - scan) / nodeCellM);
      const c1 = Math.floor((nd.x + scan) / nodeCellM);
      const r0 = Math.floor((nd.z - scan) / nodeCellM);
      const r1 = Math.floor((nd.z + scan) / nodeCellM);
      const seen = new Set();
      for (let cx = c0; cx <= c1; cx++) {
        for (let cz = r0; cz <= r1; cz++) {
          const bkt = nodeHash.get(packGridKey(cx, cz));
          if (!bkt) continue;
          for (let i = 0; i < bkt.length; i++) {
            const o = bkt[i];
            if (o.id === nd.id || o.sharedPlazaId || !o.plazaPoly || seen.has(o.id)) continue;
            seen.add(o.id);
            const ddx = o.x - nd.x;
            const ddz = o.z - nd.z;
            const L = Math.hypot(ddx, ddz);
            if (L < 75 || L > maxEucR + (o.boundCatchR || o.catchR) + 80) continue;
            const proj = ux * ddx + uz * ddz;
            if (proj <= 10) continue;

            const wShare =
              nd.nodeType === 'main_city' && o.nodeType !== 'main_city' ? 0.56 :
              o.nodeType === 'main_city' && nd.nodeType !== 'main_city' ? 0.44 : 0.50;
            const rPlane = (L * L * wShare) / proj;
            if (rPlane < capR) capR = rPlane;

            const sanctR = Math.min(135, L * 0.42);
            const perpSq = Math.max(0, L * L - proj * proj);
            if (perpSq < sanctR * sanctR) {
              const rSanct = proj - Math.sqrt(sanctR * sanctR - perpSq);
              if (rSanct < capR) capR = rSanct;
            }
          }
        }
      }
      return Math.max(68, capR);
    };

    // Connect a straight polygonal ring sub-edge pA -> pB; if a curving railway crosses it at a shallow angle (<42°),
    // route cleanly via a 90° perpendicular cross-track street between Left & Right rail_flank so 360° closure never breaks!
    const connectRingEdgeAcrossInfra = (pA, pB, isArtBlock, ndId, refElev) => {
      const span = Math.hypot(pB.x - pA.x, pB.z - pA.z);
      if (span < 9.5) return { added: false };

      const direct = roadGraph.addSegment(pA.x, pA.z, pB.x, pB.z, {
        isArterial: isArtBlock,
        kind: 'block_chord',
        stationId: ndId,
        stopAtFirstHit: false,
        snapEndRadiusM: 18.0,
        minLenM: 9.5,
        isSubSegAllowed: (ax, az, bx, bz) => isValidDistrictSeg(ax, az, bx, bz, isArtBlock, refElev)
      });
      if (direct.added && Math.hypot(direct.endX - pB.x, direct.endZ - pB.z) <= 20.0) {
        return direct;
      }

      // Check if a nearby railway segment blocked or truncated pA -> pB at a shallow crossing angle
      const rc0 = Math.floor((Math.min(pA.x, pB.x) - 24) / railHashCellM);
      const rc1 = Math.floor((Math.max(pA.x, pB.x) + 24) / railHashCellM);
      const rr0 = Math.floor((Math.min(pA.z, pB.z) - 24) / railHashCellM);
      const rr1 = Math.floor((Math.max(pA.z, pB.z) + 24) / railHashCellM);
      let hitRail = null;
      let bestRailD = 22.0;
      for (let cx = rc0; cx <= rc1; cx++) {
        for (let cz = rr0; cz <= rr1; cz++) {
          const bkt = railSegHash.get(packGridKey(cx, cz));
          if (!bkt) continue;
          for (let bi = 0; bi < bkt.length; bi++) {
            const rs = allRailSegs[bkt[bi]];
            const d = segToSegDist(pA.x, pA.z, pB.x, pB.z, rs.x0, rs.z0, rs.x1, rs.z1);
            if (d < bestRailD) {
              bestRailD = d;
              hitRail = rs;
            }
          }
        }
      }
      if (!hitRail) return direct;

      const rdx = hitRail.x1 - hitRail.x0;
      const rdz = hitRail.z1 - hitRail.z0;
      const rLen = Math.hypot(rdx, rdz) || 1;
      const tx = rdx / rLen;
      const tz = rdz / rLen;
      const mx = (pA.x + pB.x) * 0.5;
      const mz = (pA.z + pB.z) * 0.5;
      const tMid = Math.max(0, Math.min(1, ((mx - hitRail.x0) * tx + (mz - hitRail.z0) * tz) / rLen));
      const cxPt = hitRail.x0 + rdx * tMid;
      const czPt = hitRail.z0 + rdz * tMid;
      let nx = -tz;
      let nz = tx;
      if ((pA.x - cxPt) * nx + (pA.z - czPt) * nz < 0) {
        nx = -nx;
        nz = -nz;
      }
      const bridgeOff = Math.max(15.2, hitRail.halfW + 9.6);
      const gA = { x: cxPt + nx * bridgeOff, z: czPt + nz * bridgeOff };
      const gB = { x: cxPt - nx * bridgeOff, z: czPt - nz * bridgeOff };

      // 1. Approach side-A rail_flank (directly to gA or perpendicular drop onto rail_flank)
      if (Math.hypot(gA.x - pA.x, gA.z - pA.z) >= 9.5) {
        const rA = roadGraph.addSegment(pA.x, pA.z, gA.x, gA.z, {
          isArterial: isArtBlock,
          kind: 'block_chord',
          stationId: ndId,
          snapEndRadiusM: 18.0,
          minLenM: 9.0,
          isSubSegAllowed: (ax, az, bx, bz) => isValidDistrictSeg(ax, az, bx, bz, isArtBlock, refElev)
        });
        if (!rA.added) {
          const tA = Math.max(0, Math.min(1, ((pA.x - hitRail.x0) * tx + (pA.z - hitRail.z0) * tz) / rLen));
          const dropA = { x: hitRail.x0 + rdx * tA + nx * bridgeOff, z: hitRail.z0 + rdz * tA + nz * bridgeOff };
          roadGraph.addSegment(pA.x, pA.z, dropA.x, dropA.z, {
            isArterial: false,
            kind: 'block_chord',
            stationId: ndId,
            snapEndRadiusM: 18.0,
            minLenM: 9.0,
            isSubSegAllowed: (ax, az, bx, bz) => isValidDistrictSeg(ax, az, bx, bz, false, refElev)
          });
        }
      }
      // 2. Exact 90° perpendicular cross-track bridge between Left & Right rail_flank
      const rCross = roadGraph.addSegment(gA.x, gA.z, gB.x, gB.z, {
        isArterial: false,
        kind: 'corridor_cross',
        stationId: ndId,
        snapEndRadiusM: 14.0,
        minLenM: 14.0,
        isSubSegAllowed: (ax, az, bx, bz) => isValidDistrictSeg(ax, az, bx, bz, false, refElev)
      });
      // 3. Depart side-B rail_flank to pB
      if (Math.hypot(pB.x - gB.x, pB.z - gB.z) >= 9.5) {
        const rB = roadGraph.addSegment(gB.x, gB.z, pB.x, pB.z, {
          isArterial: isArtBlock,
          kind: 'block_chord',
          stationId: ndId,
          snapEndRadiusM: 18.0,
          minLenM: 9.0,
          isSubSegAllowed: (ax, az, bx, bz) => isValidDistrictSeg(ax, az, bx, bz, isArtBlock, refElev)
        });
        if (!rB.added) {
          const tB = Math.max(0, Math.min(1, ((pB.x - hitRail.x0) * tx + (pB.z - hitRail.z0) * tz) / rLen));
          const dropB = { x: hitRail.x0 + rdx * tB - nx * bridgeOff, z: hitRail.z0 + rdz * tB - nz * bridgeOff };
          roadGraph.addSegment(dropB.x, dropB.z, pB.x, pB.z, {
            isArterial: false,
            kind: 'block_chord',
            stationId: ndId,
            snapEndRadiusM: 18.0,
            minLenM: 9.0,
            isSubSegAllowed: (ax, az, bx, bz) => isValidDistrictSeg(ax, az, bx, bz, false, refElev)
          });
        }
      }
      return rCross;
    };

    for (let ni = 0; ni < activePlazaNodes.length; ni++) {
      const nd = activePlazaNodes[ni];
      const isMain = nd.nodeType === 'main_city';
      const isSub = nd.nodeType === 'subcenter';
      const plaza = nd.plazaPoly;
      const poly = nd.districtPoly;
      const uVerts = poly.vertices;
      const M = uVerts.length;
      const refElev = nd.elevation + 65;

      // Adaptive polygonal ring levels: ~66m inside core, ~56m across 2-row 一户建 residential rings
      const ringLevels = [];
      let curR = Math.max(plaza.rBound * 0.96, 36) + (nd.coreR > 0 ? 50 : 42);
      while (curR <= nd.catchR * 0.97) {
        ringLevels.push(curR);
        curR += curR < nd.coreR ? 66 : 56;
      }
      if (ringLevels.length === 0) continue;

      // Precompute M organic corner vertices V[di][k] with circular radius smoothing so ring chords never slant at acute angles!
      const V = Array.from({ length: ringLevels.length }, () => new Array(M));
      for (let di = 0; di < ringLevels.length; di++) {
        const R = ringLevels[di];
        const vorCaps = new Float32Array(M);
        const effRs = new Float32Array(M);
        const clampedFlags = new Uint8Array(M);
        for (let k = 0; k < M; k++) {
          const uv = uVerts[k];
          const rawR = R * uv.rad;
          const vorCap = maxVoronoiRayReach(nd, uv.ux, uv.uz, rawR);
          vorCaps[k] = vorCap;
          clampedFlags[k] = rawR > vorCap + 18 ? 1 : 0;
          effRs[k] = clampedFlags[k] ? vorCap + 16 : rawR;
        }
        const tmpR = new Float32Array(M);
        for (let pass = 0; pass < 2; pass++) {
          for (let k = 0; k < M; k++) {
            const prevR = effRs[(k - 1 + M) % M];
            const nextR = effRs[(k + 1) % M];
            tmpR[k] = Math.min(vorCaps[k] + 16, 0.22 * prevR + 0.56 * effRs[k] + 0.22 * nextR);
          }
          effRs.set(tmpR);
        }
        for (let k = 0; k < M; k++) {
          const uv = uVerts[k];
          const effR = effRs[k];
          const nudged = nudgePointClearOfInfra(nd.x + uv.ux * effR, nd.z + uv.uz * effR, nd.x, nd.z);
          V[di][k] = {
            x: nudged.x,
            z: nudged.z,
            eucR: effR,
            clamped: clampedFlags[k] === 1
          };
        }
      }

      // 8a. FIRST: Build 360°-Closed Non-Circular Straight-Edged Irregular Polygonal Street Loops!
      // Uses dyadic (1, 2, or 4) strictly collinear points along each polygon side so blocks stay well-proportioned
      // (~65-115m wide × 56m deep) while every ring facet stays 100% straight (NEVER bowed outward into a circle!).
      const facetSubPts = Array.from({ length: ringLevels.length }, () => new Array(M).fill(null));
      for (let di = 0; di < ringLevels.length; di++) {
        const R = ringLevels[di];
        const isArtBlock = nd.coreR >= 115 && (isMain || isSub) && di === 0;

        for (let k = 0; k < M; k++) {
          const kn = (k + 1) % M;
          if (di > 0 && V[di - 1][k].clamped && V[di - 1][kn].clamped) continue;

          const pA = V[di][k];
          const pB = V[di][kn];
          const facetLen = Math.hypot(pB.x - pA.x, pB.z - pA.z);
          const targetW = R <= nd.coreR ? 128 : 98;
          const subCount = facetLen > targetW * 2.75 ? 4 : facetLen > targetW * 1.25 ? 2 : 1;

          const colPts = new Array(subCount + 1);
          colPts[0] = pA;
          colPts[subCount] = pB;
          for (let s = 1; s < subCount; s++) {
            const u = s / subCount;
            colPts[s] = nudgePointClearOfInfra(
              pA.x + (pB.x - pA.x) * u,
              pA.z + (pB.z - pA.z) * u,
              nd.x,
              nd.z
            );
          }
          facetSubPts[di][k] = { subCount, colPts };

          for (let s = 0; s < subCount; s++) {
            connectRingEdgeAcrossInfra(colPts[s], colPts[s + 1], isArtBlock, nd.id, refElev);
          }
        }
      }

      // 8b. SECOND: Connect Radial Corner Spokes & Dyadic Residential Sub-Spokes through the Closed Polygonal Rings!
      const railRays = poly.rays;
      for (let k = 0; k < M; k++) {
        const uv = uVerts[k];
        let minRailDiff = Math.PI;
        for (let ri = 0; ri < railRays.length; ri++) {
          const diff = Math.abs(Math.atan2(Math.sin(uv.ang - railRays[ri]), Math.cos(uv.ang - railRays[ri])));
          if (diff < minRailDiff) minRailDiff = diff;
        }

        const isArtSpoke = nd.coreR >= 90 && (isMain || (k % 2 === 0));
        const plazaExitPt = rayExitOnConvexPlaza(nd.x, nd.z, uv.ux, uv.uz, plaza);
        let prevPt = minRailDiff >= 0.24 ? plazaExitPt : null;

        for (let di = 0; di < ringLevels.length; di++) {
          if (di > 0 && V[di - 1][k].clamped) break;
          const cur = V[di][k];
          const isArt = isArtSpoke && ringLevels[di] <= Math.max(95, nd.coreR * 1.08);
          if (!prevPt) {
            // Try direct under-viaduct or flank-side connection from station_loop to Ring 0 first!
            const tryExit = roadGraph.addSegment(plazaExitPt.x, plazaExitPt.z, cur.x, cur.z, {
              isArterial: isArt,
              kind: 'spoke',
              stationId: nd.id,
              stopAtFirstHit: false,
              snapEndRadiusM: 14.0,
              minLenM: 8.5,
              isSubSegAllowed: (ax, az, bx, bz) => isValidDistrictSeg(ax, az, bx, bz, isArt, refElev)
            });
            if (tryExit.added) {
              prevPt = { x: tryExit.endX, z: tryExit.endZ };
            } else if (cur.eucR * Math.sin(Math.max(0.16, minRailDiff)) >= 20.0) {
              prevPt = { x: cur.x, z: cur.z };
            }
            continue;
          }
          const res = roadGraph.addSegment(prevPt.x, prevPt.z, cur.x, cur.z, {
            isArterial: isArt,
            kind: 'spoke',
            stationId: nd.id,
            stopAtFirstHit: false,
            snapEndRadiusM: 14.0,
            minLenM: 8.5,
            isSubSegAllowed: (ax, az, bx, bz) => isValidDistrictSeg(ax, az, bx, bz, isArt, refElev)
          });
          prevPt = res.added ? { x: res.endX, z: res.endZ } : { x: cur.x, z: cur.z };
        }
      }

      // Connect continuous radial residential alleys (sub_spoke) at dyadic fractions u = 1/2, 1/4, 3/4
      for (let k = 0; k < M; k++) {
        const kn = (k + 1) % M;
        for (const uFrac of [0.5, 0.25, 0.75]) {
          let prevSub = null;
          for (let di = 0; di < ringLevels.length; di++) {
            const info = facetSubPts[di][k];
            if (!info) {
              prevSub = null;
              continue;
            }
            const idx = uFrac * info.subCount;
            if (Math.abs(idx - Math.round(idx)) > 1e-4) {
              prevSub = null;
              continue;
            }
            const curSub = info.colPts[Math.round(idx)];
            if (!prevSub && di > 0) {
              // Anchor cleanly onto the straight midpoint of ring di - 1!
              const pPrevA = V[di - 1][k];
              const pPrevB = V[di - 1][kn];
              prevSub = nudgePointClearOfInfra(
                pPrevA.x + (pPrevB.x - pPrevA.x) * uFrac,
                pPrevA.z + (pPrevB.z - pPrevA.z) * uFrac,
                nd.x,
                nd.z
              );
            }
            if (prevSub) {
              const res = roadGraph.addSegment(prevSub.x, prevSub.z, curSub.x, curSub.z, {
                isArterial: false,
                kind: 'sub_spoke',
                stationId: nd.id,
                stopAtFirstHit: false,
                snapEndRadiusM: 13.5,
                minLenM: 10.0,
                isSubSegAllowed: (ax, az, bx, bz) => isValidDistrictSeg(ax, az, bx, bz, false, refElev)
              });
              prevSub = res.added ? { x: res.endX, z: res.endZ } : curSub;
            } else {
              prevSub = curSub;
            }
          }
        }
      }
    }

    // 8c. FOURTH: Inter-District Gabriel Collector Roads connecting neighboring districts & towns across plains!
    const gabrielEdges = [];
    for (let i = 0; i < activePlazaNodes.length; i++) {
      const a = activePlazaNodes[i];
      for (let j = i + 1; j < activePlazaNodes.length; j++) {
        const b = activePlazaNodes[j];
        const dist = Math.hypot(b.x - a.x, b.z - a.z);
        if (dist < 280 || dist > 4200) continue;
        const mx = (a.x + b.x) * 0.5;
        const mz = (a.z + b.z) * 0.5;
        const radSq = (dist * 0.5) * (dist * 0.5) * 0.96;
        let blocked = false;
        for (let k = 0; k < activePlazaNodes.length; k++) {
          if (k === i || k === j) continue;
          const c = activePlazaNodes[k];
          const dx = c.x - mx;
          const dz = c.z - mz;
          if (dx * dx + dz * dz < radSq) {
            blocked = true;
            break;
          }
        }
        if (!blocked) gabrielEdges.push({ a, b, dist });
      }
    }

    for (let gi = 0; gi < gabrielEdges.length; gi++) {
      const { a, b, dist } = gabrielEdges[gi];
      const dirX = (b.x - a.x) / dist;
      const dirZ = (b.z - a.z) / dist;
      const startPt = rayExitOnConvexPlaza(a.x, a.z, dirX, dirZ, a.plazaPoly);
      const endPt = rayExitOnConvexPlaza(b.x, b.z, -dirX, -dirZ, b.plazaPoly);
      const span = Math.hypot(endPt.x - startPt.x, endPt.z - startPt.z);
      if (span < 45) continue;
      const steps = Math.max(4, Math.round(span / 68));
      const perpX = -dirZ;
      const perpZ = dirX;
      const bowAmp = Math.min(62, span * 0.052) * (gi % 2 === 0 ? 1 : -1);

      let prevX = startPt.x;
      let prevZ = startPt.z;
      for (let s = 1; s <= steps; s++) {
        const t = s / steps;
        const bow = (Math.sin(t * Math.PI) + 0.28 * Math.sin(t * Math.PI * 2)) * bowAmp;
        const nxPt = startPt.x + (endPt.x - startPt.x) * t + perpX * bow;
        const nzPt = startPt.z + (endPt.z - startPt.z) * t + perpZ * bow;
        roadGraph.addSegment(prevX, prevZ, nxPt, nzPt, {
          isArterial: dist <= 1850,
          kind: 'district_connector',
          snapEndRadiusM: 18.0,
          minLenM: 12.0,
          isSubSegAllowed: (ax, az, bx, bz) => isValidDistrictSeg(ax, az, bx, bz, dist <= 1850, 210)
        });
        prevX = nxPt;
        prevZ = nzPt;
      }
    }

    // 8d. FIFTH: Countryside & Farmland Road Network across buildable lowland plains (no empty roadless voids!)
    const ruralCellM = 340;
    const rCols = Math.floor((this.terrain.widthM - 400) / ruralCellM);
    const rRows = Math.floor((this.terrain.heightM - 400) / ruralCellM);
    const rOriginX = -rCols * ruralCellM * 0.5;
    const rOriginZ = -rRows * ruralCellM * 0.5;

    const isNearSettledRegion = (wx, wz) => {
      const rad = 3600;
      const c0 = Math.floor((wx - rad) / nodeCellM);
      const c1 = Math.floor((wx + rad) / nodeCellM);
      const r0 = Math.floor((wz - rad) / nodeCellM);
      const r1 = Math.floor((wz + rad) / nodeCellM);
      for (let cx = c0; cx <= c1; cx++) {
        for (let cz = r0; cz <= r1; cz++) {
          const bkt = nodeHash.get(packGridKey(cx, cz));
          if (!bkt) continue;
          for (let i = 0; i < bkt.length; i++) {
            const nd = bkt[i];
            if (Math.hypot(wx - nd.x, wz - nd.z) <= rad) return true;
          }
        }
      }
      return false;
    };

    const ruralVertex = (ic, ir) => {
      const bx = rOriginX + ic * ruralCellM;
      const bz = rOriginZ + ir * ruralCellM;
      const wx = bx + Math.sin(bz * 0.0014 + ic * 0.7) * 44 + Math.cos(bx * 0.0011) * 24;
      const wz = bz + Math.cos(bx * 0.0013 - ir * 0.6) * 44 + Math.sin(bz * 0.0012) * 24;
      return { x: wx, z: wz };
    };

    const isRuralPlainPoint = (wx, wz) => {
      if (Math.abs(wx) > halfWM - 160 || Math.abs(wz) > halfHM - 160) return false;
      const h = this.terrain.sampleElevationWorld(wx, wz);
      if (h < 1.6 || h > 92) return false;
      if (this.terrain.sampleRiverWorld(wx, wz) > 0.30) return false;
      const { c, r } = this.terrain.worldToGrid(wx, wz);
      if (this.terrain.slope[this.terrain.idx(c, r)] > 44) return false;
      return isNearSettledRegion(wx, wz);
    };

    const tryAddRuralEdge = (pA, pB) => {
      const mx = (pA.x + pB.x) * 0.5;
      const mz = (pA.z + pB.z) * 0.5;
      if (!isRuralPlainPoint(pA.x, pA.z) || !isRuralPlainPoint(pB.x, pB.z) || !isRuralPlainPoint(mx, mz)) return;
      const todA = evaluateTodAtPoint(pA.x, pA.z);
      const todB = evaluateTodAtPoint(pB.x, pB.z);
      const inDenseA = todA && (todA.zone === 2 || todA.houseProgress < 0.78);
      const inDenseB = todB && (todB.zone === 2 || todB.houseProgress < 0.78);
      if (inDenseA && inDenseB) return;

      const subSteps = 3;
      let prevX = pA.x;
      let prevZ = pA.z;
      for (let s = 1; s <= subSteps; s++) {
        const t = s / subSteps;
        const nxPt = pA.x + (pB.x - pA.x) * t;
        const nzPt = pA.z + (pB.z - pA.z) * t;
        const todSub = evaluateTodAtPoint((prevX + nxPt) * 0.5, (prevZ + nzPt) * 0.5);
        if (!(todSub && (todSub.zone === 2 || todSub.houseProgress < 0.74))) {
          roadGraph.addSegment(prevX, prevZ, nxPt, nzPt, {
            isArterial: false,
            kind: 'rural_road',
            snapEndRadiusM: 22.0,
            minLenM: 14.0,
            isSubSegAllowed: (ax, az, bx, bz) => isValidDistrictSeg(ax, az, bx, bz, false, 140)
          });
        }
        prevX = nxPt;
        prevZ = nzPt;
      }
    };

    for (let ir = 0; ir <= rRows; ir++) {
      for (let ic = 0; ic <= rCols; ic++) {
        const p = ruralVertex(ic, ir);
        if (ic < rCols) tryAddRuralEdge(p, ruralVertex(ic + 1, ir));
        if (ir < rRows) tryAddRuralEdge(p, ruralVertex(ic, ir + 1));
      }
    }

    // 8e. Connect Intercity Highway Forecourt Anchors into Station Plaza Loops & Heal Whole-Map Road Topology
    const nodeById = new Map(allTodNodes.map((n) => [n.id, n]));
    for (let hi = 0; hi < highways.length; hi++) {
      const hwy = highways[hi];
      const pts = hwy.points;
      if (!pts || pts.length < 2) continue;
      const endpoints = [
        { pt: pts[0], stId: hwy.from },
        { pt: pts[pts.length - 1], stId: hwy.to }
      ];
      for (const ep of endpoints) {
        const stNd = nodeById.get(ep.stId);
        if (!stNd || !stNd.plazaPoly) continue;
        const dx = stNd.x - ep.pt.x;
        const dz = stNd.z - ep.pt.z;
        const dl = Math.hypot(dx, dz) || 1;
        const exitPt = rayExitOnConvexPlaza(stNd.x, stNd.z, -dx / dl, -dz / dl, stNd.plazaPoly);
        roadGraph.addSegment(ep.pt.x, ep.pt.z, exitPt.x, exitPt.z, {
          isArterial: true,
          kind: 'highway_spur',
          stationId: stNd.id,
          stopAtFirstHit: true,
          snapEndRadiusM: 16.0,
          minLenM: 7.5,
          isSubSegAllowed: (ax, az, bx, bz) => {
            const mx = (ax + bx) * 0.5, mz = (az + bz) * 0.5;
            if (isInsideAnyPlaza(mx, mz, 1.5)) return false;
            if (!isBuildable(mx, mz, 320)) return false;
            return isSegClearOfInfra(ax, az, bx, bz, 5.6, { allowRailCrossAngle: 0.62, allowHighwaySnap: true });
          }
        });
      }
    }

    const canBridge = (ax, az, bx, bz) => isValidDistrictSeg(ax, az, bx, bz, false, 320);
    roadGraph.connectPlazaLoopsToSurroundingStreets(155, canBridge);
    roadGraph.stitchDeadEnds(88, canBridge);
    roadGraph.pruneDanglingStubs(110, 5);
    roadGraph.bridgeAndCleanComponents({
      maxBridgeDistM: 340,
      minComponentEdges: 6,
      canConnectBridge: canBridge
    });
    roadGraph.connectPlazaLoopsToSurroundingStreets(185, canBridge);
    roadGraph.pruneDanglingStubs(95, 4);
    roadGraph.ensureArterialContinuity(420);

    // Connect nearby urban streets & dead-ends/bends cleanly into ground intercity highway centerlines
    // (eliminating parallel/corner streets that stop ~10m short of a highway behind an unbroken curb!)
    for (let hi = 0; hi < highways.length; hi++) {
      const hwy = highways[hi];
      const pts = hwy.points;
      if (!pts || pts.length < 2) continue;

      // Sample actual Catmull-Rom curve points so connector spurs land squarely on the rendered highway centerline!
      let approxLen = 0;
      for (let i = 0; i < pts.length - 1; i++) {
        approxLen += Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].z - pts[i].z);
      }
      const steps = Math.max(8, Math.ceil(approxLen / 24));
      const dense = [];
      let cumM = 0;
      for (let s = 0; s <= steps; s++) {
        const u = s / steps;
        const scaled = u * (pts.length - 1);
        const idx = Math.min(pts.length - 2, Math.floor(scaled));
        const f = scaled - idx;
        const p0 = pts[Math.max(0, idx - 1)];
        const p1 = pts[idx];
        const p2 = pts[idx + 1];
        const p3 = pts[Math.min(pts.length - 1, idx + 2)];
        const f2 = f * f, f3 = f2 * f;
        const x = 0.5 * ((2 * p1.x) + (-p0.x + p2.x) * f + (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * f2 + (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * f3);
        const z = 0.5 * ((2 * p1.z) + (-p0.z + p2.z) * f + (2 * p0.z - 5 * p1.z + 4 * p2.z - p3.z) * f2 + (-p0.z + 3 * p1.z - 3 * p2.z + p3.z) * f3);
        if (s > 0) cumM += Math.hypot(x - dense[s - 1].x, z - dense[s - 1].z);
        dense.push({ x, z, distM: cumM });
      }

      const bucketBest = new Map(); // bucketId (every 44m along highway) -> { nd, px, pz, score, isArt }
      const origNodesLen = roadGraph.nodes.length;
      for (let si = 0; si < dense.length - 1; si++) {
        const a = dense[si], b = dense[si + 1];
        const mx = (a.x + b.x) * 0.5, mz = (a.z + b.z) * 0.5;
        if (this.terrain.sampleElevationWorld(mx, mz) < 1.2) continue;
        if (this.terrain.sampleRiverWorld(mx, mz) > 0.28) continue;

        const minX = Math.min(a.x, b.x), maxX = Math.max(a.x, b.x);
        const minZ = Math.min(a.z, b.z), maxZ = Math.max(a.z, b.z);
        const nearEdges = roadGraph.queryActiveEdgesInBox(minX, minZ, maxX, maxZ, 26.0);
        if (nearEdges.length === 0) continue;

        const vx = b.x - a.x, vz = b.z - a.z;
        const l2 = vx * vx + vz * vz;
        if (l2 < 1e-4) continue;

        const seenNodes = new Set();
        for (let ei = 0; ei < nearEdges.length; ei++) {
          const e = nearEdges[ei];
          for (const nid of [e.u, e.v]) {
            if (nid >= origNodesLen || seenNodes.has(nid)) continue;
            seenNodes.add(nid);
            const nd = roadGraph.nodes[nid];
            if (!nd || nd.adj.size === 0 || isInsideAnyPlaza(nd.x, nd.z, 1.5)) continue;
            const t = Math.max(0, Math.min(1, ((nd.x - a.x) * vx + (nd.z - a.z) * vz) / l2));
            const px = a.x + vx * t;
            const pz = a.z + vz * t;
            const d = Math.hypot(nd.x - px, nd.z - pz);
            if (d < 4.5 || d > 25.0) continue;

            // Favor dead-ends (deg 1) & corner vertices (deg 2) closest to the highway
            const degBonus = nd.adj.size === 1 ? -6.0 : (nd.adj.size === 2 ? -3.0 : 0.0);
            const score = d + degBonus;
            const alongM = a.distM + Math.sqrt(l2) * t;
            const bktId = Math.floor(alongM / 44);
            const prev = bucketBest.get(bktId);
            if (!prev || score < prev.score) {
              let hasArt = false;
              for (const adjEid of nd.adj) {
                if (roadGraph.edges[adjEid]?.isArterial) { hasArt = true; break; }
              }
              bucketBest.set(bktId, { nd, px, pz, score, isArt: hasArt });
            }
          }
        }
      }

      for (const cand of bucketBest.values()) {
        const { nd, px, pz, isArt } = cand;
        if (!isBuildable(px, pz, 320)) continue;
        if (!isSegClearOfInfra(nd.x, nd.z, px, pz, isArt ? 5.2 : 3.4, { allowRailCrossAngle: 0.62, allowHighwaySnap: true })) {
          continue;
        }
        roadGraph.addSegment(nd.x, nd.z, px, pz, {
          isArterial: isArt,
          kind: 'highway_spur',
          stopAtFirstHit: false,
          snapEndRadiusM: 3.5,
          minLenM: 4.0,
          isSubSegAllowed: (x0, z0, x1, z1) => {
            const mx = (x0 + x1) * 0.5, mz = (z0 + z1) * 0.5;
            if (isInsideAnyPlaza(mx, mz, 1.2)) return false;
            if (!isBuildable(mx, mz, 320)) return false;
            return isSegClearOfInfra(x0, z0, x1, z1, 3.4, { allowRailCrossAngle: 0.62, allowHighwaySnap: true });
          }
        });
      }

      // Split any urban street crossing this ground highway & tag highway-junction nodes with the highway tangent
      // so `orthogonalizeIntersections` pre-curves every crossing/connecting road to meet the highway at 90°!
      for (let si = 0; si < dense.length - 1; si++) {
        const a = dense[si], b = dense[si + 1];
        const mx = (a.x + b.x) * 0.5, mz = (a.z + b.z) * 0.5;
        if (this.terrain.sampleElevationWorld(mx, mz) < 1.0) continue;
        if (this.terrain.sampleRiverWorld(mx, mz) > 0.30) continue;
        const hx = b.x - a.x, hz = b.z - a.z;
        const hl = Math.hypot(hx, hz);
        if (hl < 1e-3) continue;
        const htx = hx / hl, htz = hz / hl;

        const minX = Math.min(a.x, b.x), maxX = Math.max(a.x, b.x);
        const minZ = Math.min(a.z, b.z), maxZ = Math.max(a.z, b.z);
        const nearEdges = roadGraph.queryActiveEdgesInBox(minX, minZ, maxX, maxZ, 4.5);
        for (let ei = 0; ei < nearEdges.length; ei++) {
          const e = nearEdges[ei];
          if (!e.active) continue;
          const u = roadGraph.nodes[e.u], v = roadGraph.nodes[e.v];
          // 1. Endpoint already resting on highway centerline
          for (const endNd of [u, v]) {
            const tProj = Math.max(0, Math.min(1, ((endNd.x - a.x) * hx + (endNd.z - a.z) * hz) / (hl * hl)));
            if (Math.hypot(endNd.x - (a.x + hx * tProj), endNd.z - (a.z + hz * tProj)) <= 4.0) {
              endNd.fixedAxisDir = { tx: htx, tz: htz };
            }
          }
          // 2. Street segment crosses across the highway centerline -> split at crossing point & assign highway axis
          const ix = segIntersect(a.x, a.z, b.x, b.z, u.x, u.z, v.x, v.z);
          if (ix) {
            const nid = roadGraph.splitEdgeAt(e.id, ix.x, ix.z);
            if (roadGraph.nodes[nid]) {
              roadGraph.nodes[nid].fixedAxisDir = { tx: htx, tz: htz };
            }
          }
        }
      }
    }

    // Pre-curve skewed roads ahead of intersections so junctions meet at crisp 90° perpendicular angles
    roadGraph.orthogonalizeIntersections({
      minSkewDeg: 8,
      maxSkewDeg: 78,
      curveSegments: 4,
      isPointAllowed: (px, pz, touchesHwy) =>
        isBuildable(px, pz, 320) &&
        isPointClearOfStationBoxes(px, pz, 4.8) &&
        (touchesHwy || isPointClearOfHighways(px, pz, 6.6)),
      isSubSegAllowed: (x0, z0, x1, z1, halfW, touchesHwy) =>
        isSegClearOfInfra(x0, z0, x1, z1, halfW, {
          allowRailCrossAngle: 0.62,
          allowHighwaySnap: Boolean(touchesHwy)
        })
    });

    roadGraph.filletSharpBends({
      minTurnDeg: 12,
      arcSegments: 3,
      isPointAllowed: (px, pz) =>
        isBuildable(px, pz, 320) &&
        isPointClearOfStationBoxes(px, pz, 4.8) &&
        isPointClearOfHighways(px, pz, 6.5)
    });

    const { avenues, localStreets, allSegments, topologyReport } = roadGraph.exportNetwork(allTodNodes);

    // Build fast segment spatial hash over finalized planar graph edges for building placement
    const segCellM = 95;
    const segHash = new Map();
    for (let si = 0; si < allSegments.length; si++) {
      const seg = allSegments[si];
      seg.minX = Math.min(seg.x0, seg.x1);
      seg.maxX = Math.max(seg.x0, seg.x1);
      seg.minZ = Math.min(seg.z0, seg.z1);
      seg.maxZ = Math.max(seg.z0, seg.z1);
      seg.streetHalfPlus1 = (seg.isArterial ? 5.6 : 3.4) + 1.0;
      const minCx = Math.floor((seg.minX - 20) / segCellM);
      const maxCx = Math.floor((seg.maxX + 20) / segCellM);
      const minCz = Math.floor((seg.minZ - 20) / segCellM);
      const maxCz = Math.floor((seg.maxZ + 20) / segCellM);
      for (let cx = minCx; cx <= maxCx; cx++) {
        for (let cz = minCz; cz <= maxCz; cz++) {
          const k = packGridKey(cx, cz);
          let bucket = segHash.get(k);
          if (!bucket) {
            bucket = [];
            segHash.set(k, bucket);
          }
          bucket.push(si);
        }
      }
    }

    const segSeenStamp = new Int32Array(allSegments.length + 8);
    let segStampCounter = 1;

    const queryNearbySegIndices = (x0, z0, x1, z1, extraPad = 22) => {
      const seen = new Set();
      const minCx = Math.floor((Math.min(x0, x1) - extraPad) / segCellM);
      const maxCx = Math.floor((Math.max(x0, x1) + extraPad) / segCellM);
      const minCz = Math.floor((Math.min(z0, z1) - extraPad) / segCellM);
      const maxCz = Math.floor((Math.max(z0, z1) + extraPad) / segCellM);
      for (let cx = minCx; cx <= maxCx; cx++) {
        for (let cz = minCz; cz <= maxCz; cz++) {
          const bucket = segHash.get(packGridKey(cx, cz));
          if (bucket) {
            for (let i = 0; i < bucket.length; i++) seen.add(bucket[i]);
          }
        }
      }
      return seen;
    };

    const mainCitySegMap = new Map();
    for (const st of stations) {
      const nearIds = queryNearbySegIndices(st.x - 380, st.z - 380, st.x + 380, st.z + 380, 10);
      const list = [];
      for (const idx of nearIds) list.push(allSegments[idx]);
      mainCitySegMap.set(st.id, list);
    }

    // 9. Exact Fine Spatial Hash for Building-vs-Building Packing (Zero Overlaps, Realistic Proportions!)
    const bldgCellM = 45;
    const bldgHash = new Map();
    const buildings = [];

    const isPointClearOfStreets = (px, pz, bldgRadM) => {
      const pad = bldgRadM + 8.0;
      const minCx = Math.floor((px - pad) / segCellM);
      const maxCx = Math.floor((px + pad) / segCellM);
      const minCz = Math.floor((pz - pad) / segCellM);
      const maxCz = Math.floor((pz + pad) / segCellM);
      let stamp = ++segStampCounter;
      if (stamp >= 0x7ffffffe) {
        segSeenStamp.fill(0);
        segStampCounter = 1;
        stamp = 1;
      }
      for (let cx = minCx; cx <= maxCx; cx++) {
        for (let cz = minCz; cz <= maxCz; cz++) {
          const bucket = segHash.get(packGridKey(cx, cz));
          if (!bucket) continue;
          for (let i = 0; i < bucket.length; i++) {
            const idx = bucket[i];
            if (segSeenStamp[idx] === stamp) continue;
            segSeenStamp[idx] = stamp;
            const s = allSegments[idx];
            const thresh = s.streetHalfPlus1 + bldgRadM;
            if (px < s.minX - thresh || px > s.maxX + thresh || pz < s.minZ - thresh || pz > s.maxZ + thresh) continue;
            if (pointToSegDistSq(px, pz, s.x0, s.z0, s.x1, s.z1) < thresh * thresh) {
              return false;
            }
          }
        }
      }
      return true;
    };

    const canPlaceBuilding = (bx, bz, w, d, padGapM = 2.0) => {
      const footRad = Math.hypot(w * 0.5, d * 0.5);
      const roadRad = Math.min(w, d) * 0.5 + 0.6;

      // 0. Keep every Station Plaza Loop interior completely open & unobstructed!
      if (isInsideAnyPlaza(bx, bz, -(5.8 + roadRad))) return false;
      // 1. Strict ZERO overlap with ANY railway (intercity, metro, loop, coastal, tram) with >= 3.5m extra setback
      if (!isPointClearOfRails(bx, bz, footRad + 3.5)) return false;
      // 2. Strict ZERO overlap with ANY station canopy or terminal
      if (!isPointClearOfStationBoxes(bx, bz, footRad + 2.0)) return false;
      // 3. Strict ZERO overlap with ANY intercity highway
      if (!isPointClearOfHighways(bx, bz, 11.5 + footRad)) return false;
      // 4. Strict ZERO overlap with ANY urban street (fronting sidewalk cleanly!)
      if (!isPointClearOfStreets(bx, bz, roadRad)) return false;

      // 5. Exact building-to-building clearance via spatial hash (each registered building already spans [o.x-o._footRad, o.x+o._footRad])
      const checkR = footRad + padGapM + 0.5;
      const c0 = Math.floor((bx - checkR) / bldgCellM);
      const c1 = Math.floor((bx + checkR) / bldgCellM);
      const r0 = Math.floor((bz - checkR) / bldgCellM);
      const r1 = Math.floor((bz + checkR) / bldgCellM);
      for (let cx = c0; cx <= c1; cx++) {
        for (let cz = r0; cz <= r1; cz++) {
          const bkt = bldgHash.get(packGridKey(cx, cz));
          if (!bkt) continue;
          for (let i = 0; i < bkt.length; i++) {
            const o = buildings[bkt[i]];
            const minSep = footRad * 0.85 + o._footRad * 0.85 + padGapM;
            const dx = bx - o.x;
            const dz = bz - o.z;
            if (dx * dx + dz * dz < minSep * minSep) return false;
          }
        }
      }
      return true;
    };

    const registerBuilding = (b) => {
      // Strict anti-pencil proportion invariant across ALL urban & residential buildings:
      // - Routine buildings keep 3D visual H : min(W,D) <= 2.84:1 (< 3:1; nominal <= 2.50:1)
      // - Peak hub landmarks keep 3D visual H : min(W,D) <= 3.52:1 (strictly < 4:1; nominal <= 3.10:1)
      if (b.category !== 'pier') {
        const minSide = Math.max(4.5, Math.min(b.w, b.d));
        const maxRatio = b.isLandmarkPeak ? 3.10 : 2.50;
        if (b.h > minSide * maxRatio) {
          b.h = +(minSide * maxRatio).toFixed(2);
        }
        b.isHighRise = b.h >= 26;
      }
      const footRad = Math.hypot(b.w * 0.5, b.d * 0.5);
      b._footRad = footRad;
      const idx = buildings.length;
      buildings.push(b);
      const c0 = Math.floor((b.x - footRad) / bldgCellM);
      const c1 = Math.floor((b.x + footRad) / bldgCellM);
      const r0 = Math.floor((b.z - footRad) / bldgCellM);
      const r1 = Math.floor((b.z + footRad) / bldgCellM);
      for (let cx = c0; cx <= c1; cx++) {
        for (let cz = r0; cz <= r1; cz++) {
          const k = packGridKey(cx, cz);
          let bkt = bldgHash.get(k);
          if (!bkt) {
            bkt = [];
            bldgHash.set(k, bkt);
          }
          bkt.push(idx);
        }
      }
    };

    // 10. Place Primary Civic & Commercial Landmarks inside Hub Cores
    for (const st of stations) {
      const citySegs = mainCitySegMap.get(st.id) || [];
      this._placeTodCoreFunctionalAnchors(st, citySegs, todPois, canPlaceBuilding, registerBuilding, rng);
    }

    // 11. Populate 100% Street-Fronting Buildings: High-Rises strictly inside coreR, Low-Rise Houses everywhere else!
    this._populateStrictTwoTierBuildings(allSegments, evaluateTodAtPoint, canPlaceBuilding, registerBuilding, rng);

    // 12. Harbor piers for coastal port cities
    for (const st of stations) {
      if (st.archetype === 'port' || st.archetype === 'estuary_metro') {
        this._addHarborPiers(st, isPointClearOfRails, registerBuilding);
      }
    }

    // 13. Woodland: clustered forests on foothills + lowland copses + scattered field trees,
    //     all outside built-up station catchments. Shares its density field with the map texture.
    const trees = [];
    const forestSeed = (this.terrain.seed | 0) + 777;
    const forestDensity = createForestField(forestSeed);
    const targetTrees = Math.min(52000, Math.round(this.terrain.widthKm * this.terrain.heightKm * 13));
    let attempts = 0;
    while (trees.length < targetTrees && attempts < targetTrees * 7) {
      attempts++;
      const wx = (rng() - 0.5) * (this.terrain.widthM - 600);
      const wz = (rng() - 0.5) * (this.terrain.heightM - 600);
      const h = this.terrain.sampleElevationWorld(wx, wz);
      if (h < 2.5 || h > 940) continue;
      const dens = forestDensity(wx, wz, h);
      // isolated hedgerow / field trees keep open farmland from looking bare
      if (rng() > dens * 0.96 + 0.018) continue;
      if (this.terrain.sampleRiverWorld(wx, wz) > 0.2) continue;
      if (evaluateTodAtPoint(wx, wz)) continue;
      if (!isPointClearOfRails(wx, wz, 16) || !isPointClearOfHighways(wx, wz, 16)) continue;

      // conifers dominate at altitude, broadleaf in the lowlands
      const coniferP = Math.min(0.92, Math.max(0.08, (h - 120) / 420));
      trees.push({
        x: wx,
        z: wz,
        y: h,
        scale: 0.75 + rng() * 0.6,
        kind: rng() < coniferP ? 'conifer' : 'broadleaf',
        tone: rng()
      });
    }

    // 13b. Urban Park & Boulevard 3D Trees (conflict-free with buildings, rails, stations & roads)
    const isClearOfBuildings = (px, pz, padM) => {
      const checkR = padM + 0.5;
      const c0 = Math.floor((px - checkR) / bldgCellM);
      const c1 = Math.floor((px + checkR) / bldgCellM);
      const r0 = Math.floor((pz - checkR) / bldgCellM);
      const r1 = Math.floor((pz + checkR) / bldgCellM);
      for (let cx = c0; cx <= c1; cx++) {
        for (let cz = r0; cz <= r1; cz++) {
          const bkt = bldgHash.get(packGridKey(cx, cz));
          if (!bkt) continue;
          for (let i = 0; i < bkt.length; i++) {
            const o = buildings[bkt[i]];
            const sep = o._footRad + padM;
            const dx = px - o.x;
            const dz = pz - o.z;
            if (dx * dx + dz * dz < sep * sep) return false;
          }
        }
      }
      return true;
    };

    let urbanTreesAdded = 0;
    const maxUrbanTrees = 6500;
    // Boulevard trees lining major avenues (8.6m from centerline, outside 5.6m carriageway)
    for (let ai = 0; ai < avenues.length && urbanTreesAdded < maxUrbanTrees * 0.65; ai++) {
      const seg = avenues[ai];
      const dx = seg.x1 - seg.x0;
      const dz = seg.z1 - seg.z0;
      const len = Math.hypot(dx, dz);
      if (len < 28) continue;
      const nx = -dz / len;
      const nz = dx / len;
      const count = Math.floor(len / 28);
      for (let k = 0; k < count && urbanTreesAdded < maxUrbanTrees * 0.65; k++) {
        const t = (k + 0.5) / count;
        const bx = seg.x0 + dx * t;
        const bz = seg.z0 + dz * t;
        for (const side of [1, -1]) {
          const tx = bx + nx * side * 8.6;
          const tz = bz + nz * side * 8.6;
          const h = this.terrain.sampleElevationWorld(tx, tz);
          if (h < 1.8 || h > 520 || this.terrain.sampleRiverWorld(tx, tz) > 0.22) continue;
          if (isInsideAnyPlaza(tx, tz, -3)) continue;
          if (!isPointClearOfRails(tx, tz, 9.5) || !isPointClearOfStationBoxes(tx, tz, 6.5)) continue;
          if (!isPointClearOfHighways(tx, tz, 13.5)) continue;
          if (!isPointClearOfStreets(tx, tz, 1.2)) continue;
          if (!isClearOfBuildings(tx, tz, 2.4)) continue;
          trees.push({
            x: tx,
            z: tz,
            y: h,
            scale: 0.58 + rng() * 0.28,
            kind: 'broadleaf',
            tone: 0.25 + rng() * 0.5
          });
          urbanTreesAdded++;
        }
      }
    }

    // Urban park groves matching mapTexture.js parkField (> 0.76) inside station districts
    for (let ni = 0; ni < allTodNodes.length && urbanTreesAdded < maxUrbanTrees; ni++) {
      const nd = allTodNodes[ni];
      const tries = nd.nodeType === 'main_city' ? 140 : 65;
      for (let t = 0; t < tries && urbanTreesAdded < maxUrbanTrees; t++) {
        const ang = rng() * Math.PI * 2;
        const rad = Math.sqrt(rng()) * nd.catchR;
        const tx = nd.x + Math.cos(ang) * rad;
        const tz = nd.z + Math.sin(ang) * rad;
        const parkField = 0.5 + 0.5 * Math.sin(tx * 0.0048 + 0.9) * Math.cos(tz * 0.0052 - 0.6);
        if (parkField < 0.76) continue;
        const h = this.terrain.sampleElevationWorld(tx, tz);
        if (h < 1.8 || h > 520 || this.terrain.sampleRiverWorld(tx, tz) > 0.22) continue;
        if (isInsideAnyPlaza(tx, tz, -3)) continue;
        if (!isPointClearOfRails(tx, tz, 10.5) || !isPointClearOfStationBoxes(tx, tz, 7.5)) continue;
        if (!isPointClearOfHighways(tx, tz, 14.0)) continue;
        if (!isPointClearOfStreets(tx, tz, 3.2)) continue;
        if (!isClearOfBuildings(tx, tz, 3.8)) continue;
        trees.push({
          x: tx,
          z: tz,
          y: h,
          scale: 0.65 + rng() * 0.42,
          kind: rng() < 0.18 ? 'conifer' : 'broadleaf',
          tone: rng()
        });
        urbanTreesAdded++;
      }
    }

    for (let i = 0; i < buildings.length; i++) {
      delete buildings[i]._footRad;
    }

    return {
      districts,
      todCircles,
      todPois,
      highways,
      avenues,
      localStreets,
      stationStructures,
      buildings,
      trees,
      forestSeed,
      topologyReport
    };
  }

  _populateStrictTwoTierBuildings(allSegments, evaluateTodAtPoint, canPlaceBuilding, registerBuilding, rng) {
    // Cohesive Gongbi / Jiehua (工笔界画) Mineral & Xuan-Paper Palette:
    // Unified warm Xuan-paper ivory / clam-shell chalk walls + deep ink-slate roofs & restrained mineral accents
    const PAL_WALL_HISTORIC = [
      0xf2ece0, 0xeee7d9, 0xf4efe4, 0xebe4d5, 0xf0eadc, 0xe8e0d1
    ];
    const PAL_WALL_JP_GLASS = [
      0xefeae0, 0xeae5db, 0xf2ede3, 0xe6e2d8, 0xede8de, 0xe8e4da
    ];
    const PAL_WALL_JP_MANSION = [
      0xf3efe5, 0xeee9dd, 0xf5f1e8, 0xebe6da, 0xf0ece2, 0xede8dc
    ];
    const PAL_WALL_HOUSE = [
      0xf4f0e6, 0xf0ebe0, 0xede7db, 0xf2ede2,
      0xeae4d8, 0xf5f1e8, 0xeee8dc, 0xebe5d9
    ];

    // Gongbi ink-slate tiles (`青黛墨瓦`, primary ~84%), muted mineral ochre (`淡赭石`, ~11%), & patina slate (`灰石绿`, ~5%)
    const PAL_ROOF_TERRACOTTA = [0x8b6754, 0x936f5b, 0x83604e, 0x8f6b58];
    const PAL_ROOF_COPPER = [0x4a645f, 0x516b66, 0x445c58];
    const PAL_ROOF_SLATE = [0x454f57, 0x4d5760, 0x3f4850, 0x545e67, 0x49535b];
    const PAL_CROWN_MODERN = [0x48525a, 0x515b64, 0x434c54, 0x58626a];

    const pickEuroRoof = (preferPatina = false) => {
      const r = rng();
      if (preferPatina) {
        return r < 0.34
          ? PAL_ROOF_COPPER[Math.floor(rng() * PAL_ROOF_COPPER.length)]
          : PAL_ROOF_SLATE[Math.floor(rng() * PAL_ROOF_SLATE.length)];
      }
      if (r < 0.80) return PAL_ROOF_SLATE[Math.floor(rng() * PAL_ROOF_SLATE.length)];
      if (r < 0.94) return PAL_ROOF_TERRACOTTA[Math.floor(rng() * PAL_ROOF_TERRACOTTA.length)];
      return PAL_ROOF_COPPER[Math.floor(rng() * PAL_ROOF_COPPER.length)];
    };

    for (let si = 0; si < allSegments.length; si++) {
      const seg = allSegments[si];
      const dx = seg.x1 - seg.x0;
      const dz = seg.z1 - seg.z0;
      const segLen = Math.hypot(dx, dz);
      if (segLen < 10) continue;

      const ux = dx / segLen;
      const uz = dz / segLen;
      const nx = -uz;
      const nz = ux;
      const segAngle = Math.atan2(ux, uz);
      const streetHalf = seg.isArterial ? 5.6 : 3.4;

      const midEval = evaluateTodAtPoint((seg.x0 + seg.x1) * 0.5, (seg.z0 + seg.z1) * 0.5);
      const plotStride = !midEval ? 22.0 : midEval.zone === 2 ? 23.5 : 10.4;
      const steps = Math.max(1, Math.floor(segLen / plotStride));

      for (let s = 0; s < steps; s++) {
        const t = (s + 0.5) / steps;
        const px = seg.x0 + dx * t;
        const pz = seg.z0 + dz * t;

        for (const side of [1, -1]) {
          const probeX = px + nx * side * (streetHalf + 8.5);
          const probeZ = pz + nz * side * (streetHalf + 8.5);
          const tod = evaluateTodAtPoint(probeX, probeZ);

          if (!tod) {
            // === COUNTRYSIDE & FARMLAND ROADSIDE FARMSTEADS / SMALL HAMLETS (稀疏农舍与沿路小村落) ===
            const hamletField =
              0.5 + 0.5 * Math.sin(probeX * 0.0055 + 1.1) * Math.cos(probeZ * 0.0058 - 0.8);
            const farmProb = hamletField > 0.70 ? 0.34 : hamletField > 0.52 ? 0.08 : 0.024;
            if (rng() > farmProb) continue;

            const sr = rng();
            const fShape =
              sr < 0.44 ? 'ikkodate_gable' :
              sr < 0.74 ? 'ikkodate_hip' :
              sr < 0.90 ? 'ikkodate_shed' : 'euro_row_gables';
            const fw = fShape === 'euro_row_gables' ? 10.8 + rng() * 2.5 : 7.0 + rng() * 2.4;
            const fd = 6.6 + rng() * 2.2;
            const fh = 5.5 + rng() * 2.4;
            const fOff = streetHalf + fd * 0.5 + 2.5;
            const fx = px + nx * side * fOff + (rng() - 0.5) * 1.2;
            const fz = pz + nz * side * fOff + (rng() - 0.5) * 1.2;
            const fElev = this.terrain.sampleElevationWorld(fx, fz);
            if (fElev < 1.8 || fElev > 98 || this.terrain.sampleRiverWorld(fx, fz) > 0.26) continue;
            if (canPlaceBuilding(fx, fz, fw, fd, 2.2)) {
              const rr = rng();
              registerBuilding({
                x: fx,
                z: fz,
                y: fElev,
                w: fw,
                d: fd,
                h: fh,
                shape: fShape,
                angle: fShape === 'euro_row_gables' ? segAngle : segAngle + (rng() < 0.5 ? 0 : Math.PI * 0.5),
                colorHex: PAL_WALL_HOUSE[Math.floor(rng() * PAL_WALL_HOUSE.length)],
                roofColorHex:
                  fShape === 'ikkodate_shed' || rr >= 0.16
                    ? PAL_ROOF_SLATE[Math.floor(rng() * PAL_ROOF_SLATE.length)]
                    : PAL_ROOF_TERRACOTTA[Math.floor(rng() * PAL_ROOF_TERRACOTTA.length)],
                category: 'house',
                isHighRise: false
              });
            }
            continue;
          }

          if (tod.zone === 2) {
            // === RAIL-RIDERSHIP DRIVEN JAPANESE MODERN TOD HIGH-RISES + HERITAGE QUARTERS (ZERO PODIUM SETBACKS!) ===
            const nd = tod.node;
            const maxStationH = nd.maxTowerH || 45;
            const ridership = nd.ridershipWan || 10;

            const redevWave =
              0.5 +
              0.5 * Math.sin(probeX * 0.026 + probeZ * 0.017) * Math.cos(probeX * 0.018 - probeZ * 0.025);
            const newEraProb = Math.min(0.64, (0.14 + 0.34 * tod.prox + 0.24 * redevWave) * Math.min(1.18, ridership / 20));
            const historicProb = Math.max(0.20, 0.44 - 0.16 * tod.prox - 0.14 * redevWave);
            const eraRoll = rng();
            const era = eraRoll < historicProb ? 0 : eraRoll < 1.0 - newEraProb ? 1 : 2;

            const shapeRoll = rng();
            let shape = 'euro_mansard';
            let w, d, h, colorHex, roofColorHex;
            let isLandmarkPeak = false;

            if (era === 0) {
              if (shapeRoll < 0.34) {
                shape = 'euro_row_gables';
                w = 16.5 + rng() * 6.5;
                d = 12.0 + rng() * 3.8;
              } else if (shapeRoll < 0.64) {
                shape = 'euro_mansard';
                w = 16.0 + rng() * 7.5;
                d = 13.5 + rng() * 5.0;
              } else if (shapeRoll < 0.84) {
                shape = 'euro_turret_corner';
                w = 16.5 + rng() * 6.5;
                d = 15.0 + rng() * 5.5;
              } else {
                shape = 'euro_courtyard';
                w = 20.0 + rng() * 7.5;
                d = 18.5 + rng() * 6.5;
              }
              h = 12.5 + rng() * Math.min(13.5, maxStationH * 0.30);
              colorHex = PAL_WALL_HISTORIC[Math.floor(rng() * PAL_WALL_HISTORIC.length)];
              roofColorHex = pickEuroRoof(shape === 'euro_turret_corner');
            } else if (era === 1) {
              // Diverse Mid-Rise Modernist Mix: Horizontal Ribbon Slabs, Staggered Slots, Stepped Cantilevers, Vertical Fins & L-Corner Blocks
              const distMod = 0.55 + 0.45 * Math.pow(tod.prox, 0.85);
              if (shapeRoll < 0.19) {
                shape = 'jp_mansion_slab';
                w = 21.5 + rng() * 8.5;
                d = 16.5 + rng() * 4.5;
                colorHex = PAL_WALL_JP_MANSION[Math.floor(rng() * PAL_WALL_JP_MANSION.length)];
                roofColorHex = PAL_CROWN_MODERN[Math.floor(rng() * PAL_CROWN_MODERN.length)];
              } else if (shapeRoll < 0.36) {
                shape = 'jp_slot_complex';
                w = 22.0 + rng() * 8.0;
                d = 18.0 + rng() * 5.5;
                colorHex = PAL_WALL_JP_MANSION[Math.floor(rng() * PAL_WALL_JP_MANSION.length)];
                roofColorHex = PAL_CROWN_MODERN[Math.floor(rng() * PAL_CROWN_MODERN.length)];
              } else if (shapeRoll < 0.52) {
                shape = 'jp_stepped_ribbon';
                w = 21.5 + rng() * 8.0;
                d = 18.0 + rng() * 5.5;
                colorHex = PAL_WALL_JP_GLASS[Math.floor(rng() * PAL_WALL_JP_GLASS.length)];
                roofColorHex = PAL_CROWN_MODERN[Math.floor(rng() * PAL_CROWN_MODERN.length)];
              } else if (shapeRoll < 0.67) {
                shape = 'jp_vert_fin_tower';
                w = 19.5 + rng() * 7.0;
                d = 18.0 + rng() * 5.5;
                colorHex = PAL_WALL_JP_GLASS[Math.floor(rng() * PAL_WALL_JP_GLASS.length)];
                roofColorHex = PAL_CROWN_MODERN[Math.floor(rng() * PAL_CROWN_MODERN.length)];
              } else if (shapeRoll < 0.80) {
                shape = 'jp_l_tower';
                w = 19.5 + rng() * 7.0;
                d = 18.0 + rng() * 6.0;
                colorHex = PAL_WALL_JP_GLASS[Math.floor(rng() * PAL_WALL_JP_GLASS.length)];
                roofColorHex = PAL_CROWN_MODERN[Math.floor(rng() * PAL_CROWN_MODERN.length)];
              } else if (shapeRoll < 0.90) {
                shape = 'jp_curtain_tower';
                w = 19.5 + rng() * 7.0;
                d = 17.5 + rng() * 5.5;
                colorHex = PAL_WALL_JP_GLASS[Math.floor(rng() * PAL_WALL_JP_GLASS.length)];
                roofColorHex = PAL_CROWN_MODERN[Math.floor(rng() * PAL_CROWN_MODERN.length)];
              } else {
                shape = 'euro_mansard';
                w = 18.5 + rng() * 7.5;
                d = 15.5 + rng() * 5.0;
                colorHex = PAL_WALL_HISTORIC[Math.floor(rng() * PAL_WALL_HISTORIC.length)];
                roofColorHex = pickEuroRoof(false);
              }
              h = 18.0 + maxStationH * (0.24 + 0.28 * rng()) * distMod;
            } else {
              // High-Variety Broad-Shouldered Futuristic Core (Horizontal Ribbons, Vertical Fins, Blade Pairs, Stepped & Staggered Complexes)
              const distMod = 0.66 + 0.34 * Math.pow(tod.prox, 0.78);
              let isMansion = false;
              if (shapeRoll < 0.13) {
                shape = 'jp_curtain_tower';
                w = 22.0 + rng() * 8.5;
                d = 20.0 + rng() * 7.5;
              } else if (shapeRoll < 0.26) {
                shape = 'jp_vert_fin_tower';
                w = 22.0 + rng() * 8.0;
                d = 20.0 + rng() * 7.0;
              } else if (shapeRoll < 0.39) {
                shape = 'jp_vert_blade_pair';
                w = 23.5 + rng() * 8.5;
                d = 20.0 + rng() * 7.0;
              } else if (shapeRoll < 0.51) {
                shape = 'jp_stepped_ribbon';
                w = 23.5 + rng() * 8.5;
                d = 20.5 + rng() * 7.0;
                isMansion = true;
              } else if (shapeRoll < 0.63) {
                shape = 'jp_slot_complex';
                w = 24.0 + rng() * 8.5;
                d = 20.0 + rng() * 7.0;
                isMansion = true;
              } else if (shapeRoll < 0.74) {
                shape = 'jp_twin_fins';
                w = 23.0 + rng() * 8.5;
                d = 20.0 + rng() * 7.0;
              } else if (shapeRoll < 0.84) {
                shape = 'jp_chamfer_oct';
                w = 22.0 + rng() * 8.0;
                d = w * (0.88 + rng() * 0.18);
              } else if (shapeRoll < 0.92) {
                shape = 'jp_l_tower';
                w = 22.5 + rng() * 8.0;
                d = 20.5 + rng() * 7.0;
              } else if (shapeRoll < 0.96) {
                shape = 'jp_tower_mansion';
                w = 22.0 + rng() * 8.0;
                d = 21.0 + rng() * 7.5;
                isMansion = true;
              } else {
                shape = 'jp_mansion_slab';
                w = 24.0 + rng() * 9.0;
                d = 18.0 + rng() * 5.0;
                isMansion = true;
              }
              isLandmarkPeak = tod.prox > 0.62 && ridership >= 35 && rng() < 0.32;
              const minFoot = Math.min(w, d);
              const targetRatio = isLandmarkPeak ? (2.35 + rng() * 0.65) : (1.75 + rng() * 0.72);
              h = Math.min(maxStationH * (0.64 + 0.36 * rng()) * distMod, minFoot * targetRatio);
              h = Math.max(22, h);
              colorHex = isMansion
                ? PAL_WALL_JP_MANSION[Math.floor(rng() * PAL_WALL_JP_MANSION.length)]
                : PAL_WALL_JP_GLASS[Math.floor(rng() * PAL_WALL_JP_GLASS.length)];
              roofColorHex = PAL_CROWN_MODERN[Math.floor(rng() * PAL_CROWN_MODERN.length)];
            }

            // Try generous broad footprint first; on tight curved inner blocks, fall back to a proportionally scaled block
            let placedW = w;
            let placedD = d;
            let placedH = h;
            let fx = 0;
            let fz = 0;
            let elev = 0;
            let fits = false;
            for (const scaleTry of [1.0, 0.78]) {
              const tw = w * scaleTry;
              const td = d * scaleTry;
              const off = streetHalf + td * 0.5 + 2.2;
              const cxTry = px + nx * side * off;
              const czTry = pz + nz * side * off;
              const eTry = this.terrain.sampleElevationWorld(cxTry, czTry);
              if (eTry < 1.8 || this.terrain.sampleRiverWorld(cxTry, czTry) > 0.28) break;
              if (canPlaceBuilding(cxTry, czTry, tw, td, 1.3)) {
                placedW = tw;
                placedD = td;
                placedH = h * scaleTry;
                fx = cxTry;
                fz = czTry;
                elev = eTry;
                fits = true;
                break;
              }
            }
            if (!fits) continue;

            registerBuilding({
              x: fx,
              z: fz,
              y: elev,
              w: placedW,
              d: placedD,
              h: placedH,
              shape,
              angle: segAngle,
              colorHex,
              roofColorHex,
              category: era === 2 ? 'tod_tower' : 'commercial',
              isLandmarkPeak,
              isHighRise: placedH >= 26
            });
          } else {
            // === DENSE SHEET-LIKE RESIDENTIAL NEIGHBORHOODS & STATION VILLAGES (一户建 + 小窗户) ===
            const nd = tod.node;
            const distToSt = Math.hypot(probeX - nd.x, probeZ - nd.z);

            let keepProb;
            if (tod.houseProgress <= 0.74) {
              keepProb = 0.96 - tod.houseProgress * 0.08;
            } else {
              const fringeT = (tod.houseProgress - 0.74) / 0.26;
              const hamletField =
                0.5 + 0.5 * Math.sin(probeX * 0.021 + 1.3) * Math.cos(probeZ * 0.021 - 0.7);
              keepProb = Math.max(0.20, (0.88 - fringeT * 0.60) * (0.55 + 0.65 * hamletField));
            }
            if (rng() > keepProb) continue;

            const isVillageFront = nd.coreR === 0 && distToSt < 82 && rng() < 0.72;

            let shape = 'ikkodate_gable';
            let w, d, h, roofHex;
            if (isVillageFront) {
              const sr = rng();
              if (sr < 0.45) {
                shape = 'euro_row_gables';
                w = 13.5 + rng() * 4.5;
                d = 8.8 + rng() * 2.4;
                roofHex = pickEuroRoof(false);
              } else if (sr < 0.75) {
                shape = 'euro_mansard';
                w = 10.5 + rng() * 3.8;
                d = 8.8 + rng() * 2.5;
                roofHex = pickEuroRoof(false);
              } else {
                shape = 'euro_turret_corner';
                w = 11.2 + rng() * 3.2;
                d = 10.4 + rng() * 2.8;
                roofHex = pickEuroRoof(true);
              }
              h = 10.0 + rng() * 6.8;
            } else {
              const sr = rng();
              if (sr < 0.42) {
                shape = 'ikkodate_gable';
                w = 6.8 + rng() * 2.2;
                d = 6.5 + rng() * 2.0;
              } else if (sr < 0.72) {
                shape = 'ikkodate_hip';
                w = 6.8 + rng() * 2.2;
                d = 6.6 + rng() * 2.0;
              } else if (sr < 0.88) {
                shape = 'ikkodate_shed';
                w = 6.6 + rng() * 2.1;
                d = 6.4 + rng() * 1.9;
              } else {
                shape = 'euro_row_gables';
                w = 10.2 + rng() * 2.6;
                d = 6.6 + rng() * 1.8;
              }
              h = 5.6 + (1.0 - tod.houseProgress) * 1.8 + rng() * 2.0;
              const rr = rng();
              roofHex =
                shape === 'ikkodate_shed' || rr < 0.82
                  ? PAL_ROOF_SLATE[Math.floor(rng() * PAL_ROOF_SLATE.length)]
                  : rr < 0.95
                    ? PAL_ROOF_TERRACOTTA[Math.floor(rng() * PAL_ROOF_TERRACOTTA.length)]
                    : PAL_ROOF_COPPER[Math.floor(rng() * PAL_ROOF_COPPER.length)];
            }

            const off = streetHalf + d * 0.5 + 2.15;
            const fx = px + nx * side * off + (rng() - 0.5) * 0.35;
            const fz = pz + nz * side * off + (rng() - 0.5) * 0.35;

            const elev = this.terrain.sampleElevationWorld(fx, fz);
            if (elev < 1.8 || this.terrain.sampleRiverWorld(fx, fz) > 0.28) continue;
            if (canPlaceBuilding(fx, fz, w, d, 0.9)) {
              const cHex = PAL_WALL_HOUSE[Math.floor(rng() * PAL_WALL_HOUSE.length)];
              registerBuilding({
                x: fx,
                z: fz,
                y: elev,
                w,
                d,
                h,
                shape,
                angle: shape === 'euro_row_gables' ? segAngle : segAngle + (rng() < 0.5 ? 0 : Math.PI * 0.5) + (rng() - 0.5) * 0.05,
                colorHex: cHex,
                roofColorHex: roofHex,
                category: 'house',
                isHighRise: false
              });
            }

            // Second inner-courtyard row
            if (!isVillageFront && tod.houseProgress < 0.82 && rng() < keepProb * 0.90) {
              const w2 = 6.5 + rng() * 2.0;
              const d2 = 6.3 + rng() * 1.9;
              const off2 = off + d * 0.5 + d2 * 0.5 + 2.7;
              const fx2 = px + nx * side * off2 + (rng() - 0.5) * 0.6;
              const fz2 = pz + nz * side * off2 + (rng() - 0.5) * 0.6;
              const tod2 = evaluateTodAtPoint(fx2, fz2);
              if (tod2 && tod2.zone === 1) {
                const elev2 = this.terrain.sampleElevationWorld(fx2, fz2);
                if (elev2 >= 1.8 && this.terrain.sampleRiverWorld(fx2, fz2) <= 0.28 && canPlaceBuilding(fx2, fz2, w2, d2, 0.9)) {
                  const rr2 = rng();
                  const sr2 = rng();
                  const shape2 = sr2 < 0.46 ? 'ikkodate_gable' : sr2 < 0.80 ? 'ikkodate_hip' : 'ikkodate_shed';
                  registerBuilding({
                    x: fx2,
                    z: fz2,
                    y: elev2,
                    w: w2,
                    d: d2,
                    h: 5.4 + rng() * 3.0,
                    shape: shape2,
                    angle: segAngle + (rng() < 0.5 ? 0 : Math.PI * 0.5) + (rng() - 0.5) * 0.06,
                    colorHex: PAL_WALL_HOUSE[Math.floor(rng() * PAL_WALL_HOUSE.length)],
                    roofColorHex:
                      shape2 === 'ikkodate_shed' || rr2 >= 0.14
                        ? PAL_ROOF_SLATE[Math.floor(rng() * PAL_ROOF_SLATE.length)]
                        : PAL_ROOF_TERRACOTTA[Math.floor(rng() * PAL_ROOF_TERRACOTTA.length)],
                    category: 'house',
                    isHighRise: false
                  });
                }
              }
            }
          }
        }
      }
    }
  }

  _placeTodCoreFunctionalAnchors(st, citySegments, todPois, canPlaceBuilding, registerBuilding, rng) {
    const slots = [];
    for (const seg of citySegments) {
      const mx = (seg.x0 + seg.x1) * 0.5;
      const mz = (seg.z0 + seg.z1) * 0.5;
      const dist = Math.hypot(mx - st.x, mz - st.z);
      if (dist < 65 || dist > 350) continue;

      const dx = seg.x1 - seg.x0;
      const dz = seg.z1 - seg.z0;
      const len = Math.hypot(dx, dz) || 1;
      const nx = -dz / len;
      const nz = dx / len;
      const angle = Math.atan2(dx, dz);
      const streetHalf = seg.isArterial ? 5.6 : 3.4;

      for (const side of [1, -1]) {
        slots.push({
          mx,
          mz,
          nx: nx * side,
          nz: nz * side,
          streetHalf,
          r: dist,
          angle,
          score: rng() + (seg.isArterial ? 0.25 : 0)
        });
      }
    }

    const innerSlots = [...slots].sort((a, b) => a.r - b.r);
    const midTodSlots = [...slots].filter(s => s.r >= 120 && s.r <= 340).sort((a, b) => b.score - a.score);

    const placeFacility = (candidateList, spec) => {
      for (const slot of candidateList) {
        const offset = slot.streetHalf + spec.d * 0.5 + 2.8;
        const bx = slot.mx + slot.nx * offset;
        const bz = slot.mz + slot.nz * offset;
        const r = Math.hypot(bx - st.x, bz - st.z);
        if (r < 60 || r > 365) continue;
        const h = this.terrain.sampleElevationWorld(bx, bz);
        if (h <= 1.6 || this.terrain.sampleRiverWorld(bx, bz) >= 0.25) continue;
        if (!canPlaceBuilding(bx, bz, spec.w, spec.d, 2.5)) continue;

        registerBuilding({
          x: bx,
          z: bz,
          y: h,
          w: spec.w,
          d: spec.d,
          h: spec.h,
          shape: spec.shape || 'euro_chateau',
          angle: slot.angle,
          colorHex: spec.colorHex,
          roofColorHex: spec.roofColorHex,
          category: spec.funcType,
          isLandmarkPeak: Boolean(spec.isLandmarkPeak),
          isHighRise: spec.h >= 26
        });

        todPois.push({
          stationId: st.id,
          funcType: spec.funcType,
          label: spec.label,
          shortTag: spec.shortTag,
          x: bx,
          z: bz
        });
        return true;
      }
      return false;
    };

    const pop = st.populationWan || 30;
    const scaleH = Math.min(1.22, Math.max(0.55, pop / 68));

    placeFacility(innerSlots, {
      funcType: 'commercial',
      label: '站前商业百货大厦',
      shortTag: '商业',
      shape: 'jp_chamfer_oct',
      w: pop >= 55 ? 34 : 28,
      d: pop >= 55 ? 30 : 24,
      h: Math.round(54 * scaleH),
      colorHex: 0xf1ece1,
      roofColorHex: 0x48525a
    });

    placeFacility(innerSlots, {
      funcType: 'office',
      label: '核心办公双子大厦',
      shortTag: '办公',
      shape: rng() < 0.5 ? 'jp_twin_fins' : 'jp_curtain_tower',
      w: pop >= 55 ? 36 : 29,
      d: pop >= 55 ? 30 : 25,
      h: Math.round(68 * scaleH),
      isLandmarkPeak: true,
      colorHex: 0xeee9de,
      roofColorHex: 0x444e56
    });

    placeFacility(midTodSlots.length ? midTodSlots : innerSlots, {
      funcType: 'hospital',
      label: '✚ 综合医院',
      shortTag: '✚医院',
      shape: 'euro_courtyard',
      w: pop >= 55 ? 34 : 28,
      d: pop >= 55 ? 28 : 23,
      h: Math.round(30 * scaleH),
      colorHex: 0xf4f0e6,
      roofColorHex: 0x4c565e
    });

    placeFacility(midTodSlots.length ? midTodSlots : innerSlots, {
      funcType: 'fire',
      label: '消防署',
      shortTag: '消防',
      shape: 'euro_turret_corner',
      w: 23,
      d: 20,
      h: 21,
      colorHex: 0xf2ece0,
      roofColorHex: 0x8b6754
    });

    if (pop >= 32) {
      placeFacility(midTodSlots.length ? midTodSlots : innerSlots, {
        funcType: 'civic',
        label: '市役所',
        shortTag: '市政',
        shape: 'euro_chateau',
        w: 34,
        d: 28,
        h: Math.round(36 * scaleH),
        colorHex: 0xf2ece0,
        roofColorHex: 0x4a645f
      });
    }
  }

  _addHarborPiers(st, isPointClearOfRails, registerBuilding) {
    let added = 0;
    for (let a = 0; a < 16 && added < 3; a++) {
      const theta = (a / 16) * Math.PI * 2;
      const ux = Math.sin(theta);
      const uz = Math.cos(theta);

      let coastDist = -1;
      for (let d = 220; d <= 2200; d += 110) {
        const tx = st.x + ux * d;
        const tz = st.z + uz * d;
        const h = this.terrain.sampleElevationWorld(tx, tz);
        if (h < -1.5 && h > -20) {
          coastDist = d;
          break;
        }
      }

      if (coastDist > 0) {
        const pierX = st.x + ux * (coastDist + 85);
        const pierZ = st.z + uz * (coastDist + 85);
        if (isPointClearOfRails(pierX, pierZ, 40)) {
          registerBuilding({
            x: pierX,
            z: pierZ,
            y: 1.5,
            w: 36,
            d: 210,
            h: 4.5,
            angle: theta,
            colorHex: 0xc9d1d8,
            category: 'pier',
            isHighRise: false
          });
          added++;
        }
      }
    }
  }

  _pickForecourtAnchor(st, targetSt, stMeta) {
    const dx = targetSt.x - st.x;
    const dz = targetSt.z - st.z;
    const dotN = dx * stMeta.nx + dz * stMeta.nz;
    const preferredSign = dotN >= 0 ? 1 : -1;

    for (const sign of [preferredSign, -preferredSign]) {
      const off = (sign > 0 ? stMeta.frontClearOff : stMeta.backClearOff) + 12;
      const ax = st.x + stMeta.nx * sign * off;
      const az = st.z + stMeta.nz * sign * off;
      if (this.terrain.sampleElevationWorld(ax, az) > 1.0) {
        return { x: ax, z: az };
      }
    }
    return {
      x: st.x + stMeta.nx * preferredSign * (stMeta.frontClearOff + 12),
      z: st.z + stMeta.nz * preferredSign * (stMeta.frontClearOff + 12)
    };
  }

  _generateIntercityHighways(stations, stationTrackDirs, sampleRailGrid, markGlobalSeg) {
    const n = stations.length;
    if (n < 2) return [];

    const pairs = [];
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const d = Math.hypot(stations[j].x - stations[i].x, stations[j].z - stations[i].z);
        pairs.push({ u: i, v: j, d });
      }
    }
    pairs.sort((a, b) => a.d - b.d);

    const parent = Array.from({ length: n }, (_, i) => i);
    const find = x => (parent[x] === x ? x : (parent[x] = find(parent[x])));
    const chosen = [];
    const deg = new Int32Array(n);

    for (const p of pairs) {
      const ru = find(p.u);
      const rv = find(p.v);
      if (ru !== rv) {
        parent[ru] = rv;
        chosen.push(p);
        deg[p.u]++;
        deg[p.v]++;
      } else if (chosen.length < n + Math.floor(n * 0.35) && deg[p.u] < 3 && deg[p.v] < 3 && p.d < 26000) {
        chosen.push(p);
        deg[p.u]++;
        deg[p.v]++;
      }
    }

    const highways = [];
    for (const edge of chosen) {
      const stA = stations[edge.u];
      const stB = stations[edge.v];
      const anchorA = this._pickForecourtAnchor(stA, stB, stationTrackDirs.get(stA.id));
      const anchorB = this._pickForecourtAnchor(stB, stA, stationTrackDirs.get(stB.id));
      const pts = this._findHighwayPath(anchorA, anchorB, sampleRailGrid);
      if (pts && pts.length >= 3) {
        highways.push({
          from: stA.id,
          to: stB.id,
          points: pts
        });
        for (let i = 0; i < pts.length - 1; i++) {
          markGlobalSeg(pts[i].x, pts[i].z, pts[i + 1].x, pts[i + 1].z, 14, 2);
        }
      }
    }
    return highways;
  }

  _findHighwayPath(anchorA, anchorB, sampleRailGrid) {
    const t = this.terrain;
    const stride = 2;
    const cw = Math.floor(t.cols / stride);
    const ch = Math.floor(t.rows / stride);
    const total = cw * ch;

    const gA = t.worldToGrid(anchorA.x, anchorA.z);
    const gB = t.worldToGrid(anchorB.x, anchorB.z);
    const sc = Math.max(0, Math.min(cw - 1, Math.floor(gA.c / stride)));
    const sr = Math.max(0, Math.min(ch - 1, Math.floor(gA.r / stride)));
    const gc = Math.max(0, Math.min(cw - 1, Math.floor(gB.c / stride)));
    const gr = Math.max(0, Math.min(ch - 1, Math.floor(gB.r / stride)));
    const startId = sr * cw + sc;
    const goalId = gr * cw + gc;
    if (startId === goalId) return null;

    const gScore = new Float32Array(total).fill(Infinity);
    const cameFrom = new Int32Array(total).fill(-1);
    const closed = new Uint8Array(total);

    const heapIds = [startId];
    const heapKeys = [0];
    gScore[startId] = 0;

    const push = (id, key) => {
      let i = heapIds.length;
      heapIds.push(id);
      heapKeys.push(key);
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (heapKeys[p] <= key) break;
        heapIds[i] = heapIds[p];
        heapKeys[i] = heapKeys[p];
        i = p;
      }
      heapIds[i] = id;
      heapKeys[i] = key;
    };

    const pop = () => {
      const top = heapIds[0];
      const lastId = heapIds.pop();
      const lastK = heapKeys.pop();
      const len = heapIds.length;
      if (len > 0) {
        let i = 0;
        while (true) {
          const l = (i << 1) + 1;
          if (l >= len) break;
          const r = l + 1;
          const c = r < len && heapKeys[r] < heapKeys[l] ? r : l;
          if (lastK <= heapKeys[c]) break;
          heapIds[i] = heapIds[c];
          heapKeys[i] = heapKeys[c];
          i = c;
        }
        heapIds[i] = lastId;
        heapKeys[i] = lastK;
      }
      return top;
    };

    const stepDistM = t.cellSizeM * stride;

    while (heapIds.length > 0) {
      const cur = pop();
      if (closed[cur]) continue;
      closed[cur] = 1;
      if (cur === goalId) break;

      const c = cur % cw;
      const r = (cur / cw) | 0;
      const curH = t.elevation[t.idx(c * stride, r * stride)];

      for (const d of DIRS_8) {
        const nc = c + d.dc;
        const nr = r + d.dr;
        if (nc < 0 || nc >= cw || nr < 0 || nr >= ch) continue;
        const nid = nr * cw + nc;
        if (closed[nid]) continue;

        const tc = nc * stride;
        const tr = nr * stride;
        const nh = t.elevation[t.idx(tc, tr)];
        const distM = d.len * stepDistM;
        const wp = t.gridToWorld(tc, tr);

        let unitCost = 1.0;
        if (nh < -0.5) {
          unitCost = nh > -18 ? 9.5 + (-nh) * 0.45 : 42.0;
        } else {
          const grad = (Math.abs(nh - Math.max(0, curH)) / distM) * 1000;
          unitCost = 1.0 + (grad <= 45 ? grad * 0.032 : 1.5 + Math.pow((grad - 45) * 0.14, 1.8));
          if (t.riverMask[t.idx(tc, tr)] > 0.34) unitCost += 2.6;
        }

        const occ = sampleRailGrid(wp.x, wp.z);
        if (occ === 1) unitCost += 34.0;
        else if (occ === 2) unitCost += 12.0;

        const candG = gScore[cur] + distM * unitCost;
        if (candG < gScore[nid]) {
          gScore[nid] = candG;
          cameFrom[nid] = cur;
          push(nid, candG + Math.hypot(gc - nc, gr - nr) * stepDistM * 1.08);
        }
      }
    }

    if (cameFrom[goalId] < 0) return null;

    const raw = [];
    let cur = goalId;
    while (cur >= 0) {
      const c = (cur % cw) * stride;
      const r = ((cur / cw) | 0) * stride;
      const wp = t.gridToWorld(c, r);
      raw.push({ x: wp.x, z: wp.z });
      if (cur === startId) break;
      cur = cameFrom[cur];
    }
    raw.reverse();
    raw[0] = { x: anchorA.x, z: anchorA.z };
    raw[raw.length - 1] = { x: anchorB.x, z: anchorB.z };

    for (let pass = 0; pass < 18; pass++) {
      for (let i = 1; i < raw.length - 1; i++) {
        const cx = raw[i - 1].x * 0.28 + raw[i].x * 0.44 + raw[i + 1].x * 0.28;
        const cz = raw[i - 1].z * 0.28 + raw[i].z * 0.44 + raw[i + 1].z * 0.28;
        if (t.sampleElevationWorld(cx, cz) >= 0.35 || t.sampleElevationWorld(raw[i].x, raw[i].z) < 0) {
          raw[i].x = cx;
          raw[i].z = cz;
        }
      }
    }

    for (const p of raw) {
      const h = t.sampleElevationWorld(p.x, p.z);
      p.y = h < 0 ? 10.5 : h + 0.9;
      p.isBridge = h < 0 || t.sampleRiverWorld(p.x, p.z) > 0.34;
    }

    return raw;
  }
}
