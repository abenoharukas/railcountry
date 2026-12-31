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
import { planarizeRoadSegments } from './roads/planarize.js';
import {
  packGridKey,
  pointToSegDistSq,
  pointToOBBDist,
  obbToSegDist,
  StationBoxGridIndex,
  DEFAULT_STATION_BOX_CELL_M
} from './spatial/index.js';
import {
  createBuildingPlacementEngine,
  populateStrictTwoTierBuildings,
  placeTodCoreFunctionalAnchors
} from './blocks/index.js';
import { makeChunkCacheKey, resolveBoundaryCandidatesForChunk } from './world/chunks.js';
import { planStationComplex, planSideTerminalPlacement } from './stations/index.js';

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

  // Merge any short hull bevel (< 22m) so every polygon side is a full straight boulevard (zero micro-chords!)
  if (hull.length > 4) {
    const cleaned = [];
    for (let i = 0; i < hull.length; i++) {
      const cur = hull[i];
      if (cleaned.length === 0 || Math.hypot(cur.x - cleaned[cleaned.length - 1].x, cur.z - cleaned[cleaned.length - 1].z) >= 22.0) {
        cleaned.push(cur);
      }
    }
    if (cleaned.length >= 4 && Math.hypot(cleaned[0].x - cleaned[cleaned.length - 1].x, cleaned[0].z - cleaned[cleaned.length - 1].z) < 22.0) {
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
        const isSingle = (uLine.trackCount || 2) < 2;
        const rowHalfM =
          code === 'urban_loop' ? 9.5 :
          code === 'coastal_rail' || code === 'urban_metro' ? (isSingle ? 8.0 : 9.5) :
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
    const stationBoxIndex = new StationBoxGridIndex(DEFAULT_STATION_BOX_CELL_M);
    const stationBoxesById = stationBoxIndex.byStationId;
    const registerStationBox = (x, z, w, d, angle, padM = 3.0, stationId = null) =>
      stationBoxIndex.registerBox(x, z, w, d, angle, padM, stationId);
    const isPointClearOfStationBoxes = (px, pz, radM) =>
      stationBoxIndex.isPointClear(px, pz, radM);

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

    // Extract ALL railway track arms passing through or branching at station (sx, sz) (C03: core/stations/complex.js)
    const buildAndRegisterStationComplex = (params) => {
      const { complex, stationBoxesToRegister, globalSegsToMark } = planStationComplex({
        ...params,
        railwayLines,
        urbanLines: urbanRailData?.urbanLines || [],
        getPassingZones: (line, lines) =>
          line._cachedPassingZones || (line._cachedPassingZones = computeLinePassingZones(line, lines))
      });
      for (let i = 0; i < stationBoxesToRegister.length; i++) {
        const b = stationBoxesToRegister[i];
        registerStationBox(b.x, b.z, b.w, b.d, b.angle, b.padM, b.stationId);
      }
      for (let i = 0; i < globalSegsToMark.length; i++) {
        const s = globalSegsToMark[i];
        markGlobalSeg(s.x0, s.z0, s.x1, s.z1, s.halfWidthM, s.val);
      }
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

      const termPlan = planSideTerminalPlacement({
        stationId: st.id,
        x: st.x,
        z: st.z,
        dirX,
        dirZ,
        nx,
        nz,
        angle,
        isHub,
        isMajor,
        platWidthM,
        platLenM,
        ridershipWan,
        sampleElevation: (px, pz) => this.terrain.sampleElevationWorld(px, pz),
        sampleRiver: (px, pz) => this.terrain.sampleRiverWorld(px, pz),
        stationBoxIndex,
        railSegs: allRailSegs,
        railSegHash,
        railHashCellM
      });
      if (termPlan.placed) {
        stationStructures.push(termPlan.terminal);
        const seg = termPlan.globalSegToMark;
        markGlobalSeg(seg.x0, seg.z0, seg.x1, seg.z1, seg.halfWidthM, seg.val);
        const box = termPlan.stationBoxToRegister;
        registerStationBox(box.x, box.z, box.w, box.d, box.angle, box.padM, box.stationId);
      }
      const { frontClearOff, backClearOff } = termPlan;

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
    const rebuildHwySpatialIndex = () => {
      hwyHash.clear();
      allHwySegs.length = 0;
      for (const hwy of highways) {
        const pts = hwy.points;
        if (!pts || pts.length < 2) continue;
        for (let i = 0; i < pts.length - 1; i++) {
          const a = pts[i];
          const b = pts[i + 1];
          const segIdx = allHwySegs.length;
          const minX = Math.min(a.x, b.x);
          const maxX = Math.max(a.x, b.x);
          const minZ = Math.min(a.z, b.z);
          const maxZ = Math.max(a.z, b.z);
          const isBridge = Boolean(a.isBridge && b.isBridge);
          const prevBridge = i > 0 && Boolean(pts[i - 1].isBridge && a.isBridge);
          const nextBridge = i + 2 < pts.length && Boolean(b.isBridge && pts[i + 2].isBridge);
          allHwySegs.push({
            x0: a.x, z0: a.z, x1: b.x, z1: b.z, minX, maxX, minZ, maxZ,
            isBridge,
            keepEnd0: !isBridge && prevBridge,
            keepEnd1: !isBridge && nextBridge
          });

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
    };
    rebuildHwySpatialIndex();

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
            if (rs.isBridge) {
              if (ang < 0.28) {
                const pierLineClear = Math.min(rs.halfW * 0.68, 6.2) + streetHalf * 0.6;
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

      // Project hull points onto station's corridor frame (ax, px) so single-corridor stations get
      // a crisp 4-sided orthogonal boulevard rectangle (zero chamfered micro-bevels!), and all stations
      // expose exact loopBounds for 100% aligned arterial & local block lattices!
      const axX = Math.sin(nd.angle);
      const axZ = Math.cos(nd.angle);
      const pxX = -axZ;
      const pxZ = axX;
      const isSingleAxisStation = railRays.every((ga) => Math.abs(Math.sin(ga - nd.angle)) < 0.22);
      if (isSingleAxisStation && hullInput.length >= 4) {
        let minU = -24, maxU = 24, minV = -flankGateW, maxV = flankGateW;
        for (let hi = 0; hi < hullInput.length; hi++) {
          const dx = hullInput[hi].x - nd.x;
          const dz = hullInput[hi].z - nd.z;
          const u = dx * axX + dz * axZ;
          const v = dx * pxX + dz * pxZ;
          if (u < minU) minU = u;
          if (u > maxU) maxU = u;
          if (v < minV) minV = v;
          if (v > maxV) maxV = v;
        }
        for (let expand = 0; expand < 3; expand++) {
          const rectPts = [
            { x: nd.x + axX * minU + pxX * minV, z: nd.z + axZ * minU + pxZ * minV },
            { x: nd.x + axX * minU + pxX * maxV, z: nd.z + axZ * minU + pxZ * maxV },
            { x: nd.x + axX * maxU + pxX * maxV, z: nd.z + axZ * maxU + pxZ * maxV },
            { x: nd.x + axX * maxU + pxX * minV, z: nd.z + axZ * maxU + pxZ * minV }
          ];
          if (rectPts.every((p) => isPointClearOfRails(p.x, p.z, 6.8) && isPointClearOfHighways(p.x, p.z, 13.0))) {
            hullInput.length = 0;
            hullInput.push(...rectPts);
            break;
          }
          minV -= 4.5;
          maxV += 4.5;
        }
      }

      const plaza = buildConvexPlazaPolygon(nd.x, nd.z, hullInput);
      if (!plaza) continue;
      plaza.stationId = nd.id;

      let bMinU = -24, bMaxU = 24, bMinV = -flankGateW, bMaxV = flankGateW;
      for (let vi = 0; vi < plaza.vertices.length; vi++) {
        const dx = plaza.vertices[vi].x - nd.x;
        const dz = plaza.vertices[vi].z - nd.z;
        const u = dx * axX + dz * axZ;
        const v = dx * pxX + dz * pxZ;
        if (u < bMinU) bMinU = u;
        if (u > bMaxU) bMaxU = u;
        if (v < bMinV) bMinV = v;
        if (v > bMaxV) bMaxV = v;
      }
      nd.loopBounds = {
        axX,
        axZ,
        pxX,
        pxZ,
        uNeg: Math.max(22, -bMinU),
        uPos: Math.max(22, bMaxU),
        vNeg: Math.max(flankGateW, -bMinV),
        vPos: Math.max(flankGateW, bMaxV)
      };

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
          snapEndRadiusM: 6.5,
          minLenM: 8.0,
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

        // Periodic 90° arterial cross-connectors (~480m spacing) on ground corridors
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
          if (!isPortalGround && crossAcc < 480) continue;
          if (!isGround || isInsideAnyPlaza(s.x, s.z, -24)) continue;
          crossAcc = 0;
          const nx = -s.tz;
          const nz = s.tx;
          const lx = s.x + nx * flankOffM;
          const lz = s.z + nz * flankOffM;
          const rx = s.x - nx * flankOffM;
          const rz = s.z - nz * flankOffM;
          roadGraph.addSegment(lx, lz, rx, rz, {
            isArterial: true,
            kind: 'corridor_cross',
            snapEndRadiusM: 12.0,
            minLenM: 16,
            isSubSegAllowed: (ax, az, bx, bz) => {
              const mx = (ax + bx) * 0.5;
              const mz = (az + bz) * 0.5;
              if (isInsideAnyPlaza(mx, mz, 1.8)) return false;
              if (!isBuildable(ax, az) || !isBuildable(bx, bz)) return false;
              return isSegClearOfInfra(ax, az, bx, bz, 5.2, { allowRailCrossAngle: 1.05 });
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

    // 8. THIRD (MACRO FRAMEWORK ONLY): Build Primary Arterial Boulevards & Radial Avenues
    // Local neighborhood block streets, houses, and trees are deferred to on-demand per-chunk zoom hydration (`generateChunkDetail`)!
    const isValidDistrictSeg = (ax, az, bx, bz, isArt, refElev = 140) => {
      const mx = (ax + bx) * 0.5;
      const mz = (az + bz) * 0.5;
      if (isInsideAnyPlaza(mx, mz, 1.5)) return false;
      if (!isBuildable(ax, az, refElev) || !isBuildable(bx, bz, refElev) || !isBuildable(mx, mz, refElev)) {
        return false;
      }
      return isSegClearOfInfra(ax, az, bx, bz, isArt ? 5.6 : 3.4, { allowRailCrossAngle: 0.62 });
    };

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

    const connectRingEdgeAcrossInfra = (pA, pB, ndId, refElev) => {
      const span = Math.hypot(pB.x - pA.x, pB.z - pA.z);
      if (span < 9.5) return { added: false };

      const direct = roadGraph.addSegment(pA.x, pA.z, pB.x, pB.z, {
        isArterial: true,
        kind: 'block_chord',
        stationId: ndId,
        stopAtFirstHit: false,
        snapEndRadiusM: 18.0,
        minLenM: 9.5,
        isSubSegAllowed: (ax, az, bx, bz) => isValidDistrictSeg(ax, az, bx, bz, true, refElev)
      });
      if (direct.added && Math.hypot(direct.endX - pB.x, direct.endZ - pB.z) <= 20.0) {
        return direct;
      }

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

      if (Math.hypot(gA.x - pA.x, gA.z - pA.z) >= 9.5) {
        roadGraph.addSegment(pA.x, pA.z, gA.x, gA.z, {
          isArterial: true,
          kind: 'block_chord',
          stationId: ndId,
          snapEndRadiusM: 18.0,
          minLenM: 9.0,
          isSubSegAllowed: (ax, az, bx, bz) => isValidDistrictSeg(ax, az, bx, bz, true, refElev)
        });
      }
      const rCross = roadGraph.addSegment(gA.x, gA.z, gB.x, gB.z, {
        isArterial: true,
        kind: 'corridor_cross',
        stationId: ndId,
        snapEndRadiusM: 14.0,
        minLenM: 14.0,
        isSubSegAllowed: (ax, az, bx, bz) => isValidDistrictSeg(ax, az, bx, bz, true, refElev)
      });
      if (Math.hypot(pB.x - gB.x, pB.z - gB.z) >= 9.5) {
        roadGraph.addSegment(gB.x, gB.z, pB.x, pB.z, {
          isArterial: true,
          kind: 'block_chord',
          stationId: ndId,
          snapEndRadiusM: 18.0,
          minLenM: 9.0,
          isSubSegAllowed: (ax, az, bx, bz) => isValidDistrictSeg(ax, az, bx, bz, true, refElev)
        });
      }
      return rCross;
    };

    // Precompute unified corridor-aligned (u, v) street lattice per active station node so macro arterial
    // boulevards & per-chunk local block streets share ONE 100% aligned coordinate grid anchored at station_loop!
    const STEP_V_M = 64;
    const STEP_U_M = 96;
    const belongsToDistrictNode = (nd, wx, wz) => {
      const tod = evaluateTodAtPoint(wx, wz);
      if (!tod) return false;
      return tod.node.id === nd.id || tod.node.sharedPlazaId === nd.id;
    };

    for (let ni = 0; ni < activePlazaNodes.length; ni++) {
      const nd = activePlazaNodes[ni];
      const rB = nd.boundCatchR || nd.catchR;
      const axX = Math.sin(nd.angle);
      const axZ = Math.cos(nd.angle);
      const pxX = -axZ;
      const pxZ = axX;
      const lb = nd.loopBounds || { axX, axZ, pxX, pxZ, uNeg: 40, uPos: 40, vNeg: 18, vPos: 18 };

      const uList = [-lb.uNeg, lb.uPos];
      const artUList = [-lb.uNeg, lb.uPos];
      const innerSpan = lb.uPos + lb.uNeg;
      const innerDivs = Math.max(1, Math.round(innerSpan / STEP_U_M));
      for (let d = 1; d < innerDivs; d++) {
        uList.push(-lb.uNeg + (innerSpan * d) / innerDivs);
      }
      for (let k = 1; lb.uPos + k * STEP_U_M <= rB + 20; k++) {
        const uVal = lb.uPos + k * STEP_U_M;
        uList.push(uVal);
        if (k % 2 === 0) artUList.push(uVal);
      }
      for (let k = 1; lb.uNeg + k * STEP_U_M <= rB + 20; k++) {
        const uVal = -(lb.uNeg + k * STEP_U_M);
        uList.push(uVal);
        if (k % 2 === 0) artUList.push(uVal);
      }
      uList.sort((a, b) => a - b);

      const vPosList = [];
      const vNegList = [];
      for (let m = 0; lb.vPos + m * STEP_V_M <= rB + 20; m++) vPosList.push(lb.vPos + m * STEP_V_M);
      for (let m = 0; lb.vNeg + m * STEP_V_M <= rB + 20; m++) vNegList.push(-(lb.vNeg + m * STEP_V_M));

      const hasMacroGrid = Boolean(
        nd.nodeType === 'main_city' ||
        nd.nodeType === 'subcenter' ||
        nd.nodeType === 'commuter_town' ||
        nd.coreR >= 100
      );
      const artMSet = new Set();
      if (hasMacroGrid) {
        artMSet.add(2);
        if (nd.nodeType === 'main_city' && nd.catchR >= 520) artMSet.add(4);
      }
      nd._gridSpec = {
        axX,
        axZ,
        pxX,
        pxZ,
        uList,
        artUSet: new Set(artUList.map((v) => Math.round(v * 10))),
        vPosList,
        vNegList,
        artMSet,
        hasMacroGrid
      };
    }

    // 8. Build Coherent Corridor-Aligned Arterial Superblock Boulevards & Cross-Avenues (ZERO crooked polygon-vs-grid clashes!)
    for (let ni = 0; ni < activePlazaNodes.length; ni++) {
      const nd = activePlazaNodes[ni];
      const gs = nd._gridSpec;
      if (!gs || !gs.hasMacroGrid) continue;
      const refElev = nd.elevation + 72;
      const { axX, axZ, pxX, pxZ, uList, artUSet, vPosList, vNegList, artMSet } = gs;

      // 8a. Parallel Arterial Boulevards (m = 2, 4 parallel to railway corridor)
      for (const vArr of [vPosList, vNegList]) {
        for (const m of artMSet) {
          if (m >= vArr.length) continue;
          const vOff = vArr[m];
          for (let j = 0; j < uList.length - 1; j++) {
            const u0 = uList[j];
            const u1 = uList[j + 1];
            const x0 = nd.x + axX * u0 + pxX * vOff;
            const z0 = nd.z + axZ * u0 + pxZ * vOff;
            const x1 = nd.x + axX * u1 + pxX * vOff;
            const z1 = nd.z + axZ * u1 + pxZ * vOff;
            const mx = (x0 + x1) * 0.5;
            const mz = (z0 + z1) * 0.5;
            if (!belongsToDistrictNode(nd, mx, mz) || !belongsToDistrictNode(nd, x0, z0) || !belongsToDistrictNode(nd, x1, z1)) continue;
            roadGraph.addSegment(x0, z0, x1, z1, {
              isArterial: true,
              kind: 'block_chord',
              stationId: nd.id,
              stopAtFirstHit: false,
              snapEndRadiusM: 10.0,
              allowLateralSnap: false,
              minLenM: 12.0,
              isSubSegAllowed: (ax, az, bx, bz) => isValidDistrictSeg(ax, az, bx, bz, true, refElev)
            });
          }
        }
      }

      // 8b. Perpendicular Arterial Cross-Avenues (shooting DEAD STRAIGHT at 90° from station_loop corners & every 2*STEP_U_M!)
      for (let j = 0; j < uList.length; j++) {
        const uOff = uList[j];
        if (!artUSet.has(Math.round(uOff * 10))) continue;

        // Cross underneath elevated viaduct / across ground track corridor when outside station plaza
        if (vNegList.length > 0 && vPosList.length > 0) {
          const cX0 = nd.x + axX * uOff + pxX * vNegList[0];
          const cZ0 = nd.z + axZ * uOff + pxZ * vNegList[0];
          const cX1 = nd.x + axX * uOff + pxX * vPosList[0];
          const cZ1 = nd.z + axZ * uOff + pxZ * vPosList[0];
          const cmx = (cX0 + cX1) * 0.5;
          const cmz = (cZ0 + cZ1) * 0.5;
          if (!isInsideAnyPlaza(cmx, cmz, 2.0) && belongsToDistrictNode(nd, cmx, cmz)) {
            roadGraph.addSegment(cX0, cZ0, cX1, cZ1, {
              isArterial: true,
              kind: 'corridor_cross',
              stationId: nd.id,
              stopAtFirstHit: false,
              snapEndRadiusM: 10.0,
              allowLateralSnap: false,
              minLenM: 14.0,
              isSubSegAllowed: (ax, az, bx, bz) => isValidDistrictSeg(ax, az, bx, bz, true, refElev)
            });
          }
        }

        for (const vArr of [vPosList, vNegList]) {
          for (let m = 0; m < vArr.length - 1; m++) {
            const v0 = vArr[m];
            const v1 = vArr[m + 1];
            const x0 = nd.x + axX * uOff + pxX * v0;
            const z0 = nd.z + axZ * uOff + pxZ * v0;
            const x1 = nd.x + axX * uOff + pxX * v1;
            const z1 = nd.z + axZ * uOff + pxZ * v1;
            const mx = (x0 + x1) * 0.5;
            const mz = (z0 + z1) * 0.5;
            if (!belongsToDistrictNode(nd, mx, mz) || !belongsToDistrictNode(nd, x0, z0) || !belongsToDistrictNode(nd, x1, z1)) continue;
            roadGraph.addSegment(x0, z0, x1, z1, {
              isArterial: true,
              kind: 'spoke',
              stationId: nd.id,
              stopAtFirstHit: false,
              snapEndRadiusM: 10.0,
              allowLateralSnap: false,
              minLenM: 12.0,
              isSubSegAllowed: (ax, az, bx, bz) => isValidDistrictSeg(ax, az, bx, bz, true, refElev)
            });
          }
        }
      }
    }

    // 8c. FOURTH: Inter-District Gabriel Collector Avenues connecting outer arterial edges of neighboring cities & towns!
    const gabrielEdges = [];
    for (let i = 0; i < activePlazaNodes.length; i++) {
      const a = activePlazaNodes[i];
      for (let j = i + 1; j < activePlazaNodes.length; j++) {
        const b = activePlazaNodes[j];
        const dist = Math.hypot(b.x - a.x, b.z - a.z);
        if (dist < 420 || dist > 4200) continue;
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
      const offA = a._gridSpec?.hasMacroGrid
        ? Math.min(a.catchR * 0.72, Math.max(a.plazaPoly.rBound + 72, 132))
        : a.plazaPoly.rBound + 6;
      const offB = b._gridSpec?.hasMacroGrid
        ? Math.min(b.catchR * 0.72, Math.max(b.plazaPoly.rBound + 72, 132))
        : b.plazaPoly.rBound + 6;
      const startPt = a._gridSpec?.hasMacroGrid
        ? { x: a.x + dirX * offA, z: a.z + dirZ * offA }
        : rayExitOnConvexPlaza(a.x, a.z, dirX, dirZ, a.plazaPoly);
      const endPt = b._gridSpec?.hasMacroGrid
        ? { x: b.x - dirX * offB, z: b.z - dirZ * offB }
        : rayExitOnConvexPlaza(b.x, b.z, -dirX, -dirZ, b.plazaPoly);
      const span = Math.hypot(endPt.x - startPt.x, endPt.z - startPt.z);
      if (span < 65) continue;
      const steps = Math.max(3, Math.round(span / 150));
      const perpX = -dirZ;
      const perpZ = dirX;
      const bowAmp = Math.min(48, span * 0.038) * (gi % 2 === 0 ? 1 : -1);

      let prevX = startPt.x;
      let prevZ = startPt.z;
      for (let s = 1; s <= steps; s++) {
        const t = s / steps;
        const bow = Math.sin(t * Math.PI) * bowAmp;
        const nxPt = startPt.x + (endPt.x - startPt.x) * t + perpX * bow;
        const nzPt = startPt.z + (endPt.z - startPt.z) * t + perpZ * bow;
        roadGraph.addSegment(prevX, prevZ, nxPt, nzPt, {
          isArterial: true,
          kind: 'district_connector',
          snapEndRadiusM: 14.0,
          allowLateralSnap: false,
          minLenM: 16.0,
          isSubSegAllowed: (ax, az, bx, bz) => isValidDistrictSeg(ax, az, bx, bz, true, 210)
        });
        prevX = nxPt;
        prevZ = nzPt;
      }
    }

    const canArterialBridge = (ax, az, bx, bz) => isValidDistrictSeg(ax, az, bx, bz, true, 320);
    roadGraph.connectPlazaLoopsToSurroundingStreets(115, canArterialBridge);
    roadGraph.stitchDeadEnds(78, canArterialBridge, { allowOrthogonal: true });
    roadGraph.stitchDeadEnds(78, canArterialBridge, { allowOrthogonal: true });
    roadGraph.pruneDanglingStubs(155, 7);
    roadGraph.bridgeAndCleanComponents({
      maxBridgeDistM: 320,
      minComponentEdges: 4,
      canConnectBridge: canArterialBridge
    });
    roadGraph.ensureArterialContinuity(420);

    // 8e. Connect Intercity Highway Outer Anchors into Finalized City Arterial Skeleton (AFTER pruneDanglingStubs
    //     so highway_spur connectors are NEVER deleted as degree-1 stubs, and trim/snap any blocked highway anchor
    //     cleanly onto the city's arterial boulevards so zero tier-3 highway dead-ends exist in city centers!)
    const nodeById = new Map(allTodNodes.map((n) => [n.id, n]));
    let activeHwyCtx = null;
    const canHwySpur = (ax, az, bx, bz) => {
      if (highways && highways.length) {
        const _ptSegD = (px, pz, x1, z1, x2, z2) => {
          const dx = x2 - x1, dz = z2 - z1;
          const l2 = dx * dx + dz * dz;
          if (l2 <= 1e-8) return Math.hypot(px - x1, pz - z1);
          const t = Math.max(0, Math.min(1, ((px - x1) * dx + (pz - z1) * dz) / l2));
          return Math.hypot(px - (x1 + t * dx), pz - (z1 + t * dz));
        };
        const _orient = (p1x, p1z, p2x, p2z, p3x, p3z) => (p2x - p1x) * (p3z - p1z) - (p2z - p1z) * (p3x - p1x);
        const _segSegD = (x1, z1, x2, z2, x3, z3, x4, z4) => {
          const o1 = _orient(x1, z1, x2, z2, x3, z3);
          const o2 = _orient(x1, z1, x2, z2, x4, z4);
          const o3 = _orient(x3, z3, x4, z4, x1, z1);
          const o4 = _orient(x3, z3, x4, z4, x2, z2);
          if (((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) && ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0))) return 0;
          return Math.min(
            _ptSegD(x1, z1, x3, z3, x4, z4),
            _ptSegD(x2, z2, x3, z3, x4, z4),
            _ptSegD(x3, z3, x1, z1, x2, z2),
            _ptSegD(x4, z4, x1, z1, x2, z2)
          );
        };
        const _cosMax = Math.cos(0.56);
        for (let _hi = 0; _hi < highways.length; _hi++) {
          const _h = highways[_hi];
          const _pts = _h && _h.points;
          if (!_pts || _pts.length < 2) continue;
          const _k0 = (activeHwyCtx && activeHwyCtx.hi === _hi) ? activeHwyCtx.k0 : 0;
          const _k1 = (activeHwyCtx && activeHwyCtx.hi === _hi) ? activeHwyCtx.k1 : (_pts.length - 1);
          for (let _k = _k0; _k < _k1; _k++) {
            const _p0 = _pts[_k], _p1 = _pts[_k + 1];
            const _dA0 = Math.hypot(ax - _p0.x, az - _p0.z);
            const _dA1 = Math.hypot(ax - _p1.x, az - _p1.z);
            const _dB0 = Math.hypot(bx - _p0.x, bz - _p0.z);
            const _dB1 = Math.hypot(bx - _p1.x, bz - _p1.z);
            if (_dA0 < 1.2 || _dA1 < 1.2) {
              const _oth = _dA0 < _dA1 ? _p1 : _p0;
              const _ux = _oth.x - ax, _uz = _oth.z - az;
              const _vx = bx - ax, _vz = bz - az;
              const _uL = Math.hypot(_ux, _uz), _vL = Math.hypot(_vx, _vz);
              if (_uL > 1e-3 && _vL > 1e-3) {
                const _dot = _ux * _vx + _uz * _vz;
                if (_dot / (_uL * _vL) > _cosMax) return false;
                if (_dot > 0 && _ptSegD(bx, bz, _p0.x, _p0.z, _p1.x, _p1.z) < 13.0) return false;
              }
            } else if (_dB0 < 1.2 || _dB1 < 1.2) {
              const _oth = _dB0 < _dB1 ? _p1 : _p0;
              const _ux = _oth.x - bx, _uz = _oth.z - bz;
              const _vx = ax - bx, _vz = az - bz;
              const _uL = Math.hypot(_ux, _uz), _vL = Math.hypot(_vx, _vz);
              if (_uL > 1e-3 && _vL > 1e-3) {
                const _dot = _ux * _vx + _uz * _vz;
                if (_dot / (_uL * _vL) > _cosMax) return false;
                if (_dot > 0 && _ptSegD(ax, az, _p0.x, _p0.z, _p1.x, _p1.z) < 13.0) return false;
              }
            } else if (!(_p0.isBridge && _p1.isBridge)) {
              if (_segSegD(ax, az, bx, bz, _p0.x, _p0.z, _p1.x, _p1.z) < 11.5) return false;
            }
          }
        }
      }

      const mx = (ax + bx) * 0.5, mz = (az + bz) * 0.5;
      if (isInsideAnyPlaza(mx, mz, 1.5)) return false;
      if (!isBuildable(mx, mz, 320)) return false;
      return isSegClearOfInfra(ax, az, bx, bz, 5.6, { allowRailCrossAngle: 0.62, allowHighwaySnap: true });
    };
    const isNodeSnapAngleSafe = (targetNd, adjPt) => {
      if (!targetNd || !targetNd.adj || targetNd.adj.size < 1 || !adjPt) return false;
      const ux = adjPt.x - targetNd.x, uz = adjPt.z - targetNd.z;
      const uL = Math.hypot(ux, uz);
      if (uL <= 1e-3) return targetNd.adj.size >= 2;
      const cosLim = Math.cos(0.52);
      for (const eid of targetNd.adj) {
        const e = roadGraph.edges[eid];
        if (!e || e.active === false) continue;
        const otherId = e.u === targetNd.id ? e.v : e.u;
        const ond = roadGraph.nodes[otherId];
        if (!ond) continue;
        const vx = ond.x - targetNd.x, vz = ond.z - targetNd.z;
        const vL = Math.hypot(vx, vz);
        if (vL > 1e-3 && (ux * vx + uz * vz) / (uL * vL) <= cosLim) return true;
      }
      return false;
    };
    const isSpurEndAngleSafe = (edgeStartIdx, endNd) => {
      if (!endNd || !endNd.adj || endNd.adj.size < 2) return false;
      let spurEdge = null;
      for (const eid of endNd.adj) {
        const e = roadGraph.edges[eid];
        if (e && e.active !== false && eid >= edgeStartIdx) { spurEdge = e; break; }
      }
      if (!spurEdge) return true;
      const prevId = spurEdge.u === endNd.id ? spurEdge.v : spurEdge.u;
      const prevNd = roadGraph.nodes[prevId];
      if (!prevNd) return false;
      const sx = prevNd.x - endNd.x, sz = prevNd.z - endNd.z;
      const sL = Math.hypot(sx, sz);
      if (sL <= 1e-3) return false;
      const cosLim = Math.cos(0.50);
      for (const eid of endNd.adj) {
        if (eid >= edgeStartIdx) continue;
        const e = roadGraph.edges[eid];
        if (!e || e.active === false) continue;
        const otherId = e.u === endNd.id ? e.v : e.u;
        const ond = roadGraph.nodes[otherId];
        if (!ond) continue;
        const ex = ond.x - endNd.x, ez = ond.z - endNd.z;
        const eL = Math.hypot(ex, ez);
        if (eL > 1e-3 && (sx * ex + sz * ez) / (sL * eL) > cosLim) return false;
      }
      return true;
    };
    for (let hi = 0; hi < highways.length; hi++) {
      const hwy = highways[hi];
      const pts = hwy.points;
      if (!pts || pts.length < 2) continue;

      // 0. Strip any terminal highway sub-segments that plough straight through a station plaza or station box
      //    (e.g. a highway anchor aimed at a hub slicing across a nearby ward/tram station_loop!)
      const segHitsPlazaOrStation = (pA, pB) => {
        if (pA.isBridge && pB.isBridge) return false;
        const span = Math.hypot(pB.x - pA.x, pB.z - pA.z);
        const samples = Math.max(4, Math.ceil(span / 18));
        for (let s = 0; s <= samples; s++) {
          const t = s / samples;
          const sx = pA.x + (pB.x - pA.x) * t;
          const sz = pA.z + (pB.z - pA.z) * t;
          if (isInsideAnyPlaza(sx, sz, -4.0) || !isPointClearOfStationBoxes(sx, sz, 7.5)) return true;
        }
        return false;
      };
      if (hwy.from) {
        let trimStart = 0;
        let acc = 0;
        for (let s = 0; s < Math.min(pts.length - 2, 10) && acc < 620; s++) {
          acc += Math.hypot(pts[s + 1].x - pts[s].x, pts[s + 1].z - pts[s].z);
          if (segHitsPlazaOrStation(pts[s], pts[s + 1])) trimStart = s + 1;
        }
        if (trimStart > 0) pts.splice(0, trimStart);
      }
      if (hwy.to && pts.length >= 2) {
        let trimEnd = 0;
        let acc = 0;
        for (let s = 0; s < Math.min(pts.length - 2, 10) && acc < 620; s++) {
          const idxA = pts.length - 1 - s;
          acc += Math.hypot(pts[idxA].x - pts[idxA - 1].x, pts[idxA].z - pts[idxA - 1].z);
          if (segHitsPlazaOrStation(pts[idxA], pts[idxA - 1])) trimEnd = s + 1;
        }
        if (trimEnd > 0) pts.splice(pts.length - trimEnd, trimEnd);
      }
      if (pts.length < 2) continue;

      for (const isStart of [true, false]) {
        if ((isStart && hwy.keepEnd0) || (!isStart && hwy.keepEnd1)) continue;
        const epPt = isStart ? pts[0] : pts[pts.length - 1];
        const adjHwyPt = isStart ? pts[1] : pts[pts.length - 2];
        activeHwyCtx = { hi, k0: 0, k1: pts.length - 1 };
        let stId = isStart ? hwy.from : hwy.to;
        if (!stId) {
          let onOtherHwy = false;
          for (let ohi = 0; ohi < highways.length && !onOtherHwy; ohi++) {
            if (ohi === hi) continue;
            const opts = highways[ohi].points || [];
            for (let oi = 0; oi < opts.length; oi++) {
              if (Math.hypot(opts[oi].x - epPt.x, opts[oi].z - epPt.z) <= 4.0) {
                onOtherHwy = true;
                break;
              }
            }
          }
          if (onOtherHwy) continue;
        }
        let bestD = Infinity;
        for (let ni = 0; ni < allTodNodes.length; ni++) {
          const candSt = allTodNodes[ni];
          const d = Math.hypot(candSt.x - epPt.x, candSt.z - epPt.z);
          if (d < bestD) { bestD = d; if (d < 950) stId = candSt.id; }
        }
        if (!stId) continue;
        const stNd = nodeById.get(stId);
        let connected = false;

        // 1. If the highway already sits right on an active arterial node/edge with a safe continuation angle, snap directly!
        const alreadyNear = roadGraph.findNearestNode(epPt.x, epPt.z, 11.0);
        if (alreadyNear && alreadyNear.adj.size >= 1 && isNodeSnapAngleSafe(alreadyNear, adjHwyPt)) {
          epPt.x = alreadyNear.x;
          epPt.z = alreadyNear.z;
          connected = true;
        }

        // 2. Connect straight inward to station_loop exit portal (stopping at first hit arterial boulevard)
        if (!connected && stNd && stNd.plazaPoly) {
          const dx = stNd.x - epPt.x;
          const dz = stNd.z - epPt.z;
          const dl = Math.hypot(dx, dz) || 1;
          const exitPt = rayExitOnConvexPlaza(stNd.x, stNd.z, -dx / dl, -dz / dl, stNd.plazaPoly);
          const edgeStartIdx = roadGraph.edges.length;
          const res = roadGraph.addSegment(epPt.x, epPt.z, exitPt.x, exitPt.z, {
            isArterial: true,
            kind: 'highway_spur',
            stationId: stNd.id,
            stopAtFirstHit: true,
            snapEndRadiusM: 18.0,
            allowLateralSnap: true,
            minLenM: 8.0,
            isSubSegAllowed: canHwySpur
          });
          const endNd = res.endNodeId != null ? roadGraph.nodes[res.endNodeId] : null;
          if (res.added && endNd && endNd.adj.size >= 2 && isSpurEndAngleSafe(edgeStartIdx, endNd)) {
            const startNd = roadGraph.findNearestNode(epPt.x, epPt.z, 9.0);
            if (startNd) {
              epPt.x = startNd.x;
              epPt.z = startNd.z;
            }
            connected = true;
          } else if (res.added) {
            for (let ei = edgeStartIdx; ei < roadGraph.edges.length; ei++) roadGraph.deactivateEdge(ei);
          }
        }

        // 3. Fallback A: If the highway already crossed an active city arterial edge within 480m, trim tail cleanly back to that crossing!
        if (!connected) {
          let accM = 0;
          const maxSteps = Math.min(pts.length - 1, 16);
          for (let step = 0; step < maxSteps && accM < 480; step++) {
            const iA = isStart ? step : pts.length - 1 - step;
            const iB = isStart ? step + 1 : pts.length - 2 - step;
            const pA = pts[iA], pB = pts[iB];
            accM += Math.hypot(pB.x - pA.x, pB.z - pA.z);
            const nearEdges = roadGraph.queryActiveEdgesInBox(
              Math.min(pA.x, pB.x), Math.min(pA.z, pB.z),
              Math.max(pA.x, pB.x), Math.max(pA.z, pB.z), 10
            );
            let bestT = Infinity;
            let bestHit = null;
            for (let k = 0; k < nearEdges.length; k++) {
              const e = nearEdges[k];
              const na = roadGraph.nodes[e.u], nb = roadGraph.nodes[e.v];
              const hit = segIntersect(pA.x, pA.z, pB.x, pB.z, na.x, na.z, nb.x, nb.z);
              if (hit && hit.t < bestT) {
                bestT = hit.t;
                bestHit = { x: hit.x, z: hit.z, edgeId: e.id };
              }
            }
            if (bestHit) {
              const splitNid = roadGraph.splitEdgeAt(bestHit.edgeId, bestHit.x, bestHit.z);
              const splitNd = roadGraph.nodes[splitNid];
              const newEp = { x: splitNd.x, z: splitNd.z, y: pA.y, isBridge: false };
              if (isStart) pts.splice(0, step + 1, newEp);
              else pts.splice(pts.length - 1 - step, step + 1, newEp);
              connected = true;
              break;
            }
          }
        }

        // 4. Fallback B: Connect to nearest valid arterial node within 280m
        if (!connected) {
          const nearEdges = roadGraph.queryActiveEdgesInBox(epPt.x - 280, epPt.z - 280, epPt.x + 280, epPt.z + 280, 12);
          const candNodes = [];
          const seenN = new Set();
          for (let k = 0; k < nearEdges.length; k++) {
            for (const nid of [nearEdges[k].u, nearEdges[k].v]) {
              if (seenN.has(nid)) continue;
              seenN.add(nid);
              const cnd = roadGraph.nodes[nid];
              const d = Math.hypot(cnd.x - epPt.x, cnd.z - epPt.z);
              if (d >= 8.0 && d <= 280.0) candNodes.push({ x: cnd.x, z: cnd.z, d });
            }
          }
          candNodes.sort((a, b) => a.d - b.d);
          for (let ci = 0; ci < Math.min(16, candNodes.length); ci++) {
            const cn = candNodes[ci];
            const edgeStartIdx = roadGraph.edges.length;
            const res = roadGraph.addSegment(epPt.x, epPt.z, cn.x, cn.z, {
              isArterial: true,
              kind: 'highway_spur',
              stationId: stId,
              stopAtFirstHit: true,
              snapEndRadiusM: 12.0,
              allowLateralSnap: true,
              minLenM: 8.0,
              isSubSegAllowed: canHwySpur
            });
            const endNd = res.endNodeId != null ? roadGraph.nodes[res.endNodeId] : null;
            if (res.added && endNd && endNd.adj.size >= 2 && isSpurEndAngleSafe(edgeStartIdx, endNd)) {
              const startNd = roadGraph.findNearestNode(epPt.x, epPt.z, 9.0);
              if (startNd) {
                epPt.x = startNd.x;
                epPt.z = startNd.z;
              }
              connected = true;
              break;
            } else if (res.added) {
              for (let ei = edgeStartIdx; ei < roadGraph.edges.length; ei++) roadGraph.deactivateEdge(ei);
            }
          }
        }

        // 5. Final Retreat-and-Connect Guarantee: walk back along the highway up to 2400m until a vertex connects cleanly
        //    onto a nearby arterial node (so an endpoint boxed in by coastal water/cliffs NEVER remains a downtown dead-end!)
        if (!connected && pts.length >= 3) {
          let accBack = 0;
          const maxRetreat = Math.min(pts.length - 2, 12);
          for (let rStep = 1; rStep <= maxRetreat && accBack < 2400 && !connected; rStep++) {
            const idxCand = isStart ? rStep : pts.length - 1 - rStep;
            const prevIdx = isStart ? rStep - 1 : pts.length - rStep;
            const nextRetainedIdx = isStart ? idxCand + 1 : idxCand - 1;
            activeHwyCtx = isStart
              ? { hi, k0: idxCand, k1: pts.length - 1 }
              : { hi, k0: 0, k1: idxCand };
            accBack += Math.hypot(pts[idxCand].x - pts[prevIdx].x, pts[idxCand].z - pts[prevIdx].z);
            const rp = pts[idxCand];
            if (rp.isBridge) continue;
            const nearEdges = roadGraph.queryActiveEdgesInBox(rp.x - 340, rp.z - 340, rp.x + 340, rp.z + 340, 12);
            const cands = [];
            const seenN = new Set();
            for (let k = 0; k < nearEdges.length; k++) {
              for (const nid of [nearEdges[k].u, nearEdges[k].v]) {
                if (seenN.has(nid)) continue;
                seenN.add(nid);
                const cnd = roadGraph.nodes[nid];
                const d = Math.hypot(cnd.x - rp.x, cnd.z - rp.z);
                if (d <= 340) cands.push({ id: nid, nd: cnd, x: cnd.x, z: cnd.z, d });
              }
            }
            cands.sort((a, b) => a.d - b.d);
            for (let ci = 0; ci < Math.min(14, cands.length); ci++) {
              const cn = cands[ci];
              if (cn.d < 10.0) {
                if (!isNodeSnapAngleSafe(cn.nd, pts[nextRetainedIdx])) continue;
                const newEp = { x: cn.x, z: cn.z, y: rp.y, isBridge: false };
                if (isStart) pts.splice(0, rStep + 1, newEp);
                else pts.splice(pts.length - 1 - rStep, rStep + 1, newEp);
                connected = true;
                break;
              }
              const edgeStartIdx = roadGraph.edges.length;
              const res = roadGraph.addSegment(rp.x, rp.z, cn.x, cn.z, {
                isArterial: true,
                kind: 'highway_spur',
                stationId: stId,
                stopAtFirstHit: true,
                snapEndRadiusM: 14.0,
                allowLateralSnap: true,
                minLenM: 8.0,
                isSubSegAllowed: canHwySpur
              });
              const endNd = res.endNodeId != null ? roadGraph.nodes[res.endNodeId] : null;
              if (res.added && endNd && endNd.adj.size >= 2 && isSpurEndAngleSafe(edgeStartIdx, endNd)) {
                const startNd = roadGraph.findNearestNode(rp.x, rp.z, 9.0);
                const newEp = { x: startNd ? startNd.x : rp.x, z: startNd ? startNd.z : rp.z, y: rp.y, isBridge: false };
                if (isStart) pts.splice(0, rStep + 1, newEp);
                else pts.splice(pts.length - 1 - rStep, rStep + 1, newEp);
                connected = true;
                break;
              } else if (res.added) {
                for (let ei = edgeStartIdx; ei < roadGraph.edges.length; ei++) roadGraph.deactivateEdge(ei);
              }
            }
          }
        }
        activeHwyCtx = null;
      }
    }
    rebuildHwySpatialIndex();

    // Promote all surviving macro skeleton bridges/connectors to arterial so 100% of the macro skeleton renders globally
    // (Note: NO roadGraph.filletSharpBends here — `roadNetworkMesh.js` renders exact smooth concentric circular
    //  `stroke-linejoin: round` bends and outward-flared bellmouth intersections directly without 8m chord collisions!)
    for (let i = 0; i < roadGraph.edges.length; i++) {
      const e = roadGraph.edges[i];
      if (e.active && !e.isArterial) {
        e.isArterial = true;
        e.halfW = 5.6;
      }
    }

    const { avenues, topologyReport } = roadGraph.exportNetwork(allTodNodes);
    const localStreets = [];

    // Spatial hash over macro arterial avenues (used both for primary hub landmarks & fast per-chunk local seeding)
    const macroSegCellM = 180;
    const macroSegHash = new Map();
    for (let si = 0; si < avenues.length; si++) {
      const seg = avenues[si];
      seg.minX = Math.min(seg.x0, seg.x1);
      seg.maxX = Math.max(seg.x0, seg.x1);
      seg.minZ = Math.min(seg.z0, seg.z1);
      seg.maxZ = Math.max(seg.z0, seg.z1);
      seg.streetHalfPlus1 = 6.6;
      const minCx = Math.floor((seg.minX - 24) / macroSegCellM);
      const maxCx = Math.floor((seg.maxX + 24) / macroSegCellM);
      const minCz = Math.floor((seg.minZ - 24) / macroSegCellM);
      const maxCz = Math.floor((seg.maxZ + 24) / macroSegCellM);
      for (let cx = minCx; cx <= maxCx; cx++) {
        for (let cz = minCz; cz <= maxCz; cz++) {
          const k = packGridKey(cx, cz);
          let bkt = macroSegHash.get(k);
          if (!bkt) {
            bkt = [];
            macroSegHash.set(k, bkt);
          }
          bkt.push(si);
        }
      }
    }

    const queryMacroAvenuesInBox = (minX, minZ, maxX, maxZ, pad = 20) => {
      const seen = new Set();
      const out = [];
      const c0 = Math.floor((minX - pad) / macroSegCellM);
      const c1 = Math.floor((maxX + pad) / macroSegCellM);
      const r0 = Math.floor((minZ - pad) / macroSegCellM);
      const r1 = Math.floor((maxZ + pad) / macroSegCellM);
      for (let cx = c0; cx <= c1; cx++) {
        for (let cz = r0; cz <= r1; cz++) {
          const bkt = macroSegHash.get(packGridKey(cx, cz));
          if (!bkt) continue;
          for (let i = 0; i < bkt.length; i++) {
            const idx = bkt[i];
            if (seen.has(idx)) continue;
            seen.add(idx);
            const s = avenues[idx];
            if (s.maxX + pad < minX || s.minX - pad > maxX || s.maxZ + pad < minZ || s.minZ - pad > maxZ) continue;
            out.push(s);
          }
        }
      }
      return out;
    };

    // 9-10. Place ONLY Macro Hub Civic & Commercial Landmarks (~55 anchors) + Harbor Piers at startup (< 3 ms!)
    const bldgCellM = 45;
    const buildings = [];

    // Collect macro roadGraph junction & bend keep-out circles so macro landmarks never sit on arterial corners/bends
    const macroJunctionNodes = [];
    const macroJuncHash = new Map();
    for (let i = 0; i < roadGraph.nodes.length; i++) {
      const mnd = roadGraph.nodes[i];
      if (!mnd || mnd.adj.size < 2) continue;
      const actEdges = [];
      let maxHW = 5.6;
      for (const eid of mnd.adj) {
        const e = roadGraph.edges[eid];
        if (e && e.active) {
          actEdges.push(e);
          if (e.halfW > maxHW) maxHW = e.halfW;
        }
      }
      if (actEdges.length < 2) continue;
      if (actEdges.length === 2) {
        const e0 = actEdges[0], e1 = actEdges[1];
        const o0 = roadGraph.nodes[e0.u === mnd.id ? e0.v : e0.u];
        const o1 = roadGraph.nodes[e1.u === mnd.id ? e1.v : e1.u];
        const l0 = Math.hypot(o0.x - mnd.x, o0.z - mnd.z) || 1;
        const l1 = Math.hypot(o1.x - mnd.x, o1.z - mnd.z) || 1;
        const u0x = (o0.x - mnd.x) / l0, u0z = (o0.z - mnd.z) / l0;
        const u1x = (o1.x - mnd.x) / l1, u1z = (o1.z - mnd.z) / l1;
        const insideGap = Math.acos(Math.max(-0.999, Math.min(0.999, u0x * u1x + u0z * u1z)));
        const turn = Math.PI - insideGap;
        if (turn <= 0.20) continue;
        const bisL = Math.hypot(u0x + u1x, u0z + u1z);
        if (bisL > 1e-4) {
          const bxu = (u0x + u1x) / bisL, bzu = (u0z + u1z) / bisL;
          const tanHalf = Math.max(0.18, Math.tan(insideGap * 0.5));
          const dBend = Math.min(Math.min(l0, l1) * 0.48, (maxHW + 2.6) / tanHalf);
          const Rc = dBend * tanHalf;
          const distO = Math.hypot(dBend, Rc);
          const apexX = mnd.x + bxu * (distO - Rc);
          const apexZ = mnd.z + bzu * (distO - Rc);
          const ji = macroJunctionNodes.length;
          macroJunctionNodes.push({ x: apexX, z: apexZ, clearR: maxHW * 1.25 + 2.2 });
          const kA = packGridKey(Math.floor(apexX / macroSegCellM), Math.floor(apexZ / macroSegCellM));
          let bktA = macroJuncHash.get(kA);
          if (!bktA) { bktA = []; macroJuncHash.set(kA, bktA); }
          bktA.push(ji);
        }
      }
      const ji = macroJunctionNodes.length;
      macroJunctionNodes.push({ x: mnd.x, z: mnd.z, clearR: maxHW * 1.65 + 2.4 });
      const k = packGridKey(Math.floor(mnd.x / macroSegCellM), Math.floor(mnd.z / macroSegCellM));
      let bkt = macroJuncHash.get(k);
      if (!bkt) { bkt = []; macroJuncHash.set(k, bkt); }
      bkt.push(ji);
    }

    const isObbClearOfMacroRoads = (bx, bz, w, d, angle = 0) => {
      const sa = Math.sin(angle);
      const ca = Math.cos(angle);
      const hw = w * 0.5 + 1.35;
      const hd = d * 0.5 + 1.35;
      const reach = Math.hypot(hw, hd) + 12.0;
      const c0 = Math.floor((bx - reach) / macroSegCellM);
      const c1 = Math.floor((bx + reach) / macroSegCellM);
      const r0 = Math.floor((bz - reach) / macroSegCellM);
      const r1 = Math.floor((bz + reach) / macroSegCellM);
      for (let cx = c0; cx <= c1; cx++) {
        for (let cz = r0; cz <= r1; cz++) {
          const bkt = macroSegHash.get(packGridKey(cx, cz));
          if (bkt) {
            for (let i = 0; i < bkt.length; i++) {
              const s = avenues[bkt[i]];
              if (bx < s.minX - reach || bx > s.maxX + reach || bz < s.minZ - reach || bz > s.maxZ + reach) continue;
              if (obbToSegDist(bx, bz, hw, hd, sa, ca, s.x0, s.z0, s.x1, s.z1) < 5.6) return false;
            }
          }
          const jbkt = macroJuncHash.get(packGridKey(cx, cz));
          if (jbkt) {
            for (let i = 0; i < jbkt.length; i++) {
              const jn = macroJunctionNodes[jbkt[i]];
              const dx = jn.x - bx, dz = jn.z - bz;
              if (Math.abs(dx) > reach || Math.abs(dz) > reach) continue;
              const eu = Math.max(0, Math.abs(dx * sa + dz * ca) - w * 0.5);
              const ev = Math.max(0, Math.abs(-dx * ca + dz * sa) - d * 0.5);
              if (eu * eu + ev * ev < jn.clearR * jn.clearR) return false;
            }
          }
        }
      }
      const hc0 = Math.floor((bx - reach) / hwyCellM);
      const hc1 = Math.floor((bx + reach) / hwyCellM);
      const hr0 = Math.floor((bz - reach) / hwyCellM);
      const hr1 = Math.floor((bz + reach) / hwyCellM);
      for (let cx = hc0; cx <= hc1; cx++) {
        for (let cz = hr0; cz <= hr1; cz++) {
          const bkt = hwyHash.get(packGridKey(cx, cz));
          if (!bkt) continue;
          for (let i = 0; i < bkt.length; i++) {
            const h = allHwySegs[bkt[i]];
            if (bx < h.minX - reach || bx > h.maxX + reach || bz < h.minZ - reach || bz > h.maxZ + reach) continue;
            if (obbToSegDist(bx, bz, hw + 1.5, hd + 1.5, sa, ca, h.x0, h.z0, h.x1, h.z1) < 6.8) return false;
          }
        }
      }
      // Also reserve precomputed local block street corridors (nd._gridSpec) so macro landmarks never block local streets!
      const nc0 = Math.floor((bx - reach - 900) / nodeCellM);
      const nc1 = Math.floor((bx + reach + 900) / nodeCellM);
      const nr0 = Math.floor((bz - reach - 900) / nodeCellM);
      const nr1 = Math.floor((bz + reach + 900) / nodeCellM);
      const seenGridNd = new Set();
      for (let cx = nc0; cx <= nc1; cx++) {
        for (let cz = nr0; cz <= nr1; cz++) {
          const nbkt = nodeHash.get(packGridKey(cx, cz));
          if (!nbkt) continue;
          for (let ni = 0; ni < nbkt.length; ni++) {
            const nd = nbkt[ni];
            if (nd.sharedPlazaId || !nd._gridSpec || seenGridNd.has(nd.id)) continue;
            seenGridNd.add(nd.id);
            const rB = (nd.boundCatchR || nd.catchR) + 30;
            if (Math.abs(bx - nd.x) > rB + reach || Math.abs(bz - nd.z) > rB + reach) continue;
            const { axX, axZ, pxX, pxZ, uList, vPosList, vNegList } = nd._gridSpec;
            if (uList.length < 2) continue;
            const uStart = uList[0], uEnd = uList[uList.length - 1];
            for (const vArr of [vPosList, vNegList]) {
              for (let m = 0; m < vArr.length; m++) {
                const vOff = vArr[m];
                const x0 = nd.x + axX * uStart + pxX * vOff;
                const z0 = nd.z + axZ * uStart + pxZ * vOff;
                const x1 = nd.x + axX * uEnd + pxX * vOff;
                const z1 = nd.z + axZ * uEnd + pxZ * vOff;
                if (obbToSegDist(bx, bz, hw, hd, sa, ca, x0, z0, x1, z1) < 4.5) return false;
              }
              if (vArr.length >= 2) {
                const v0 = vArr[0], v1 = vArr[vArr.length - 1];
                for (let j = 0; j < uList.length; j++) {
                  const uOff = uList[j];
                  const x0 = nd.x + axX * uOff + pxX * v0;
                  const z0 = nd.z + axZ * uOff + pxZ * v0;
                  const x1 = nd.x + axX * uOff + pxX * v1;
                  const z1 = nd.z + axZ * uOff + pxZ * v1;
                  if (obbToSegDist(bx, bz, hw, hd, sa, ca, x0, z0, x1, z1) < 4.5) return false;
                }
              }
            }
          }
        }
      }
      return true;
    };

    const macroPlacement = createBuildingPlacementEngine({
      source: 'macro',
      mode: 'exact',
      cellSizeM: bldgCellM,
      isInsideAnyPlaza,
      isPointClearOfRails,
      isPointClearOfStationBoxes,
      isObbClearOfRoads: isObbClearOfMacroRoads,
      outputList: buildings
    });
    const canPlaceMacroBuilding = macroPlacement.canPlaceBuilding;
    const registerMacroBuilding = macroPlacement.registerBuilding;

    for (const st of stations) {
      const citySegs = queryMacroAvenuesInBox(st.x - 380, st.z - 380, st.x + 380, st.z + 380, 10);
      placeTodCoreFunctionalAnchors({
        station: st,
        citySegments: citySegs,
        todPois,
        terrain: this.terrain,
        canPlaceBuilding: canPlaceMacroBuilding,
        registerBuilding: registerMacroBuilding,
        rng,
        sourceKey: 'macro'
      });
    }
    for (const st of stations) {
      if (st.archetype === 'port' || st.archetype === 'estuary_metro') {
        this._addHarborPiers(st, isPointClearOfRails, registerMacroBuilding);
      }
    }

    const forestSeed = (this.terrain.seed | 0) + 777;
    const forestDensity = createForestField(forestSeed);
    const trees = [];

    // Precomputed rural grid parameters for seamless cross-chunk rural lane generation
    const ruralCellM = 340;
    const rCols = Math.floor((this.terrain.widthM - 400) / ruralCellM);
    const rRows = Math.floor((this.terrain.heightM - 400) / ruralCellM);
    const rOriginX = -rCols * ruralCellM * 0.5;
    const rOriginZ = -rRows * ruralCellM * 0.5;

    const ruralVertex = (ic, ir) => {
      const bx = rOriginX + ic * ruralCellM;
      const bz = rOriginZ + ir * ruralCellM;
      const wx = bx + Math.sin(bz * 0.0014 + ic * 0.7) * 44 + Math.cos(bx * 0.0011) * 24;
      const wz = bz + Math.cos(bx * 0.0013 - ir * 0.6) * 44 + Math.sin(bz * 0.0012) * 24;
      return { x: wx, z: wz };
    };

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

    const isRuralPlainPoint = (wx, wz) => {
      if (Math.abs(wx) > halfWM - 160 || Math.abs(wz) > halfHM - 160) return false;
      const h = this.terrain.sampleElevationWorld(wx, wz);
      if (h < 1.6 || h > 92) return false;
      if (this.terrain.sampleRiverWorld(wx, wz) > 0.30) return false;
      const { c, r } = this.terrain.worldToGrid(wx, wz);
      if (this.terrain.slope[this.terrain.idx(c, r)] > 44) return false;
      return isNearSettledRegion(wx, wz);
    };

    // On-Demand 2-Stage Per-Chunk Generator:
    // Stage 1 (`ensureChunkRoads`): generates local block streets & rural lanes when zooming to medium range.
    // Stage 2 (`ensureChunkBuildingsAndTrees`): populates street-fronting buildings & woodland/boulevard trees when zooming closer!
    const chunkRoadCache = new Map();
    const chunkRawBldgCache = new Map();
    const chunkBldgCache = new Map();
    const loadedStats = {
      roadChunks: 0,
      bldgChunks: 0,
      localStreets: 0,
      buildings: buildings.filter((b) => b.category !== 'pier').length,
      trees: 0
    };

    const worldCacheVersion = this.terrain.seed ?? 1;
    const ensureChunkRoads = (chunkCx, chunkCz, chunkSizeM = 5000) => {
      const chunkKey = makeChunkCacheKey(worldCacheVersion, chunkSizeM, chunkCx, chunkCz);
      if (chunkRoadCache.has(chunkKey)) return chunkRoadCache.get(chunkKey);

      const minX = chunkCx * chunkSizeM;
      const maxX = minX + chunkSizeM;
      const minZ = chunkCz * chunkSizeM;
      const maxZ = minZ + chunkSizeM;

      if (maxX <= -halfWM || minX >= halfWM || maxZ <= -halfHM || minZ >= halfHM) {
        const emptyRoad = {
          empty: true,
          minX,
          maxX,
          minZ,
          maxZ,
          localStreets: [],
          allChunkRoads: [],
          nearAvenues: [],
          chunkNodes: [],
          cRng: null
        };
        chunkRoadCache.set(chunkKey, emptyRoad);
        return emptyRoad;
      }

      const chunkSeed = (
        (this.terrain.seed + 6180) ^
        Math.imul(chunkCx + 512, 73856093) ^
        Math.imul(chunkCz + 512, 19349663)
      ) >>> 0;
      const cRng = createRNG(chunkSeed);

      // 1. Seed chunk-local PlanarRoadGraph with overlapping macro arterial avenues so local streets snap cleanly at T/X junctions!
      const localGraph = new PlanarRoadGraph({
        snapTolM: 5.5,
        nodeCellM: 24,
        edgeCellM: 80,
        minIncidentAngleRad: 0.52,
        minCurbGapM: 3.6
      });

      const haloM = 200;
      const nearAvenues = queryMacroAvenuesInBox(minX - haloM, minZ - haloM, maxX + haloM, maxZ + haloM, 0);
      for (let i = 0; i < nearAvenues.length; i++) {
        const av = nearAvenues[i];
        const uId = localGraph.getOrCreateNode(av.x0, av.z0, 3.2, {
          isPlazaLoop: av.kind === 'station_loop',
          stationId: av.stationId
        });
        const vId = localGraph.getOrCreateNode(av.x1, av.z1, 3.2, {
          isPlazaLoop: av.kind === 'station_loop',
          stationId: av.stationId
        });
        const eAv = localGraph._insertRawEdgeUnchecked(uId, vId, true, av.kind || 'arterial', av.stationId || null);
        if (eAv) eAv.keepLocked = true;
      }

      // Also seed ground national highways in halo so local streets & buildings strictly yield to highway corridors!
      const hc0 = Math.floor((minX - haloM - 24) / hwyCellM);
      const hc1 = Math.floor((maxX + haloM + 24) / hwyCellM);
      const hr0 = Math.floor((minZ - haloM - 24) / hwyCellM);
      const hr1 = Math.floor((maxZ + haloM + 24) / hwyCellM);
      const seenHwy = new Set();
      for (let cx = hc0; cx <= hc1; cx++) {
        for (let cz = hr0; cz <= hr1; cz++) {
          const bkt = hwyHash.get(packGridKey(cx, cz));
          if (!bkt) continue;
          for (let i = 0; i < bkt.length; i++) {
            const idx = bkt[i];
            if (seenHwy.has(idx)) continue;
            seenHwy.add(idx);
            const h = allHwySegs[idx];
            if (h.maxX < minX - haloM || h.minX > maxX + haloM || h.maxZ < minZ - haloM || h.minZ > maxZ + haloM) continue;
            const uId = localGraph.getOrCreateNode(h.x0, h.z0, 3.2);
            const vId = localGraph.getOrCreateNode(h.x1, h.z1, 3.2);
            const eHw = localGraph._insertRawEdgeUnchecked(uId, vId, true, 'highway_seed', null, 6.8);
            if (eHw) eHw.keepLocked = true;
          }
        }
      }

      // 2. Clean Corridor-Aligned Orthogonal Urban Block Streets sharing the EXACT station_loop (u, v) lattice!
      const nc0 = Math.floor((minX - haloM - 1200) / nodeCellM);
      const nc1 = Math.floor((maxX + haloM + 1200) / nodeCellM);
      const nr0 = Math.floor((minZ - haloM - 1200) / nodeCellM);
      const nr1 = Math.floor((maxZ + haloM + 1200) / nodeCellM);
      const chunkNodes = [];
      const seenNodeIds = new Set();
      for (let cx = nc0; cx <= nc1; cx++) {
        for (let cz = nr0; cz <= nr1; cz++) {
          const bkt = nodeHash.get(packGridKey(cx, cz));
          if (!bkt) continue;
          for (let i = 0; i < bkt.length; i++) {
            const nd = bkt[i];
            if (nd.sharedPlazaId || seenNodeIds.has(nd.id)) continue;
            seenNodeIds.add(nd.id);
            const rB = nd.boundCatchR || nd.catchR;
            if (nd.x + rB < minX - haloM || nd.x - rB > maxX + haloM || nd.z + rB < minZ - haloM || nd.z - rB > maxZ + haloM) {
              continue;
            }
            chunkNodes.push(nd);
          }
        }
      }

      const belongsToDistrict = (nd, wx, wz) => {
        const tod = evaluateTodAtPoint(wx, wz);
        if (!tod) return false;
        return tod.node.id === nd.id || tod.node.sharedPlazaId === nd.id;
      };

      for (let ni = 0; ni < chunkNodes.length; ni++) {
        const nd = chunkNodes[ni];
        const refElev = nd.elevation + 75;
        const rB = nd.boundCatchR || nd.catchR;
        const gs = nd._gridSpec;
        const axX = gs ? gs.axX : Math.sin(nd.angle);
        const axZ = gs ? gs.axZ : Math.cos(nd.angle);
        const pxX = gs ? gs.pxX : -axZ;
        const pxZ = gs ? gs.pxZ : axX;

        const clipMinX = Math.max(minX - haloM, nd.x - rB);
        const clipMaxX = Math.min(maxX + haloM, nd.x + rB);
        const clipMinZ = Math.max(minZ - haloM, nd.z - rB);
        const clipMaxZ = Math.min(maxZ + haloM, nd.z + rB);
        if (clipMinX >= clipMaxX || clipMinZ >= clipMaxZ) continue;

        let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
        for (const cxPt of [clipMinX, clipMaxX]) {
          for (const czPt of [clipMinZ, clipMaxZ]) {
            const dx = cxPt - nd.x;
            const dz = czPt - nd.z;
            const u = dx * axX + dz * axZ;
            const v = dx * pxX + dz * pxZ;
            if (u < uMin) uMin = u;
            if (u > uMax) uMax = u;
            if (v < vMin) vMin = v;
            if (v > vMax) vMax = v;
          }
        }
        uMin = Math.max(-rB, uMin);
        uMax = Math.min(rB, uMax);
        vMin = Math.max(-rB, vMin);
        vMax = Math.min(rB, vMax);

        let uList, vPosList, vNegList, artUSet, artMSet;
        if (gs) {
          ({ uList, vPosList, vNegList, artUSet, artMSet } = gs);
        } else {
          const flankBase = nd.nodeType === 'main_city' ? 24 : 16;
          uList = [];
          for (let iu = Math.floor(-rB / STEP_U_M); iu <= Math.ceil(rB / STEP_U_M); iu++) uList.push(iu * STEP_U_M);
          vPosList = [];
          vNegList = [];
          for (let m = 0; flankBase + m * STEP_V_M <= rB + 20; m++) {
            vPosList.push(flankBase + m * STEP_V_M);
            vNegList.push(-(flankBase + m * STEP_V_M));
          }
          artUSet = new Set();
          artMSet = new Set();
        }

        // 2a. Parallel block streets (strictly straight along corridor axis, skipping m already laid as macro boulevards)
        for (const vArr of [vPosList, vNegList]) {
          for (let m = 1; m < vArr.length; m++) {
            if (artMSet.has(m)) continue;
            const vOff = vArr[m];
            if (vOff < vMin - 12 || vOff > vMax + 12) continue;
            for (let j = 0; j < uList.length - 1; j++) {
              const u0 = uList[j];
              const u1 = uList[j + 1];
              if (u1 < uMin - 12 || u0 > uMax + 12) continue;
              const x0 = nd.x + axX * u0 + pxX * vOff;
              const z0 = nd.z + axZ * u0 + pxZ * vOff;
              const x1 = nd.x + axX * u1 + pxX * vOff;
              const z1 = nd.z + axZ * u1 + pxZ * vOff;
              const mx = (x0 + x1) * 0.5;
              const mz = (z0 + z1) * 0.5;
              if (mx < minX - haloM || mx > maxX + haloM || mz < minZ - haloM || mz > maxZ + haloM) continue;
              if (!belongsToDistrict(nd, mx, mz) || !belongsToDistrict(nd, x0, z0) || !belongsToDistrict(nd, x1, z1)) continue;
              localGraph.addSegment(x0, z0, x1, z1, {
                isArterial: false,
                kind: 'local_block',
                stationId: nd.id,
                stopAtFirstHit: false,
                snapEndRadiusM: 10.0,
                allowLateralSnap: false,
                minLenM: 12.0,
                isSubSegAllowed: (ax, az, bx, bz) => isValidDistrictSeg(ax, az, bx, bz, false, refElev)
              });
            }
          }
        }

        // 2b. Perpendicular cross-streets (starting at exact outer edge vArr[0] of station_loop — NEVER inside plaza!)
        for (let j = 0; j < uList.length; j++) {
          const uOff = uList[j];
          if (uOff < uMin - 12 || uOff > uMax + 12) continue;
          if (gs && gs.hasMacroGrid && artUSet.has(Math.round(uOff * 10))) continue;
          for (const vArr of [vPosList, vNegList]) {
            for (let m = 0; m < vArr.length - 1; m++) {
              const v0 = vArr[m];
              const v1 = vArr[m + 1];
              const vLo = Math.min(v0, v1);
              const vHi = Math.max(v0, v1);
              if (vHi < vMin - 12 || vLo > vMax + 12) continue;
              const x0 = nd.x + axX * uOff + pxX * v0;
              const z0 = nd.z + axZ * uOff + pxZ * v0;
              const x1 = nd.x + axX * uOff + pxX * v1;
              const z1 = nd.z + axZ * uOff + pxZ * v1;
              const mx = (x0 + x1) * 0.5;
              const mz = (z0 + z1) * 0.5;
              if (mx < minX - haloM || mx > maxX + haloM || mz < minZ - haloM || mz > maxZ + haloM) continue;
              if (!belongsToDistrict(nd, mx, mz) || !belongsToDistrict(nd, x0, z0) || !belongsToDistrict(nd, x1, z1)) continue;
              localGraph.addSegment(x0, z0, x1, z1, {
                isArterial: false,
                kind: 'local_cross',
                stationId: nd.id,
                stopAtFirstHit: false,
                snapEndRadiusM: 10.0,
                allowLateralSnap: false,
                minLenM: 12.0,
                isSubSegAllowed: (ax, az, bx, bz) => isValidDistrictSeg(ax, az, bx, bz, false, refElev)
              });
            }
          }
        }
      }

      // 3. Countryside & Farmland Local Roads across buildable lowland plains in this chunk
      const ic0 = Math.max(0, Math.floor((minX - haloM - rOriginX) / ruralCellM));
      const ic1 = Math.min(rCols, Math.ceil((maxX + haloM - rOriginX) / ruralCellM));
      const ir0 = Math.max(0, Math.floor((minZ - haloM - rOriginZ) / ruralCellM));
      const ir1 = Math.min(rRows, Math.ceil((maxZ + haloM - rOriginZ) / ruralCellM));

      const tryAddChunkRuralEdge = (pA, pB) => {
        const mx = (pA.x + pB.x) * 0.5;
        const mz = (pA.z + pB.z) * 0.5;
        if (mx < minX - haloM || mx > maxX + haloM || mz < minZ - haloM || mz > maxZ + haloM) return;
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
            localGraph.addSegment(prevX, prevZ, nxPt, nzPt, {
              isArterial: false,
              kind: 'rural_road',
              snapEndRadiusM: 18.0,
              allowLateralSnap: true,
              minLenM: 14.0,
              isSubSegAllowed: (ax, az, bx, bz) => isValidDistrictSeg(ax, az, bx, bz, false, 140)
            });
          }
          prevX = nxPt;
          prevZ = nzPt;
        }
      };

      for (let ir = ir0; ir <= ir1; ir++) {
        for (let ic = ic0; ic <= ic1; ic++) {
          const p = ruralVertex(ic, ir);
          if (ic < rCols) tryAddChunkRuralEdge(p, ruralVertex(ic + 1, ir));
          if (ir < rRows) tryAddChunkRuralEdge(p, ruralVertex(ic, ir + 1));
        }
      }

      const canLocalBridge = (ax, az, bx, bz) => isValidDistrictSeg(ax, az, bx, bz, false, 240);
      localGraph.stitchDeadEnds(74, canLocalBridge, { allowOrthogonal: true });
      localGraph.stitchDeadEnds(74, canLocalBridge, { allowOrthogonal: true });
      localGraph.pruneDanglingStubs(
        148,
        7,
        (leafNd) => leafNd.x < minX - 80 || leafNd.x > maxX + 80 || leafNd.z < minZ - 80 || leafNd.z > maxZ + 80
      );

      // Extract local streets, then run SSOT `planarizeRoadSegments` across [nearAvenues + groundHighways + haloLocalStreets]
      // so building OBB placement checks 100% the EXACT finalized 3D road segments, bellmouths, and circular bends!
      const chunkLocalStreets = [];
      const haloLocalStreets = [];
      for (let i = 0; i < localGraph.edges.length; i++) {
        const e = localGraph.edges[i];
        if (!e.active || e.isArterial) continue;
        const a = localGraph.nodes[e.u];
        const b = localGraph.nodes[e.v];
        const seg = {
          x0: a.x,
          z0: a.z,
          x1: b.x,
          z1: b.z,
          isArterial: false,
          halfW: 3.4,
          tier: 1.0,
          kind: e.kind,
          stationId: e.stationId,
          minX: Math.min(a.x, b.x),
          maxX: Math.max(a.x, b.x),
          minZ: Math.min(a.z, b.z),
          maxZ: Math.max(a.z, b.z),
          streetHalfPlus1: 4.5
        };
        haloLocalStreets.push(seg);
        const mx = (a.x + b.x) * 0.5;
        const mz = (a.z + b.z) * 0.5;
        if (mx >= minX && mx < maxX && mz >= minZ && mz < maxZ) {
          chunkLocalStreets.push(seg);
        }
      }

      const combinedForPlanar = [];
      for (let i = 0; i < nearAvenues.length; i++) {
        const av = nearAvenues[i];
        combinedForPlanar.push({ x0: av.x0, z0: av.z0, x1: av.x1, z1: av.z1, tier: 2.0 });
      }
      for (const idx of seenHwy) {
        const h = allHwySegs[idx];
        if (h.isBridge) continue;
        if (h.maxX < minX - haloM || h.minX > maxX + haloM || h.maxZ < minZ - haloM || h.minZ > maxZ + haloM) continue;
        combinedForPlanar.push({
          x0: h.x0, z0: h.z0, x1: h.x1, z1: h.z1, tier: 3.0,
          keepEnd0: Boolean(h.keepEnd0), keepEnd1: Boolean(h.keepEnd1)
        });
      }
      for (let i = 0; i < haloLocalStreets.length; i++) {
        const ls = haloLocalStreets[i];
        combinedForPlanar.push({ x0: ls.x0, z0: ls.z0, x1: ls.x1, z1: ls.z1, tier: 1.0 });
      }

      const planar = planarizeRoadSegments(combinedForPlanar, { minX, minZ, maxX, maxZ });
      const pNodes = planar.nodes;
      const pEdges = planar.edges;
      const allChunkRoads = [];
      const chunkJunctionNodes = [];

      for (let i = 0; i < pEdges.length; i++) {
        const e = pEdges[i];
        if (!e.active) continue;
        const a = pNodes[e.u];
        const b = pNodes[e.v];
        allChunkRoads.push({
          x0: a.x,
          z0: a.z,
          x1: b.x,
          z1: b.z,
          isArterial: e.tier >= 1.5,
          halfW: e.totalHalfW,
          minX: Math.min(a.x, b.x),
          maxX: Math.max(a.x, b.x),
          minZ: Math.min(a.z, b.z),
          maxZ: Math.max(a.z, b.z),
          streetHalfPlus1: e.totalHalfW + 1.2
        });
      }

      for (let i = 0; i < pNodes.length; i++) {
        const nd = pNodes[i];
        if (!nd.active || nd.arms.length < 2) continue;
        let maxHW = 3.4;
        for (const eid of nd.arms) {
          const e = pEdges[eid];
          if (e && e.active && e.totalHalfW > maxHW) maxHW = e.totalHalfW;
        }
        if (nd.arms.length === 2) {
          const e0 = pEdges[nd.arms[0]], e1 = pEdges[nd.arms[1]];
          if (!e0?.active || !e1?.active) continue;
          const o0 = pNodes[e0.u === nd.id ? e0.v : e0.u];
          const o1 = pNodes[e1.u === nd.id ? e1.v : e1.u];
          const l0 = Math.hypot(o0.x - nd.x, o0.z - nd.z) || 1;
          const l1 = Math.hypot(o1.x - nd.x, o1.z - nd.z) || 1;
          const u0x = (o0.x - nd.x) / l0, u0z = (o0.z - nd.z) / l0;
          const u1x = (o1.x - nd.x) / l1, u1z = (o1.z - nd.z) / l1;
          const insideGap = Math.acos(Math.max(-0.999, Math.min(0.999, u0x * u1x + u0z * u1z)));
          const turn = Math.PI - insideGap;
          if (turn <= 0.14) continue;
          chunkJunctionNodes.push({ x: nd.x, z: nd.z, clearR: maxHW * 1.35 + 1.8 });
          const bisL = Math.hypot(u0x + u1x, u0z + u1z);
          if (bisL > 1e-4) {
            const bxu = (u0x + u1x) / bisL, bzu = (u0z + u1z) / bisL;
            const tanHalf = Math.max(0.14, Math.min(14.5, Math.tan(Math.max(0.24, insideGap) * 0.5)));
            const dBend = Math.min(Math.min(l0, l1) * 0.48, (maxHW + 2.6) / tanHalf);
            const Rc = dBend * tanHalf;
            const distO = Math.hypot(dBend, Rc);
            const ox = nd.x + bxu * distO, oz = nd.z + bzu * distO;
            const t0x = nd.x + u0x * dBend, t0z = nd.z + u0z * dBend;
            const t1x = nd.x + u1x * dBend, t1z = nd.z + u1z * dBend;
            const a0 = Math.atan2(t0z - oz, t0x - ox);
            let da = Math.atan2(t1z - oz, t1x - ox) - a0;
            while (da > Math.PI) da -= Math.PI * 2;
            while (da < -Math.PI) da += Math.PI * 2;
            for (const tau of [0.25, 0.5, 0.75]) {
              const ang = a0 + da * tau;
              chunkJunctionNodes.push({
                x: ox + Math.cos(ang) * Rc,
                z: oz + Math.sin(ang) * Rc,
                clearR: maxHW * 1.22 + 1.8
              });
            }
          }
        } else {
          chunkJunctionNodes.push({ x: nd.x, z: nd.z, clearR: maxHW * 1.65 + 2.3 });
          const armDirs = nd.arms.map((eid) => {
            const e = pEdges[eid];
            const on = pNodes[e.u === nd.id ? e.v : e.u];
            return Math.atan2(on.z - nd.z, on.x - nd.x);
          }).sort((a, b) => a - b);
          for (let k = 0; k < armDirs.length; k++) {
            const aCur = armDirs[k];
            const aNxt = armDirs[(k + 1) % armDirs.length];
            let gap = (aNxt - aCur) % (Math.PI * 2);
            if (gap <= 0) gap += Math.PI * 2;
            if (gap < 1.45) {
              const midA = aCur + gap * 0.5;
              const shift = Math.min(maxHW * 1.65, maxHW / Math.max(0.28, Math.sin(gap * 0.5)) * 0.58);
              chunkJunctionNodes.push({
                x: nd.x + Math.cos(midA) * shift,
                z: nd.z + Math.sin(midA) * shift,
                clearR: maxHW * 1.40 + 1.9
              });
            }
          }
        }
      }

      loadedStats.roadChunks++;
      loadedStats.localStreets += chunkLocalStreets.length;

      const roadRes = {
        empty: false,
        minX,
        maxX,
        minZ,
        maxZ,
        localStreets: chunkLocalStreets,
        haloLocalStreets,
        allChunkRoads,
        chunkJunctionNodes,
        nearAvenues,
        chunkNodes,
        cRng
      };
      chunkRoadCache.set(chunkKey, roadRes);
      return roadRes;
    };

    const ensureChunkRawBuildingsAndTrees = (chunkCx, chunkCz, chunkSizeM = 5000) => {
      const chunkKey = makeChunkCacheKey(worldCacheVersion, chunkSizeM, chunkCx, chunkCz);
      if (chunkRawBldgCache.has(chunkKey)) return chunkRawBldgCache.get(chunkKey);

      const roadState = ensureChunkRoads(chunkCx, chunkCz, chunkSizeM);
      if (roadState.empty) {
        const emptyBldg = { buildings: [], trees: [] };
        chunkRawBldgCache.set(chunkKey, emptyBldg);
        return emptyBldg;
      }

      const {
        minX,
        maxX,
        minZ,
        maxZ,
        localStreets: chunkLocalStreets,
        allChunkRoads,
        chunkJunctionNodes = [],
        nearAvenues,
        chunkNodes,
        cRng
      } = roadState;

      // 4. Populate Street-Fronting Buildings STRICTLY AFTER Roads, checking exact rotated OBB against ALL roads & bellmouth intersections!
      const cSegCellM = 90;
      const cSegHash = new Map();
      for (let si = 0; si < allChunkRoads.length; si++) {
        const s = allChunkRoads[si];
        const sc0 = Math.floor((s.minX - 18) / cSegCellM);
        const sc1 = Math.floor((s.maxX + 18) / cSegCellM);
        const sr0 = Math.floor((s.minZ - 18) / cSegCellM);
        const sr1 = Math.floor((s.maxZ + 18) / cSegCellM);
        for (let cx = sc0; cx <= sc1; cx++) {
          for (let cz = sr0; cz <= sr1; cz++) {
            const k = packGridKey(cx, cz);
            let bkt = cSegHash.get(k);
            if (!bkt) {
              bkt = [];
              cSegHash.set(k, bkt);
            }
            bkt.push(si);
          }
        }
      }

      const cJuncHash = new Map();
      for (let ji = 0; ji < chunkJunctionNodes.length; ji++) {
        const jn = chunkJunctionNodes[ji];
        const k = packGridKey(Math.floor(jn.x / cSegCellM), Math.floor(jn.z / cSegCellM));
        let bkt = cJuncHash.get(k);
        if (!bkt) {
          bkt = [];
          cJuncHash.set(k, bkt);
        }
        bkt.push(ji);
      }

      const isClearOfChunkStreets = (px, pz, bldgRadM) => {
        const pad = bldgRadM + 8.0;
        const sc0 = Math.floor((px - pad) / cSegCellM);
        const sc1 = Math.floor((px + pad) / cSegCellM);
        const sr0 = Math.floor((pz - pad) / cSegCellM);
        const sr1 = Math.floor((pz + pad) / cSegCellM);
        for (let cx = sc0; cx <= sc1; cx++) {
          for (let cz = sr0; cz <= sr1; cz++) {
            const bkt = cSegHash.get(packGridKey(cx, cz));
            if (!bkt) continue;
            for (let i = 0; i < bkt.length; i++) {
              const s = allChunkRoads[bkt[i]];
              const thresh = s.streetHalfPlus1 + bldgRadM;
              if (px < s.minX - thresh || px > s.maxX + thresh || pz < s.minZ - thresh || pz > s.maxZ + thresh) continue;
              if (pointToSegDistSq(px, pz, s.x0, s.z0, s.x1, s.z1) < thresh * thresh) return false;
            }
          }
        }
        return true;
      };

      const isObbClearOfChunkRoadsAndBellmouths = (bx, bz, w, d, angle = 0) => {
        const sa = Math.sin(angle);
        const ca = Math.cos(angle);
        const hw = w * 0.5 + 1.15;
        const hd = d * 0.5 + 1.15;
        const reach = Math.hypot(hw, hd) + 18.0;
        const sc0 = Math.floor((bx - reach) / cSegCellM);
        const sc1 = Math.floor((bx + reach) / cSegCellM);
        const sr0 = Math.floor((bz - reach) / cSegCellM);
        const sr1 = Math.floor((bz + reach) / cSegCellM);
        for (let cx = sc0; cx <= sc1; cx++) {
          for (let cz = sr0; cz <= sr1; cz++) {
            const bkt = cSegHash.get(packGridKey(cx, cz));
            if (bkt) {
              for (let i = 0; i < bkt.length; i++) {
                const s = allChunkRoads[bkt[i]];
                const req = s.halfW || (s.isArterial ? 5.6 : 3.4);
                if (bx < s.minX - reach || bx > s.maxX + reach || bz < s.minZ - reach || bz > s.maxZ + reach) continue;
                if (obbToSegDist(bx, bz, hw, hd, sa, ca, s.x0, s.z0, s.x1, s.z1) < req) return false;
              }
            }
            const jbkt = cJuncHash.get(packGridKey(cx, cz));
            if (jbkt) {
              for (let i = 0; i < jbkt.length; i++) {
                const jn = chunkJunctionNodes[jbkt[i]];
                const dx = jn.x - bx;
                const dz = jn.z - bz;
                if (Math.abs(dx) > reach || Math.abs(dz) > reach) continue;
                const eu = Math.max(0, Math.abs(dx * sa + dz * ca) - w * 0.5);
                const ev = Math.max(0, Math.abs(-dx * ca + dz * sa) - d * 0.5);
                if (eu * eu + ev * ev < jn.clearR * jn.clearR) return false;
              }
            }
          }
        }
        return true;
      };

      const nearbyMacroBuildings = [];
      for (let i = 0; i < buildings.length; i++) {
        const mb = buildings[i];
        if (mb.category === 'pier') continue;
        if (mb.x >= minX - 90 && mb.x <= maxX + 90 && mb.z >= minZ - 90 && mb.z <= maxZ + 90) {
          nearbyMacroBuildings.push(mb);
        }
      }

      const chunkBuildings = [];
      const chunkPlacement = createBuildingPlacementEngine({
        source: 'chunk',
        mode: 'exact',
        cellSizeM: bldgCellM,
        bounds: { minX, maxX, minZ, maxZ },
        isInsideAnyPlaza,
        isPointClearOfRails,
        isPointClearOfStationBoxes,
        isPointClearOfHighways,
        isObbClearOfRoads: isObbClearOfChunkRoadsAndBellmouths,
        seedBuildings: nearbyMacroBuildings,
        outputList: chunkBuildings
      });

      const frontingSegments = [];
      for (let i = 0; i < nearAvenues.length; i++) {
        const av = nearAvenues[i];
        const mx = (av.x0 + av.x1) * 0.5;
        const mz = (av.z0 + av.z1) * 0.5;
        if (mx >= minX - 28 && mx <= maxX + 28 && mz >= minZ - 28 && mz <= maxZ + 28) {
          frontingSegments.push(av);
        }
      }
      for (let i = 0; i < chunkLocalStreets.length; i++) {
        frontingSegments.push(chunkLocalStreets[i]);
      }

      populateStrictTwoTierBuildings({
        segments: frontingSegments,
        terrain: this.terrain,
        evaluateTodAtPoint,
        canPlaceBuilding: chunkPlacement.canPlaceBuilding,
        registerBuilding: chunkPlacement.registerBuilding,
        rng: cRng,
        sourceKey: `chunk_${chunkCx}_${chunkCz}`
      });

      // 5. Woodland & Lush CityRT Urban Boulevard / Street / Pocket-Park Trees for this chunk
      const chunkTrees = [];
      const isClearOfChunkBldgs = (px, pz, padM) => chunkPlacement.isPointClearOfBuildings(px, pz, padM);

      const isClearOfCarriageways = (px, pz, marginM = 0.2) => {
        const pad = marginM + 7.0;
        const sc0 = Math.floor((px - pad) / cSegCellM);
        const sc1 = Math.floor((px + pad) / cSegCellM);
        const sr0 = Math.floor((pz - pad) / cSegCellM);
        const sr1 = Math.floor((pz + pad) / cSegCellM);
        for (let cx = sc0; cx <= sc1; cx++) {
          for (let cz = sr0; cz <= sr1; cz++) {
            const bkt = cSegHash.get(packGridKey(cx, cz));
            if (!bkt) continue;
            for (let i = 0; i < bkt.length; i++) {
              const s = allChunkRoads[bkt[i]];
              const asphHalf = (s.isArterial ? 4.4 : 2.6) + marginM;
              if (px < s.minX - asphHalf || px > s.maxX + asphHalf || pz < s.minZ - asphHalf || pz > s.maxZ + asphHalf) continue;
              if (pointToSegDistSq(px, pz, s.x0, s.z0, s.x1, s.z1) < asphHalf * asphHalf) return false;
            }
          }
        }
        return true;
      };

      const wMinX = Math.max(minX, -halfWM + 300);
      const wMaxX = Math.min(maxX, halfWM - 300);
      const wMinZ = Math.max(minZ, -halfHM + 300);
      const wMaxZ = Math.min(maxZ, halfHM - 300);
      if (wMaxX > wMinX && wMaxZ > wMinZ) {
        const areaKm2 = ((wMaxX - wMinX) * (wMaxZ - wMinZ)) / 1e6;
        const targetChunkWoodland = Math.min(1350, Math.round(areaKm2 * 13));
        let attempts = 0;
        const maxAttempts = targetChunkWoodland * 6;
        while (chunkTrees.length < targetChunkWoodland && attempts < maxAttempts) {
          attempts++;
          const wx = wMinX + cRng() * (wMaxX - wMinX);
          const wz = wMinZ + cRng() * (wMaxZ - wMinZ);
          const h = this.terrain.sampleElevationWorld(wx, wz);
          if (h < 2.5 || h > 940) continue;
          const dens = forestDensity(wx, wz, h);
          if (cRng() > dens * 0.96 + 0.018) continue;
          if (this.terrain.sampleRiverWorld(wx, wz) > 0.2) continue;
          if (evaluateTodAtPoint(wx, wz)) continue;
          if (!isPointClearOfRails(wx, wz, 16) || !isPointClearOfHighways(wx, wz, 16)) continue;
          if (!isClearOfChunkStreets(wx, wz, 4.5)) continue;

          const coniferP = Math.min(0.92, Math.max(0.08, (h - 120) / 420));
          chunkTrees.push({
            x: wx,
            z: wz,
            y: h,
            scale: 0.78 + cRng() * 0.62,
            kind: cRng() < coniferP ? 'conifer' : 'broadleaf',
            tone: cRng() * 0.78
          });
        }
      }

      let urbanTreesAdded = 0;
      const maxChunkUrbanTrees = 2800;
      // 5a. Arterial Avenue Boulevard Trees inside TOD urban districts (olive/emerald + ~18% sakura cherry-blossom boulevards)
      for (let ai = 0; ai < nearAvenues.length && urbanTreesAdded < 1850; ai++) {
        const seg = nearAvenues[ai];
        const mx = (seg.x0 + seg.x1) * 0.5;
        const mz = (seg.z0 + seg.z1) * 0.5;
        if (mx < minX || mx >= maxX || mz < minZ || mz >= maxZ) continue;
        if (!evaluateTodAtPoint(mx, mz)) continue;
        const dx = seg.x1 - seg.x0;
        const dz = seg.z1 - seg.z0;
        const len = Math.hypot(dx, dz);
        if (len < 16) continue;
        const nx = -dz / len;
        const nz = dx / len;
        const isSakuraAvenue = ((ai * 5 + Math.abs(chunkCx * 3 + chunkCz * 7)) % 6) === 0;
        const count = Math.max(1, Math.floor(len / 17));
        for (let k = 0; k < count && urbanTreesAdded < 1850; k++) {
          const t = (k + 0.5) / count;
          const bx = seg.x0 + dx * t;
          const bz = seg.z0 + dz * t;
          const distEndM = Math.min(t * len, (1 - t) * len);
          if (len >= 24 && distEndM < 6.8) continue;
          for (const side of [1, -1]) {
            const tx = bx + nx * side * 6.3;
            const tz = bz + nz * side * 6.3;
            if (tx < minX || tx >= maxX || tz < minZ || tz >= maxZ) continue;
            const h = this.terrain.sampleElevationWorld(tx, tz);
            if (h < 1.8 || h > 520 || this.terrain.sampleRiverWorld(tx, tz) > 0.22) continue;
            if (!isPointClearOfRails(tx, tz, 6.8) || !isPointClearOfStationBoxes(tx, tz, 4.2)) continue;
            if (!isPointClearOfHighways(tx, tz, 11.5)) continue;
            if (!isClearOfCarriageways(tx, tz, 0.7)) continue;
            if (!isClearOfChunkBldgs(tx, tz, 0.55)) continue;
            chunkTrees.push({
              x: tx,
              z: tz,
              y: h,
              scale: 0.74 + cRng() * 0.32,
              kind: 'broadleaf',
              tone: isSakuraAvenue ? (0.88 + cRng() * 0.11) : (0.10 + cRng() * 0.66)
            });
            urbanTreesAdded++;
          }
        }
      }

      // 5b. Local Urban Street & Block Courtyard Trees
      for (let li = 0; li < chunkLocalStreets.length && urbanTreesAdded < 2450; li += 2) {
        const seg = chunkLocalStreets[li];
        const dx = seg.x1 - seg.x0;
        const dz = seg.z1 - seg.z0;
        const len = Math.hypot(dx, dz);
        if (len < 24) continue;
        const nx = -dz / len;
        const nz = dx / len;
        const isSakuraStreet = ((li * 3 + Math.abs(chunkCx + chunkCz * 5)) % 7) === 0;
        const count = Math.min(4, Math.floor(len / 24));
        for (let k = 0; k < count && urbanTreesAdded < 1950; k++) {
          const t = (k + 0.5) / count;
          if (Math.min(t * len, (1 - t) * len) < 7.0) continue;
          const side = ((k + li) & 1) === 0 ? 1 : -1;
          const tx = seg.x0 + dx * t + nx * side * 4.2;
          const tz = seg.z0 + dz * t + nz * side * 4.2;
          if (tx < minX || tx >= maxX || tz < minZ || tz >= maxZ) continue;
          const h = this.terrain.sampleElevationWorld(tx, tz);
          if (h < 1.8 || h > 520 || this.terrain.sampleRiverWorld(tx, tz) > 0.22) continue;
          if (!isPointClearOfRails(tx, tz, 8.0) || !isPointClearOfStationBoxes(tx, tz, 5.0)) continue;
          if (!isPointClearOfHighways(tx, tz, 12.0)) continue;
          if (!isClearOfCarriageways(tx, tz, 0.7)) continue;
          if (!isClearOfChunkBldgs(tx, tz, 0.65)) continue;
          chunkTrees.push({
            x: tx,
            z: tz,
            y: h,
            scale: 0.66 + cRng() * 0.28,
            kind: 'broadleaf',
            tone: isSakuraStreet ? (0.88 + cRng() * 0.11) : (0.12 + cRng() * 0.64)
          });
          urbanTreesAdded++;
        }
      }

      // 5c. Urban Pocket-Park & Courtyard Trees inside Station Districts
      for (let ni = 0; ni < chunkNodes.length && urbanTreesAdded < maxChunkUrbanTrees; ni++) {
        const nd = chunkNodes[ni];
        const tries = nd.nodeType === 'main_city' ? 220 : 95;
        for (let t = 0; t < tries && urbanTreesAdded < maxChunkUrbanTrees; t++) {
          const ang = cRng() * Math.PI * 2;
          const rad = Math.sqrt(cRng()) * nd.catchR;
          const tx = nd.x + Math.cos(ang) * rad;
          const tz = nd.z + Math.sin(ang) * rad;
          if (tx < minX || tx >= maxX || tz < minZ || tz >= maxZ) continue;
          const h = this.terrain.sampleElevationWorld(tx, tz);
          if (h < 1.8 || h > 520 || this.terrain.sampleRiverWorld(tx, tz) > 0.22) continue;
          if (!isPointClearOfRails(tx, tz, 9.0) || !isPointClearOfStationBoxes(tx, tz, 6.0)) continue;
          if (!isPointClearOfHighways(tx, tz, 13.0)) continue;
          if (!isClearOfCarriageways(tx, tz, 1.5)) continue;
          if (!isClearOfChunkBldgs(tx, tz, 1.4)) continue;
          const isConif = cRng() < 0.14;
          chunkTrees.push({
            x: tx,
            z: tz,
            y: h,
            scale: 0.72 + cRng() * 0.42,
            kind: isConif ? 'conifer' : 'broadleaf',
            tone: (!isConif && cRng() < 0.16) ? (0.88 + cRng() * 0.11) : (cRng() * 0.76)
          });
          urbanTreesAdded++;
        }
      }

      for (let i = 0; i < chunkBuildings.length; i++) {
        // The placement grid is no longer consulted. Boundary resolution
        // derives its own outlines only for the narrow edge strip.
        delete chunkBuildings[i]._footRad;
        delete chunkBuildings[i]._footprint;
      }

      const rawRes = {
        buildings: chunkBuildings,
        trees: chunkTrees
      };
      chunkRawBldgCache.set(chunkKey, rawRes);
      return rawRes;
    };

    const ensureChunkBuildingsAndTrees = (chunkCx, chunkCz, chunkSizeM = 5000) => {
      const chunkKey = makeChunkCacheKey(worldCacheVersion, chunkSizeM, chunkCx, chunkCz);
      if (chunkBldgCache.has(chunkKey)) return chunkBldgCache.get(chunkKey);

      const ownRaw = ensureChunkRawBuildingsAndTrees(chunkCx, chunkCz, chunkSizeM);
      const minX = chunkCx * chunkSizeM;
      const maxX = minX + chunkSizeM;
      const minZ = chunkCz * chunkSizeM;
      const maxZ = minZ + chunkSizeM;
      const borderBandM = 80;

      // Determine which neighbor directions actually have own buildings near that edge/corner
      let nearNegX = false, nearPosX = false, nearNegZ = false, nearPosZ = false;
      for (let i = 0; i < ownRaw.buildings.length; i++) {
        const b = ownRaw.buildings[i];
        if (b.x - minX <= borderBandM) nearNegX = true;
        if (maxX - b.x <= borderBandM) nearPosX = true;
        if (b.z - minZ <= borderBandM) nearNegZ = true;
        if (maxZ - b.z <= borderBandM) nearPosZ = true;
      }

      let resolvedBuildings = ownRaw.buildings;
      if (nearNegX || nearPosX || nearNegZ || nearPosZ) {
        const resolved = resolveBoundaryCandidatesForChunk({
          cx: chunkCx,
          cz: chunkCz,
          chunkSizeM,
          borderBandM,
          defaultPadGapM: 2.0,
          getRawCandidatesForChunk: (ncx, ncz, sz) => {
            if (ncx === chunkCx && ncz === chunkCz) return ownRaw.buildings;
            const dx = ncx - chunkCx;
            const dz = ncz - chunkCz;
            if ((dx === -1 && !nearNegX) || (dx === 1 && !nearPosX)) return [];
            if ((dz === -1 && !nearNegZ) || (dz === 1 && !nearPosZ)) return [];
            return ensureChunkRawBuildingsAndTrees(ncx, ncz, sz).buildings;
          }
        });
        resolvedBuildings = resolved.buildings;
      }

      loadedStats.bldgChunks++;
      loadedStats.buildings += resolvedBuildings.length;
      loadedStats.trees += ownRaw.trees.length;

      const bldgRes = {
        buildings: resolvedBuildings,
        trees: ownRaw.trees
      };
      chunkBldgCache.set(chunkKey, bldgRes);
      return bldgRes;
    };

    const generateChunkDetail = (chunkCx, chunkCz, chunkSizeM = 5000) => {
      const r = ensureChunkRoads(chunkCx, chunkCz, chunkSizeM);
      const b = ensureChunkBuildingsAndTrees(chunkCx, chunkCz, chunkSizeM);
      return {
        localStreets: r.localStreets,
        buildings: b.buildings,
        trees: b.trees
      };
    };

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
      topologyReport,
      loadedStats,
      ensureChunkRoads,
      ensureChunkBuildingsAndTrees,
      generateChunkDetail
    };
  }

  _populateStrictTwoTierBuildings(allSegments, evaluateTodAtPoint, canPlaceBuilding, registerBuilding, rng) {
    return populateStrictTwoTierBuildings({
      segments: allSegments,
      terrain: this.terrain,
      evaluateTodAtPoint,
      canPlaceBuilding,
      registerBuilding,
      rng
    });
  }

  _placeTodCoreFunctionalAnchors(st, citySegments, todPois, canPlaceBuilding, registerBuilding, rng) {
    return placeTodCoreFunctionalAnchors({
      station: st,
      citySegments,
      todPois,
      terrain: this.terrain,
      canPlaceBuilding,
      registerBuilding,
      rng
    });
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

    // Prefer outer arterial boulevard perimeter (~136m+) so intercity highways don't plough raw A* steps into the station plaza
    for (const extraOff of [76, 18]) {
      for (const sign of [preferredSign, -preferredSign]) {
        const baseClear = sign > 0 ? stMeta.frontClearOff : stMeta.backClearOff;
        const off = extraOff > 40 ? Math.max(baseClear + extraOff, 136) : baseClear + extraOff;
        const ax = st.x + stMeta.nx * sign * off;
        const az = st.z + stMeta.nz * sign * off;
        if (this.terrain.sampleElevationWorld(ax, az) > 1.2 && this.terrain.sampleRiverWorld(ax, az) < 0.30) {
          return { x: ax, z: az };
        }
      }
    }
    return {
      x: st.x + stMeta.nx * preferredSign * (stMeta.frontClearOff + 24),
      z: st.z + stMeta.nz * preferredSign * (stMeta.frontClearOff + 24)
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

    const closestOnExistingHighways = (px, pz, existing) => {
      let best = null;
      let bestD2 = 52.0 * 52.0;
      for (let hi = 0; hi < existing.length; hi++) {
        const pts = existing[hi].points;
        if (!pts || pts.length < 4) continue;
        for (let i = 1; i < pts.length - 1; i++) {
          const p = pts[i];
          if (p.isBridge) continue;
          const d2 = (px - p.x) * (px - p.x) + (pz - p.z) * (pz - p.z);
          if (d2 <= bestD2) {
            bestD2 = d2;
            best = p;
          }
        }
        for (let i = 1; i < pts.length - 2; i++) {
          const a = pts[i], b = pts[i + 1];
          if (a.isBridge || b.isBridge) continue;
          const d2 = pointToSegDistSq(px, pz, a.x, a.z, b.x, b.z);
          if (d2 <= bestD2) {
            bestD2 = d2;
            const da = (px - a.x) * (px - a.x) + (pz - a.z) * (pz - a.z);
            const db = (px - b.x) * (px - b.x) + (pz - b.z) * (pz - b.z);
            best = da <= db ? a : b;
          }
        }
      }
      return best;
    };

    const highways = [];
    for (const edge of chosen) {
      const stA = stations[edge.u];
      const stB = stations[edge.v];
      const anchorA = this._pickForecourtAnchor(stA, stB, stationTrackDirs.get(stA.id));
      const anchorB = this._pickForecourtAnchor(stB, stA, stationTrackDirs.get(stB.id));
      const rawPts = this._findHighwayPath(anchorA, anchorB, sampleRailGrid);
      if (!rawPts || rawPts.length < 3) continue;

      // Decimate micro-steps (< 24m) so highway curves stay sweeping & clean
      const decimated = [rawPts[0]];
      for (let i = 1; i < rawPts.length - 1; i++) {
        const prev = decimated[decimated.length - 1];
        if (Math.hypot(rawPts[i].x - prev.x, rawPts[i].z - prev.z) >= 24.0) {
          decimated.push(rawPts[i]);
        }
      }
      decimated.push(rawPts[rawPts.length - 1]);
      if (decimated.length < 2) continue;

      // Partition ALL non-overlapping free runs across the entire route (not just prefix/suffix!),
      // so two highways NEVER ride side-by-side through a shared middle mountain pass or coastal strait!
      const hits = decimated.map(p => closestOnExistingHighways(p.x, p.z, highways));
      let idx = 0;
      while (idx < decimated.length) {
        while (idx < decimated.length && hits[idx] !== null) idx++;
        if (idx >= decimated.length) break;
        const runStart = idx;
        while (idx < decimated.length && hits[idx] === null) idx++;
        const runEnd = idx - 1;

        const startSnap = runStart > 0 ? hits[runStart - 1] : null;
        const endSnap = runEnd < decimated.length - 1 ? hits[runEnd + 1] : null;
        const pts = [];
        if (startSnap) pts.push({ ...startSnap });
        for (let i = runStart; i <= runEnd; i++) {
          const cur = decimated[i];
          if (pts.length > 0 && Math.hypot(cur.x - pts[pts.length - 1].x, cur.z - pts[pts.length - 1].z) < 12.0) continue;
          pts.push(cur);
        }
        if (endSnap) {
          if (pts.length > 0 && Math.hypot(endSnap.x - pts[pts.length - 1].x, endSnap.z - pts[pts.length - 1].z) < 12.0) {
            pts[pts.length - 1] = { ...endSnap };
          } else {
            pts.push({ ...endSnap });
          }
        }

        let runLenM = 0;
        for (let i = 0; i < pts.length - 1; i++) {
          runLenM += Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].z - pts[i].z);
        }
        const isTerminalRun = runStart === 0 || runEnd === decimated.length - 1;
        if (pts.length >= 2 && (isTerminalRun || runLenM >= 140)) {
          highways.push({
            from: startSnap ? null : stA.id,
            to: endSnap ? null : stB.id,
            points: pts
          });
          for (let i = 0; i < pts.length - 1; i++) {
            markGlobalSeg(pts[i].x, pts[i].z, pts[i + 1].x, pts[i + 1].z, 16, 2);
          }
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
