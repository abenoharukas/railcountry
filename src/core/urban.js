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
    const registerRailSeg = (x0, z0, x1, z1, halfW) => {
      const idx = allRailSegs.length;
      allRailSegs.push({ x0, z0, x1, z1, halfW });
      const pad = halfW + 22;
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
      const pad = extraRadM + 24;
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

    // 3. Reserve ALL Intercity Railways (non-tunnel) & ALL Urban Railways (loop, metro, coastal, tram)
    for (const line of railwayLines) {
      const coarseHalfM = line.trackSpec.trackCount === 4 ? 30 : line.trackSpec.trackCount === 2 ? 22 : 16;
      const exactHalfM = line.trackSpec.trackCount === 4 ? 19 : line.trackSpec.trackCount === 2 ? 13 : 9.5;
      for (let i = 0; i < line.stakes.length - 1; i++) {
        const a = line.stakes[i];
        const b = line.stakes[i + 1];
        markGlobalSeg(a.x, a.z, b.x, b.z, coarseHalfM, 1);
        if (a.struct !== 'tunnel' || b.struct !== 'tunnel') {
          registerRailSeg(a.x, a.z, b.x, b.z, exactHalfM);
        }
      }
    }

    if (urbanRailData && urbanRailData.urbanLines) {
      for (const uLine of urbanRailData.urbanLines) {
        const code = uLine.spec.code;
        // Tight realistic physical rail median half-width so twin flanking roads hug right beside the tracks!
        const rowHalfM =
          code === 'urban_loop' ? 7.5 :
          code === 'coastal_rail' ? 7.5 :
          code === 'urban_metro' ? 7.0 :
          6.0; // urban_tram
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
    const registerStationBox = (x, z, w, d, angle, padM = 3.0) => {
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
      const platLenM = isHub ? 290 : isMajor ? 230 : 175;
      const platWidthM = isHub ? 48 : isMajor ? 36 : 24;
      const nx = -dirZ;
      const nz = dirX;

      stationStructures.push({
        kind: 'canopy',
        x: st.x,
        z: st.z,
        y: st.elevation,
        w: platWidthM,
        d: platLenM,
        h: isHub ? 18 : 13,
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
      registerStationBox(st.x, st.z, platWidthM, platLenM, angle, 4.0);

      const termW = isHub ? 44 : isMajor ? 34 : 26;
      const termD = isHub ? 124 : isMajor ? 92 : 66;
      const hallOff = platWidthM * 0.5 + termW * 0.5 + 10;
      let hasTerminal = false;
      let termSide = 1;

      for (const side of [1, -1]) {
        const hx = st.x + nx * side * hallOff;
        const hz = st.z + nz * side * hallOff;
        const hElev = this.terrain.sampleElevationWorld(hx, hz);
        const termRad = Math.hypot(termW * 0.5, termD * 0.5) * 0.56;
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
            h: isHub ? 92 : isMajor ? 60 : 34,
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
          registerStationBox(hx, hz, termW, termD, angle, 4.0);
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

      // Strict 2-tier radii: Core = high-rise zone (~380m on major hubs), outer = low-rise houses only!
      const coreR = isHub ? 380 : isMajor ? 310 : 250;
      const catchR = isHub ? 980 : isMajor ? 850 : 700;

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

      const platW = isTown ? 20 : isSub ? 20 : isWard ? 15 : 10;
      const platD = isTown ? 130 : isSub ? 118 : isWard ? 98 : 44;
      stationStructures.push({
        kind: 'canopy',
        x: w.x,
        z: w.z,
        y: w.elevation,
        w: platW,
        d: platD,
        h: isSub || isTown ? 11 : isWard ? 8 : 6,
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
      registerStationBox(w.x, w.z, platW, platD, angle, 3.5);

      const frontClearOff = platW * 0.5 + 16;
      const backClearOff = platW * 0.5 + 16;

      // Core high-rise zone: ~200m radius (400m diameter "方圆400米") on metro stations,
      // 235m on transfer subcenters, 200m on commuter towns; outside core = 100% low-rise houses!
      const coreR = isSub ? 235 : isTown ? 200 : isWard ? 195 : 115;
      const catchR = isSub ? 580 : isTown ? 540 : isWard ? 450 : 300;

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

        const c0 = Math.floor((Math.min(a.x, b.x) - 32) / hwyCellM);
        const c1 = Math.floor((Math.max(a.x, b.x) + 32) / hwyCellM);
        const r0 = Math.floor((Math.min(a.z, b.z) - 32) / hwyCellM);
        const r1 = Math.floor((Math.max(a.z, b.z) + 32) / hwyCellM);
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

    // 6. Spatial Hash of All TOD Nodes for O(1) 2-Tier Zone Evaluation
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
     * Strict 2-tier TOD evaluation:
     *   zone 2 (High-Rise Core): inside station's coreR (~200m radius / 400m diameter on wards, up to 380m on hubs)
     *   zone 1 (Low-Rise Houses): outside coreR up to catchR — 100% low-rise detached houses tapering smoothly outward!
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

        if (d <= nd.coreR) {
          const prox = Math.max(0, 1.0 - d / nd.coreR);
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
          const hp = Math.max(0, Math.min(1, (d - nd.coreR) / Math.max(1, nd.catchR - nd.coreR)));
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

    // 7. Global Street Network Builder (Twin Rail-Flanking Roads + Radial-Concentric Station Webs)
    const avenues = [];
    const localStreets = [];
    const allSegments = [];
    const segCellM = 95;
    const segHash = new Map();

    const insertSegHash = (segIdx, seg) => {
      const minCx = Math.floor((Math.min(seg.x0, seg.x1) - 20) / segCellM);
      const maxCx = Math.floor((Math.max(seg.x0, seg.x1) + 20) / segCellM);
      const minCz = Math.floor((Math.min(seg.z0, seg.z1) - 20) / segCellM);
      const maxCz = Math.floor((Math.max(seg.z0, seg.z1) + 20) / segCellM);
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

    const queryNearbySegIndices = (x0, z0, x1, z1, extraPad = 22) => {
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
      if (h < 1.5 || h > refElev + 175) return false;
      if (this.terrain.sampleRiverWorld(wx, wz) > 0.34) return false;
      const { c, r } = this.terrain.worldToGrid(wx, wz);
      return this.terrain.slope[this.terrain.idx(c, r)] < 72;
    };

    const isSegClearOfRailAndStation = (x0, z0, x1, z1, padM, isRailFlank = false) => {
      const len = Math.hypot(x1 - x0, z1 - z0);
      const steps = Math.max(2, Math.ceil(len / 8));
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const sx = x0 + (x1 - x0) * t;
        const sz = z0 + (z1 - z0) * t;
        if (!isPointClearOfStationBoxes(sx, sz, isRailFlank ? 1.2 : padM)) return false;
      }
      if (isRailFlank) {
        // Twin rail-flanking boulevards are geometrically offset >= 11m outside their own track
        // and smoothly flared around station canopies; allow clean crossings at transfer rail junctions!
        return true;
      }
      // Regular street endpoints must never sit directly on top of a railway track
      const railEndPad = padM + 1.0;
      if (!isPointClearOfRails(x0, z0, railEndPad) || !isPointClearOfRails(x1, z1, railEndPad)) {
        return false;
      }

      const minCx = Math.floor((Math.min(x0, x1) - 22) / railHashCellM);
      const maxCx = Math.floor((Math.max(x0, x1) + 22) / railHashCellM);
      const minCz = Math.floor((Math.min(z0, z1) - 22) / railHashCellM);
      const maxCz = Math.floor((Math.max(z0, z1) + 22) / railHashCellM);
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
              if (ang < 0.48) return false;
            } else {
              const dMid = pointToSegDist((x0 + x1) * 0.5, (z0 + z1) * 0.5, rs.x0, rs.z0, rs.x1, rs.z1);
              if (dMid < rs.halfW + padM * 0.85) return false;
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
              if (ang < 0.62) return false;
            } else {
              const dMid = pointToSegDist((x0 + x1) * 0.5, (z0 + z1) * 0.5, h.x0, h.z0, h.x1, h.z1);
              if (dMid < padM) return false;
            }
          }
        }
      }
      return true;
    };

    const addStreetSeg = (x0, z0, x1, z1, isArterial, kind = 'spoke', allowSnap = true, refElev = 30) => {
      const origLen = Math.hypot(x1 - x0, z1 - z0);
      if (origLen < 12) return { added: false, snapped: false, endX: x1, endZ: z1 };
      if (
        !isBuildable(x0, z0, refElev) ||
        !isBuildable(x1, z1, refElev) ||
        !isBuildable((x0 + x1) * 0.5, (z0 + z1) * 0.5, refElev)
      ) {
        return { added: false, snapped: false, endX: x1, endZ: z1 };
      }

      const isRailFlank = kind === 'rail_flank';
      const streetHalf = isArterial ? 5.6 : 3.4;
      if (!isSegClearOfRailAndStation(x0, z0, x1, z1, streetHalf + 1.8, isRailFlank)) {
        return { added: false, snapped: false, endX: x1, endZ: z1 };
      }
      if (!isRailFlank && !isSegClearOfHighways(x0, z0, x1, z1, isArterial ? 13 : 11, isArterial)) {
        return { added: false, snapped: false, endX: x1, endZ: z1 };
      }

      const dx = x1 - x0;
      const dz = z1 - z0;
      const nearby = queryNearbySegIndices(x0, z0, x1, z1, 22);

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
          const ang = unsignedCrossingAngle(dx, dz, o.x1 - o.x0, o.z1 - o.z0);
          const atO0 = Math.hypot(x0 - o.x0, z0 - o.z0) < 3.0;
          const atO1 = Math.hypot(x0 - o.x1, z0 - o.z1) < 3.0;
          if (atO0 || atO1) {
            const ovx = atO0 ? o.x1 - o.x0 : o.x0 - o.x1;
            const ovz = atO0 ? o.z1 - o.z0 : o.z0 - o.z1;
            const dot = (dx * ovx + dz * ovz) / ((Math.hypot(dx, dz) || 1) * (Math.hypot(ovx, ovz) || 1));
            const maxDot = isRailFlank || kind === 'ring' ? 0.985 : 0.84;
            if (dot > maxDot) return { added: false, snapped: false, endX: x1, endZ: z1 };
          } else if (ang < (kind === 'ring' ? 0.42 : 0.52)) {
            return { added: false, snapped: false, endX: x1, endZ: z1 };
          }
          continue;
        }
        if (sharesEnd) continue;

        const hit = segIntersect(x0, z0, finalX1, finalZ1, o.x0, o.z0, o.x1, o.z1);
        if (hit) {
          const ang = unsignedCrossingAngle(dx, dz, o.x1 - o.x0, o.z1 - o.z0);
          // Twin rail-flank avenues cross other rail-flank avenues cleanly at transfer junctions!
          if (isRailFlank) {
            if (ang < 0.24) return { added: false, snapped: false, endX: x1, endZ: z1 };
            continue;
          }
          // Concentric rings and outward radial spokes cross rail-flank avenues cleanly instead of dead-ending!
          if (o.kind === 'rail_flank' && (kind === 'ring' || kind === 'spoke')) {
            if (ang < 0.40) return { added: false, snapped: false, endX: x1, endZ: z1 };
            continue;
          }
          if (!allowSnap || ang < 0.42) {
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
      if (finalLen < (kind === 'spoke_inward' ? 8 : 12)) return { added: false, snapped: false, endX: x1, endZ: z1 };

      if (!isRailFlank) {
        const minClear = isArterial ? 15.5 : 12.5;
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

          const d35 = pointToSegDist(x0 + (finalX1 - x0) * 0.35, z0 + (finalZ1 - z0) * 0.35, o.x0, o.z0, o.x1, o.z1);
          const d65 = pointToSegDist(x0 + (finalX1 - x0) * 0.65, z0 + (finalZ1 - z0) * 0.65, o.x0, o.z0, o.x1, o.z1);
          const thresh = Math.max(minClear, o.isArterial ? 15.5 : 12.5);
          if (d35 < thresh * 0.85 || d65 < thresh * 0.90) {
            return { added: false, snapped: false, endX: x1, endZ: z1 };
          }
        }
      }

      const seg = { x0, z0, x1: finalX1, z1: finalZ1, isArterial, kind };
      const segIdx = allSegments.length;
      (isArterial ? avenues : localStreets).push(seg);
      allSegments.push(seg);
      insertSegHash(segIdx, seg);
      return { added: true, snapped, endX: finalX1, endZ: finalZ1, seg };
    };

    // 7b. FIRST: Build Continuous Twin Flanking Carriageways ("铁路在中间，道路在两边") along EVERY Urban Rail Corridor!
    // Dynamically flares smoothly outward around every station canopy so the road NEVER breaks at stations or transfer hubs.
    const computeFlankOffsetM = (sx, sz, tx, tz, nx, nz, side, baseOffM) => {
      let off = baseOffM;
      const searchR = 95;
      const c0 = Math.floor((sx - searchR) / boxHashCellM);
      const c1 = Math.floor((sx + searchR) / boxHashCellM);
      const r0 = Math.floor((sz - searchR) / boxHashCellM);
      const r1 = Math.floor((sz + searchR) / boxHashCellM);
      for (let cx = c0; cx <= c1; cx++) {
        for (let cz = r0; cz <= r1; cz++) {
          const bkt = stationBoxHash.get(`${cx},${cz}`);
          if (!bkt) continue;
          for (let bi = 0; bi < bkt.length; bi++) {
            const box = stationBoxes[bkt[bi]];
            if (Math.hypot(sx - box.x, sz - box.z) > box.boundR + 46) continue;
            // Project OBB half-extents onto this track's tangent (tx,tz) and normal (nx,nz)
            const dx = sx - box.x;
            const dz = sz - box.z;
            const localD = dx * tx + dz * tz;
            const projHalfD = Math.abs(tx * box.ux + tz * box.uz) * box.halfD + Math.abs(tx * box.rx + tz * box.rz) * box.halfW;
            const projHalfW = Math.abs(nx * box.ux + nz * box.uz) * box.halfD + Math.abs(nx * box.rx + nz * box.rz) * box.halfW;
            const taperM = 40;
            if (Math.abs(localD) >= projHalfD + taperM) continue;
            // Position of box center along this side's outward normal
            const centerAlongSide = (box.x - sx) * (nx * side) + (box.z - sz) * (nz * side);
            // Only flare if this side's flanking road would clip this station box
            if (centerAlongSide - projHalfW < baseOffM + 6.0 && centerAlongSide + projHalfW > 0) {
              const u = Math.max(0, Math.min(1, (Math.abs(localD) - (projHalfD + 4)) / (taperM - 4)));
              const blend = 1 - u * u * (3 - 2 * u); // smoothstep 1 inside station -> 0 at taper edge
              const reqOff = Math.min(52, centerAlongSide + projHalfW + 5.8);
              if (reqOff > baseOffM) {
                off = Math.max(off, baseOffM + (reqOff - baseOffM) * blend);
              }
            }
          }
        }
      }
      return off;
    };

    if (urbanRailData && urbanRailData.urbanLines) {
      for (const uLine of urbanRailData.urbanLines) {
        const stakes = uLine.stakes;
        if (!stakes || stakes.length < 3) continue;
        const code = uLine.spec.code;
        // Centerline offset of left & right flanking roads: railway sits cleanly in the median!
        const flankOffM =
          code === 'urban_loop' ? 13.5 :
          code === 'coastal_rail' ? 13.5 :
          code === 'urban_metro' ? 13.0 :
          11.0;

        for (const side of [1, -1]) {
          // Subsample every ~24m along the track spline so station flares and curves are silky smooth
          let prevPt = null;
          let accDist = 0;
          for (let i = 0; i < stakes.length; i++) {
            const s = stakes[i];
            if (i > 0) {
              accDist += Math.hypot(s.x - stakes[i - 1].x, s.z - stakes[i - 1].z);
            }
            if (i > 0 && i < stakes.length - 1 && accDist < 24) continue;
            accDist = 0;

            const nx = -s.tz;
            const nz = s.tx;
            const localOffM = computeFlankOffsetM(s.x, s.z, s.tx, s.tz, nx, nz, side, flankOffM);
            const fx = s.x + nx * side * localOffM;
            const fz = s.z + nz * side * localOffM;

            // Only generate flanking roads inside built-up urban areas (skip open ocean/farmland bridges)
            const inCity = evaluateTodAtPoint(fx, fz);
            if (!inCity || s.struct === 'bridge') {
              prevPt = null;
              continue;
            }

            if (prevPt) {
              const res = addStreetSeg(prevPt.x, prevPt.z, fx, fz, true, 'rail_flank', false, s.terrainY || 20);
              if (res.added) {
                prevPt = { x: res.endX, z: res.endZ };
              } else {
                // If a single sample hits terrain/river edge, keep continuity anchored cleanly
                prevPt = isBuildable(fx, fz, s.terrainY || 20) ? { x: fx, z: fz } : null;
              }
            } else {
              prevPt = { x: fx, z: fz };
            }
          }
        }
      }
    }

    // 8. Build Clean Radial-Spoke + Concentric-Ring Street Webs Around EVERY Station (NO Square Grid!)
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

      // Evenly spaced radial spokes aligned symmetrically with the station's track axis (clean spiderweb!)
      const numSpokes = isMain ? 12 : isSub || isTown ? 8 : isWard ? 8 : 6;
      const baseAngle = nd.angle + Math.PI * 0.5; // Start perpendicular to tracks so spokes fan symmetrically
      const spokeAngles = [];
      for (let s = 0; s < numSpokes; s++) {
        const a = baseAngle + (s / numSpokes) * Math.PI * 2 + (rng() - 0.5) * 0.08;
        // Skip spokes that run almost collinear with the railway track itself (the twin rail-flank roads already serve that axis!)
        const angToRail = Math.abs(Math.atan2(Math.sin(a - nd.angle), Math.cos(a - nd.angle)));
        const angToRailOpp = Math.abs(Math.atan2(Math.sin(a - (nd.angle + Math.PI)), Math.cos(a - (nd.angle + Math.PI))));
        if (angToRail < 0.24 || angToRailOpp < 0.24) continue;
        spokeAngles.push(a);
      }
      spokeAngles.sort((a, b) => a - b);

      // Concentric ring radii (every ~58-68m radially so every radial sector fills cleanly with 2 rows of buildings!)
      const ringStepM = isMain ? 68 : isSub || isTown ? 64 : 60;
      const firstRingR = isMain ? Math.max(82, nd.frontClearOff + 22) : Math.max(54, nd.frontClearOff + 18);
      const ringRadii = [];
      for (let r = firstRingR; r <= nd.catchR * 0.94; r += ringStepM) {
        ringRadii.push(r);
      }

      // Organic radial reach per spoke so the city edge is softly scalloped, not a hard circle
      const spokeReach = spokeAngles.map(
        (_, si) => nd.catchR * (0.86 + Math.sin(si * 2.1 + ni * 1.3) * 0.10 + rng() * 0.06)
      );

      // 8a. Primary Radial Spokes (駅前放射通り)
      const spokeNodes = []; // spokeNodes[si][ri] = { x, z, r }
      for (let si = 0; si < spokeAngles.length; si++) {
        const theta = spokeAngles[si];
        const maxR = spokeReach[si];
        const isArtSpoke = isMain || ((isSub || isTown) && si % 2 === 0) || (isWard && si % 2 === 0);
        const pts = [];

        let prevX = null;
        let prevZ = null;
        for (let ri = 0; ri < ringRadii.length; ri++) {
          const r = ringRadii[ri];
          if (r > maxR) break;
          // Subtle organic curve along outer rings
          const curveAng = theta + Math.sin(r * 0.004 + ni + si) * 0.04;
          const px = nd.x + Math.sin(curveAng) * r;
          const pz = nd.z + Math.cos(curveAng) * r;

          if (prevX !== null) {
            const isArt = isArtSpoke && r <= nd.coreR * 1.15;
            const res = addStreetSeg(prevX, prevZ, px, pz, isArt, 'spoke', true, nd.elevation);
            if (res.added) {
              pts[ri] = { x: res.endX, z: res.endZ, r, angle: curveAng };
              prevX = res.endX;
              prevZ = res.endZ;
              if (res.snapped) break;
            } else {
              // If blocked by rail/station near center, try starting at next ring
              if (ri <= 1) {
                prevX = px;
                prevZ = pz;
                pts[ri] = { x: px, z: pz, r, angle: curveAng };
              } else {
                break;
              }
            }
          } else {
            prevX = px;
            prevZ = pz;
            pts[ri] = { x: px, z: pz, r, angle: curveAng };
            // Snap each radial spoke inward directly onto the nearest twin rail-flank avenue (clean T-junction)!
            const nearbyFlank = queryNearbySegIndices(px, pz, nd.x, nd.z, 26);
            let bestHit = null;
            let bestT = Infinity;
            for (const fIdx of nearbyFlank) {
              const o = allSegments[fIdx];
              if (o.kind !== 'rail_flank') continue;
              const hit = segIntersect(px, pz, nd.x, nd.z, o.x0, o.z0, o.x1, o.z1);
              if (hit && hit.t < bestT) {
                bestT = hit.t;
                bestHit = hit;
              }
            }
            if (bestHit) {
              addStreetSeg(px, pz, bestHit.x, bestHit.z, isArtSpoke, 'spoke_inward', true, nd.elevation);
            }
          }
        }
        spokeNodes.push(pts);
      }

      // 8b. Concentric Ring Roads connecting adjacent radial spokes in smooth curved chords!
      for (let ri = 0; ri < ringRadii.length; ri++) {
        const r = ringRadii[ri];
        const isArtRing = (isMain && (ri === 0 || Math.abs(r - nd.coreR) < ringStepM * 0.6)) ||
          ((isSub || isTown) && ri === 0);

        for (let si = 0; si < spokeAngles.length; si++) {
          const nextSi = (si + 1) % spokeAngles.length;
          const a0 = spokeAngles[si];
          let a1 = spokeAngles[nextSi];
          if (a1 <= a0) a1 += Math.PI * 2;
          const dAng = a1 - a0;
          if (dAng > Math.PI * 0.65) continue;

          // Feather outermost ring slightly for organic suburban fade
          if (r > nd.coreR * 1.6 && rng() < 0.16) continue;

          const pA = spokeNodes[si]?.[ri];
          const pB = spokeNodes[nextSi]?.[ri];
          if (!pA || !pB) continue;

          const arcLen = r * dAng;
          const subChords = Math.max(1, Math.min(5, Math.round(arcLen / 55)));
          let cx = pA.x;
          let cz = pA.z;

          for (let k = 1; k <= subChords; k++) {
            const t = k / subChords;
            const angMid = a0 + dAng * t;
            const nxPt = k === subChords ? pB.x : nd.x + Math.sin(angMid) * r;
            const nzPt = k === subChords ? pB.z : nd.z + Math.cos(angMid) * r;
            const rRes = addStreetSeg(cx, cz, nxPt, nzPt, isArtRing, 'ring', true, nd.elevation);
            if (!rRes.added || rRes.snapped) break;
            cx = rRes.endX;
            cz = rRes.endZ;
          }

          // 8c. Mid-sector Radial Subdivision Alleys when outer ring arc widens > 82m (eliminates empty pie-slice voids!)
          if (arcLen > 82 && ri < ringRadii.length - 1) {
            const midAng = a0 + dAng * 0.5;
            const rNext = ringRadii[ri + 1];
            const mx0 = nd.x + Math.sin(midAng) * r;
            const mz0 = nd.z + Math.cos(midAng) * r;
            const mx1 = nd.x + Math.sin(midAng) * rNext;
            const mz1 = nd.z + Math.cos(midAng) * rNext;
            addStreetSeg(mx0, mz0, mx1, mz1, false, 'sub_spoke', true, nd.elevation);
          }
        }
      }

      if (isMain) {
        mainCitySegMap.set(nd.id, allSegments.slice(nodeStartSegIdx));
      }
    }

    // 9. Exact Fine Spatial Hash for Building-vs-Building Packing (Zero Overlaps, Realistic Proportions!)
    const bldgCellM = 45;
    const bldgHash = new Map();
    const buildings = [];

    const isPointClearOfStreets = (px, pz, bldgRadM) => {
      const nearby = queryNearbySegIndices(px - bldgRadM, pz - bldgRadM, px + bldgRadM, pz + bldgRadM, bldgRadM + 10);
      for (const idx of nearby) {
        const s = allSegments[idx];
        const streetHalf = s.isArterial ? 5.6 : 3.4;
        if (pointToSegDist(px, pz, s.x0, s.z0, s.x1, s.z1) < streetHalf + bldgRadM + 1.0) {
          return false;
        }
      }
      return true;
    };

    const canPlaceBuilding = (bx, bz, w, d, padGapM = 2.0) => {
      const footRad = Math.hypot(w * 0.5, d * 0.5);
      const roadRad = Math.min(w, d) * 0.5 + 0.6;

      // 1. Strict ZERO overlap with ANY railway (intercity, metro, loop, coastal, tram)
      if (!isPointClearOfRails(bx, bz, footRad + 2.5)) return false;
      // 2. Strict ZERO overlap with ANY station canopy or terminal
      if (!isPointClearOfStationBoxes(bx, bz, footRad + 2.0)) return false;
      // 3. Strict ZERO overlap with ANY intercity highway
      if (!isPointClearOfHighways(bx, bz, 11.5 + footRad)) return false;
      // 4. Strict ZERO overlap with ANY urban street (fronting sidewalk cleanly!)
      if (!isPointClearOfStreets(bx, bz, roadRad)) return false;

      // 5. Exact building-to-building clearance via spatial hash
      const checkR = footRad + 28;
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

  _populateStrictTwoTierBuildings(allSegments, evaluateTodAtPoint, canPlaceBuilding, registerBuilding, rng) {
    const PAL_CORE_OFFICE = [0x8ea9c2, 0x9cb4c9, 0x7d99b3, 0xa8bccd];
    const PAL_CORE_COMM = [0xdfab8e, 0xd69a7a, 0xe3b89f, 0xd9a284];
    const PAL_CORE_TOWER = [0xc2bcb1, 0xcac4b9, 0xb5bfc8];
    // Warm Japanese residential palette for low-rise detached houses (一户建矮房子)
    const PAL_HOUSE = [
      0xe2dbd0, 0xdad0c3, 0xd5ccc0, 0xdfd5c7,
      0xcfd5da, 0xdecbb9, 0xd4d8cd, 0xe5dfd6
    ];

    for (let si = 0; si < allSegments.length; si++) {
      const seg = allSegments[si];
      const dx = seg.x1 - seg.x0;
      const dz = seg.z1 - seg.z0;
      const segLen = Math.hypot(dx, dz);
      if (segLen < 12) continue;

      const ux = dx / segLen;
      const uz = dz / segLen;
      const nx = -uz;
      const nz = ux;
      const segAngle = Math.atan2(ux, uz);
      const streetHalf = seg.isArterial ? 5.6 : 3.4;

      const midEval = evaluateTodAtPoint((seg.x0 + seg.x1) * 0.5, (seg.z0 + seg.z1) * 0.5);
      if (!midEval) continue;

      // Realistic parcel widths proportional to true road widths!
      const plotStride = midEval.zone === 2 ? 21.0 : 13.5;
      const steps = Math.max(1, Math.floor(segLen / plotStride));

      for (let s = 0; s < steps; s++) {
        const t = (s + 0.5) / steps;
        const px = seg.x0 + dx * t;
        const pz = seg.z0 + dz * t;

        for (const side of [1, -1]) {
          const probeX = px + nx * side * (streetHalf + 9.5);
          const probeZ = pz + nz * side * (streetHalf + 9.5);
          const tod = evaluateTodAtPoint(probeX, probeZ);
          if (!tod) continue;

          if (tod.zone === 2) {
            // === CORE HIGH-RISE ZONE (方圆400m 高层建筑区) ===
            const nd = tod.node;
            const isMain = nd.nodeType === 'main_city';
            const isSub = nd.nodeType === 'subcenter';
            const isTown = nd.nodeType === 'commuter_town';
            const isWard = nd.nodeType === 'ward';

            // Realistic high-rise footprint (16–28m wide) proportionate to 50–150m towers & 11m boulevards!
            const w = isMain ? 18 + rng() * 10 : 14 + rng() * 8;
            const d = isMain ? 15 + rng() * 8 : 12 + rng() * 6.5;
            const off = streetHalf + d * 0.5 + 2.0;
            const fx = px + nx * side * off;
            const fz = pz + nz * side * off;

            const elev = this.terrain.sampleElevationWorld(fx, fz);
            if (elev < 1.8 || this.terrain.sampleRiverWorld(fx, fz) > 0.28) continue;
            if (!canPlaceBuilding(fx, fz, w, d, 2.0)) continue;

            // Steep bell-curve skyline peak right around the station
            const peak = Math.pow(tod.prox, 1.3);
            let h;
            if (isMain) {
              const hubTop = nd.hubTier === '特等枢纽' ? 115 : nd.hubTier === '一等干线站' ? 82 : 56;
              h = 28 + peak * hubTop + rng() * 20;
            } else if (isSub) {
              h = 22 + peak * 52 + rng() * 12;
            } else if (isTown) {
              h = 19 + peak * 34 + rng() * 10;
            } else if (isWard) {
              h = 18 + peak * 32 + rng() * 9;
            } else {
              h = 14 + peak * 14 + rng() * 5;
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
          } else {
            // === OUTSIDE CORE: 100% LOW-RISE DETACHED HOUSES (矮房子, 5–9m) TAPERING OUTWARD ===
            const keepProb = Math.max(0.16, 0.92 - Math.pow(tod.houseProgress, 0.88) * 0.76);
            if (rng() > keepProb) continue;

            const w = 7.6 + rng() * 3.6;
            const d = 7.0 + rng() * 3.2;
            const off = streetHalf + d * 0.5 + 1.8;
            const fx = px + nx * side * off + (rng() - 0.5) * 0.8;
            const fz = pz + nz * side * off + (rng() - 0.5) * 0.8;

            const elev = this.terrain.sampleElevationWorld(fx, fz);
            if (elev < 1.8 || this.terrain.sampleRiverWorld(fx, fz) > 0.28) continue;
            if (!canPlaceBuilding(fx, fz, w, d, 1.8)) continue;

            // Strictly low-rise: 4.8m .. 9.0m (1–3 story Japanese houses), NEVER tall towers!
            const h = 4.8 + (1.0 - tod.houseProgress) * 2.4 + rng() * 1.8;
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
      w: isMajorCity ? 36 : 28,
      d: isMajorCity ? 28 : 22,
      h: isMajorCity ? 86 : 48,
      colorHex: 0xe6b59a,
      towerColorHex: 0xd4845f
    });

    placeFacility(innerSlots, {
      funcType: 'office',
      label: '核心办公大厦',
      shortTag: '办公',
      w: isMajorCity ? 34 : 26,
      d: isMajorCity ? 28 : 22,
      h: isMajorCity ? 148 : 74,
      colorHex: 0x9bb5ca,
      towerColorHex: 0x7093b0
    });

    placeFacility(midTodSlots.length ? midTodSlots : innerSlots, {
      funcType: 'hospital',
      label: '✚ 综合医院',
      shortTag: '✚医院',
      w: isMajorCity ? 34 : 26,
      d: isMajorCity ? 26 : 20,
      h: isMajorCity ? 54 : 36,
      colorHex: 0xcbe8e2,
      towerColorHex: 0x5da89b
    });

    placeFacility(midTodSlots.length ? midTodSlots : innerSlots, {
      funcType: 'fire',
      label: '消防署',
      shortTag: '消防',
      w: 24,
      d: 20,
      h: 24,
      colorHex: 0xf2c2bc,
      towerColorHex: 0xd6453a
    });

    if (st.populationWan >= 32) {
      placeFacility(midTodSlots.length ? midTodSlots : innerSlots, {
        funcType: 'civic',
        label: '市役所',
        shortTag: '市政',
        w: 30,
        d: 24,
        h: 48,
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
