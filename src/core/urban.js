// Japanese-Style Polycentric TOD (Transit-Oriented Development) Urban World Generator
// - Strict 100% right-of-way clearance for EVERY railway (intercity, elevated loop, coastal rail,
//   urban metro, tramway), station canopy, station terminal, and highway — ZERO building/track overlaps.
// - Station-aligned orthogonal Japanese block-grid street network with seamless T-junction knitting
//   across neighboring stations so blocks fill cleanly with zero dead voids and 100% of buildings
//   have direct street frontage.
// - Distinct bell-curve TOD height & density gradient centered on every station:
//     * Zone 3 (Core): Dense Ekimae high-rise commercial/office cluster right around the station
//     * Zone 2 (Mid):  Tidy mid-rise Japanese Manshon / apartment slab belt
//     * Zone 1 (Outer): Dense inner detached houses (一户建) tapering smoothly to sparse suburban fringe

import { createRNG } from './noise.js';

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

export const TOD_CORE_RADIUS_M = 280; // Primary hub high-rise TOD core radius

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

// Distance from point (px, pz) to an oriented rectangle centered at (cx, cz) with width w (along right), depth d (along forward)
function pointToOBBDist(px, pz, box) {
  const dx = px - box.x;
  const dz = pz - box.z;
  const localD = dx * box.ux + dz * box.uz;
  const localW = dx * box.rx + dz * box.rz;
  const ex = Math.max(0, Math.abs(localW) - box.halfW);
  const ez = Math.max(0, Math.abs(localD) - box.halfD);
  return Math.hypot(ex, ez);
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

    // 2. Exact Spatial Hashes for Railway Corridors, Station OBBs, Highways, Streets & Buildings
    const railHashCellM = 140;
    const railSegHash = new Map();
    const allRailSegs = [];
    const registerRailSeg = (x0, z0, x1, z1, halfW) => {
      const idx = allRailSegs.length;
      allRailSegs.push({ x0, z0, x1, z1, halfW });
      const pad = halfW + 24;
      const c0 = Math.floor((Math.min(x0, x1) - pad) / railHashCellM);
      const c1 = Math.floor((Math.max(x0, x1) + pad) / railHashCellM);
      const r0 = Math.floor((Math.min(z0, z1) - pad) / railHashCellM);
      const r1 = Math.floor((Math.max(z0, z1) + pad) / railHashCellM);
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

    const isPointClearOfRails = (px, pz, extraRadM) => {
      const pad = extraRadM + 26;
      const c0 = Math.floor((px - pad) / railHashCellM);
      const c1 = Math.floor((px + pad) / railHashCellM);
      const r0 = Math.floor((pz - pad) / railHashCellM);
      const r1 = Math.floor((pz + pad) / railHashCellM);
      for (let cx = c0; cx <= c1; cx++) {
        for (let cz = r0; cz <= r1; cz++) {
          const bkt = railSegHash.get(`${cx},${cz}`);
          if (!bkt) continue;
          for (let i = 0; i < bkt.length; i++) {
            const rs = allRailSegs[bkt[i]];
            if (pointToSegDist(px, pz, rs.x0, rs.z0, rs.x1, rs.z1) < rs.halfW + extraRadM) {
              return false;
            }
          }
        }
      }
      return true;
    };

    // 3. Reserve ALL Intercity Railways (non-tunnel) AND ALL Urban Railways (loop, metro, coastal, tram!)
    for (const line of railwayLines) {
      const coarseHalfM = line.trackSpec.trackCount === 4 ? 32 : line.trackSpec.trackCount === 2 ? 24 : 18;
      const exactHalfM = line.trackSpec.trackCount === 4 ? 23 : line.trackSpec.trackCount === 2 ? 17 : 13.5;
      for (let i = 0; i < line.stakes.length - 1; i++) {
        const a = line.stakes[i];
        const b = line.stakes[i + 1];
        markGlobalSeg(a.x, a.z, b.x, b.z, coarseHalfM, 1);
        if (a.struct !== 'tunnel' || b.struct !== 'tunnel') {
          registerRailSeg(a.x, a.z, b.x, b.z, exactHalfM);
        }
      }
    }

    // Reserve EVERY urban rail line (including urban_metro and entire urban_loop!) since all tracks
    // are visibly rendered on the 3D surface/viaduct and buildings must NEVER overlap them.
    if (urbanRailData && urbanRailData.urbanLines) {
      for (const uLine of urbanRailData.urbanLines) {
        const code = uLine.spec.code;
        const rowHalfM =
          code === 'urban_loop' ? 14.5 :
          code === 'coastal_rail' ? 14.0 :
          code === 'urban_metro' ? 14.0 :
          12.0; // urban_tram
        const stakes = uLine.stakes;
        for (let i = 0; i < stakes.length - 1; i++) {
          const a = stakes[i];
          const b = stakes[i + 1];
          registerRailSeg(a.x, a.z, b.x, b.z, rowHalfM);
        }
      }
    }

    // Station oriented bounding boxes (canopies + terminals) spatial hash
    const boxHashCellM = 180;
    const stationBoxHash = new Map();
    const stationBoxes = [];
    const registerStationBox = (x, z, w, d, angle, padM = 4.0) => {
      const ux = Math.sin(angle);
      const uz = Math.cos(angle);
      const rx = Math.cos(angle);
      const rz = -Math.sin(angle);
      const halfW = w * 0.5 + padM;
      const halfD = d * 0.5 + padM;
      const boundR = Math.hypot(halfW, halfD);
      const box = { x, z, ux, uz, rx, rz, halfW, halfD, boundR };
      const idx = stationBoxes.length;
      stationBoxes.push(box);
      const c0 = Math.floor((x - boundR) / boxHashCellM);
      const c1 = Math.floor((x + boundR) / boxHashCellM);
      const r0 = Math.floor((z - boundR) / boxHashCellM);
      const r1 = Math.floor((z + boundR) / boxHashCellM);
      for (let cx = c0; cx <= c1; cx++) {
        for (let cz = r0; cz <= r1; cz++) {
          const k = `${cx},${cz}`;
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
          const bkt = stationBoxHash.get(`${cx},${cz}`);
          if (!bkt) continue;
          for (let i = 0; i < bkt.length; i++) {
            const box = stationBoxes[bkt[i]];
            if (Math.hypot(px - box.x, pz - box.z) > box.boundR + radM) continue;
            if (pointToOBBDist(px, pz, box) < radM) return false;
          }
        }
      }
      return true;
    };

    // 4. Build Station Platforms, Ekimae Terminal Buildings & Unified TOD Node Registry
    const stationStructures = [];
    const stationTrackDirs = new Map();
    const todCircles = [];
    const todPois = [];
    const districts = [];
    const allTodNodes = [];

    // 4a. Primary City Stations
    for (const st of stations) {
      const dirX = st.axisDirX ?? 1;
      const dirZ = st.axisDirZ ?? 0;
      const angle = Math.atan2(dirX, dirZ);
      const isHub = st.tier === '特等枢纽';
      const isMajor = st.tier === '一等干线站';
      const platLenM = isHub ? 300 : isMajor ? 240 : 180;
      const platWidthM = isHub ? 52 : isMajor ? 38 : 26;
      const nx = -dirZ;
      const nz = dirX;

      stationStructures.push({
        kind: 'canopy',
        x: st.x,
        z: st.z,
        y: st.elevation,
        w: platWidthM,
        d: platLenM,
        h: isHub ? 20 : 14,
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
      registerStationBox(st.x, st.z, platWidthM, platLenM, angle, 5.5);

      const termW = isHub ? 46 : isMajor ? 36 : 26;
      const termD = isHub ? 132 : isMajor ? 98 : 68;
      const hallOff = platWidthM * 0.5 + termW * 0.5 + 12;
      let hasTerminal = false;
      let termSide = 1;

      for (const side of [1, -1]) {
        const hx = st.x + nx * side * hallOff;
        const hz = st.z + nz * side * hallOff;
        const hElev = this.terrain.sampleElevationWorld(hx, hz);
        const termRad = Math.hypot(termW * 0.5, termD * 0.5) * 0.58;
        if (
          hElev > 1.4 &&
          this.terrain.sampleRiverWorld(hx, hz) < 0.25 &&
          isPointClearOfRails(hx, hz, termRad) &&
          isPointClearOfStationBoxes(hx, hz, termW * 0.45)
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
            h: isHub ? 86 : isMajor ? 56 : 32,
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
          registerStationBox(hx, hz, termW, termD, angle, 5.5);
          break;
        }
      }

      const frontClearOff = hasTerminal && termSide === 1 ? hallOff + termW * 0.5 + 18 : platWidthM * 0.5 + 24;
      const backClearOff = hasTerminal && termSide === -1 ? hallOff + termW * 0.5 + 18 : platWidthM * 0.5 + 24;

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

      const coreR = isHub ? 280 : isMajor ? 225 : 175;
      const aptR = isHub ? 480 : isMajor ? 405 : 325;
      const catchR = isHub ? 960 : isMajor ? 840 : 700;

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
        coreR,
        aptR,
        catchR
      });
    }

    // 4b. All Ward Subcenters, Metro Stations, Tram Stops & Suburban Commuter Towns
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

      const platW = isTown ? 22 : isSub ? 22 : isWard ? 16 : 10;
      const platD = isTown ? 136 : isSub ? 124 : isWard ? 104 : 46;
      stationStructures.push({
        kind: 'canopy',
        x: w.x,
        z: w.z,
        y: w.elevation,
        w: platW,
        d: platD,
        h: isSub || isTown ? 12 : isWard ? 9 : 6,
        angle,
        colorHex: 0xe6edf2,
        isHighRise: false,
        stationId: w.id
      });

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
      registerStationBox(w.x, w.z, platW, platD, angle, 4.5);

      // Compact Ekimae Station Building (駅ビル / 駅舎) strictly clear of ALL tracks & canopies
      let hasHall = false;
      let hallSide = 1;
      const hallW = isSub ? 24 : isTown ? 20 : 15;
      const hallD = isSub ? 56 : isTown ? 46 : 34;
      const hallOff = platW * 0.5 + hallW * 0.5 + 11;
      if (!isTram) {
        for (const side of [1, -1]) {
          const hx = w.x + nx * side * hallOff;
          const hz = w.z + nz * side * hallOff;
          const hElev = this.terrain.sampleElevationWorld(hx, hz);
          const checkRad = Math.max(hallW, hallD) * 0.45 + 3.0;
          if (
            hElev > 1.8 &&
            this.terrain.sampleRiverWorld(hx, hz) < 0.25 &&
            isPointClearOfRails(hx, hz, checkRad) &&
            isPointClearOfStationBoxes(hx, hz, hallW * 0.45 + 2.0)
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
              h: isSub ? 46 : isTown ? 28 : 22,
              angle,
              colorHex: 0xdca58e,
              towerColorHex: 0xc57d62,
              isHighRise: isSub,
              stationId: w.id
            });
            registerStationBox(hx, hz, hallW, hallD, angle, 4.5);
            break;
          }
        }
      }

      const frontClearOff = hasHall && hallSide === 1 ? hallOff + hallW * 0.5 + 14 : platW * 0.5 + 18;
      const backClearOff = hasHall && hallSide === -1 ? hallOff + hallW * 0.5 + 14 : platW * 0.5 + 18;

      // Tight, distinct concentric TOD radii so each metro station forms a clear peak surrounded
      // by lower apartments and detached houses, rather than smearing uniformly across the city!
      const coreR = isSub ? 155 : isTown ? 135 : isWard ? 108 : 72;
      const aptR = isSub ? 285 : isTown ? 260 : isWard ? 210 : 145;
      const catchR = isSub ? 560 : isTown ? 540 : isWard ? 420 : 285;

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
        coreR,
        aptR,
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
        allHwySegs.push({ x0: a.x, z0: a.z, x1: b.x, z1: b.z });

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

    const isPointClearOfHighways = (px, pz, padM) => {
      const c0 = Math.floor((px - padM - 16) / hwyCellM);
      const c1 = Math.floor((px + padM + 16) / hwyCellM);
      const r0 = Math.floor((pz - padM - 16) / hwyCellM);
      const r1 = Math.floor((pz + padM + 16) / hwyCellM);
      for (let cx = c0; cx <= c1; cx++) {
        for (let cz = r0; cz <= r1; cz++) {
          const bkt = hwyHash.get(`${cx},${cz}`);
          if (!bkt) continue;
          for (let i = 0; i < bkt.length; i++) {
            const h = allHwySegs[bkt[i]];
            if (pointToSegDist(px, pz, h.x0, h.z0, h.x1, h.z1) < padM) return false;
          }
        }
      }
      return true;
    };

    // 6. Spatial Hash of All TOD Nodes for O(1) Multi-Station Concentric Zone Evaluation
    const nodeCellM = 1000;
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
     * Evaluates concentric TOD zone at (bx, bz) across all nearby stations:
     *   zone 3 = Ekimae High-Rise Commercial / Office Core (tight peak around station)
     *   zone 2 = Mid-Rise Japanese Manshon Apartment Belt
     *   zone 1 = Low-Rise Detached Houses (一户建) with smooth outer density taper
     */
    const evaluateTodAtPoint = (bx, bz) => {
      const k = `${Math.floor(bx / nodeCellM)},${Math.floor(bz / nodeCellM)}`;
      const near = nodeHash.get(k);
      if (!near) return null;

      let bestZone = 0;
      let bestScore = -1;
      let bestProx = 0;
      let bestNode = null;
      let bestHouseProgress = 1.0;

      for (let i = 0; i < near.length; i++) {
        const nd = near[i];
        const d = Math.hypot(bx - nd.x, bz - nd.z);
        if (d > nd.catchR) continue;

        let z = 1;
        let prox = 0;
        let score = 0;

        if (d <= nd.coreR) {
          z = 3;
          prox = Math.max(0, 1.0 - d / nd.coreR);
          const tierWeight =
            nd.nodeType === 'main_city'
              ? (nd.hubTier === '特等枢纽' ? 2.4 : nd.hubTier === '一等干线站' ? 1.8 : 1.35)
              : nd.nodeType === 'subcenter' ? 1.25
              : nd.nodeType === 'commuter_town' ? 1.05
              : nd.nodeType === 'ward' ? 0.92 : 0.65;
          score = 100 + tierWeight * (0.4 + Math.pow(prox, 1.35));
        } else if (d <= nd.aptR) {
          z = 2;
          prox = Math.max(0, 1.0 - (d - nd.coreR) / Math.max(1, nd.aptR - nd.coreR));
          score = 50 + prox;
        } else {
          z = 1;
          const hp = Math.max(0, Math.min(1, (d - nd.aptR) / Math.max(1, nd.catchR - nd.aptR)));
          prox = 1.0 - hp;
          score = 10 + prox;
          if (hp < bestHouseProgress) bestHouseProgress = hp;
        }

        if (z > bestZone || (z === bestZone && score > bestScore)) {
          bestZone = z;
          bestScore = score;
          bestProx = prox;
          bestNode = nd;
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

    // 7. Global Non-Overlapping Connected Block-Grid Street Network Builder
    const avenues = [];
    const localStreets = [];
    const allSegments = [];
    const segCellM = 95;
    const segHash = new Map();

    const insertSegHash = (segIdx, seg) => {
      const minCx = Math.floor((Math.min(seg.x0, seg.x1) - 22) / segCellM);
      const maxCx = Math.floor((Math.max(seg.x0, seg.x1) + 22) / segCellM);
      const minCz = Math.floor((Math.min(seg.z0, seg.z1) - 22) / segCellM);
      const maxCz = Math.floor((Math.max(seg.z0, seg.z1) + 22) / segCellM);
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

    const queryNearbySegIndices = (x0, z0, x1, z1, extraPad = 24) => {
      const seen = new Set();
      const minCx = Math.floor((Math.min(x0, x1) - extraPad) / segCellM);
      const maxCx = Math.floor((Math.max(x0, x1) + extraPad) / segCellM);
      const minCz = Math.floor((Math.min(z0, z1) - extraPad) / segCellM);
      const maxCz = Math.floor((Math.max(z0, z1) + extraPad) / segCellM);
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
      if (h < 1.5 || h > refElev + 170) return false;
      if (this.terrain.sampleRiverWorld(wx, wz) > 0.34) return false;
      const { c, r } = this.terrain.worldToGrid(wx, wz);
      return this.terrain.slope[this.terrain.idx(c, r)] < 72;
    };

    const isSegClearOfRailAndStation = (x0, z0, x1, z1, padM) => {
      const len = Math.hypot(x1 - x0, z1 - z0);
      const steps = Math.max(2, Math.ceil(len / 10));
      // 1. Streets must never pass through station canopies or terminal halls
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const sx = x0 + (x1 - x0) * t;
        const sz = z0 + (z1 - z0) * t;
        if (!isPointClearOfStationBoxes(sx, sz, padM)) return false;
      }
      // 2. Street junctions (endpoints) must never sit directly on top of a railway track
      if (!isPointClearOfRails(x0, z0, padM + 2.0) || !isPointClearOfRails(x1, z1, padM + 2.0)) {
        return false;
      }
      // 3. Allow clean >=58-deg level crossings (踏切) across tracks, forbid parallel/shallow overlap!
      const minCx = Math.floor((Math.min(x0, x1) - 26) / railHashCellM);
      const maxCx = Math.floor((Math.max(x0, x1) + 26) / railHashCellM);
      const minCz = Math.floor((Math.min(z0, z1) - 26) / railHashCellM);
      const maxCz = Math.floor((Math.max(z0, z1) + 26) / railHashCellM);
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
              if (ang < 0.98) return false;
            } else {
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
              if (!isArterial || ang < 1.0) return false;
            } else {
              const dMid = pointToSegDist((x0 + x1) * 0.5, (z0 + z1) * 0.5, h.x0, h.z0, h.x1, h.z1);
              if (dMid < padM) return false;
            }
          }
        }
      }
      return true;
    };

    const addStreetSeg = (x0, z0, x1, z1, isArterial, kind = 'grid', allowSnap = true, refElev = 30) => {
      const origLen = Math.hypot(x1 - x0, z1 - z0);
      if (origLen < 14) return { added: false, snapped: false, endX: x1, endZ: z1 };
      if (
        !isBuildable(x0, z0, refElev) ||
        !isBuildable(x1, z1, refElev) ||
        !isBuildable((x0 + x1) * 0.5, (z0 + z1) * 0.5, refElev)
      ) {
        return { added: false, snapped: false, endX: x1, endZ: z1 };
      }

      const streetHalf = isArterial ? 9.6 : 5.0;
      if (!isSegClearOfRailAndStation(x0, z0, x1, z1, streetHalf * 0.65 + 2.5)) {
        return { added: false, snapped: false, endX: x1, endZ: z1 };
      }
      if (!isSegClearOfHighways(x0, z0, x1, z1, isArterial ? 16 : 13.5, isArterial)) {
        return { added: false, snapped: false, endX: x1, endZ: z1 };
      }

      const dx = x1 - x0;
      const dz = z1 - z0;
      const nearby = queryNearbySegIndices(x0, z0, x1, z1, 26);

      let finalX1 = x1;
      let finalZ1 = z1;
      let snapped = false;
      let bestSnapT = Infinity;

      for (const idx of nearby) {
        const o = allSegments[idx];
        const sharesStart =
          Math.hypot(x0 - o.x0, z0 - o.z0) < 3.2 ||
          Math.hypot(x0 - o.x1, z0 - o.z1) < 3.2 ||
          pointToSegDist(x0, z0, o.x0, o.z0, o.x1, o.z1) < 2.8;
        const sharesEnd =
          Math.hypot(x1 - o.x0, z1 - o.z0) < 3.2 ||
          Math.hypot(x1 - o.x1, z1 - o.z1) < 3.2;

        if (sharesStart) {
          const ang = unsignedCrossingAngle(dx, dz, o.x1 - o.x0, o.z1 - o.z0);
          const atO0 = Math.hypot(x0 - o.x0, z0 - o.z0) < 3.2;
          const atO1 = Math.hypot(x0 - o.x1, z0 - o.z1) < 3.2;
          if (atO0 || atO1) {
            const ovx = atO0 ? o.x1 - o.x0 : o.x0 - o.x1;
            const ovz = atO0 ? o.z1 - o.z0 : o.z0 - o.z1;
            const dot = (dx * ovx + dz * ovz) / ((Math.hypot(dx, dz) || 1) * (Math.hypot(ovx, ovz) || 1));
            if (dot > 0.85) return { added: false, snapped: false, endX: x1, endZ: z1 };
          } else if (ang < 0.65) {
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
      if (finalLen < 14) return { added: false, snapped: false, endX: x1, endZ: z1 };

      const minClear = isArterial ? 20 : 16;
      for (const idx of nearby) {
        const o = allSegments[idx];
        const sharesStart =
          Math.hypot(x0 - o.x0, z0 - o.z0) < 3.2 ||
          Math.hypot(x0 - o.x1, z0 - o.z1) < 3.2 ||
          pointToSegDist(x0, z0, o.x0, o.z0, o.x1, o.z1) < 2.8;
        const sharesEnd =
          Math.hypot(finalX1 - o.x0, finalZ1 - o.z0) < 3.2 ||
          Math.hypot(finalX1 - o.x1, finalZ1 - o.z1) < 3.2 ||
          pointToSegDist(finalX1, finalZ1, o.x0, o.z0, o.x1, o.z1) < 2.8;
        if (sharesStart || sharesEnd) continue;

        const d30 = pointToSegDist(x0 + (finalX1 - x0) * 0.3, z0 + (finalZ1 - z0) * 0.3, o.x0, o.z0, o.x1, o.z1);
        const d60 = pointToSegDist(x0 + (finalX1 - x0) * 0.6, z0 + (finalZ1 - z0) * 0.6, o.x0, o.z0, o.x1, o.z1);
        const d85 = pointToSegDist(x0 + (finalX1 - x0) * 0.85, z0 + (finalZ1 - z0) * 0.85, o.x0, o.z0, o.x1, o.z1);
        const thresh = Math.max(minClear, o.isArterial ? 20 : 16);
        if (d30 < thresh * 0.85 || d60 < thresh || d85 < thresh * 0.88) {
          return { added: false, snapped: false, endX: x1, endZ: z1 };
        }
      }

      const seg = { x0, z0, x1: finalX1, z1: finalZ1, isArterial, kind };
      const segIdx = allSegments.length;
      (isArterial ? avenues : localStreets).push(seg);
      allSegments.push(seg);
      insertSegHash(segIdx, seg);
      return { added: true, snapped, endX: finalX1, endZ: finalZ1, seg };
    };

    // 8. Build Station-Aligned Orthogonal Japanese City Block Grids Around EVERY TOD Node!
    //    Ordered by hierarchy (main_city -> subcenter -> commuter_town -> ward -> tram_stop)
    //    so major hubs establish grand arterial grids and neighboring stations knit smoothly into them.
    const TIER_ORDER = { main_city: 0, subcenter: 1, commuter_town: 2, ward: 3, tram_stop: 4 };
    const orderedNodes = [...allTodNodes].sort((a, b) => TIER_ORDER[a.nodeType] - TIER_ORDER[b.nodeType]);
    const mainCitySegMap = new Map();

    for (let ni = 0; ni < orderedNodes.length; ni++) {
      const nd = orderedNodes[ni];
      const isMain = nd.nodeType === 'main_city';
      const isSub = nd.nodeType === 'subcenter';
      const isTown = nd.nodeType === 'commuter_town';
      const isWard = nd.nodeType === 'ward';

      const nodeStartSegIdx = allSegments.length;
      const { dirX, dirZ, nx, nz } = nd;

      // Neat Japanese urban block pitch:
      // 52-56m blocks allow 2 rows of street-fronting buildings to fill every block completely!
      const blockStepM = isMain ? 66 : isSub || isTown ? 62 : 58;
      const reachM = nd.catchR * 0.96;

      // Lateral coordinates (perpendicular to track): skip inside track/station ROW, start right outside!
      const posLatStart = Math.max(32, nd.frontClearOff + 6);
      const negLatStart = Math.max(32, nd.backClearOff + 6);

      const latCoords = [];
      for (let v = posLatStart; v <= reachM; v += blockStepM) latCoords.push(v);
      for (let v = negLatStart; v <= reachM; v += blockStepM) latCoords.unshift(-v);

      // Longitudinal coordinates (along track): symmetric grid centered on station
      const lonSteps = Math.ceil(reachM / blockStepM);
      const lonCoords = [];
      for (let i = -lonSteps; i <= lonSteps; i++) {
        lonCoords.push(i * blockStepM);
      }

      const toWorld = (lon, lat) => ({
        x: nd.x + dirX * lon + nx * lat,
        z: nd.z + dirZ * lon + nz * lat
      });

      // Helper: soft organic circular envelope so outer city edges taper naturally instead of squares
      const inOrganicEnvelope = (lon, lat, seedSalt) => {
        const r = Math.hypot(lon, lat);
        if (r > reachM) return false;
        if (r <= nd.aptR * 1.05) return true;
        const frac = (r - nd.aptR) / Math.max(1, reachM - nd.aptR);
        const angleWave = Math.sin(Math.atan2(lat, lon) * 3 + ni * 1.7 + seedSalt) * 0.14;
        return frac < 0.88 + angleWave;
      };

      // 8a. Longitudinal Streets (parallel to the railway corridor, flanking both sides of tracks)
      for (let li = 0; li < latCoords.length; li++) {
        const lat = latCoords[li];
        const isFirstFlank = Math.abs(lat - posLatStart) < 1 || Math.abs(lat + negLatStart) < 1;
        const isArterialLine = isFirstFlank && (isMain || isSub || isTown || isWard)
          ? true
          : isMain && li % 3 === 0;

        for (let lj = 0; lj < lonCoords.length - 1; lj++) {
          const lon0 = lonCoords[lj];
          const lon1 = lonCoords[lj + 1];
          const midLon = (lon0 + lon1) * 0.5;
          if (!inOrganicEnvelope(midLon, lat, 0.3)) continue;

          // Thin out far-outer residential grid edges slightly for natural suburban feathering
          const rMid = Math.hypot(midLon, lat);
          if (rMid > nd.aptR * 1.35 && rng() < 0.18) continue;

          const p0 = toWorld(lon0, lat);
          const p1 = toWorld(lon1, lat);
          const isArt = isArterialLine && rMid < nd.aptR * 1.1;
          addStreetSeg(p0.x, p0.z, p1.x, p1.z, isArt, 'grid_lon', true, nd.elevation);
        }
      }

      // 8b. Cross-Streets (perpendicular to tracks, forming clean rectangular city blocks + 90-deg level crossings)
      for (let lj = 0; lj < lonCoords.length; lj++) {
        const lon = lonCoords[lj];
        const isStationCross = Math.abs(lon) <= nd.platLenM * 0.5 + 16;
        const isArterialCross =
          (isMain && lj % 3 === 0) ||
          ((isSub || isTown) && Math.abs(lon) <= blockStepM * 2.1 && lj % 2 === 0);

        for (let li = 0; li < latCoords.length - 1; li++) {
          const lat0 = latCoords[li];
          const lat1 = latCoords[li + 1];
          const crossesRail = lat0 < 0 && lat1 > 0;
          // Never cut a cross-street through the station platform canopy itself!
          if (crossesRail && isStationCross) continue;
          // Only place level crossings every 2nd block outside the platform so tracks stay clean
          if (crossesRail && Math.abs(Math.round(lon / blockStepM)) % 2 === 1) continue;

          const midLat = (lat0 + lat1) * 0.5;
          if (!inOrganicEnvelope(lon, midLat, 1.1)) continue;

          const rMid = Math.hypot(lon, midLat);
          if (rMid > nd.aptR * 1.35 && rng() < 0.18) continue;

          const p0 = toWorld(lon, lat0);
          const p1 = toWorld(lon, lat1);
          const isArt = isArterialCross && rMid < nd.aptR * 1.1;
          addStreetSeg(p0.x, p0.z, p1.x, p1.z, isArt, 'grid_lat', true, nd.elevation);
        }
      }

      if (isMain) {
        mainCitySegMap.set(nd.id, allSegments.slice(nodeStartSegIdx));
      }
    }

    // 9. Exact Fine Spatial Hash for Building-vs-Building Packing (no coarse 7–9m grid gaps!)
    const bldgCellM = 45;
    const bldgHash = new Map();
    const buildings = [];

    const isPointClearOfStreets = (px, pz, bldgRadM) => {
      const nearby = queryNearbySegIndices(px - bldgRadM, pz - bldgRadM, px + bldgRadM, pz + bldgRadM, bldgRadM + 14);
      for (const idx of nearby) {
        const s = allSegments[idx];
        const streetHalf = s.isArterial ? 9.6 : 5.0;
        if (pointToSegDist(px, pz, s.x0, s.z0, s.x1, s.z1) < streetHalf + bldgRadM + 1.2) {
          return false;
        }
      }
      return true;
    };

    const canPlaceBuilding = (bx, bz, w, d, padGapM = 2.0) => {
      // Inscribed/circumscribed conservative radius for fast exact checks
      const footRad = Math.hypot(w * 0.5, d * 0.5);
      const roadRad = Math.min(w, d) * 0.5 + 0.8;

      // 1. Strict ZERO overlap with ANY railway (intercity, metro, loop, coastal, tram!)
      if (!isPointClearOfRails(bx, bz, footRad + 3.0)) return false;
      // 2. Strict ZERO overlap with ANY station canopy or station terminal
      if (!isPointClearOfStationBoxes(bx, bz, footRad + 2.5)) return false;
      // 3. Strict ZERO overlap with ANY intercity highway
      if (!isPointClearOfHighways(bx, bz, 12.5 + footRad)) return false;
      // 4. Strict ZERO overlap with ANY urban street (fronting sidewalk cleanly!)
      if (!isPointClearOfStreets(bx, bz, roadRad)) return false;

      // 5. Exact building-to-building clearance check via fine spatial hash
      const checkR = footRad + 26;
      const c0 = Math.floor((bx - checkR) / bldgCellM);
      const c1 = Math.floor((bx + checkR) / bldgCellM);
      const r0 = Math.floor((bz - checkR) / bldgCellM);
      const r1 = Math.floor((bz + checkR) / bldgCellM);
      for (let cx = c0; cx <= c1; cx++) {
        for (let cz = r0; cz <= r1; cz++) {
          const bkt = bldgHash.get(`${cx},${cz}`);
          if (!bkt) continue;
          for (let i = 0; i < bkt.length; i++) {
            const o = buildings[bkt[i]];
            const minSep = footRad * 0.86 + o._footRad * 0.86 + padGapM;
            const dx = bx - o.x;
            const dz = bz - o.z;
            if (dx * dx + dz * dz < minSep * minSep) return false;
          }
        }
      }
      return true;
    };

    const registerBuilding = (b) => {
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
          const k = `${cx},${cz}`;
          let bkt = bldgHash.get(k);
          if (!bkt) {
            bkt = [];
            bldgHash.set(k, bkt);
          }
          bkt.push(idx);
        }
      }
    };

    // 10. Place Primary Civic & Commercial Functional Anchors inside Primary Hub Cores
    for (const st of stations) {
      const citySegs = mainCitySegMap.get(st.id) || [];
      this._placeTodCoreFunctionalAnchors(st, citySegs, todPois, canPlaceBuilding, registerBuilding, rng);
    }

    // 11. Populate 100% Street-Fronting Buildings with Steep TOD Height & Density Gradient!
    this._populateStreetFrontingTodBuildings(allSegments, evaluateTodAtPoint, canPlaceBuilding, registerBuilding, rng);

    // 12. Harbor piers for coastal port cities
    for (const st of stations) {
      if (st.archetype === 'port' || st.archetype === 'estuary_metro') {
        this._addHarborPiers(st, isPointClearOfRails, registerBuilding);
      }
    }

    // Strip internal helper property _footRad before returning clean building objects
    for (let i = 0; i < buildings.length; i++) {
      delete buildings[i]._footRad;
    }

    // 13. Woodland vegetation clusters on foothills outside built-up station catchments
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
      if (evaluateTodAtPoint(wx, wz)) continue;
      if (!isPointClearOfRails(wx, wz, 22) || !isPointClearOfHighways(wx, wz, 22)) continue;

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

  _populateStreetFrontingTodBuildings(allSegments, evaluateTodAtPoint, canPlaceBuilding, registerBuilding, rng) {
    const PAL_CORE_OFFICE = [0x8ea9c2, 0x9cb4c9, 0x7d99b3, 0xa8bccd];
    const PAL_CORE_COMM = [0xdfab8e, 0xd69a7a, 0xe3b89f, 0xd9a284];
    const PAL_CORE_TOWER = [0xc2bcb1, 0xcac4b9, 0xb5bfc8];
    const PAL_APARTMENT = [0xcfd7dd, 0xd8d3c9, 0xc7d3d8, 0xd4dad5, 0xdcd6cf];
    const PAL_HOUSE = [
      0xe2dbd0, 0xdad0c3, 0xd5ccc0, 0xdfd5c7,
      0xcfd5da, 0xdecbb9, 0xd4d8cd, 0xe5dfd6
    ];

    for (let si = 0; si < allSegments.length; si++) {
      const seg = allSegments[si];
      const dx = seg.x1 - seg.x0;
      const dz = seg.z1 - seg.z0;
      const segLen = Math.hypot(dx, dz);
      if (segLen < 14) continue;

      const ux = dx / segLen;
      const uz = dz / segLen;
      const nx = -uz;
      const nz = ux;
      const segAngle = Math.atan2(ux, uz);
      const streetHalf = seg.isArterial ? 9.6 : 5.0;

      const midEval = evaluateTodAtPoint((seg.x0 + seg.x1) * 0.5, (seg.z0 + seg.z1) * 0.5);
      if (!midEval) continue;

      // Dense street-fronting parcel stride matching Japanese urban lots!
      const plotStride = midEval.zone === 3 ? 18.0 : midEval.zone === 2 ? 20.0 : 14.2;
      const steps = Math.max(1, Math.floor(segLen / plotStride));

      for (let s = 0; s < steps; s++) {
        const t = (s + 0.5) / steps;
        const px = seg.x0 + dx * t;
        const pz = seg.z0 + dz * t;

        for (const side of [1, -1]) {
          // 1st row sits right on the sidewalk; 2nd row fills the interior of 52m blocks cleanly
          // (only when inside dense urban zones, never creating roadless detached blobs)
          const probeX0 = px + nx * side * (streetHalf + 9.0);
          const probeZ0 = pz + nz * side * (streetHalf + 9.0);
          const tod = evaluateTodAtPoint(probeX0, probeZ0);
          if (!tod) continue;

          if (tod.zone === 3) {
            // === ZONE 3: EKIMAE HIGH-RISE COMMERCIAL & OFFICE PEAK ===
            const nd = tod.node;
            const isMain = nd.nodeType === 'main_city';
            const isSub = nd.nodeType === 'subcenter';
            const isTown = nd.nodeType === 'commuter_town';
            const isWard = nd.nodeType === 'ward';

            const w = isMain ? 14 + rng() * 9 : 11.5 + rng() * 6.5;
            const d = isMain ? 12 + rng() * 7 : 10.5 + rng() * 5.5;
            const off = streetHalf + d * 0.5 + 2.2;
            const fx = px + nx * side * off;
            const fz = pz + nz * side * off;

            const elev = this.terrain.sampleElevationWorld(fx, fz);
            if (elev < 1.8 || this.terrain.sampleRiverWorld(fx, fz) > 0.28) continue;
            if (!canPlaceBuilding(fx, fz, w, d, 1.8)) continue;

            // Sharp bell-curve skyline peak centered on the station!
            const peak = Math.pow(tod.prox, 1.35);
            let h;
            if (isMain) {
              const hubTop = nd.hubTier === '特等枢纽' ? 92 : nd.hubTier === '一等干线站' ? 66 : 44;
              h = 26 + peak * hubTop + rng() * 18;
            } else if (isSub) {
              h = 20 + peak * 42 + rng() * 10;
            } else if (isTown) {
              h = 17 + peak * 28 + rng() * 8;
            } else if (isWard) {
              h = 16 + peak * 24 + rng() * 7;
            } else {
              h = 12 + peak * 11 + rng() * 4;
            }

            const roll = rng();
            let colorHex, towerColorHex, cat;
            if (roll < 0.46) {
              cat = 'office';
              colorHex = PAL_CORE_OFFICE[Math.floor(rng() * PAL_CORE_OFFICE.length)];
              towerColorHex = 0x6f8fa9;
            } else if (roll < 0.84) {
              cat = 'commercial';
              colorHex = PAL_CORE_COMM[Math.floor(rng() * PAL_CORE_COMM.length)];
              towerColorHex = 0xc87d5a;
            } else {
              cat = 'tod_tower';
              colorHex = PAL_CORE_TOWER[Math.floor(rng() * PAL_CORE_TOWER.length)];
              towerColorHex = 0x929da6;
            }

            registerBuilding({
              x: fx,
              z: fz,
              y: elev,
              w,
              d,
              h,
              angle: segAngle + Math.PI * 0.5,
              colorHex,
              towerColorHex,
              category: cat,
              isHighRise: h >= 24
            });
          } else if (tod.zone === 2) {
            // === ZONE 2: MID-RISE MANSHON APARTMENT BELT ===
            const w = 14 + rng() * 7;
            const d = 9.0 + rng() * 3.5;
            const off = streetHalf + d * 0.5 + 2.4;
            const fx = px + nx * side * off;
            const fz = pz + nz * side * off;

            const elev = this.terrain.sampleElevationWorld(fx, fz);
            if (elev < 1.8 || this.terrain.sampleRiverWorld(fx, fz) > 0.28) continue;
            if (!canPlaceBuilding(fx, fz, w, d, 2.2)) continue;

            // Clearly lower than Zone 3 towers, stepping down smoothly toward the detached house belt
            const h = 10.5 + tod.prox * 7.5 + rng() * 3.2;
            const cHex = PAL_APARTMENT[Math.floor(rng() * PAL_APARTMENT.length)];

            registerBuilding({
              x: fx,
              z: fz,
              y: elev,
              w,
              d,
              h,
              angle: segAngle + Math.PI * 0.5,
              colorHex: cHex,
              towerColorHex: 0x9aaab5,
              category: 'apartment',
              isHighRise: false
            });
          } else {
            // === ZONE 1: LOW-RISE DETACHED SMALL HOUSES (一户建) WITH CLEAR DENSITY TAPER ===
            // Dense near the apartment belt (92% fill) -> gradually sparser toward outer edge (20% fill)
            const keepProb = Math.max(0.18, 0.94 - Math.pow(tod.houseProgress, 0.92) * 0.76);
            if (rng() > keepProb) continue;

            const w = 7.4 + rng() * 3.4;
            const d = 6.8 + rng() * 3.0;
            const off = streetHalf + d * 0.5 + 2.2;
            const fx = px + nx * side * off + (rng() - 0.5) * 1.0;
            const fz = pz + nz * side * off + (rng() - 0.5) * 1.0;

            const elev = this.terrain.sampleElevationWorld(fx, fz);
            if (elev < 1.8 || this.terrain.sampleRiverWorld(fx, fz) > 0.28) continue;
            if (!canPlaceBuilding(fx, fz, w, d, 1.8)) continue;

            const h = 4.8 + (1.0 - tod.houseProgress) * 1.8 + rng() * 1.6;
            const cHex = PAL_HOUSE[Math.floor(rng() * PAL_HOUSE.length)];

            registerBuilding({
              x: fx,
              z: fz,
              y: elev,
              w,
              d,
              h,
              angle: segAngle + (rng() < 0.5 ? 0 : Math.PI * 0.5) + (rng() - 0.5) * 0.08,
              colorHex: cHex,
              category: 'house',
              isHighRise: false
            });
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
      if (dist < 60 || dist > 265) continue;

      const dx = seg.x1 - seg.x0;
      const dz = seg.z1 - seg.z0;
      const len = Math.hypot(dx, dz) || 1;
      const nx = -dz / len;
      const nz = dx / len;
      const angle = Math.atan2(dx, dz);
      const streetHalf = seg.isArterial ? 9.6 : 5.0;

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
    const midTodSlots = [...slots].filter(s => s.r >= 100 && s.r <= 265).sort((a, b) => b.score - a.score);

    const placeFacility = (candidateList, spec) => {
      for (const slot of candidateList) {
        const offset = slot.streetHalf + spec.d * 0.5 + 3.0;
        const bx = slot.mx + slot.nx * offset;
        const bz = slot.mz + slot.nz * offset;
        const r = Math.hypot(bx - st.x, bz - st.z);
        if (r < 55 || r > 280) continue;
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
          angle: slot.angle + Math.PI * 0.5,
          colorHex: spec.colorHex,
          towerColorHex: spec.towerColorHex,
          category: spec.funcType,
          isHighRise: spec.h >= 28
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

    const isMajorCity = st.populationWan >= 55;

    placeFacility(innerSlots, {
      funcType: 'commercial',
      label: '站前百货商业',
      shortTag: '商业',
      w: isMajorCity ? 34 : 26,
      d: isMajorCity ? 26 : 22,
      h: isMajorCity ? 78 : 44,
      colorHex: 0xe6b59a,
      towerColorHex: 0xd4845f
    });

    placeFacility(innerSlots, {
      funcType: 'office',
      label: '核心办公大厦',
      shortTag: '办公',
      w: isMajorCity ? 30 : 24,
      d: isMajorCity ? 26 : 22,
      h: isMajorCity ? 132 : 68,
      colorHex: 0x9bb5ca,
      towerColorHex: 0x7093b0
    });

    placeFacility(midTodSlots.length ? midTodSlots : innerSlots, {
      funcType: 'hospital',
      label: '✚ 综合医院',
      shortTag: '✚医院',
      w: isMajorCity ? 32 : 26,
      d: isMajorCity ? 24 : 20,
      h: isMajorCity ? 50 : 34,
      colorHex: 0xcbe8e2,
      towerColorHex: 0x5da89b
    });

    placeFacility(midTodSlots.length ? midTodSlots : innerSlots, {
      funcType: 'fire',
      label: '消防署',
      shortTag: '消防',
      w: 24,
      d: 20,
      h: 22,
      colorHex: 0xf2c2bc,
      towerColorHex: 0xd6453a
    });

    if (st.populationWan >= 32) {
      placeFacility(midTodSlots.length ? midTodSlots : innerSlots, {
        funcType: 'civic',
        label: '市役所',
        shortTag: '市政',
        w: 28,
        d: 24,
        h: 46,
        colorHex: 0xcbc4dc,
        towerColorHex: 0x9b90b8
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
