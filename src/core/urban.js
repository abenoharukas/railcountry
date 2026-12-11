// Japanese-Style Radial & Organic TOD (Transit-Oriented Development) Urban Generator
// - Zero rigid grid (告别田字格): Split north/south Ekimae forecourt arcs (clear of railway ROW)
//   -> meandering radial arterial spokes -> Y-fork dendritic branches -> same-side irregular ring
//   connectors -> organic winding back-alleys (路地) with strict non-overlap & T-junction snapping.
// - Strict 400m TOD Core around every railway station:
//   All high-rise towers, department stores/commercial complexes (商业), office towers (办公),
//   general hospitals (医院), fire stations (消防站), and civic halls (市役所) cluster inside r <= 400m.
// - Outside 400m: sharp drop to miscellaneous low-rise organic sprawl (detached houses, L-shaped homes,
//   roadside shophouses, small workshops/warehouses) growing naturally along streets & valleys.

import { createRNG, SimplexNoise2D } from './noise.js';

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

export const TOD_CORE_RADIUS_M = 400; // 400-meter Ekimae high-density TOD radius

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
  return Math.acos(cos); // [0, PI/2]
}

export class UrbanWorldGenerator {
  /**
   * @param {import('./terrain.js').TerrainSystem} terrain
   */
  constructor(terrain) {
    this.terrain = terrain;
  }

  generate(stations, railwayLines) {
    const rng = createRNG(this.terrain.seed + 6180);
    const streetNoise = new SimplexNoise2D(this.terrain.seed + 901);

    // Global 20m grid for railway right-of-way (1) & intercity highway clearance (2)
    const railCellM = 20;
    const railCols = Math.ceil(this.terrain.widthM / railCellM);
    const railRows = Math.ceil(this.terrain.heightM / railCellM);
    const railGrid = new Uint8Array(railCols * railRows);

    const markGlobal = (wx, wz, radM, val) => {
      const c0 = Math.floor((wx - radM + this.terrain.widthM * 0.5) / railCellM);
      const c1 = Math.floor((wx + radM + this.terrain.widthM * 0.5) / railCellM);
      const r0 = Math.floor((wz - radM + this.terrain.heightM * 0.5) / railCellM);
      const r1 = Math.floor((wz + radM + this.terrain.heightM * 0.5) / railCellM);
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
      const c = Math.floor((wx + this.terrain.widthM * 0.5) / railCellM);
      const r = Math.floor((wz + this.terrain.heightM * 0.5) / railCellM);
      if (c < 0 || c >= railCols || r < 0 || r >= railRows) return 0;
      return railGrid[r * railCols + c];
    };

    const isGlobalClear = (wx, wz, radM, allowHighwayNear = false) => {
      const c0 = Math.floor((wx - radM + this.terrain.widthM * 0.5) / railCellM);
      const c1 = Math.floor((wx + radM + this.terrain.widthM * 0.5) / railCellM);
      const r0 = Math.floor((wz - radM + this.terrain.heightM * 0.5) / railCellM);
      const r1 = Math.floor((wz + radM + this.terrain.heightM * 0.5) / railCellM);
      if (c0 < 1 || c1 >= railCols - 1 || r0 < 1 || r1 >= railRows - 1) return false;
      for (let r = r0; r <= r1; r++) {
        const rowOff = r * railCols;
        for (let c = c0; c <= c1; c++) {
          const v = railGrid[rowOff + c];
          if (v === 1) return false;
          if (!allowHighwayNear && v === 2) return false;
        }
      }
      return true;
    };

    // 1. Reserve exact railway track right-of-way (generous buffer so roads never ride on tracks)
    for (const line of railwayLines) {
      const rowHalfM = line.trackSpec.trackCount === 4 ? 32 : line.trackSpec.trackCount === 2 ? 24 : 18;
      for (let i = 0; i < line.stakes.length - 1; i++) {
        const a = line.stakes[i];
        const b = line.stakes[i + 1];
        markGlobalSeg(a.x, a.z, b.x, b.z, rowHalfM, 1);
      }
    }

    // 2. Determine railway track tangent at each station & place Station Platforms + Ekimae Terminal Building
    //    (Computed BEFORE highways so highways anchor to dry-land forecourt plazas outside platforms!)
    const stationStructures = [];
    const stationTrackDirs = new Map();
    const todCircles = [];
    const todPois = [];

    for (const st of stations) {
      let dirX = st.axisDirX;
      let dirZ = st.axisDirZ;
      if (dirX === undefined || dirZ === undefined) {
        dirX = 1;
        dirZ = 0;
        let bestLine = null;
        for (const l of railwayLines) {
          if (l.fromStation.id === st.id || l.toStation.id === st.id) {
            if (!bestLine || l.trackSpec.trackCount > bestLine.trackSpec.trackCount) {
              bestLine = l;
            }
          }
        }
        if (bestLine && bestLine.stakes.length >= 4) {
          if (bestLine.fromStation.id === st.id) {
            const s0 = bestLine.stakes[0];
            const s3 = bestLine.stakes[Math.min(4, bestLine.stakes.length - 1)];
            const len = Math.hypot(s3.x - s0.x, s3.z - s0.z) || 1;
            dirX = (s3.x - s0.x) / len;
            dirZ = (s3.z - s0.z) / len;
          } else {
            const n = bestLine.stakes.length;
            const sA = bestLine.stakes[Math.max(0, n - 5)];
            const sB = bestLine.stakes[n - 1];
            const len = Math.hypot(sB.x - sA.x, sB.z - sA.z) || 1;
            dirX = (sB.x - sA.x) / len;
            dirZ = (sB.z - sA.z) / len;
          }
        }
      }

      const angle = Math.atan2(dirX, dirZ);
      const isHub = st.tier === '特等枢纽';
      const isMajor = st.tier === '一等干线站';
      const platLenM = isHub ? 320 : isMajor ? 260 : 190;
      const platWidthM = isHub ? 56 : isMajor ? 42 : 28;
      const nx = -dirZ;
      const nz = dirX;

      stationStructures.push({
        kind: 'canopy',
        x: st.x,
        z: st.z,
        y: st.elevation,
        w: platWidthM,
        d: platLenM,
        h: isHub ? 22 : 14,
        angle,
        colorHex: 0xe3e9ef,
        isHighRise: false,
        stationId: st.id
      });

      // Reserve entire station platform canopy in global railGrid
      markGlobalSeg(
        st.x - dirX * (platLenM * 0.5),
        st.z - dirZ * (platLenM * 0.5),
        st.x + dirX * (platLenM * 0.5),
        st.z + dirZ * (platLenM * 0.5),
        platWidthM * 0.5 + 10,
        1
      );

      // Integrated Japanese Ekimae Station Department Store / Terminal Tower (駅ビル) right beside the tracks!
      const termW = isHub ? 52 : isMajor ? 42 : 30;
      const termD = isHub ? 145 : isMajor ? 110 : 76;
      const hallOff = platWidthM * 0.5 + termW * 0.5 + 8;
      const hx = st.x + nx * hallOff;
      const hz = st.z + nz * hallOff;
      let hasTerminal = false;
      if (this.terrain.sampleElevationWorld(hx, hz) > 1.0) {
        hasTerminal = true;
        stationStructures.push({
          kind: 'terminal',
          x: hx,
          z: hz,
          y: st.elevation,
          w: termW,
          d: termD,
          h: isHub ? 88 : isMajor ? 58 : 28,
          angle,
          colorHex: 0xd99b84,
          towerColorHex: 0xc4775c,
          isHighRise: isHub || isMajor,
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
      }

      // Forecourt boulevard radius stays strictly outside both platform canopy and Ekimae terminal building!
      const frontClearOff = hasTerminal ? hallOff + termW * 0.5 + 24 : platWidthM * 0.5 + 36;
      const backClearOff = platWidthM * 0.5 + 36;
      const rotaryR = Math.max(frontClearOff + 8, isHub ? 112 : isMajor ? 98 : 84);

      stationTrackDirs.set(st.id, {
        dirX,
        dirZ,
        nx,
        nz,
        angle,
        platLenM,
        platWidthM,
        frontClearOff,
        backClearOff,
        rotaryR
      });

      todCircles.push({
        stationId: st.id,
        stationName: st.name,
        x: st.x,
        z: st.z,
        radiusM: TOD_CORE_RADIUS_M
      });
    }

    // 3. Build Intercity Highways (旧街道 / 国道) anchored to Station Forecourts & avoiding Railway ROW!
    const highways = this._generateIntercityHighways(stations, stationTrackDirs, sampleRailGrid, markGlobalSeg);

    // 4. Grow Organic Radial + Split-Forecourt + Ring + Alleyway TOD Cities around every Station!
    const districts = [];
    const avenues = [];      // Radial arterial spokes, Ekimae forecourt arcs & 400m TOD ring
    const localStreets = []; // Irregular web connectors & winding back-alleys (路地)
    const buildings = [];

    // Reusable ultra-fine 6m local city grid (1200x1200 = 7.2km x 7.2km)
    // Values: 0=free, 1=railway/platform, 2=urban street, 3=building/terminal, 4=intercity highway
    const localCellM = 6;
    const localDim = 1200;
    const localHalfM = (localDim * localCellM) * 0.5;
    const localOcc = new Uint8Array(localDim * localDim);

    for (const st of stations) {
      localOcc.fill(0);
      const originX = st.x - localHalfM;
      const originZ = st.z - localHalfM;

      const setOccWorld = (wx, wz, radM, val) => {
        const c0 = Math.floor((wx - radM - originX) / localCellM);
        const c1 = Math.floor((wx + radM - originX) / localCellM);
        const r0 = Math.floor((wz - radM - originZ) / localCellM);
        const r1 = Math.floor((wz + radM - originZ) / localCellM);
        for (let r = Math.max(0, r0); r <= Math.min(localDim - 1, r1); r++) {
          const rowOff = r * localDim;
          for (let c = Math.max(0, c0); c <= Math.min(localDim - 1, c1); c++) {
            if (localOcc[rowOff + c] < val) localOcc[rowOff + c] = val;
          }
        }
      };

      const markSegmentOcc = (x0, z0, x1, z1, halfWidthM, val) => {
        const len = Math.hypot(x1 - x0, z1 - z0);
        const steps = Math.max(1, Math.ceil(len / 4));
        for (let i = 0; i <= steps; i++) {
          const t = i / steps;
          setOccWorld(x0 + (x1 - x0) * t, z0 + (z1 - z0) * t, halfWidthM, val);
        }
      };

      const markOrientedBoxOcc = (cx, cz, w, d, angle, padM, val) => {
        const ux = Math.sin(angle);
        const uz = Math.cos(angle);
        const rx = Math.cos(angle);
        const rz = -Math.sin(angle);
        const halfD = d * 0.5 + padM;
        const halfW = w * 0.5 + padM;
        const stepsD = Math.max(1, Math.ceil((halfD * 2) / 5));
        const stepsW = Math.max(1, Math.ceil((halfW * 2) / 5));
        for (let id = 0; id <= stepsD; id++) {
          const td = -halfD + (id / stepsD) * (halfD * 2);
          for (let iw = 0; iw <= stepsW; iw++) {
            const tw = -halfW + (iw / stepsW) * (halfW * 2);
            setOccWorld(cx + ux * td + rx * tw, cz + uz * td + rz * tw, 3.5, val);
          }
        }
      };

      const sampleLocalOcc = (wx, wz, radM = 0) => {
        const c0 = Math.floor((wx - radM - originX) / localCellM);
        const c1 = Math.floor((wx + radM - originX) / localCellM);
        const r0 = Math.floor((wz - radM - originZ) / localCellM);
        const r1 = Math.floor((wz + radM - originZ) / localCellM);
        if (c0 < 0 || c1 >= localDim || r0 < 0 || r1 >= localDim) return 0;
        let maxV = 0;
        for (let r = r0; r <= r1; r++) {
          const rowOff = r * localDim;
          for (let c = c0; c <= c1; c++) {
            const v = localOcc[rowOff + c];
            if (v > maxV) maxV = v;
          }
        }
        return maxV;
      };

      const hasLocalOccMatch = (wx, wz, radM, maskValA, maskValB = -1) => {
        const c0 = Math.floor((wx - radM - originX) / localCellM);
        const c1 = Math.floor((wx + radM - originX) / localCellM);
        const r0 = Math.floor((wz - radM - originZ) / localCellM);
        const r1 = Math.floor((wz + radM - originZ) / localCellM);
        if (c0 < 0 || c1 >= localDim || r0 < 0 || r1 >= localDim) return false;
        for (let r = r0; r <= r1; r++) {
          const rowOff = r * localDim;
          for (let c = c0; c <= c1; c++) {
            const v = localOcc[rowOff + c];
            if (v === maskValA || v === maskValB) return true;
          }
        }
        return false;
      };

      const checkBoxFree = (wx, wz, radiusM) => {
        const c0 = Math.floor((wx - radiusM - originX) / localCellM);
        const c1 = Math.floor((wx + radiusM - originX) / localCellM);
        const r0 = Math.floor((wz - radiusM - originZ) / localCellM);
        const r1 = Math.floor((wz + radiusM - originZ) / localCellM);
        if (c0 < 1 || c1 >= localDim - 1 || r0 < 1 || r1 >= localDim - 1) return false;
        for (let r = r0; r <= r1; r++) {
          const rowOff = r * localDim;
          for (let c = c0; c <= c1; c++) {
            if (localOcc[rowOff + c] !== 0) return false;
          }
        }
        return true;
      };

      const stMeta = stationTrackDirs.get(st.id);
      const { dirX, dirZ, nx, nz, angle: railAngle, rotaryR } = stMeta;
      const maxSprawlM = Math.min(3400, Math.max(950, 560 + Math.sqrt(st.populationWan) * 185));

      // Rasterize all nearby railway corridors (val=1) at crisp 6m resolution
      const bboxR = maxSprawlM + 400;
      for (const line of railwayLines) {
        const rowHalfM = line.trackSpec.trackCount === 4 ? 26 : line.trackSpec.trackCount === 2 ? 19 : 14;
        const stakes = line.stakes;
        for (let i = 0; i < stakes.length - 1; i++) {
          const a = stakes[i];
          const b = stakes[i + 1];
          if (
            Math.abs(a.x - st.x) > bboxR && Math.abs(b.x - st.x) > bboxR &&
            Math.abs(a.z - st.z) > bboxR && Math.abs(b.z - st.z) > bboxR
          ) continue;
          markSegmentOcc(a.x, a.z, b.x, b.z, rowHalfM, 1);
        }
      }

      // Rasterize all nearby station canopies & terminal buildings (val=3) at exact oriented-box precision
      for (const ss of stationStructures) {
        if (Math.hypot(ss.x - st.x, ss.z - st.z) > bboxR) continue;
        markOrientedBoxOcc(ss.x, ss.z, ss.w, ss.d, ss.angle, 8, 3);
      }

      // Collect nearby intercity highway segments & rasterize them (val=4) so urban streets never overlap them
      const nearbyHighwaySegs = [];
      for (const hwy of highways) {
        const pts = hwy.points;
        for (let i = 0; i < pts.length - 1; i++) {
          const a = pts[i];
          const b = pts[i + 1];
          if (
            Math.abs(a.x - st.x) > bboxR && Math.abs(b.x - st.x) > bboxR &&
            Math.abs(a.z - st.z) > bboxR && Math.abs(b.z - st.z) > bboxR
          ) continue;
          nearbyHighwaySegs.push({ x0: a.x, z0: a.z, x1: b.x, z1: b.z });
          markSegmentOcc(a.x, a.z, b.x, b.z, 13, 4);
        }
      }

      districts.push({
        x: st.x,
        z: st.z,
        radiusM: maxSprawlM,
        todRadiusM: TOD_CORE_RADIUS_M,
        stationId: st.id
      });

      const isBuildable = (wx, wz) => {
        const h = this.terrain.sampleElevationWorld(wx, wz);
        if (h < 1.4 || h > st.elevation + 165) return false;
        if (this.terrain.sampleRiverWorld(wx, wz) > 0.34) return false;
        const { c, r } = this.terrain.worldToGrid(wx, wz);
        return this.terrain.slope[this.terrain.idx(c, r)] < 72;
      };

      // Spatial hash for fast O(1) street-to-street non-overlap & T-junction snapping
      const segCellM = 110;
      const segHash = new Map();
      const citySegments = [];

      const hashKey = (cx, cz) => `${cx},${cz}`;
      const insertSegHash = (segIdx, seg) => {
        const minCx = Math.floor((Math.min(seg.x0, seg.x1) - 25) / segCellM);
        const maxCx = Math.floor((Math.max(seg.x0, seg.x1) + 25) / segCellM);
        const minCz = Math.floor((Math.min(seg.z0, seg.z1) - 25) / segCellM);
        const maxCz = Math.floor((Math.max(seg.z0, seg.z1) + 25) / segCellM);
        for (let cx = minCx; cx <= maxCx; cx++) {
          for (let cz = minCz; cz <= maxCz; cz++) {
            const k = hashKey(cx, cz);
            let bucket = segHash.get(k);
            if (!bucket) {
              bucket = [];
              segHash.set(k, bucket);
            }
            bucket.push(segIdx);
          }
        }
      };

      const queryNearbySegIndices = (x0, z0, x1, z1) => {
        const seen = new Set();
        const minCx = Math.floor((Math.min(x0, x1) - 28) / segCellM);
        const maxCx = Math.floor((Math.max(x0, x1) + 28) / segCellM);
        const minCz = Math.floor((Math.min(z0, z1) - 28) / segCellM);
        const maxCz = Math.floor((Math.max(z0, z1) + 28) / segCellM);
        for (let cx = minCx; cx <= maxCx; cx++) {
          for (let cz = minCz; cz <= maxCz; cz++) {
            const bucket = segHash.get(hashKey(cx, cz));
            if (bucket) {
              for (let i = 0; i < bucket.length; i++) seen.add(bucket[i]);
            }
          }
        }
        return seen;
      };

      const isSegClearOfRailAndTerminal = (x0, z0, x1, z1, padM) => {
        const len = Math.hypot(x1 - x0, z1 - z0);
        const steps = Math.max(2, Math.ceil(len / 8));
        for (let i = 0; i <= steps; i++) {
          const t = i / steps;
          const sx = x0 + (x1 - x0) * t;
          const sz = z0 + (z1 - z0) * t;
          if (hasLocalOccMatch(sx, sz, padM, 1, 3)) return false;
        }
        return true;
      };

      const isSegClearOfHighways = (x0, z0, x1, z1, padM) => {
        const dx = x1 - x0;
        const dz = z1 - z0;
        for (let i = 0; i < nearbyHighwaySegs.length; i++) {
          const h = nearbyHighwaySegs[i];
          if (
            Math.max(x0, x1) + padM < Math.min(h.x0, h.x1) ||
            Math.min(x0, x1) - padM > Math.max(h.x0, h.x1) ||
            Math.max(z0, z1) + padM < Math.min(h.z0, h.z1) ||
            Math.min(z0, z1) - padM > Math.max(h.z0, h.z1)
          ) continue;

          // Never cross or overlap an intercity highway at-grade
          if (segIntersect(x0, z0, x1, z1, h.x0, h.z0, h.x1, h.z1)) return false;
          const dMid = pointToSegDist((x0 + x1) * 0.5, (z0 + z1) * 0.5, h.x0, h.z0, h.x1, h.z1);
          const dEnd = pointToSegDist(x1, z1, h.x0, h.z0, h.x1, h.z1);
          if (dMid < padM || dEnd < padM * 0.85) return false;
          // Reject near-parallel running right beside a highway
          const ang = unsignedCrossingAngle(dx, dz, h.x1 - h.x0, h.z1 - h.z0);
          if (ang < 0.48 && pointToSegDist(x0, z0, h.x0, h.z0, h.x1, h.z1) < padM + 10) return false;
        }
        return true;
      };

      /**
       * Strict non-overlapping street placement with automatic clean T-junction snapping.
       * Returns { added: boolean, snapped: boolean, endX, endZ }
       */
      const addStreetSeg = (x0, z0, x1, z1, isArterial, kind = 'spoke', allowSnap = true) => {
        const origLen = Math.hypot(x1 - x0, z1 - z0);
        if (origLen < 12) return { added: false, snapped: false, endX: x1, endZ: z1 };
        if (!isBuildable(x0, z0) || !isBuildable(x1, z1) || !isBuildable((x0 + x1) * 0.5, (z0 + z1) * 0.5)) {
          return { added: false, snapped: false, endX: x1, endZ: z1 };
        }

        const railPad = isArterial ? 9 : 6;
        if (!isSegClearOfRailAndTerminal(x0, z0, x1, z1, railPad)) {
          return { added: false, snapped: false, endX: x1, endZ: z1 };
        }
        if (!isSegClearOfHighways(x0, z0, x1, z1, isArterial ? 20 : 16)) {
          return { added: false, snapped: false, endX: x1, endZ: z1 };
        }

        const dx = x1 - x0;
        const dz = z1 - z0;
        const nearby = queryNearbySegIndices(x0, z0, x1, z1);

        let finalX1 = x1;
        let finalZ1 = z1;
        let snapped = false;
        let bestSnapT = Infinity;

        // Pass 1: Check intersections & shared-endpoint acute angles
        for (const idx of nearby) {
          const o = citySegments[idx];
          const sharesStart =
            Math.hypot(x0 - o.x0, z0 - o.z0) < 3.0 ||
            Math.hypot(x0 - o.x1, z0 - o.z1) < 3.0 ||
            pointToSegDist(x0, z0, o.x0, o.z0, o.x1, o.z1) < 2.5;
          const sharesEnd =
            Math.hypot(x1 - o.x0, z1 - o.z0) < 3.0 ||
            Math.hypot(x1 - o.x1, z1 - o.z1) < 3.0;

          if (sharesStart) {
            // Prevent acute V-shaped double-roads sprouting from the same junction!
            const minAng = kind === 'rotary' ? 0.25 : 0.62; // >= 35.5 deg
            const ang = unsignedCrossingAngle(dx, dz, o.x1 - o.x0, o.z1 - o.z0);
            // Allow smooth continuation of a polyline (angle ~ 0 when continuing forward from endpoint),
            // but forbid folding back or acute double-branching!
            const atO0 = Math.hypot(x0 - o.x0, z0 - o.z0) < 3.0;
            const atO1 = Math.hypot(x0 - o.x1, z0 - o.z1) < 3.0;
            if (atO0 || atO1) {
              // Vector pointing AWAY from the shared vertex along `o`
              const ovx = atO0 ? o.x1 - o.x0 : o.x0 - o.x1;
              const ovz = atO0 ? o.z1 - o.z0 : o.z0 - o.z1;
              const dot = (dx * ovx + dz * ovz) / ((Math.hypot(dx, dz) || 1) * (Math.hypot(ovx, ovz) || 1));
              // dot > cos(36 deg) (~0.81) means both roads head in nearly the SAME direction from the vertex!
              if (dot > (kind === 'rotary' ? 0.96 : 0.80)) {
                return { added: false, snapped: false, endX: x1, endZ: z1 };
              }
            } else if (ang < minAng) {
              return { added: false, snapped: false, endX: x1, endZ: z1 };
            }
            continue;
          }

          if (sharesEnd) continue;

          const hit = segIntersect(x0, z0, finalX1, finalZ1, o.x0, o.z0, o.x1, o.z1);
          if (hit) {
            const ang = unsignedCrossingAngle(dx, dz, o.x1 - o.x0, o.z1 - o.z0);
            if (!allowSnap || ang < 0.62) {
              return { added: false, snapped: false, endX: x1, endZ: z1 };
            }
            if (hit.t < bestSnapT) {
              bestSnapT = hit.t;
              finalX1 = hit.x;
              finalZ1 = hit.z;
              snapped = true;
            }
          }
        }

        const finalLen = Math.hypot(finalX1 - x0, finalZ1 - z0);
        if (finalLen < 14) {
          return { added: false, snapped: false, endX: x1, endZ: z1 };
        }

        // Pass 2: Enforce minimum lateral clearance from non-connected streets (prevents parallel overlap!)
        const minClear = isArterial ? 20 : 14;
        for (const idx of nearby) {
          const o = citySegments[idx];
          const sharesStart =
            Math.hypot(x0 - o.x0, z0 - o.z0) < 3.0 ||
            Math.hypot(x0 - o.x1, z0 - o.z1) < 3.0 ||
            pointToSegDist(x0, z0, o.x0, o.z0, o.x1, o.z1) < 2.5;
          const sharesEnd =
            Math.hypot(finalX1 - o.x0, finalZ1 - o.z0) < 3.0 ||
            Math.hypot(finalX1 - o.x1, finalZ1 - o.z1) < 3.0 ||
            pointToSegDist(finalX1, finalZ1, o.x0, o.z0, o.x1, o.z1) < 2.5;
          if (sharesStart || sharesEnd) continue;

          const d25 = pointToSegDist(x0 + (finalX1 - x0) * 0.3, z0 + (finalZ1 - z0) * 0.3, o.x0, o.z0, o.x1, o.z1);
          const d50 = pointToSegDist(x0 + (finalX1 - x0) * 0.5, z0 + (finalZ1 - z0) * 0.5, o.x0, o.z0, o.x1, o.z1);
          const d75 = pointToSegDist(x0 + (finalX1 - x0) * 0.75, z0 + (finalZ1 - z0) * 0.75, o.x0, o.z0, o.x1, o.z1);
          const d100 = pointToSegDist(finalX1, finalZ1, o.x0, o.z0, o.x1, o.z1);
          const thresh = Math.max(minClear, o.isArterial ? 19 : 14);
          if (d25 < thresh * 0.85 || d50 < thresh || d75 < thresh || d100 < thresh * 0.9) {
            return { added: false, snapped: false, endX: x1, endZ: z1 };
          }
        }

        const seg = { x0, z0, x1: finalX1, z1: finalZ1, isArterial, kind };
        const segIdx = citySegments.length;
        (isArterial ? avenues : localStreets).push(seg);
        citySegments.push(seg);
        insertSegHash(segIdx, seg);
        // Match rendered road casing width (avenue 9.8m half-w, local 5.2m half-w) + buffer so buildings stay clear!
        markSegmentOcc(x0, z0, finalX1, finalZ1, isArterial ? 11.5 : 6.8, 2);
        return { added: true, snapped, endX: finalX1, endZ: finalZ1 };
      };

      // --- A. Split Ekimae Forecourt Boulevards (站前南北两侧弧形广场大道, NEVER crossing tracks!) ---
      const rotarySegs = 20;
      for (let i = 0; i < rotarySegs; i++) {
        const a0 = (i / rotarySegs) * Math.PI * 2;
        const a1 = ((i + 1) / rotarySegs) * Math.PI * 2;
        const x0 = st.x + Math.sin(a0) * rotaryR;
        const z0 = st.z + Math.cos(a0) * rotaryR;
        const x1 = st.x + Math.sin(a1) * rotaryR;
        const z1 = st.z + Math.cos(a1) * rotaryR;
        // Strict side clearance: skip any arc segment that enters the railway/platform corridor
        const midLat = ((x0 + x1) * 0.5 - st.x) * nx + ((z0 + z1) * 0.5 - st.z) * nz;
        const reqLat = midLat >= 0 ? stMeta.frontClearOff * 0.82 : stMeta.backClearOff * 0.88;
        if (Math.abs(midLat) < reqLat) continue;
        addStreetSeg(x0, z0, x1, z1, true, 'rotary', false);
      }

      // --- B. Seed Radial Spokes (駅前放射線状通り) excluding highway & railway angles! ---
      const forbiddenAngles = [railAngle, railAngle + Math.PI];
      for (const hwy of highways) {
        if (hwy.from === st.id && hwy.points.length >= 3) {
          const p = hwy.points[Math.min(3, hwy.points.length - 1)];
          forbiddenAngles.push(Math.atan2(p.x - st.x, p.z - st.z));
        } else if (hwy.to === st.id && hwy.points.length >= 3) {
          const p = hwy.points[Math.max(0, hwy.points.length - 4)];
          forbiddenAngles.push(Math.atan2(p.x - st.x, p.z - st.z));
        }
      }

      const isAngleClearOfForbidden = cand =>
        !forbiddenAngles.some(fa => Math.abs(Math.atan2(Math.sin(cand - fa), Math.cos(cand - fa))) < 0.42);

      const spokeAngles = [];
      // Always try strong perpendicular Ekimae main boulevards (北口大通り / 南口駅前通り)
      const mainExitAngles = [
        Math.atan2(nx, nz) + (rng() - 0.5) * 0.14,
        Math.atan2(-nx, -nz) + (rng() - 0.5) * 0.14
      ];
      for (const ma of mainExitAngles) {
        if (isAngleClearOfForbidden(ma)) {
          spokeAngles.push(ma);
        }
      }

      const targetSpokes = st.populationWan >= 110 ? 8 : st.populationWan >= 55 ? 6 : 5;
      for (let tries = 0; tries < 55 && spokeAngles.length < targetSpokes; tries++) {
        const cand = rng() * Math.PI * 2;
        if (!isAngleClearOfForbidden(cand)) continue;
        const tooClose = spokeAngles.some(a => Math.abs(Math.atan2(Math.sin(a - cand), Math.cos(a - cand))) < 0.48);
        if (!tooClose) spokeAngles.push(cand);
      }
      spokeAngles.sort((a, b) => a - b);

      // Trace meandering radial spokes outward from Ekimae forecourt + sprout Y-fork secondary branches!
      const spokeChains = [];
      const stepM = 68;

      for (let si = 0; si < spokeAngles.length; si++) {
        let theta = spokeAngles[si];
        const sideSign = Math.sin(theta) * nx + Math.cos(theta) * nz >= 0 ? 1 : -1;
        const spokeReachM = maxSprawlM * (0.62 + rng() * 0.46);
        const chain = [];
        let cx = st.x + Math.sin(theta) * rotaryR;
        let cz = st.z + Math.cos(theta) * rotaryR;
        if (!isBuildable(cx, cz) || hasLocalOccMatch(cx, cz, 10, 1, 3)) continue;
        chain.push({ x: cx, z: cz, r: rotaryR, sideSign });

        let distR = rotaryR;
        while (distR < spokeReachM) {
          const bend = streetNoise.noise2D(cx * 0.0014 + si * 3.1, cz * 0.0014) * 0.13;
          let bestTheta = theta + bend;
          let bestElevDiff = Infinity;

          for (const delta of [0, -0.14, 0.14]) {
            const candT = theta + bend + delta;
            const tx = cx + Math.sin(candT) * stepM;
            const tz = cz + Math.cos(candT) * stepM;
            const th = this.terrain.sampleElevationWorld(tx, tz);
            if (th < 1.6) continue;
            const curH = this.terrain.sampleElevationWorld(cx, cz);
            const diff = Math.abs(th - curH) + Math.abs(delta) * 8;
            if (diff < bestElevDiff) {
              bestElevDiff = diff;
              bestTheta = candT;
            }
          }

          const nxPt = cx + Math.sin(bestTheta) * stepM;
          const nzPt = cz + Math.cos(bestTheta) * stepM;
          const res = addStreetSeg(cx, cz, nxPt, nzPt, true, 'spoke', true);
          if (!res.added) break;

          theta = bestTheta;
          cx = res.endX;
          cz = res.endZ;
          distR += Math.hypot(cx - chain[chain.length - 1].x, cz - chain[chain.length - 1].z);
          chain.push({ x: cx, z: cz, r: distR, theta, sideSign });
          if (res.snapped) break;

          // Dendritic Y-fork branch road (追分分岐) outside the 400m TOD core!
          if ((Math.abs(distR - 430) < 36 || Math.abs(distR - 860) < 36) && rng() < 0.62) {
            const forkSign = rng() < 0.5 ? 1 : -1;
            let bTheta = theta + forkSign * (0.68 + rng() * 0.25);
            let bx = cx;
            let bz = cz;
            const branchSteps = 4 + Math.floor(rng() * 6);
            for (let bs = 0; bs < branchSteps; bs++) {
              bTheta += streetNoise.noise2D(bx * 0.002, bz * 0.002) * 0.14;
              const nbx = bx + Math.sin(bTheta) * 62;
              const nbz = bz + Math.cos(bTheta) * 62;
              const bRes = addStreetSeg(bx, bz, nbx, nbz, false, 'branch', true);
              if (!bRes.added) break;
              bx = bRes.endX;
              bz = bRes.endZ;
              if (bRes.snapped) break;
            }
          }
        }
        if (chain.length >= 2) spokeChains.push(chain);
      }

      // --- C. Organic Irregular Same-Side Ring Connectors (不规则环状联络路, never slicing across tracks!) ---
      const ringRadii = [215, 395, 650, 960, 1340, 1780].filter(r => r < maxSprawlM * 0.92);

      for (const baseR of ringRadii) {
        const isTodRing = baseR <= 410;
        for (let si = 0; si < spokeChains.length; si++) {
          const chainA = spokeChains[si];
          const chainB = spokeChains[(si + 1) % spokeChains.length];
          // Only connect neighboring spokes on the same side of the railway corridor
          if (chainA[0].sideSign !== chainB[0].sideSign) continue;

          const rA = baseR * (0.90 + rng() * 0.20);
          const rB = baseR * (0.90 + rng() * 0.20);
          const ptA = chainA.find(p => p.r >= rA);
          const ptB = chainB.find(p => p.r >= rB);
          if (!ptA || !ptB) continue;

          const spanM = Math.hypot(ptB.x - ptA.x, ptB.z - ptA.z);
          if (spanM > baseR * 1.6) continue;

          const chords = Math.max(2, Math.min(5, Math.round(spanM / 130)));
          let prevX = ptA.x;
          let prevZ = ptA.z;
          for (let k = 1; k <= chords; k++) {
            const t = k / chords;
            const midBow = Math.sin(t * Math.PI) * (16 + rng() * 20);
            const lx = ptA.x + (ptB.x - ptA.x) * t;
            const lz = ptA.z + (ptB.z - ptA.z) * t;
            const outDx = lx - st.x;
            const outDz = lz - st.z;
            const outLen = Math.hypot(outDx, outDz) || 1;
            const curX = k === chords ? ptB.x : lx + (outDx / outLen) * midBow;
            const curZ = k === chords ? ptB.z : lz + (outDz / outLen) * midBow;
            const rRes = addStreetSeg(prevX, prevZ, curX, curZ, isTodRing, 'ring', true);
            if (!rRes.added) break;
            prevX = rRes.endX;
            prevZ = rRes.endZ;
            if (rRes.snapped) break;
          }
        }
      }

      // --- D. Winding Capillary Back-Alleys (路地裏の生活道路) with clean T-junctions ---
      const baseSegCount = citySegments.length;
      for (let idx = 0; idx < baseSegCount; idx++) {
        const seg = citySegments[idx];
        if (seg.kind === 'rotary') continue;
        const mx = (seg.x0 + seg.x1) * 0.5;
        const mz = (seg.z0 + seg.z1) * 0.5;
        const distSt = Math.hypot(mx - st.x, mz - st.z);

        const alleyProb = distSt <= 450 ? 0.58 : 0.44;
        if (rng() > alleyProb) continue;

        const sdx = seg.x1 - seg.x0;
        const sdz = seg.z1 - seg.z0;
        const sLen = Math.hypot(sdx, sdz) || 1;
        const side = rng() < 0.5 ? 1 : -1;
        let alleyAngle = Math.atan2(sdx / sLen, sdz / sLen) + side * (Math.PI * 0.5 + (rng() - 0.5) * 0.22);

        let ax = mx;
        let az = mz;
        const alleySteps = 2 + Math.floor(rng() * 3);
        for (let s = 0; s < alleySteps; s++) {
          const stepLen = 46 + rng() * 24;
          if (s > 0) alleyAngle += (rng() - 0.5) * 0.28;
          const nax = ax + Math.sin(alleyAngle) * stepLen;
          const naz = az + Math.cos(alleyAngle) * stepLen;
          const aRes = addStreetSeg(ax, az, nax, naz, false, 'alley', true);
          if (!aRes.added) break;
          ax = aRes.endX;
          az = aRes.endZ;
          if (aRes.snapped) break;
        }
      }

      // --- E. Place Key Functional TOD Civic & Commercial Anchors STRICTLY inside r <= 400m! ---
      this._placeTodCoreFunctionalAnchors(st, citySegments, buildings, todPois, checkBoxFree, setOccWorld, rng);

      // --- F. Populate Organic Buildings Along All Streets ---
      this._populateStreetFrontageBuildings(st, citySegments, buildings, checkBoxFree, setOccWorld, rng);

      if (st.archetype === 'port' || st.archetype === 'estuary_metro') {
        this._addHarborPiers(st, buildings, checkBoxFree, setOccWorld, rng);
      }
    }

    // 5. Add organic ribbon hamlets along Intercity Highways between towns
    const PALETTE_MISC = [0xdcd6cb, 0xe1dbd0, 0xd6cbc0, 0xdfd5c7, 0xcfd6db, 0xdacbb9, 0xd4cdc2];
    for (const hwy of highways) {
      for (let i = 10; i < hwy.points.length - 10; i += 16) {
        if (rng() > 0.48) continue;
        const p = hwy.points[i];
        const pNext = hwy.points[i + 1];
        const dx = pNext.x - p.x;
        const dz = pNext.z - p.z;
        const len = Math.hypot(dx, dz) || 1;
        const nx = -dz / len;
        const nz = dx / len;
        const hwyAngle = Math.atan2(dx, dz);

        const count = 3 + Math.floor(rng() * 6);
        for (let k = 0; k < count; k++) {
          const side = rng() < 0.5 ? 1 : -1;
          const lat = side * (30 + rng() * 34);
          const along = (rng() - 0.5) * 140;
          const hx = p.x + nx * lat + (dx / len) * along;
          const hz = p.z + nz * lat + (dz / len) * along;
          const w = 13 + rng() * 12;
          const d = 12 + rng() * 11;
          const rad = Math.hypot(w, d) * 0.5 + 3;
          if (!isGlobalClear(hx, hz, rad)) continue;
          const elev = this.terrain.sampleElevationWorld(hx, hz);
          if (elev < 2.0 || elev > 360 || this.terrain.sampleRiverWorld(hx, hz) > 0.25) continue;

          markGlobal(hx, hz, rad, 2);
          buildings.push({
            x: hx,
            z: hz,
            y: elev,
            w,
            d,
            h: 6 + rng() * 5,
            angle: hwyAngle + (rng() - 0.5) * 0.22,
            colorHex: PALETTE_MISC[Math.floor(rng() * PALETTE_MISC.length)],
            category: 'house',
            isHighRise: false
          });
        }
      }
    }

    // 6. Woodland vegetation clusters on foothills outside cities
    const trees = [];
    const targetTrees = Math.min(4200, Math.round(this.terrain.widthKm * this.terrain.heightKm * 0.85));
    let attempts = 0;
    while (trees.length < targetTrees && attempts < targetTrees * 4) {
      attempts++;
      const wx = (rng() - 0.5) * (this.terrain.widthM - 800);
      const wz = (rng() - 0.5) * (this.terrain.heightM - 800);
      const h = this.terrain.sampleElevationWorld(wx, wz);
      if (h < 48 || h > 680) continue;
      if (!isGlobalClear(wx, wz, 24)) continue;
      if (this.terrain.sampleRiverWorld(wx, wz) > 0.2) continue;

      let nearStation = false;
      for (const d of districts) {
        if (Math.hypot(wx - d.x, wz - d.z) < d.radiusM * 0.65) {
          nearStation = true;
          break;
        }
      }
      if (nearStation) continue;

      trees.push({ x: wx, z: wz, y: h, scale: 0.7 + rng() * 0.85 });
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
      trees
    };
  }

  _placeTodCoreFunctionalAnchors(st, citySegments, buildings, todPois, checkBoxFree, markOccWorld, rng) {
    const slots = [];
    for (const seg of citySegments) {
      const mx = (seg.x0 + seg.x1) * 0.5;
      const mz = (seg.z0 + seg.z1) * 0.5;
      const dist = Math.hypot(mx - st.x, mz - st.z);
      if (dist < 85 || dist > 372) continue;

      const dx = seg.x1 - seg.x0;
      const dz = seg.z1 - seg.z0;
      const len = Math.hypot(dx, dz) || 1;
      const nx = -dz / len;
      const nz = dx / len;
      const angle = Math.atan2(dx, dz);
      const streetHalf = seg.isArterial ? 11.5 : 6.8;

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
    const midTodSlots = [...slots].filter(s => s.r >= 140 && s.r <= 375).sort((a, b) => b.score - a.score);

    const placeFacility = (candidateList, spec) => {
      const rad = Math.max(spec.w, spec.d) * 0.5 + 1.0;
      for (const slot of candidateList) {
        const offset = slot.streetHalf + rad + 7.5;
        const bx = slot.mx + slot.nx * offset;
        const bz = slot.mz + slot.nz * offset;
        const r = Math.hypot(bx - st.x, bz - st.z);
        if (r < 78 || r > 395) continue;
        const h = this.terrain.sampleElevationWorld(bx, bz);
        if (h <= 1.6 || this.terrain.sampleRiverWorld(bx, bz) >= 0.25) continue;
        if (!checkBoxFree(bx, bz, rad)) continue;

        markOccWorld(bx, bz, rad + 1.5, 3);
        buildings.push({
          x: bx,
          z: bz,
          y: h,
          w: spec.w,
          d: spec.d,
          h: spec.h,
          angle: slot.angle,
          colorHex: spec.colorHex,
          towerColorHex: spec.towerColorHex,
          category: spec.funcType,
          isHighRise: spec.h >= 34
        });

        if (spec.wing) {
          const wingW = spec.d * 0.62;
          const wingD = spec.w * 0.58;
          const wx = bx + Math.cos(slot.angle) * (spec.w * 0.42);
          const wz = bz - Math.sin(slot.angle) * (spec.w * 0.42);
          const wingRad = Math.max(wingW, wingD) * 0.5 + 1.5;
          if (checkBoxFree(wx, wz, wingRad)) {
            markOccWorld(wx, wz, wingRad + 1, 3);
            buildings.push({
              x: wx,
              z: wz,
              y: h,
              w: wingW,
              d: wingD,
              h: spec.h * 0.68,
              angle: slot.angle + Math.PI * 0.5,
              colorHex: spec.towerColorHex || spec.colorHex,
              category: spec.funcType,
              isHighRise: spec.h * 0.68 >= 34
            });
          }
        }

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

    const isMajorCity = st.populationWan >= 55;

    placeFacility(innerSlots, {
      funcType: 'commercial',
      label: '站前百货商业',
      shortTag: '商业',
      w: isMajorCity ? 46 : 36,
      d: isMajorCity ? 40 : 32,
      h: isMajorCity ? 76 : 44,
      colorHex: 0xe6b59a,
      towerColorHex: 0xd4845f,
      wing: true
    });

    placeFacility(innerSlots, {
      funcType: 'office',
      label: '核心办公大厦',
      shortTag: '办公',
      w: isMajorCity ? 42 : 34,
      d: isMajorCity ? 38 : 30,
      h: isMajorCity ? 128 : 68,
      colorHex: 0xa4bdd1,
      towerColorHex: 0x799bb8,
      wing: false
    });

    placeFacility(midTodSlots.length ? midTodSlots : innerSlots, {
      funcType: 'hospital',
      label: '✚ 综合医院',
      shortTag: '✚医院',
      w: isMajorCity ? 44 : 34,
      d: isMajorCity ? 36 : 28,
      h: isMajorCity ? 52 : 34,
      colorHex: 0xcbe8e2,
      towerColorHex: 0x5da89b,
      wing: true
    });

    placeFacility(midTodSlots.length ? midTodSlots : innerSlots, {
      funcType: 'fire',
      label: '消防署',
      shortTag: '消防',
      w: 32,
      d: 28,
      h: 24,
      colorHex: 0xf2c2bc,
      towerColorHex: 0xd6453a,
      wing: false
    });

    if (st.populationWan >= 32) {
      placeFacility(midTodSlots.length ? midTodSlots : innerSlots, {
        funcType: 'civic',
        label: '市役所',
        shortTag: '市政',
        w: 38,
        d: 32,
        h: 46,
        colorHex: 0xcbc4dc,
        towerColorHex: 0x9b90b8,
        wing: false
      });
    }
  }

  _populateStreetFrontageBuildings(st, citySegments, buildings, checkBoxFree, markOccWorld, rng) {
    const PAL_TOD_OFFICE = [0xa8bfd1, 0xb4c7d6, 0x9bb3c7, 0xc2ced9];
    const PAL_TOD_COMM = [0xe4baa3, 0xdfc2ad, 0xd8b29c, 0xe8cab6];
    const PAL_TOD_TOWER = [0xc9c3b8, 0xd1cbc0, 0xbec7cf];
    const PAL_OUTER_MISC = [
      0xdcd6cb, 0xe2dcd2, 0xd7cec2, 0xdfd4c5,
      0xd4cbc0, 0xcfd6dc, 0xdcc9bc, 0xd2d6cb, 0xe4ded4
    ];

    for (const seg of citySegments) {
      if (seg.kind === 'rotary') continue;
      const dx = seg.x1 - seg.x0;
      const dz = seg.z1 - seg.z0;
      const segLen = Math.hypot(dx, dz);
      if (segLen < 22) continue;

      const ux = dx / segLen;
      const uz = dz / segLen;
      const nx = -uz;
      const nz = ux;
      const segAngle = Math.atan2(ux, uz);

      const midX = (seg.x0 + seg.x1) * 0.5;
      const midZ = (seg.z0 + seg.z1) * 0.5;
      const midDist = Math.hypot(midX - st.x, midZ - st.z);
      const inTod400 = midDist <= TOD_CORE_RADIUS_M;

      const plotStride = inTod400 ? 38 : 24;
      const steps = Math.max(1, Math.floor(segLen / plotStride));

      for (let s = 0; s < steps; s++) {
        const t = (s + 0.5) / steps;
        const px = seg.x0 + dx * t;
        const pz = seg.z0 + dz * t;

        for (const side of [1, -1]) {
          const maxRows = inTod400 ? 2 : (midDist < 950 && rng() < 0.55 ? 2 : 1);

          for (let row = 0; row < maxRows; row++) {
            const streetHalf = seg.isArterial ? 11.5 : 6.8;
            const estSetback = inTod400
              ? (row === 0 ? streetHalf + 22 + rng() * 5 : streetHalf + 58 + rng() * 10)
              : (row === 0 ? streetHalf + 13 + rng() * 5 : streetHalf + 34 + rng() * 8);

            const bx = px + nx * side * estSetback + (rng() - 0.5) * 3;
            const bz = pz + nz * side * estSetback + (rng() - 0.5) * 3;
            const rFromStation = Math.hypot(bx - st.x, bz - st.z);

            const insideTod = rFromStation <= TOD_CORE_RADIUS_M;
            if (!insideTod) {
              const normOut = (rFromStation - TOD_CORE_RADIUS_M) / 2600;
              const keepProb = seg.isArterial
                ? Math.max(0.22, 0.90 - normOut * 0.68)
                : Math.max(0.12, 0.82 - normOut * 0.85);
              if (rng() > keepProb) continue;
            }

            const elev = this.terrain.sampleElevationWorld(bx, bz);
            if (elev < 1.8 || this.terrain.sampleRiverWorld(bx, bz) > 0.28) continue;

            if (insideTod) {
              const w = 22 + rng() * 18;
              const d = 20 + rng() * 16;
              const rad = Math.max(w, d) * 0.5 + 1.0;
              const fx = row === 0 ? px + nx * side * (streetHalf + rad + 6.5) : bx;
              const fz = row === 0 ? pz + nz * side * (streetHalf + rad + 6.5) : bz;
              if (!checkBoxFree(fx, fz, rad)) continue;

              const coreProximity = 1.0 - rFromStation / TOD_CORE_RADIUS_M;
              const hubBoost = st.tier === '特等枢纽' ? 1.25 : st.tier === '一等干线站' ? 1.0 : 0.72;
              const h = (38 + coreProximity * 75 + rng() * 42) * hubBoost;

              const roll = rng();
              let colorHex, towerColorHex, cat;
              if (roll < 0.46) {
                cat = 'office';
                colorHex = PAL_TOD_OFFICE[Math.floor(rng() * PAL_TOD_OFFICE.length)];
                towerColorHex = 0x7e9eb8;
              } else if (roll < 0.80) {
                cat = 'commercial';
                colorHex = PAL_TOD_COMM[Math.floor(rng() * PAL_TOD_COMM.length)];
                towerColorHex = 0xcf8563;
              } else {
                cat = 'tod_tower';
                colorHex = PAL_TOD_TOWER[Math.floor(rng() * PAL_TOD_TOWER.length)];
                towerColorHex = 0x9ea8b0;
              }

              markOccWorld(fx, fz, rad + 1.2, 3);
              buildings.push({
                x: fx,
                z: fz,
                y: elev,
                w,
                d,
                h,
                angle: segAngle + (rng() < 0.5 ? 0 : Math.PI * 0.5) + (rng() - 0.5) * 0.06,
                colorHex,
                towerColorHex,
                category: cat,
                isHighRise: true
              });
            } else {
              const shapeRoll = rng();
              let w, d, h;
              if (seg.isArterial && shapeRoll < 0.35) {
                w = 18 + rng() * 14;
                d = 14 + rng() * 11;
                h = 11 + rng() * 11;
              } else if (shapeRoll > 0.88) {
                w = 22 + rng() * 14;
                d = 16 + rng() * 12;
                h = 9 + rng() * 6;
              } else {
                w = 11 + rng() * 9;
                d = 10 + rng() * 8;
                h = 6 + rng() * 6;
              }

              const rad = Math.max(w, d) * 0.5 + 1.0;
              const fx = row === 0 ? px + nx * side * (streetHalf + rad + 6.5) : bx;
              const fz = row === 0 ? pz + nz * side * (streetHalf + rad + 6.5) : bz;
              if (!checkBoxFree(fx, fz, rad)) continue;

              const bAngle = segAngle + (rng() < 0.5 ? 0 : Math.PI * 0.5) + (rng() - 0.5) * 0.14;
              const cHex = PAL_OUTER_MISC[Math.floor(rng() * PAL_OUTER_MISC.length)];

              markOccWorld(fx, fz, rad + 1.0, 3);
              buildings.push({
                x: fx,
                z: fz,
                y: elev,
                w,
                d,
                h,
                angle: bAngle,
                colorHex: cHex,
                category: 'house',
                isHighRise: false
              });

              if (rng() < 0.24 && w >= 13) {
                const wingW = d * 0.58;
                const wingD = w * 0.55;
                const wx = fx + Math.cos(bAngle) * (w * 0.42);
                const wz = fz - Math.sin(bAngle) * (w * 0.42);
                const wingRad = Math.max(wingW, wingD) * 0.5 + 1.0;
                if (checkBoxFree(wx, wz, wingRad)) {
                  markOccWorld(wx, wz, wingRad + 1, 3);
                  buildings.push({
                    x: wx,
                    z: wz,
                    y: elev,
                    w: wingW,
                    d: wingD,
                    h: h * 0.85,
                    angle: bAngle + Math.PI * 0.5,
                    colorHex: cHex,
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

  _addHarborPiers(st, buildings, checkBoxFree, markOccWorld, rng) {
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
        if (checkBoxFree(pierX, pierZ, 30)) {
          buildings.push({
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

        // Strongly avoid riding on top of railway tracks/platforms (1) or overlapping existing highways (2)!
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

    // Smooth highway centerline while strictly refusing to pull points onto railway ROW!
    for (let pass = 0; pass < 5; pass++) {
      for (let i = 1; i < raw.length - 1; i++) {
        const cx = raw[i - 1].x * 0.25 + raw[i].x * 0.5 + raw[i + 1].x * 0.25;
        const cz = raw[i - 1].z * 0.25 + raw[i].z * 0.5 + raw[i + 1].z * 0.25;
        if (sampleRailGrid(cx, cz) === 1) continue;
        if (t.sampleElevationWorld(cx, cz) >= 0.5 || t.sampleElevationWorld(raw[i].x, raw[i].z) < 0) {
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
