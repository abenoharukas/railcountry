// Japanese-Style Polycentric 1km TOD (Transit-Oriented Development) Urban World Generator
// - Every railway, loop, metro, tram & 2.4km suburban town station anchors a true ~1 km catchment:
//     * Zone 1 (0 .. 230-400m): Dense Ekimae Commercial Streets (商店街) & Office Mid/High-Rises (商业/办公)
//     * Zone 2 (230-400m .. 500-740m): Japanese Manshon / Apartment Slab Belt (公寓带)
//     * Zone 3 (500-740m .. 1,000m+): Low-Rise Detached Houses (一户建小房子) along winding alleys (路地)
// - Unified world-wide fine occupancy grid + global spatial segment hash guarantees neighboring stations
//   (750m metro spacing or 2.4km suburban towns) seamlessly knit their street networks together via clean
//   T-junctions with ZERO non-grade-separated road or building overlaps anywhere on the map.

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

export const TOD_CORE_RADIUS_M = 400; // Primary hub 400m high-rise TOD core radius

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

export class UrbanWorldGenerator {
  /**
   * @param {import('./terrain.js').TerrainSystem} terrain
   */
  constructor(terrain) {
    this.terrain = terrain;
  }

  generate(stations, railwayLines, urbanRailData = null) {
    const rng = createRNG(this.terrain.seed + 6180);
    const streetNoise = new SimplexNoise2D(this.terrain.seed + 901);

    const halfWM = this.terrain.widthM * 0.5;
    const halfHM = this.terrain.heightM * 0.5;

    // 1. Coarse 20m global grid used by Intercity Highway A* pathfinder (1=railway/platform, 2=highway)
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

    // 2. Unified Fine World Occupancy Grid (7m on <=80km maps, 9m on >=100km maps)
    //    Values: 0=free, 1=surface rail/loop/tram ROW, 2=urban street, 3=building/station, 4=intercity highway
    const occCellM = this.terrain.widthKm >= 95 ? 9 : 7;
    const occCols = Math.ceil(this.terrain.widthM / occCellM);
    const occRows = Math.ceil(this.terrain.heightM / occCellM);
    const worldOcc = new Uint8Array(occCols * occRows);

    const setOccWorld = (wx, wz, radM, val) => {
      const c0 = Math.floor((wx - radM + halfWM) / occCellM);
      const c1 = Math.floor((wx + radM + halfWM) / occCellM);
      const r0 = Math.floor((wz - radM + halfHM) / occCellM);
      const r1 = Math.floor((wz + radM + halfHM) / occCellM);
      for (let r = Math.max(0, r0); r <= Math.min(occRows - 1, r1); r++) {
        const rowOff = r * occCols;
        for (let c = Math.max(0, c0); c <= Math.min(occCols - 1, c1); c++) {
          if (worldOcc[rowOff + c] < val) worldOcc[rowOff + c] = val;
        }
      }
    };

    const markSegmentOcc = (x0, z0, x1, z1, halfWidthM, val) => {
      const len = Math.hypot(x1 - x0, z1 - z0);
      const steps = Math.max(1, Math.ceil(len / 5));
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
      const stepsD = Math.max(1, Math.ceil((halfD * 2) / 6));
      const stepsW = Math.max(1, Math.ceil((halfW * 2) / 6));
      for (let id = 0; id <= stepsD; id++) {
        const td = -halfD + (id / stepsD) * (halfD * 2);
        for (let iw = 0; iw <= stepsW; iw++) {
          const tw = -halfW + (iw / stepsW) * (halfW * 2);
          setOccWorld(cx + ux * td + rx * tw, cz + uz * td + rz * tw, occCellM * 0.52, val);
        }
      }
    };

    const hasWorldOccMatch = (wx, wz, radM, maskValA, maskValB = -1) => {
      const c0 = Math.floor((wx - radM + halfWM) / occCellM);
      const c1 = Math.floor((wx + radM + halfWM) / occCellM);
      const r0 = Math.floor((wz - radM + halfHM) / occCellM);
      const r1 = Math.floor((wz + radM + halfHM) / occCellM);
      if (c0 < 0 || c1 >= occCols || r0 < 0 || r1 >= occRows) return true;
      for (let r = r0; r <= r1; r++) {
        const rowOff = r * occCols;
        for (let c = c0; c <= c1; c++) {
          const v = worldOcc[rowOff + c];
          if (v === maskValA || v === maskValB) return true;
        }
      }
      return false;
    };

    const checkBoxFree = (wx, wz, radiusM) => {
      const c0 = Math.floor((wx - radiusM + halfWM) / occCellM);
      const c1 = Math.floor((wx + radiusM + halfWM) / occCellM);
      const r0 = Math.floor((wz - radiusM + halfHM) / occCellM);
      const r1 = Math.floor((wz + radiusM + halfHM) / occCellM);
      if (c0 < 1 || c1 >= occCols - 1 || r0 < 1 || r1 >= occRows - 1) return false;
      for (let r = r0; r <= r1; r++) {
        const rowOff = r * occCols;
        for (let c = c0; c <= c1; c++) {
          if (worldOcc[rowOff + c] !== 0) return false;
        }
      }
      return true;
    };

    // 3. Reserve all Intercity & Regional Railway Right-of-Way in both grids + spatial railSegHash
    const railHashCellM = 180;
    const railSegHash = new Map();
    const allRailSegs = [];
    const registerRailSeg = (x0, z0, x1, z1, halfW) => {
      const idx = allRailSegs.length;
      allRailSegs.push({ x0, z0, x1, z1, halfW });
      const c0 = Math.floor((Math.min(x0, x1) - 30) / railHashCellM);
      const c1 = Math.floor((Math.max(x0, x1) + 30) / railHashCellM);
      const r0 = Math.floor((Math.min(z0, z1) - 30) / railHashCellM);
      const r1 = Math.floor((Math.max(z0, z1) + 30) / railHashCellM);
      for (let cx = c0; cx <= c1; cx++) {
        for (let cz = r0; cz <= r1; cz++) {
          const k = `${cx},${cz}`;
          let bkt = railSegHash.get(k);
          if (!bkt) {
            bkt = [];
            railSegHash.set(k, bkt);
          }
          bkt.push(idx);
        }
      }
    };

    for (const line of railwayLines) {
      const coarseHalfM = line.trackSpec.trackCount === 4 ? 32 : line.trackSpec.trackCount === 2 ? 24 : 18;
      const fineHalfM = line.trackSpec.trackCount === 4 ? 22 : line.trackSpec.trackCount === 2 ? 16 : 12;
      for (let i = 0; i < line.stakes.length - 1; i++) {
        const a = line.stakes[i];
        const b = line.stakes[i + 1];
        markGlobalSeg(a.x, a.z, b.x, b.z, coarseHalfM, 1);
        if (a.struct !== 'tunnel' || b.struct !== 'tunnel') {
          markSegmentOcc(a.x, a.z, b.x, b.z, fineHalfM, 1);
          registerRailSeg(a.x, a.z, b.x, b.z, fineHalfM);
        }
      }
    }

    // Reserve elevated Yamanote-style Urban Loops & Surface Tramways in fine worldOcc
    // (Subway lines 'urban_metro' run underground beneath streets & buildings!)
    if (urbanRailData && urbanRailData.urbanLines) {
      for (const uLine of urbanRailData.urbanLines) {
        if (uLine.spec.code === 'urban_metro') continue;
        const rowHalfM = uLine.spec.code === 'urban_loop' ? 9.5 : uLine.spec.code === 'coastal_rail' ? 8.8 : 7.5;
        const stakes = uLine.stakes;
        for (let i = 0; i < stakes.length - 1; i++) {
          const a = stakes[i];
          const b = stakes[i + 1];
          if (uLine.spec.code === 'urban_loop' && Math.hypot(a.x - uLine.cityX, a.z - uLine.cityZ) < 260) continue;
          markSegmentOcc(a.x, a.z, b.x, b.z, rowHalfM, 1);
          registerRailSeg(a.x, a.z, b.x, b.z, rowHalfM);
        }
      }
    }

    // 4. Build Station Platforms, Ekimae Terminal Buildings & Unified TOD Node Registry
    const stationStructures = [];
    const stationTrackDirs = new Map();
    const todCircles = [];
    const todPois = [];
    const districts = [];
    const allTodNodes = [];

    // 4a. Primary City Stations
    for (const st of stations) {
      let dirX = st.axisDirX ?? 1;
      let dirZ = st.axisDirZ ?? 0;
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

      markGlobalSeg(
        st.x - dirX * (platLenM * 0.5),
        st.z - dirZ * (platLenM * 0.5),
        st.x + dirX * (platLenM * 0.5),
        st.z + dirZ * (platLenM * 0.5),
        platWidthM * 0.5 + 10,
        1
      );
      markOrientedBoxOcc(st.x, st.z, platWidthM, platLenM, angle, 7, 3);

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
          h: isHub ? 88 : isMajor ? 58 : 30,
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
        markOrientedBoxOcc(hx, hz, termW, termD, angle, 7, 3);
      }

      const frontClearOff = hasTerminal ? hallOff + termW * 0.5 + 22 : platWidthM * 0.5 + 34;
      const backClearOff = platWidthM * 0.5 + 34;
      const rotaryR = Math.max(frontClearOff + 8, isHub ? 112 : isMajor ? 98 : 84);

      const meta = {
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
      };
      stationTrackDirs.set(st.id, meta);

      todCircles.push({
        stationId: st.id,
        stationName: st.name,
        x: st.x,
        z: st.z,
        radiusM: TOD_CORE_RADIUS_M,
        tier: 'main_city'
      });

      const catchR = isHub ? 1350 : isMajor ? 1200 : 1080;
      districts.push({
        x: st.x,
        z: st.z,
        radiusM: catchR,
        todRadiusM: TOD_CORE_RADIUS_M,
        stationId: st.id
      });

      allTodNodes.push({
        id: st.id,
        name: st.name,
        x: st.x,
        z: st.z,
        elevation: st.elevation,
        populationWan: st.populationWan,
        nodeType: 'main_city',
        isSurfaceRail: true,
        hubTier: st.tier,
        archetype: st.archetype,
        angle,
        dirX,
        dirZ,
        nx,
        nz,
        frontClearOff,
        backClearOff,
        rotaryR,
        coreR: 400,
        aptR: isHub ? 760 : 680,
        catchR
      });
    }

    // 4b. All Ward Subcenters, Metro Stations, Tram Stops & 2.4km Suburban Commuter Towns!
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

      const platW = isTown ? 24 : isSub ? 24 : isWard ? 18 : 11;
      const platD = isTown ? 148 : isSub ? 136 : isWard ? 114 : 48;
      stationStructures.push({
        kind: 'canopy',
        x: w.x,
        z: w.z,
        y: w.elevation,
        w: platW,
        d: platD,
        h: isSub || isTown ? 13 : isWard ? 9 : 6,
        angle,
        colorHex: 0xe6edf2,
        isHighRise: false,
        stationId: w.id
      });

      // For commuter towns on surface intercity lines, reserve platform in global highway grid too
      if (isTown) {
        markGlobalSeg(
          w.x - dirX * (platD * 0.5),
          w.z - dirZ * (platD * 0.5),
          w.x + dirX * (platD * 0.5),
          w.z + dirZ * (platD * 0.5),
          platW * 0.5 + 8,
          1
        );
      }
      markOrientedBoxOcc(w.x, w.z, platW, platD, angle, 5, 3);

      // Compact Ekimae Station Building (駅ビル / 駅舎) beside Subcenters, Commuter Towns & Metro Wards
      let hasHall = false;
      let hallSide = 1;
      const hallW = isSub ? 26 : isTown ? 22 : 17;
      const hallD = isSub ? 64 : isTown ? 52 : 38;
      const hallOff = platW * 0.5 + hallW * 0.5 + 5;
      if (!isTram) {
        for (const side of [1, -1]) {
          const hx = w.x + nx * side * hallOff;
          const hz = w.z + nz * side * hallOff;
          const hElev = this.terrain.sampleElevationWorld(hx, hz);
          if (
            hElev > 1.8 &&
            this.terrain.sampleRiverWorld(hx, hz) < 0.25 &&
            checkBoxFree(hx, hz, Math.max(hallW, hallD) * 0.46)
          ) {
            hasHall = true;
            hallSide = side;
            stationStructures.push({
              kind: 'terminal',
              x: hx,
              z: hz,
              y: hElev,
              w: hallW,
              d: hallD,
              h: isSub ? 48 : isTown ? 26 : 20,
              angle,
              colorHex: 0xdca58e,
              towerColorHex: 0xc57d62,
              isHighRise: isSub,
              stationId: w.id
            });
            markOrientedBoxOcc(hx, hz, hallW, hallD, angle, 5, 3);
            break;
          }
        }
      }

      const clearFront = hasHall && hallSide === 1 ? hallOff + hallW * 0.5 + 14 : platW * 0.5 + 20;
      const clearBack = hasHall && hallSide === -1 ? hallOff + hallW * 0.5 + 14 : platW * 0.5 + 20;
      const coreR = isSub ? 300 : isTown ? 280 : isWard ? 235 : 165;
      const aptR = isSub ? 580 : isTown ? 540 : isWard ? 490 : 340;
      const catchR = isSub ? 1020 : isTown ? 1000 : isWard ? 940 : 650;

      if (isSub || isTown) {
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
        populationWan: w.populationWan || (isSub ? 35 : isTown ? 14 : isWard ? 20 : 9),
        nodeType: w.tier,
        // Subway stations have underground tracks, while commuter_town, coastal_rail, tram_stop & loop wards have surface/viaduct corridors
        isSurfaceRail: isTown || isTram || Boolean(w.isCoastal) || w.colorHex === '#5ca92c',
        hubTier: w.tier,
        archetype: 'plain',
        angle,
        dirX,
        dirZ,
        nx,
        nz,
        frontClearOff: clearFront,
        backClearOff: clearBack,
        rotaryR: Math.max(clearFront, clearBack) + (isSub || isTown ? 14 : 8),
        coreR,
        aptR,
        catchR
      });
    }

    // 5. Generate Intercity Highways (国道 / 旧街道) anchored to Main City Forecourts & rasterize into hwyHash + worldOcc
    const highways = this._generateIntercityHighways(stations, stationTrackDirs, sampleRailGrid, markGlobalSeg);

    const hwyCellM = 220;
    const hwyHash = new Map();
    const allHwySegs = [];
    for (const hwy of highways) {
      const pts = hwy.points;
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i];
        const b = pts[i + 1];
        const segIdx = allHwySegs.length;
        const hSeg = { x0: a.x, z0: a.z, x1: b.x, z1: b.z };
        allHwySegs.push(hSeg);
        markSegmentOcc(a.x, a.z, b.x, b.z, 13, 4);

        const c0 = Math.floor((Math.min(a.x, b.x) - 35) / hwyCellM);
        const c1 = Math.floor((Math.max(a.x, b.x) + 35) / hwyCellM);
        const r0 = Math.floor((Math.min(a.z, b.z) - 35) / hwyCellM);
        const r1 = Math.floor((Math.max(a.z, b.z) + 35) / hwyCellM);
        for (let cx = c0; cx <= c1; cx++) {
          for (let cz = r0; cz <= r1; cz++) {
            const k = `${cx},${cz}`;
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

    // 6. Spatial Hash of All ~360 TOD Nodes for O(1) Multi-Station Concentric Zone Evaluation!
    const nodeCellM = 1200;
    const nodeHash = new Map();
    for (const nd of allTodNodes) {
      const c0 = Math.floor((nd.x - nd.catchR) / nodeCellM);
      const c1 = Math.floor((nd.x + nd.catchR) / nodeCellM);
      const r0 = Math.floor((nd.z - nd.catchR) / nodeCellM);
      const r1 = Math.floor((nd.z + nd.catchR) / nodeCellM);
      for (let cx = c0; cx <= c1; cx++) {
        for (let cz = r0; cz <= r1; cz++) {
          const k = `${cx},${cz}`;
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
     * Evaluates exact concentric Japanese TOD zone at world point (bx, bz) across ALL nearby stations:
     *   zone 3 = Core Commercial / Office (商业街・办公楼, 0 .. 235-400m)
     *   zone 2 = Manshon / Apartment Belt (マンション・公寓, 235-400m .. 490-760m)
     *   zone 1 = Detached Small Houses (一户建小房子, 490-760m .. 1,000m+)
     */
    const evaluateTodAtPoint = (bx, bz) => {
      const k = `${Math.floor(bx / nodeCellM)},${Math.floor(bz / nodeCellM)}`;
      const near = nodeHash.get(k);
      if (!near) return null;

      let bestZone = 0; // 0=outside, 1=house, 2=apartment, 3=core_comm_office
      let bestIntensity = 0;
      let bestNode = null;
      let minNormDist = Infinity;

      for (let i = 0; i < near.length; i++) {
        const nd = near[i];
        const d = Math.hypot(bx - nd.x, bz - nd.z);
        if (d > nd.catchR) continue;

        let z = 1;
        let intensity = 0.25 * (1 - d / nd.catchR);
        if (d <= nd.coreR) {
          z = 3;
          const prox = 1.0 - d / nd.coreR;
          const tierMult =
            nd.nodeType === 'main_city'
              ? (nd.hubTier === '特等枢纽' ? 1.35 : nd.hubTier === '一等干线站' ? 1.08 : 0.82)
              : nd.nodeType === 'subcenter' ? 0.76
              : nd.nodeType === 'commuter_town' ? 0.56
              : nd.nodeType === 'ward' ? 0.54 : 0.36;
          intensity = 1.0 + prox * tierMult;
        } else if (d <= nd.aptR) {
          z = 2;
          const prox = 1.0 - (d - nd.coreR) / Math.max(1, nd.aptR - nd.coreR);
          intensity = 0.5 + prox * 0.45;
        }

        const normD = d / nd.catchR;
        if (z > bestZone || (z === bestZone && intensity > bestIntensity)) {
          bestZone = z;
          bestIntensity = intensity;
          bestNode = nd;
        }
        if (normD < minNormDist) minNormDist = normD;
      }

      if (bestZone === 0) return null;
      return { zone: bestZone, intensity: bestIntensity, node: bestNode, normDist: minNormDist };
    };

    // 7. Global Non-Overlapping Urban Street Network Builder (shared across all 360 stations!)
    const avenues = [];
    const localStreets = [];
    const allSegments = [];
    const segCellM = 110;
    const segHash = new Map();

    const insertSegHash = (segIdx, seg) => {
      const minCx = Math.floor((Math.min(seg.x0, seg.x1) - 24) / segCellM);
      const maxCx = Math.floor((Math.max(seg.x0, seg.x1) + 24) / segCellM);
      const minCz = Math.floor((Math.min(seg.z0, seg.z1) - 24) / segCellM);
      const maxCz = Math.floor((Math.max(seg.z0, seg.z1) + 24) / segCellM);
      for (let cx = minCx; cx <= maxCx; cx++) {
        for (let cz = minCz; cz <= maxCz; cz++) {
          const k = `${cx},${cz}`;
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
      const minCx = Math.floor((Math.min(x0, x1) - 26) / segCellM);
      const maxCx = Math.floor((Math.max(x0, x1) + 26) / segCellM);
      const minCz = Math.floor((Math.min(z0, z1) - 26) / segCellM);
      const maxCz = Math.floor((Math.max(z0, z1) + 26) / segCellM);
      for (let cx = minCx; cx <= maxCx; cx++) {
        for (let cz = minCz; cz <= maxCz; cz++) {
          const bucket = segHash.get(`${cx},${cz}`);
          if (bucket) {
            for (let i = 0; i < bucket.length; i++) seen.add(bucket[i]);
          }
        }
      }
      return seen;
    };

    const isBuildable = (wx, wz, refElev) => {
      if (Math.abs(wx) > halfWM - 120 || Math.abs(wz) > halfHM - 120) return false;
      const h = this.terrain.sampleElevationWorld(wx, wz);
      if (h < 1.4 || h > refElev + 175) return false;
      if (this.terrain.sampleRiverWorld(wx, wz) > 0.34) return false;
      const { c, r } = this.terrain.worldToGrid(wx, wz);
      return this.terrain.slope[this.terrain.idx(c, r)] < 72;
    };

    const isSegClearOfRailAndTerminal = (x0, z0, x1, z1, padM) => {
      const len = Math.hypot(x1 - x0, z1 - z0);
      const steps = Math.max(2, Math.ceil(len / 8));
      // 1. NEVER touch station canopies, station halls, or existing buildings (val = 3)
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const sx = x0 + (x1 - x0) * t;
        const sz = z0 + (z1 - z0) * t;
        if (hasWorldOccMatch(sx, sz, padM, 3)) return false;
      }
      // 2. Street junctions (endpoints) must NEVER sit on a railway track (val = 1)
      if (hasWorldOccMatch(x0, z0, padM + 3, 1) || hasWorldOccMatch(x1, z1, padM + 3, 1)) {
        return false;
      }
      // 3. Check nearby surface rail segments: forbid parallel/shallow overlaps, allow clean >=52-deg level crossings (踏切)!
      const minCx = Math.floor((Math.min(x0, x1) - 24) / railHashCellM);
      const maxCx = Math.floor((Math.max(x0, x1) + 24) / railHashCellM);
      const minCz = Math.floor((Math.min(z0, z1) - 24) / railHashCellM);
      const maxCz = Math.floor((Math.max(z0, z1) + 24) / railHashCellM);
      const dx = x1 - x0;
      const dz = z1 - z0;
      for (let cx = minCx; cx <= maxCx; cx++) {
        for (let cz = minCz; cz <= maxCz; cz++) {
          const bkt = railSegHash.get(`${cx},${cz}`);
          if (!bkt) continue;
          for (let bi = 0; bi < bkt.length; bi++) {
            const rs = allRailSegs[bkt[bi]];
            const ang = unsignedCrossingAngle(dx, dz, rs.x1 - rs.x0, rs.z1 - rs.z0);
            const hit = segIntersect(x0, z0, x1, z1, rs.x0, rs.z0, rs.x1, rs.z1);
            if (hit) {
              if (ang < 0.90) return false;
            } else if (ang < 0.72) {
              const dMid = pointToSegDist((x0 + x1) * 0.5, (z0 + z1) * 0.5, rs.x0, rs.z0, rs.x1, rs.z1);
              if (dMid < rs.halfW + padM) return false;
            }
          }
        }
      }
      return true;
    };

    const isSegClearOfHighways = (x0, z0, x1, z1, padM, isArterial = false) => {
      const minCx = Math.floor((Math.min(x0, x1) - padM - 15) / hwyCellM);
      const maxCx = Math.floor((Math.max(x0, x1) + padM + 15) / hwyCellM);
      const minCz = Math.floor((Math.min(z0, z1) - padM - 15) / hwyCellM);
      const maxCz = Math.floor((Math.max(z0, z1) + padM + 15) / hwyCellM);
      const dx = x1 - x0;
      const dz = z1 - z0;

      for (let cx = minCx; cx <= maxCx; cx++) {
        for (let cz = minCz; cz <= maxCz; cz++) {
          const bkt = hwyHash.get(`${cx},${cz}`);
          if (!bkt) continue;
          for (let bi = 0; bi < bkt.length; bi++) {
            const h = allHwySegs[bkt[bi]];
            const ang = unsignedCrossingAngle(dx, dz, h.x1 - h.x0, h.z1 - h.z0);
            const dStart = pointToSegDist(x0, z0, h.x0, h.z0, h.x1, h.z1);
            const dEnd = pointToSegDist(x1, z1, h.x0, h.z0, h.x1, h.z1);
            if (dStart < padM || dEnd < padM) return false;
            if (segIntersect(x0, z0, x1, z1, h.x0, h.z0, h.x1, h.z1)) {
              if (!isArterial || ang < 0.98) return false;
            } else {
              const dMid = pointToSegDist((x0 + x1) * 0.5, (z0 + z1) * 0.5, h.x0, h.z0, h.x1, h.z1);
              if (dMid < padM) return false;
              if (ang < 0.52 && dStart < padM + 10) return false;
            }
          }
        }
      }
      return true;
    };

    const addStreetSeg = (x0, z0, x1, z1, isArterial, kind = 'spoke', allowSnap = true, refElev = 30) => {
      const origLen = Math.hypot(x1 - x0, z1 - z0);
      if (origLen < 13) return { added: false, snapped: false, endX: x1, endZ: z1 };
      if (
        !isBuildable(x0, z0, refElev) ||
        !isBuildable(x1, z1, refElev) ||
        !isBuildable((x0 + x1) * 0.5, (z0 + z1) * 0.5, refElev)
      ) {
        return { added: false, snapped: false, endX: x1, endZ: z1 };
      }

      const railPad = isArterial ? 8.5 : 5.8;
      if (!isSegClearOfRailAndTerminal(x0, z0, x1, z1, railPad)) {
        return { added: false, snapped: false, endX: x1, endZ: z1 };
      }
      if (!isSegClearOfHighways(x0, z0, x1, z1, isArterial ? 18 : 14.5, isArterial)) {
        return { added: false, snapped: false, endX: x1, endZ: z1 };
      }

      const dx = x1 - x0;
      const dz = z1 - z0;
      const nearby = queryNearbySegIndices(x0, z0, x1, z1);

      let finalX1 = x1;
      let finalZ1 = z1;
      let snapped = false;
      let bestSnapT = Infinity;

      for (const idx of nearby) {
        const o = allSegments[idx];
        const sharesStart =
          Math.hypot(x0 - o.x0, z0 - o.z0) < 3.0 ||
          Math.hypot(x0 - o.x1, z0 - o.z1) < 3.0 ||
          pointToSegDist(x0, z0, o.x0, o.z0, o.x1, o.z1) < 2.5;
        const sharesEnd =
          Math.hypot(x1 - o.x0, z1 - o.z0) < 3.0 ||
          Math.hypot(x1 - o.x1, z1 - o.z1) < 3.0;

        if (sharesStart) {
          const minAng = kind === 'rotary' ? 0.25 : 0.60;
          const ang = unsignedCrossingAngle(dx, dz, o.x1 - o.x0, o.z1 - o.z0);
          const atO0 = Math.hypot(x0 - o.x0, z0 - o.z0) < 3.0;
          const atO1 = Math.hypot(x0 - o.x1, z0 - o.z1) < 3.0;
          if (atO0 || atO1) {
            const ovx = atO0 ? o.x1 - o.x0 : o.x0 - o.x1;
            const ovz = atO0 ? o.z1 - o.z0 : o.z0 - o.z1;
            const dot = (dx * ovx + dz * ovz) / ((Math.hypot(dx, dz) || 1) * (Math.hypot(ovx, ovz) || 1));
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
          if (!allowSnap || ang < 0.58) {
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

      const minClear = isArterial ? 19 : 13.5;
      for (const idx of nearby) {
        const o = allSegments[idx];
        const sharesStart =
          Math.hypot(x0 - o.x0, z0 - o.z0) < 3.0 ||
          Math.hypot(x0 - o.x1, z0 - o.z1) < 3.0 ||
          pointToSegDist(x0, z0, o.x0, o.z0, o.x1, o.z1) < 2.5;
        const sharesEnd =
          Math.hypot(finalX1 - o.x0, finalZ1 - o.z0) < 3.0 ||
          Math.hypot(finalX1 - o.x1, finalZ1 - o.z1) < 3.0 ||
          pointToSegDist(finalX1, finalZ1, o.x0, o.z0, o.x1, o.z1) < 2.5;
        if (sharesStart || sharesEnd) continue;

        const d30 = pointToSegDist(x0 + (finalX1 - x0) * 0.3, z0 + (finalZ1 - z0) * 0.3, o.x0, o.z0, o.x1, o.z1);
        const d55 = pointToSegDist(x0 + (finalX1 - x0) * 0.55, z0 + (finalZ1 - z0) * 0.55, o.x0, o.z0, o.x1, o.z1);
        const d85 = pointToSegDist(x0 + (finalX1 - x0) * 0.85, z0 + (finalZ1 - z0) * 0.85, o.x0, o.z0, o.x1, o.z1);
        const thresh = Math.max(minClear, o.isArterial ? 18.5 : 13.5);
        if (d30 < thresh * 0.85 || d55 < thresh || d85 < thresh * 0.9) {
          return { added: false, snapped: false, endX: x1, endZ: z1 };
        }
      }

      const seg = { x0, z0, x1: finalX1, z1: finalZ1, isArterial, kind, ownerNode: null };
      const segIdx = allSegments.length;
      (isArterial ? avenues : localStreets).push(seg);
      allSegments.push(seg);
      insertSegHash(segIdx, seg);
      markSegmentOcc(x0, z0, finalX1, finalZ1, isArterial ? 11.2 : 6.6, 2);
      return { added: true, snapped, endX: finalX1, endZ: finalZ1, seg };
    };

    // 8. Grow 1 km Organic Radial + Ring + Roji Alleyway Street Webs Around EVERY Station Node!
    //    Order by hierarchy so primary hubs & transfer subcenters establish grand avenues first,
    //    and metro wards / tram stops / suburban towns seamlessly tie into them!
    const TIER_ORDER = { main_city: 0, subcenter: 1, commuter_town: 2, ward: 3, tram_stop: 4 };
    const orderedNodes = [...allTodNodes].sort((a, b) => TIER_ORDER[a.nodeType] - TIER_ORDER[b.nodeType]);
    const mainCitySegMap = new Map();

    for (let ni = 0; ni < orderedNodes.length; ni++) {
      const nd = orderedNodes[ni];
      const isMain = nd.nodeType === 'main_city';
      const isSub = nd.nodeType === 'subcenter';
      const isTown = nd.nodeType === 'commuter_town';
      const isWard = nd.nodeType === 'ward';
      const isTram = nd.nodeType === 'tram_stop';

      const nodeStartSegIdx = allSegments.length;
      const { nx, nz, angle: railAngle, rotaryR } = nd;

      // A. Split Forecourt Plaza / Rotary Arcs around Primary Hubs, Subcenters & Suburban Towns
      if (isMain || isSub || isTown) {
        const rotarySegs = isMain ? 20 : 14;
        for (let i = 0; i < rotarySegs; i++) {
          const a0 = (i / rotarySegs) * Math.PI * 2;
          const a1 = ((i + 1) / rotarySegs) * Math.PI * 2;
          const x0 = nd.x + Math.sin(a0) * rotaryR;
          const z0 = nd.z + Math.cos(a0) * rotaryR;
          const x1 = nd.x + Math.sin(a1) * rotaryR;
          const z1 = nd.z + Math.cos(a1) * rotaryR;
          if (nd.isSurfaceRail) {
            const midLat = ((x0 + x1) * 0.5 - nd.x) * nx + ((z0 + z1) * 0.5 - nd.z) * nz;
            const reqLat = midLat >= 0 ? nd.frontClearOff * 0.82 : nd.backClearOff * 0.86;
            if (Math.abs(midLat) < reqLat) continue;
          }
          addStreetSeg(x0, z0, x1, z1, isMain || isSub, 'rotary', false, nd.elevation);
        }
      }

      // B. Radial Ekimae Spokes (商店街 / 駅前通り) reaching across the 1 km station catchment!
      const forbiddenAngles = nd.isSurfaceRail ? [railAngle, railAngle + Math.PI] : [];
      if (isMain) {
        for (const hwy of highways) {
          if (hwy.from === nd.id && hwy.points.length >= 3) {
            const p = hwy.points[Math.min(3, hwy.points.length - 1)];
            forbiddenAngles.push(Math.atan2(p.x - nd.x, p.z - nd.z));
          } else if (hwy.to === nd.id && hwy.points.length >= 3) {
            const p = hwy.points[Math.max(0, hwy.points.length - 4)];
            forbiddenAngles.push(Math.atan2(p.x - nd.x, p.z - nd.z));
          }
        }
      }

      const isAngleClear = cand =>
        !forbiddenAngles.some(fa => Math.abs(Math.atan2(Math.sin(cand - fa), Math.cos(cand - fa))) < 0.38);

      const spokeAngles = [];
      const perpAngles = [
        Math.atan2(nx, nz) + (rng() - 0.5) * 0.14,
        Math.atan2(-nx, -nz) + (rng() - 0.5) * 0.14
      ];
      for (const ma of perpAngles) {
        if (isAngleClear(ma)) spokeAngles.push(ma);
      }

      const targetSpokes = isMain
        ? (nd.populationWan >= 110 ? 10 : 8)
        : isSub || isTown
          ? 7
          : isWard
            ? 6
            : 5;

      for (let tries = 0; tries < 48 && spokeAngles.length < targetSpokes; tries++) {
        const cand = rng() * Math.PI * 2;
        if (!isAngleClear(cand)) continue;
        const minAngSep = isMain ? 0.42 : 0.48;
        if (!spokeAngles.some(a => Math.abs(Math.atan2(Math.sin(a - cand), Math.cos(a - cand))) < minAngSep)) {
          spokeAngles.push(cand);
        }
      }
      spokeAngles.sort((a, b) => a - b);

      const spokeChains = [];
      const stepM = isMain ? 66 : 60;
      const baseStartR = isMain || isSub || isTown ? rotaryR : Math.max(28, nd.frontClearOff);

      for (let si = 0; si < spokeAngles.length; si++) {
        let theta = spokeAngles[si];
        const sideSign = Math.sin(theta) * nx + Math.cos(theta) * nz >= 0 ? 1 : -1;
        const spokeReachM = nd.catchR * (0.88 + rng() * 0.24);
        const isArterialSpoke = isMain || ((isSub || isTown) && si % 2 === 0) || (isWard && si < 2);

        // Probe outward past the oriented station platform canopy & terminal box so spokes NEVER fail at r=30m!
        let originR = -1;
        let cx = 0;
        let cz = 0;
        for (let probeR = baseStartR; probeR <= baseStartR + 105; probeR += 8) {
          const px = nd.x + Math.sin(theta) * probeR;
          const pz = nd.z + Math.cos(theta) * probeR;
          if (
            isBuildable(px, pz, nd.elevation) &&
            !hasWorldOccMatch(px, pz, 8.5, 1, 3) &&
            !hasWorldOccMatch(px, pz, 13, 4)
          ) {
            originR = probeR;
            cx = px;
            cz = pz;
            break;
          }
        }
        if (originR < 0) continue;

        const chain = [{ x: cx, z: cz, r: originR, sideSign }];
        let distR = originR;

        while (distR < spokeReachM) {
          const bend = streetNoise.noise2D(cx * 0.0015 + ni * 1.7 + si, cz * 0.0015) * 0.14;
          let bestTheta = theta + bend;
          let bestElevDiff = Infinity;

          for (const delta of [0, -0.15, 0.15]) {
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

          let res = addStreetSeg(
            cx,
            cz,
            cx + Math.sin(bestTheta) * stepM,
            cz + Math.cos(bestTheta) * stepM,
            isArterialSpoke && distR < nd.aptR,
            'spoke',
            true,
            nd.elevation
          );
          if (!res.added) {
            for (const deflect of [0.34, -0.34, 0.58, -0.58]) {
              const altT = bestTheta + deflect;
              res = addStreetSeg(
                cx,
                cz,
                cx + Math.sin(altT) * stepM,
                cz + Math.cos(altT) * stepM,
                isArterialSpoke && distR < nd.aptR,
                'spoke',
                true,
                nd.elevation
              );
              if (res.added) {
                bestTheta = altT;
                break;
              }
            }
          }
          if (!res.added) break;

          theta = bestTheta;
          cx = res.endX;
          cz = res.endZ;
          distR += Math.hypot(cx - chain[chain.length - 1].x, cz - chain[chain.length - 1].z);
          chain.push({ x: cx, z: cz, r: distR, theta, sideSign });
          if (res.snapped) break;

          // Y-fork secondary residential branches in the apartment & detached house zones!
          if (!isTram && (Math.abs(distR - nd.coreR * 1.05) < 36 || Math.abs(distR - nd.aptR * 1.05) < 36) && rng() < 0.65) {
            const forkSign = rng() < 0.5 ? 1 : -1;
            let bTheta = theta + forkSign * (0.68 + rng() * 0.24);
            let bx = cx;
            let bz = cz;
            const branchSteps = isMain ? 5 : 4;
            for (let bs = 0; bs < branchSteps; bs++) {
              bTheta += streetNoise.noise2D(bx * 0.002, bz * 0.002) * 0.14;
              const bRes = addStreetSeg(
                bx,
                bz,
                bx + Math.sin(bTheta) * 56,
                bz + Math.cos(bTheta) * 56,
                false,
                'branch',
                true,
                nd.elevation
              );
              if (!bRes.added || bRes.snapped) break;
              bx = bRes.endX;
              bz = bRes.endZ;
            }
          }
        }
        if (chain.length >= 2) spokeChains.push(chain);
      }

      // C. Irregular Concentric Neighborhood Ring Connectors
      const ringRadii = isMain
        ? [195, 390, 620, 880, 1140]
        : isSub || isTown
          ? [180, 340, 540, 790]
          : isWard
            ? [165, 320, 500, 740]
            : [175, 360];

      for (const baseR of ringRadii) {
        if (baseR > nd.catchR * 0.94) continue;
        const isTodRing = (isMain && baseR <= 410) || ((isSub || isTown) && baseR <= 200);
        for (let si = 0; si < spokeChains.length; si++) {
          const chainA = spokeChains[si];
          const chainB = spokeChains[(si + 1) % spokeChains.length];

          const ptA = chainA.find(p => p.r >= baseR * (0.88 + rng() * 0.18));
          const ptB = chainB.find(p => p.r >= baseR * (0.88 + rng() * 0.18));
          if (!ptA || !ptB) continue;

          const spanM = Math.hypot(ptB.x - ptA.x, ptB.z - ptA.z);
          if (spanM > baseR * 1.85) continue;

          const chords = Math.max(2, Math.min(5, Math.round(spanM / 115)));
          let prevX = ptA.x;
          let prevZ = ptA.z;
          for (let k = 1; k <= chords; k++) {
            const t = k / chords;
            const midBow = Math.sin(t * Math.PI) * (12 + rng() * 16);
            const lx = ptA.x + (ptB.x - ptA.x) * t;
            const lz = ptA.z + (ptB.z - ptA.z) * t;
            const outDx = lx - nd.x;
            const outDz = lz - nd.z;
            const outLen = Math.hypot(outDx, outDz) || 1;
            const curX = k === chords ? ptB.x : lx + (outDx / outLen) * midBow;
            const curZ = k === chords ? ptB.z : lz + (outDz / outLen) * midBow;
            const rRes = addStreetSeg(prevX, prevZ, curX, curZ, isTodRing, 'ring', true, nd.elevation);
            if (!rRes.added || rRes.snapped) break;
            prevX = rRes.endX;
            prevZ = rRes.endZ;
          }
        }
      }

      // D. 2-Pass Block Subdivision Streets & Capillary Japanese Roji Back-Alleys (路地裏の生活道路)
      const denseMapScale = orderedNodes.length > 560 ? 0.84 : 1.0;
      let passStart = nodeStartSegIdx;
      for (let subPass = 0; subPass < 2; subPass++) {
        const passEnd = allSegments.length;
        const prob = (subPass === 0
          ? (isMain ? 0.72 : isSub || isTown ? 0.66 : isWard ? 0.58 : 0.50)
          : (isMain || isSub ? 0.42 : 0.28)) * denseMapScale;
        const maxSteps = subPass === 0 ? (isTram ? 3 : 4) : 2;

        for (let idx = passStart; idx < passEnd; idx++) {
          const seg = allSegments[idx];
          if (seg.kind === 'rotary') continue;
          if (rng() > prob) continue;

          const mx = (seg.x0 + seg.x1) * 0.5;
          const mz = (seg.z0 + seg.z1) * 0.5;
          const sdx = seg.x1 - seg.x0;
          const sdz = seg.z1 - seg.z0;
          const sLen = Math.hypot(sdx, sdz) || 1;
          const baseAng = Math.atan2(sdx / sLen, sdz / sLen);

          const sides = subPass === 0 && Math.hypot(mx - nd.x, mz - nd.z) < nd.aptR
            ? [1, -1]
            : [rng() < 0.5 ? 1 : -1];

          for (const side of sides) {
            let alleyAngle = baseAng + side * (Math.PI * 0.5 + (rng() - 0.5) * 0.18);
            let ax = mx;
            let az = mz;
            for (let s = 0; s < maxSteps; s++) {
              const stepLen = (subPass === 0 ? 52 : 42) + rng() * 18;
              if (s > 0) alleyAngle += (rng() - 0.5) * 0.22;
              const aRes = addStreetSeg(
                ax,
                az,
                ax + Math.sin(alleyAngle) * stepLen,
                az + Math.cos(alleyAngle) * stepLen,
                false,
                'alley',
                true,
                nd.elevation
              );
              if (!aRes.added || aRes.snapped) break;
              ax = aRes.endX;
              az = aRes.endZ;
            }
          }
        }
        passStart = passEnd;
      }

      if (isMain) {
        mainCitySegMap.set(nd.id, allSegments.slice(nodeStartSegIdx));
      }
    }

    const buildings = [];

    // 9. Place Primary Civic & Commercial Functional Anchors inside Primary 400m Hub Cores
    for (const st of stations) {
      const citySegs = mainCitySegMap.get(st.id) || [];
      this._placeTodCoreFunctionalAnchors(st, citySegs, buildings, todPois, checkBoxFree, setOccWorld, rng);
    }

    // 10. Populate Concentric 3-Zone Japanese TOD Buildings Across the Entire Unified Street Network!
    this._populateUnifiedTodBuildings(allSegments, evaluateTodAtPoint, buildings, checkBoxFree, setOccWorld, rng);

    // 10b. Ekimae Core & Apartment Infill Pass around EVERY Station so coastal/peninsula tips never look empty!
    this._infillStationNeighborhoods(orderedNodes, evaluateTodAtPoint, buildings, checkBoxFree, setOccWorld, rng);

    // 11. Harbor piers for coastal port cities
    for (const st of stations) {
      if (st.archetype === 'port' || st.archetype === 'estuary_metro') {
        this._addHarborPiers(st, buildings, checkBoxFree, setOccWorld, rng);
      }
    }

    // 12. Woodland vegetation clusters on foothills outside built-up station catchments
    const trees = [];
    const targetTrees = Math.min(4200, Math.round(this.terrain.widthKm * this.terrain.heightKm * 0.85));
    let attempts = 0;
    while (trees.length < targetTrees && attempts < targetTrees * 4) {
      attempts++;
      const wx = (rng() - 0.5) * (this.terrain.widthM - 800);
      const wz = (rng() - 0.5) * (this.terrain.heightM - 800);
      const h = this.terrain.sampleElevationWorld(wx, wz);
      if (h < 45 || h > 680) continue;
      if (this.terrain.sampleRiverWorld(wx, wz) > 0.2) continue;
      if (!checkBoxFree(wx, wz, 22)) continue;
      if (evaluateTodAtPoint(wx, wz)) continue;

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

  _infillStationNeighborhoods(orderedNodes, evaluateTodAtPoint, buildings, checkBoxFree, markOccWorld, rng) {
    const PAL_CORE_OFFICE = [0xa6bed2, 0xb2c6d6, 0x97b1c6];
    const PAL_CORE_COMM = [0xe5b79e, 0xe0bfa9, 0xd8ae96];
    const PAL_APARTMENT = [0xc9d4dc, 0xd5cfc4, 0xbfd0d9, 0xd1d7d2];
    const PAL_HOUSE = [0xdcd6cb, 0xe2dcd2, 0xd7cec2, 0xdfd4c5, 0xd4cbc0];

    for (let ni = 0; ni < orderedNodes.length; ni++) {
      const nd = orderedNodes[ni];
      const isMain = nd.nodeType === 'main_city';
      const isSub = nd.nodeType === 'subcenter';
      const isTown = nd.nodeType === 'commuter_town';
      const isTram = nd.nodeType === 'tram_stop';

      const rings = isTram
        ? [
            { rMin: 42, rMax: 155, count: 16 },
            { rMin: 160, rMax: 340, count: 22 },
            { rMin: 350, rMax: 580, count: 24 }
          ]
        : [
            { rMin: isMain ? 95 : 52, rMax: nd.coreR * 0.96, count: isMain || isSub ? 28 : 22 },
            { rMin: nd.coreR, rMax: nd.aptR * 0.96, count: isMain || isSub || isTown ? 34 : 26 },
            { rMin: nd.aptR, rMax: nd.catchR * 0.88, count: 28 }
          ];

      for (let ri = 0; ri < rings.length; ri++) {
        const rg = rings[ri];
        for (let k = 0; k < rg.count; k++) {
          const theta = (k / rg.count) * Math.PI * 2 + (rng() - 0.5) * 0.28;
          const r = rg.rMin + rng() * Math.max(10, rg.rMax - rg.rMin);
          const bx = nd.x + Math.sin(theta) * r;
          const bz = nd.z + Math.cos(theta) * r;

          const elev = this.terrain.sampleElevationWorld(bx, bz);
          if (elev < 1.8 || this.terrain.sampleRiverWorld(bx, bz) > 0.28) continue;

          const tod = evaluateTodAtPoint(bx, bz);
          if (!tod) continue;

          if (tod.zone === 3) {
            const w = isMain ? 18 + rng() * 12 : 14 + rng() * 10;
            const d = isMain ? 16 + rng() * 11 : 13 + rng() * 9;
            const rad = Math.max(w, d) * 0.5 + 2.2;
            if (!checkBoxFree(bx, bz, rad)) continue;
            const isOffice = rng() < 0.48;
            const h = isMain ? 28 + rng() * 44 : isSub ? 22 + rng() * 30 : 16 + rng() * 20;
            markOccWorld(bx, bz, rad + 1.2, 3);
            buildings.push({
              x: bx,
              z: bz,
              y: elev,
              w,
              d,
              h,
              angle: nd.angle + (rng() < 0.5 ? 0 : Math.PI * 0.5) + (rng() - 0.5) * 0.12,
              colorHex: isOffice
                ? PAL_CORE_OFFICE[Math.floor(rng() * PAL_CORE_OFFICE.length)]
                : PAL_CORE_COMM[Math.floor(rng() * PAL_CORE_COMM.length)],
              towerColorHex: isOffice ? 0x7e9eb8 : 0xcf8563,
              category: isOffice ? 'office' : 'commercial',
              isHighRise: h >= 28
            });
          } else if (tod.zone === 2) {
            const w = 19 + rng() * 10;
            const d = 10 + rng() * 4.5;
            const rad = Math.max(w, d) * 0.5 + 2.4;
            if (!checkBoxFree(bx, bz, rad)) continue;
            const h = 15 + rng() * 14;
            markOccWorld(bx, bz, rad + 1.2, 3);
            buildings.push({
              x: bx,
              z: bz,
              y: elev,
              w,
              d,
              h,
              angle: theta + Math.PI * 0.5 + (rng() - 0.5) * 0.16,
              colorHex: PAL_APARTMENT[Math.floor(rng() * PAL_APARTMENT.length)],
              towerColorHex: 0x9aaab5,
              category: 'apartment',
              isHighRise: h >= 24
            });
          } else {
            const w = 9 + rng() * 5.5;
            const d = 8.2 + rng() * 5.0;
            const rad = Math.max(w, d) * 0.5 + 2.2;
            if (!checkBoxFree(bx, bz, rad)) continue;
            markOccWorld(bx, bz, rad + 1.1, 3);
            buildings.push({
              x: bx,
              z: bz,
              y: elev,
              w,
              d,
              h: 6 + rng() * 3.8,
              angle: theta + (rng() - 0.5) * 0.25,
              colorHex: PAL_HOUSE[Math.floor(rng() * PAL_HOUSE.length)],
              category: 'house',
              isHighRise: false
            });
          }
        }
      }
    }
  }

  _populateUnifiedTodBuildings(allSegments, evaluateTodAtPoint, buildings, checkBoxFree, markOccWorld, rng) {
    const PAL_CORE_OFFICE = [0xa6bed2, 0xb2c6d6, 0x97b1c6, 0xc0cdd9];
    const PAL_CORE_COMM = [0xe5b79e, 0xe0bfa9, 0xd8ae96, 0xebc9b4];
    const PAL_CORE_TOWER = [0xc8c2b7, 0xd0cac0, 0xbdc6ce];
    // Distinctive clean concrete / slate / sand palette for Japanese Manshon Apartments (マンション / 公寓)
    const PAL_APARTMENT = [0xc9d4dc, 0xd5cfc4, 0xbfd0d9, 0xd1d7d2, 0xd8d2cb, 0xc4cdd6];
    // Warm residential roof tiles for Detached Small Houses (一户建小房子)
    const PAL_HOUSE = [
      0xdcd6cb, 0xe2dcd2, 0xd7cec2, 0xdfd4c5,
      0xd4cbc0, 0xcfd6dc, 0xdcc9bc, 0xd2d6cb, 0xe4ded4
    ];

    for (let si = 0; si < allSegments.length; si++) {
      const seg = allSegments[si];
      if (seg.kind === 'rotary') continue;
      const dx = seg.x1 - seg.x0;
      const dz = seg.z1 - seg.z0;
      const segLen = Math.hypot(dx, dz);
      if (segLen < 18) continue;

      const ux = dx / segLen;
      const uz = dz / segLen;
      const nx = -uz;
      const nz = ux;
      const segAngle = Math.atan2(ux, uz);
      const streetHalf = seg.isArterial ? 11.2 : 6.6;

      const midEval = evaluateTodAtPoint((seg.x0 + seg.x1) * 0.5, (seg.z0 + seg.z1) * 0.5);
      if (!midEval) continue;

      const plotStride = midEval.zone === 3 ? 23 : midEval.zone === 2 ? 25 : 18;
      const steps = Math.max(1, Math.floor(segLen / plotStride));

      for (let s = 0; s < steps; s++) {
        const t = (s + 0.5) / steps;
        const px = seg.x0 + dx * t;
        const pz = seg.z0 + dz * t;

        for (const side of [1, -1]) {
          const maxRows = midEval.zone >= 2 ? 2 : (rng() < 0.48 ? 2 : 1);

          for (let row = 0; row < maxRows; row++) {
            const probeOff = row === 0 ? streetHalf + 14 : streetHalf + 38;
            const probeX = px + nx * side * probeOff;
            const probeZ = pz + nz * side * probeOff;

            const tod = evaluateTodAtPoint(probeX, probeZ);
            if (!tod) continue;

            if (tod.zone === 1) {
              // Natural organic taper toward the outer 1 km boundary
              const keepProb = Math.max(0.28, 0.96 - tod.normDist * 0.68);
              if (rng() > keepProb) continue;
            }

            if (tod.zone === 3) {
              // === ZONE 1 (0 .. 235-400m): DENSE COMMERCIAL STREET & OFFICE CORE (商业街 / 办公区) ===
              const isBigHub = tod.node.nodeType === 'main_city';
              const w = isBigHub ? 19 + rng() * 15 : 15 + rng() * 11;
              const d = isBigHub ? 17 + rng() * 13 : 13 + rng() * 10;
              const rad = Math.max(w, d) * 0.5 + 0.9;
              const off = row === 0 ? streetHalf + rad + 4.8 : streetHalf + rad * 3.1 + 11;
              const fx = px + nx * side * off + (rng() - 0.5) * 2.0;
              const fz = pz + nz * side * off + (rng() - 0.5) * 2.0;

              const elev = this.terrain.sampleElevationWorld(fx, fz);
              if (elev < 1.8 || this.terrain.sampleRiverWorld(fx, fz) > 0.28) continue;
              if (!checkBoxFree(fx, fz, rad)) continue;

              const h = isBigHub
                ? 28 + (tod.intensity - 1.0) * 68 + rng() * 34
                : 18 + (tod.intensity - 1.0) * 44 + rng() * 20;

              const roll = rng();
              let colorHex, towerColorHex, cat;
              if (roll < 0.45) {
                cat = 'office';
                colorHex = PAL_CORE_OFFICE[Math.floor(rng() * PAL_CORE_OFFICE.length)];
                towerColorHex = 0x7e9eb8;
              } else if (roll < 0.84) {
                cat = 'commercial';
                colorHex = PAL_CORE_COMM[Math.floor(rng() * PAL_CORE_COMM.length)];
                towerColorHex = 0xcf8563;
              } else {
                cat = 'tod_tower';
                colorHex = PAL_CORE_TOWER[Math.floor(rng() * PAL_CORE_TOWER.length)];
                towerColorHex = 0x9ea8b0;
              }

              markOccWorld(fx, fz, rad + 0.9, 3);
              buildings.push({
                x: fx,
                z: fz,
                y: elev,
                w,
                d,
                h,
                angle: segAngle + (rng() < 0.5 ? 0 : Math.PI * 0.5) + (rng() - 0.5) * 0.05,
                colorHex,
                towerColorHex,
                category: cat,
                isHighRise: h >= 28
              });
            } else if (tod.zone === 2) {
              // === ZONE 2 (235-400m .. 500-760m): MANSHON APARTMENT SLAB BELT (公寓带) ===
              const isSlab = rng() < 0.78;
              const w = isSlab ? 20 + rng() * 11 : 15 + rng() * 8;
              const d = isSlab ? 10 + rng() * 4.5 : 13 + rng() * 6;
              const rad = Math.max(w, d) * 0.5 + 1.0;
              const off = row === 0 ? streetHalf + d * 0.5 + 6.5 : streetHalf + d * 1.9 + 18;
              const fx = px + nx * side * off + (rng() - 0.5) * 2.5;
              const fz = pz + nz * side * off + (rng() - 0.5) * 2.5;

              const elev = this.terrain.sampleElevationWorld(fx, fz);
              if (elev < 1.8 || this.terrain.sampleRiverWorld(fx, fz) > 0.28) continue;
              if (!checkBoxFree(fx, fz, rad)) continue;

              const h = 15 + tod.intensity * 16 + rng() * 8;
              const cHex = PAL_APARTMENT[Math.floor(rng() * PAL_APARTMENT.length)];

              markOccWorld(fx, fz, rad + 0.9, 3);
              buildings.push({
                x: fx,
                z: fz,
                y: elev,
                w,
                d,
                h,
                // Manshon slabs align neatly parallel to street or south-facing!
                angle: segAngle + Math.PI * 0.5 + (rng() - 0.5) * 0.08,
                colorHex: cHex,
                towerColorHex: 0x9aaab5,
                category: 'apartment',
                isHighRise: h >= 24
              });
            } else {
              // === ZONE 3 (500-760m .. 1,000m+): DETACHED SMALL HOUSES (一户建小房子) ===
              const w = 8.8 + rng() * 6.2;
              const d = 8.0 + rng() * 5.4;
              const h = 5.8 + rng() * 4.2;
              const rad = Math.max(w, d) * 0.5 + 0.8;
              const off = row === 0 ? streetHalf + rad + 4.2 : streetHalf + rad * 2.8 + 10.5;
              const fx = px + nx * side * off + (rng() - 0.5) * 2.4;
              const fz = pz + nz * side * off + (rng() - 0.5) * 2.4;

              const elev = this.terrain.sampleElevationWorld(fx, fz);
              if (elev < 1.8 || this.terrain.sampleRiverWorld(fx, fz) > 0.28) continue;
              if (!checkBoxFree(fx, fz, rad)) continue;

              const bAngle = segAngle + (rng() < 0.5 ? 0 : Math.PI * 0.5) + (rng() - 0.5) * 0.14;
              const cHex = PAL_HOUSE[Math.floor(rng() * PAL_HOUSE.length)];

              markOccWorld(fx, fz, rad + 0.8, 3);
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
            }
          }
        }
      }
    }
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
      const streetHalf = seg.isArterial ? 11.2 : 6.6;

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

        markOccWorld(bx, bz, rad + 1.4, 3);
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
          isHighRise: spec.h >= 30
        });

        if (spec.wing) {
          const wingW = spec.d * 0.62;
          const wingD = spec.w * 0.58;
          const wx = bx + Math.cos(slot.angle) * (spec.w * 0.42);
          const wz = bz - Math.sin(slot.angle) * (spec.w * 0.42);
          const wingRad = Math.max(wingW, wingD) * 0.5 + 1.4;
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
              isHighRise: spec.h * 0.68 >= 30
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
      w: isMajorCity ? 44 : 34,
      d: isMajorCity ? 38 : 30,
      h: isMajorCity ? 76 : 44,
      colorHex: 0xe6b59a,
      towerColorHex: 0xd4845f,
      wing: true
    });

    placeFacility(innerSlots, {
      funcType: 'office',
      label: '核心办公大厦',
      shortTag: '办公',
      w: isMajorCity ? 40 : 32,
      d: isMajorCity ? 36 : 28,
      h: isMajorCity ? 128 : 68,
      colorHex: 0xa4bdd1,
      towerColorHex: 0x799bb8,
      wing: false
    });

    placeFacility(midTodSlots.length ? midTodSlots : innerSlots, {
      funcType: 'hospital',
      label: '✚ 综合医院',
      shortTag: '✚医院',
      w: isMajorCity ? 42 : 34,
      d: isMajorCity ? 34 : 28,
      h: isMajorCity ? 52 : 34,
      colorHex: 0xcbe8e2,
      towerColorHex: 0x5da89b,
      wing: true
    });

    placeFacility(midTodSlots.length ? midTodSlots : innerSlots, {
      funcType: 'fire',
      label: '消防署',
      shortTag: '消防',
      w: 30,
      d: 26,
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
        w: 36,
        d: 30,
        h: 46,
        colorHex: 0xcbc4dc,
        towerColorHex: 0x9b90b8,
        wing: false
      });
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
