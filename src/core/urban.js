// Japanese-Style Radial & Organic TOD (Transit-Oriented Development) Urban Generator
// - Zero rigid grid (告别田字格): Ekimae forecourt rotaries -> meandering radial arterial spokes
//   -> Y-fork dendritic branches -> irregular ring connectors -> organic winding back-alleys (路地).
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

    // Global 20m grid ONLY for railway right-of-way & intercity highway clearance
    const railCellM = 20;
    const railCols = Math.ceil(this.terrain.widthM / railCellM);
    const railRows = Math.ceil(this.terrain.heightM / railCellM);
    const railGrid = new Uint8Array(railCols * railRows); // 1 = railway ROW, 2 = highway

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

    // 1. Reserve exact railway track right-of-way
    for (const line of railwayLines) {
      const rowHalfM = line.trackSpec.trackCount === 4 ? 26 : line.trackSpec.trackCount === 2 ? 18 : 12;
      for (let i = 0; i < line.stakes.length - 1; i++) {
        const a = line.stakes[i];
        const b = line.stakes[i + 1];
        markGlobalSeg(a.x, a.z, b.x, b.z, rowHalfM, 1);
      }
    }

    // 2. Build Intercity Highways (旧街道 / 国道)
    const highways = this._generateIntercityHighways(stations);
    for (const hwy of highways) {
      for (let i = 0; i < hwy.points.length - 1; i++) {
        markGlobalSeg(hwy.points[i].x, hwy.points[i].z, hwy.points[i + 1].x, hwy.points[i + 1].z, 10, 2);
      }
    }

    // 3. Determine railway track tangent at each station & place realistic-scale Station Platforms + Ekimae Station Building (駅ビル)
    const stationStructures = [];
    const stationTrackDirs = new Map();
    const todCircles = []; // 400m TOD catchment rings
    const todPois = [];    // Functional facility labels inside 400m TOD core (商业/办公/医院/消防站/市役所)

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
      stationTrackDirs.set(st.id, { dirX, dirZ, angle });

      const isHub = st.tier === '特等枢纽';
      const isMajor = st.tier === '一等干线站';
      const platLenM = isHub ? 320 : isMajor ? 260 : 190;
      const platWidthM = isHub ? 56 : isMajor ? 42 : 28;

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
        isHighRise: false
      });

      // Integrated Japanese Ekimae Station Department Store / Terminal Tower (駅ビル) right beside the tracks!
      const nx = -dirZ;
      const nz = dirX;
      const hallOff = platWidthM * 0.5 + 32;
      const hx = st.x + nx * hallOff;
      const hz = st.z + nz * hallOff;
      if (this.terrain.sampleElevationWorld(hx, hz) > 1.0) {
        stationStructures.push({
          kind: 'terminal',
          x: hx,
          z: hz,
          y: st.elevation,
          w: isHub ? 52 : isMajor ? 42 : 30,
          d: isHub ? 145 : isMajor ? 110 : 76,
          h: isHub ? 88 : isMajor ? 58 : 28,
          angle,
          colorHex: 0xd99b84,
          towerColorHex: 0xc4775c,
          isHighRise: isHub || isMajor,
          stationId: st.id
        });
      }

      todCircles.push({
        stationId: st.id,
        stationName: st.name,
        x: st.x,
        z: st.z,
        radiusM: TOD_CORE_RADIUS_M
      });
    }

    // 4. Grow Organic Radial + Ring + Alleyway TOD Cities around every Station!
    const districts = [];
    const avenues = [];      // Radial arterial spokes, Ekimae rotary & 400m TOD ring
    const localStreets = []; // Irregular web connectors & winding back-alleys (路地)
    const buildings = [];

    // Reusable ultra-fine 6m local city grid (1200x1200 = 7.2km x 7.2km) for crisp Japanese plot packing!
    const localCellM = 6;
    const localDim = 1200;
    const localHalfM = (localDim * localCellM) * 0.5;
    const localOcc = new Uint8Array(localDim * localDim);

    for (const st of stations) {
      localOcc.fill(0);
      const originX = st.x - localHalfM;
      const originZ = st.z - localHalfM;

      const markOccWorld = (wx, wz, radM, val) => {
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
          markOccWorld(x0 + (x1 - x0) * t, z0 + (z1 - z0) * t, halfWidthM, val);
        }
      };

      const checkBoxFree = (wx, wz, radiusM) => {
        if (!isGlobalClear(wx, wz, radiusM, true)) return false;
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

      // Reserve station terminal building footprint in local grid
      for (const ss of stationStructures) {
        if (ss.stationId === st.id) {
          markOccWorld(ss.x, ss.z, Math.max(ss.w, ss.d) * 0.35, 3);
        }
      }

      const { dirX, dirZ, angle: railAngle } = stationTrackDirs.get(st.id);
      const nx = -dirZ;
      const nz = dirX;

      // Outer organic sprawl extent (while high-rise TOD core is strictly r <= 400m!)
      const maxSprawlM = Math.min(3400, Math.max(950, 560 + Math.sqrt(st.populationWan) * 185));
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

      const citySegments = []; // All local streets & avenues of this station for organic building frontage placement!
      const addStreetSeg = (x0, z0, x1, z1, isArterial, kind = 'spoke') => {
        if (!isBuildable(x0, z0) || !isBuildable(x1, z1)) return false;
        const seg = { x0, z0, x1, z1, isArterial, kind };
        (isArterial ? avenues : localStreets).push(seg);
        citySegments.push(seg);
        markSegmentOcc(x0, z0, x1, z1, isArterial ? 7.5 : 4.2, 2);
        return true;
      };

      // --- A. Ekimae Rotary / Station Forecourt Loop (駅前ロータリー, r ~ 78m) ---
      const rotaryR = st.tier === '特等枢纽' ? 88 : 72;
      const rotarySegs = 12;
      for (let i = 0; i < rotarySegs; i++) {
        const a0 = (i / rotarySegs) * Math.PI * 2;
        const a1 = ((i + 1) / rotarySegs) * Math.PI * 2;
        // Skip segments overlapping the railway track centerline directly
        const x0 = st.x + Math.sin(a0) * rotaryR;
        const z0 = st.z + Math.cos(a0) * rotaryR;
        const x1 = st.x + Math.sin(a1) * rotaryR;
        const z1 = st.z + Math.cos(a1) * rotaryR;
        addStreetSeg(x0, z0, x1, z1, true, 'rotary');
      }

      // --- B. Seed Radial Spokes (駅前放射線状通り) ---
      // Collect outgoing highway directions from this station first so highways blend seamlessly into radial spokes
      const spokeAngles = [];
      for (const hwy of highways) {
        if (hwy.from === st.id && hwy.points.length >= 4) {
          const p = hwy.points[3];
          spokeAngles.push(Math.atan2(p.x - st.x, p.z - st.z));
        } else if (hwy.to === st.id && hwy.points.length >= 4) {
          const p = hwy.points[hwy.points.length - 4];
          spokeAngles.push(Math.atan2(p.x - st.x, p.z - st.z));
        }
      }

      // Always ensure strong perpendicular Ekimae main boulevards (北口大通り / 南口駅前通り)
      const mainExitAngles = [
        Math.atan2(nx, nz) + (rng() - 0.5) * 0.18,
        Math.atan2(-nx, -nz) + (rng() - 0.5) * 0.18
      ];
      for (const ma of mainExitAngles) {
        if (!spokeAngles.some(a => Math.abs(Math.atan2(Math.sin(a - ma), Math.cos(a - ma))) < 0.38)) {
          spokeAngles.push(ma);
        }
      }

      const targetSpokes = st.populationWan >= 110 ? 9 : st.populationWan >= 55 ? 7 : 5;
      for (let tries = 0; tries < 40 && spokeAngles.length < targetSpokes; tries++) {
        const cand = rng() * Math.PI * 2;
        // Avoid running nearly parallel on top of the railway tracks!
        const diffRail1 = Math.abs(Math.atan2(Math.sin(cand - railAngle), Math.cos(cand - railAngle)));
        const diffRail2 = Math.abs(Math.atan2(Math.sin(cand - (railAngle + Math.PI)), Math.cos(cand - (railAngle + Math.PI))));
        if (diffRail1 < 0.30 || diffRail2 < 0.30) continue;

        // Keep natural irregular angular spacing (>= 26 deg)
        const tooClose = spokeAngles.some(a => Math.abs(Math.atan2(Math.sin(a - cand), Math.cos(a - cand))) < 0.45);
        if (!tooClose) spokeAngles.push(cand);
      }
      spokeAngles.sort((a, b) => a - b);

      // Trace meandering radial spokes outward from the Ekimae rotary + sprout Y-fork secondary branches!
      const spokeChains = []; // Array of polylines [{x, z, r}]
      const stepM = 68;

      for (let si = 0; si < spokeAngles.length; si++) {
        let theta = spokeAngles[si];
        // Starfish/tentacle variation: some radial corridors grow much further than others!
        const spokeReachM = maxSprawlM * (0.62 + rng() * 0.48);
        const chain = [];
        let cx = st.x + Math.sin(theta) * rotaryR;
        let cz = st.z + Math.cos(theta) * rotaryR;
        chain.push({ x: cx, z: cz, r: rotaryR });

        let distR = rotaryR;
        while (distR < spokeReachM) {
          // Organic curvature from Simplex noise + gentle slope avoidance
          const bend = streetNoise.noise2D(cx * 0.0014 + si * 3.1, cz * 0.0014) * 0.13;
          let bestTheta = theta + bend;
          let bestElevDiff = Infinity;

          // Sample 3 slight steering candidates to naturally hug contours & avoid water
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
          if (!addStreetSeg(cx, cz, nxPt, nzPt, true, 'spoke')) break;

          theta = bestTheta;
          cx = nxPt;
          cz = nzPt;
          distR += stepM;
          chain.push({ x: cx, z: cz, r: distR, theta });

          // Dendritic Y-fork branch road (追分分岐) outside the 400m TOD core!
          if ((Math.abs(distR - 430) < 36 || Math.abs(distR - 860) < 36) && rng() < 0.62) {
            const forkSign = rng() < 0.5 ? 1 : -1;
            let bTheta = theta + forkSign * (0.46 + rng() * 0.22);
            let bx = cx;
            let bz = cz;
            const branchSteps = 4 + Math.floor(rng() * 7);
            for (let bs = 0; bs < branchSteps; bs++) {
              bTheta += streetNoise.noise2D(bx * 0.002, bz * 0.002) * 0.14;
              const nbx = bx + Math.sin(bTheta) * 62;
              const nbz = bz + Math.cos(bTheta) * 62;
              if (!addStreetSeg(bx, bz, nbx, nbz, false, 'branch')) break;
              bx = nbx;
              bz = nbz;
            }
          }
        }
        spokeChains.push(chain);
      }

      // --- C. Organic Irregular Ring / Web Connectors (不规则环状联络路, NOT rigid circles!) ---
      // Inner 210m TOD street, 400m TOD Core Loop, and staggered outer neighborhood rings
      const ringRadii = [205, 395, 650, 960, 1340, 1780].filter(r => r < maxSprawlM * 0.92);

      for (const baseR of ringRadii) {
        const isTodRing = baseR <= 410;
        for (let si = 0; si < spokeChains.length; si++) {
          const chainA = spokeChains[si];
          const chainB = spokeChains[(si + 1) % spokeChains.length];

          // Stagger radius per sector so rings don't look artificially mechanical!
          const rA = baseR * (0.88 + rng() * 0.24);
          const rB = baseR * (0.88 + rng() * 0.24);
          const ptA = chainA.find(p => p.r >= rA);
          const ptB = chainB.find(p => p.r >= rB);
          if (!ptA || !ptB) continue;

          const spanM = Math.hypot(ptB.x - ptA.x, ptB.z - ptA.z);
          if (spanM > baseR * 1.65) continue; // Don't bridge huge sea/rail gaps

          // Subdivide connector into 2-4 gently curved organic chord segments
          const chords = Math.max(2, Math.min(5, Math.round(spanM / 130)));
          let prevX = ptA.x;
          let prevZ = ptA.z;
          for (let k = 1; k <= chords; k++) {
            const t = k / chords;
            // Outward organic bow + subtle jitter
            const midBow = Math.sin(t * Math.PI) * (18 + rng() * 24);
            const lx = ptA.x + (ptB.x - ptA.x) * t;
            const lz = ptA.z + (ptB.z - ptA.z) * t;
            const outDx = lx - st.x;
            const outDz = lz - st.z;
            const outLen = Math.hypot(outDx, outDz) || 1;
            const curX = k === chords ? ptB.x : lx + (outDx / outLen) * midBow;
            const curZ = k === chords ? ptB.z : lz + (outDz / outLen) * midBow;
            addStreetSeg(prevX, prevZ, curX, curZ, isTodRing, 'ring');
            prevX = curX;
            prevZ = curZ;
          }
        }
      }

      // --- D. Winding Capillary Back-Alleys (路地裏の生活道路) ---
      const baseSegCount = citySegments.length;
      for (let idx = 0; idx < baseSegCount; idx++) {
        const seg = citySegments[idx];
        const mx = (seg.x0 + seg.x1) * 0.5;
        const mz = (seg.z0 + seg.z1) * 0.5;
        const distSt = Math.hypot(mx - st.x, mz - st.z);

        // Dense alleys inside 140m..maxSprawlM*0.85
        const alleyProb = distSt <= 450 ? 0.65 : 0.48;
        if (rng() > alleyProb) continue;

        const sdx = seg.x1 - seg.x0;
        const sdz = seg.z1 - seg.z0;
        const sLen = Math.hypot(sdx, sdz) || 1;
        const side = rng() < 0.5 ? 1 : -1;
        // Depart at ~80-100 deg off parent street (never strictly 90 deg!)
        let alleyAngle = Math.atan2(sdx / sLen, sdz / sLen) + side * (Math.PI * 0.5 + (rng() - 0.5) * 0.28);

        let ax = mx;
        let az = mz;
        const alleySteps = 2 + Math.floor(rng() * 3);
        for (let s = 0; s < alleySteps; s++) {
          const stepLen = 46 + rng() * 26;
          alleyAngle += (rng() - 0.5) * 0.32;
          const nax = ax + Math.sin(alleyAngle) * stepLen;
          const naz = az + Math.cos(alleyAngle) * stepLen;
          if (!addStreetSeg(ax, az, nax, naz, false, 'alley')) break;
          ax = nax;
          az = naz;
        }
      }

      // --- E. Place Key Functional TOD Civic & Commercial Anchors STRICTLY inside r <= 400m! ---
      this._placeTodCoreFunctionalAnchors(st, citySegments, buildings, todPois, checkBoxFree, markOccWorld, rng);

      // --- F. Populate Organic Buildings Along All Streets:
      //        r <= 400m -> High-Rise Towers (商业/办公高楼簇拥!)
      //        r >  400m -> Miscellaneous Organic Low-Rise Sprawl (杂七杂八自然生长的建筑!) ---
      this._populateStreetFrontageBuildings(st, citySegments, buildings, checkBoxFree, markOccWorld, rng);

      // Harbor Piers & Port Warehouses if coastal port city
      if (st.archetype === 'port' || st.archetype === 'estuary_metro') {
        this._addHarborPiers(st, buildings, checkBoxFree, markOccWorld, rng);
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
          const lat = side * (26 + rng() * 34);
          const along = (rng() - 0.5) * 140;
          const hx = p.x + nx * lat + (dx / len) * along;
          const hz = p.z + nz * lat + (dz / len) * along;
          if (!isGlobalClear(hx, hz, 11)) continue;
          const elev = this.terrain.sampleElevationWorld(hx, hz);
          if (elev < 2.0 || elev > 360 || this.terrain.sampleRiverWorld(hx, hz) > 0.25) continue;

          const w = 13 + rng() * 12;
          const d = 12 + rng() * 11;
          markGlobal(hx, hz, Math.max(w, d) * 0.45, 2);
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

  /**
   * Place explicit Japanese Ekimae 400m TOD Core Functional Facilities:
   * - 商业百货/购物中心 (Commercial Department Store & Mall)
   * - 核心办公大厦 (Prime Office High-Rise Tower)
   * - 综合医院 (General Hospital ✚, compound H/L wings)
   * - 消防署 (Fire Station 🚒, fronting arterial radial road)
   * - 市役所/市民中心 (Civic Hall)
   */
  _placeTodCoreFunctionalAnchors(st, citySegments, buildings, todPois, checkBoxFree, markOccWorld, rng) {
    // Collect candidate arterial street frontage slots strictly inside r = 95m .. 375m!
    const slots = [];
    for (const seg of citySegments) {
      if (!seg.isArterial) continue;
      const mx = (seg.x0 + seg.x1) * 0.5;
      const mz = (seg.z0 + seg.z1) * 0.5;
      const dist = Math.hypot(mx - st.x, mz - st.z);
      if (dist < 92 || dist > 368) continue;

      const dx = seg.x1 - seg.x0;
      const dz = seg.z1 - seg.z0;
      const len = Math.hypot(dx, dz) || 1;
      const nx = -dz / len;
      const nz = dx / len;
      const angle = Math.atan2(dx, dz);

      for (const side of [1, -1]) {
        const bx = mx + nx * side * 34;
        const bz = mz + nz * side * 34;
        const r = Math.hypot(bx - st.x, bz - st.z);
        if (r >= 82 && r <= 385) {
          const h = this.terrain.sampleElevationWorld(bx, bz);
          if (h > 1.6 && this.terrain.sampleRiverWorld(bx, bz) < 0.25) {
            slots.push({ x: bx, z: bz, y: h, r, angle, score: rng() });
          }
        }
      }
    }

    // Also include candidate slots off non-arterial inner TOD streets so every station gets full 400m facilities
    for (const seg of citySegments) {
      if (seg.isArterial) continue;
      const mx = (seg.x0 + seg.x1) * 0.5;
      const mz = (seg.z0 + seg.z1) * 0.5;
      const dist = Math.hypot(mx - st.x, mz - st.z);
      if (dist < 110 || dist > 380) continue;
      const dx = seg.x1 - seg.x0;
      const dz = seg.z1 - seg.z0;
      const len = Math.hypot(dx, dz) || 1;
      const nx = -dz / len;
      const nz = dx / len;
      const angle = Math.atan2(dx, dz);
      for (const side of [1, -1]) {
        const bx = mx + nx * side * 28;
        const bz = mz + nz * side * 28;
        const r = Math.hypot(bx - st.x, bz - st.z);
        if (r >= 95 && r <= 388) {
          const h = this.terrain.sampleElevationWorld(bx, bz);
          if (h > 1.6 && this.terrain.sampleRiverWorld(bx, bz) < 0.25) {
            slots.push({ x: bx, z: bz, y: h, r, angle, score: rng() - 0.2 });
          }
        }
      }
    }

    // Sort closer slots first for Commercial & Office flagship towers, mid-TOD (165-388m) for Hospital & Fire Station
    const innerSlots = [...slots].sort((a, b) => a.r - b.r);
    const midTodSlots = [...slots].filter(s => s.r >= 150 && s.r <= 388).sort((a, b) => b.score - a.score);

    const placeFacility = (candidateList, spec) => {
      for (const slot of candidateList) {
        const rad = Math.max(spec.w, spec.d) * 0.38;
        if (!checkBoxFree(slot.x, slot.z, rad)) continue;

        markOccWorld(slot.x, slot.z, rad + 3, 3);
        buildings.push({
          x: slot.x,
          z: slot.z,
          y: slot.y,
          w: spec.w,
          d: spec.d,
          h: spec.h,
          angle: slot.angle,
          colorHex: spec.colorHex,
          towerColorHex: spec.towerColorHex,
          category: spec.funcType,
          isHighRise: spec.h >= 34
        });

        // Optional secondary L-wing for compound facilities (Hospital / Mall)
        if (spec.wing) {
          const wx = slot.x + Math.cos(slot.angle) * (spec.w * 0.36);
          const wz = slot.z - Math.sin(slot.angle) * (spec.w * 0.36);
          buildings.push({
            x: wx,
            z: wz,
            y: slot.y,
            w: spec.d * 0.62,
            d: spec.w * 0.58,
            h: spec.h * 0.68,
            angle: slot.angle + Math.PI * 0.5,
            colorHex: spec.towerColorHex || spec.colorHex,
            category: spec.funcType,
            isHighRise: spec.h * 0.68 >= 34
          });
        }

        todPois.push({
          stationId: st.id,
          funcType: spec.funcType,
          label: spec.label,
          shortTag: spec.shortTag,
          x: slot.x,
          z: slot.z
        });
        return true;
      }
      return false;
    };

    const isMajorCity = st.populationWan >= 55;

    // 1. 站前商业百货 / 商业综合体 (r ~ 90..240m)
    placeFacility(innerSlots, {
      funcType: 'commercial',
      label: '站前百货商业',
      shortTag: '商业',
      w: isMajorCity ? 48 : 38,
      d: isMajorCity ? 42 : 34,
      h: isMajorCity ? 76 : 44,
      colorHex: 0xe6b59a,
      towerColorHex: 0xd4845f,
      wing: true
    });

    // 2. 站前办公中心大厦 (r ~ 100..280m)
    placeFacility(innerSlots, {
      funcType: 'office',
      label: '核心办公大厦',
      shortTag: '办公',
      w: isMajorCity ? 44 : 36,
      d: isMajorCity ? 40 : 32,
      h: isMajorCity ? 128 : 68,
      colorHex: 0xa4bdd1,
      towerColorHex: 0x799bb8,
      wing: false
    });

    // 3. 综合医院 (r ~ 170..375m inside 400m TOD!)
    placeFacility(midTodSlots.length ? midTodSlots : innerSlots, {
      funcType: 'hospital',
      label: '✚ 综合医院',
      shortTag: '✚医院',
      w: isMajorCity ? 46 : 36,
      d: isMajorCity ? 38 : 30,
      h: isMajorCity ? 52 : 34,
      colorHex: 0xcbe8e2,
      towerColorHex: 0x5da89b,
      wing: true
    });

    // 4. 消防署 (r ~ 180..380m fronting radial spoke!)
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

    // 5. 市役所 / 市民中心 (for medium & large cities, inside 400m TOD)
    if (st.populationWan >= 32) {
      placeFacility(midTodSlots.length ? midTodSlots : innerSlots, {
        funcType: 'civic',
        label: '市役所',
        shortTag: '市政',
        w: 40,
        d: 34,
        h: 46,
        colorHex: 0xcbc4dc,
        towerColorHex: 0x9b90b8,
        wing: false
      });
    }
  }

  /**
   * Grow organic street-hugging buildings:
   * - Inside r <= 400m: Dense cluster of High-Rise Towers (办公写字楼、商业高楼、站前塔楼公寓, h = 42m..150m)
   * - Outside r > 400m: Sharp transition to miscellaneous low-rise organic fabric (一戸建て民宅、沿街杂居小楼、L型院落、小仓库, h = 6m..20m)
   */
  _populateStreetFrontageBuildings(st, citySegments, buildings, checkBoxFree, markOccWorld, rng) {
    // High-rise TOD palettes (commercial warm amber-stone & office cool blue-slate)
    const PAL_TOD_OFFICE = [0xa8bfd1, 0xb4c7d6, 0x9bb3c7, 0xc2ced9];
    const PAL_TOD_COMM = [0xe4baa3, 0xdfc2ad, 0xd8b29c, 0xe8cab6];
    const PAL_TOD_TOWER = [0xc9c3b8, 0xd1cbc0, 0xbec7cf];

    // Miscellaneous outer sprawl palettes (varied warm roofs, slate tiles, terracotta, workshops, apartments)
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

      // Step along street frontage: wider plots for 400m high-rises, tight varied plots for outer houses/shops!
      const plotStride = inTod400 ? 34 : 21;
      const steps = Math.max(1, Math.floor(segLen / plotStride));

      for (let s = 0; s < steps; s++) {
        const t = (s + 0.5) / steps;
        const px = seg.x0 + dx * t;
        const pz = seg.z0 + dz * t;

        for (const side of [1, -1]) {
          // Depth layers: row 1 fronting street + row 2 tucked behind in dense zones
          const maxRows = inTod400 ? 2 : (midDist < 950 && rng() < 0.55 ? 2 : 1);

          for (let row = 0; row < maxRows; row++) {
            const setback = inTod400
              ? (row === 0 ? 24 + rng() * 6 : 56 + rng() * 10)
              : (row === 0 ? 15 + rng() * 6 : 33 + rng() * 8);

            const bx = px + nx * side * setback + (rng() - 0.5) * 5;
            const bz = pz + nz * side * setback + (rng() - 0.5) * 5;
            const rFromStation = Math.hypot(bx - st.x, bz - st.z);

            // Organic density falloff outside 400m
            const insideTod = rFromStation <= TOD_CORE_RADIUS_M;
            if (!insideTod) {
              const normOut = (rFromStation - TOD_CORE_RADIUS_M) / 2600;
              const keepProb = seg.isArterial
                ? Math.max(0.22, 0.90 - normOut * 0.68) // Ribbon shotengai stretches further along spokes!
                : Math.max(0.12, 0.82 - normOut * 0.85);
              if (rng() > keepProb) continue;
            }

            const elev = this.terrain.sampleElevationWorld(bx, bz);
            if (elev < 1.8 || this.terrain.sampleRiverWorld(bx, bz) > 0.28) continue;

            if (insideTod) {
              // === STRICT 400m TOD HIGH-RISE ZONE ===
              const w = 24 + rng() * 22;
              const d = 22 + rng() * 20;
              const rad = Math.max(w, d) * 0.36;
              if (!checkBoxFree(bx, bz, rad)) continue;

              // Heights peak right near the station rotary (60m..155m) and stay tall (38m..95m) out to 400m!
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

              markOccWorld(bx, bz, rad + 2, 3);
              buildings.push({
                x: bx,
                z: bz,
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
              // === OUTSIDE 400m: MISCELLANEOUS ORGANIC LOW-RISE SPRAWL ===
              // Mix of small detached houses, narrow roadside shophouses, low apartments, L-shaped houses & workshops!
              const shapeRoll = rng();
              let w, d, h;
              if (seg.isArterial && shapeRoll < 0.35) {
                // Roadside shophouse / manshon / convenience store along radial road
                w = 18 + rng() * 16;
                d = 14 + rng() * 12;
                h = 11 + rng() * 11;
              } else if (shapeRoll > 0.88) {
                // Small neighborhood warehouse / supermarket / workshop
                w = 24 + rng() * 16;
                d = 18 + rng() * 14;
                h = 9 + rng() * 6;
              } else {
                // Compact miscellaneous detached Japanese residences (一戸建て)
                w = 11 + rng() * 10;
                d = 10 + rng() * 9;
                h = 6 + rng() * 6;
              }

              const rad = Math.max(w, d) * 0.36;
              if (!checkBoxFree(bx, bz, rad)) continue;

              const bAngle = segAngle + (rng() < 0.5 ? 0 : Math.PI * 0.5) + (rng() - 0.5) * 0.14;
              const cHex = PAL_OUTER_MISC[Math.floor(rng() * PAL_OUTER_MISC.length)];

              markOccWorld(bx, bz, rad + 1.5, 3);
              buildings.push({
                x: bx,
                z: bz,
                y: elev,
                w,
                d,
                h,
                angle: bAngle,
                colorHex: cHex,
                category: 'house',
                isHighRise: false
              });

              // 24% of outer residences/shops have an organic L-wing annex for non-boxy natural variety!
              if (rng() < 0.24 && w >= 13) {
                const wx = bx + Math.cos(bAngle) * (w * 0.38);
                const wz = bz - Math.sin(bAngle) * (w * 0.38);
                buildings.push({
                  x: wx,
                  z: wz,
                  y: elev,
                  w: d * 0.58,
                  d: w * 0.55,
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

  _generateIntercityHighways(stations) {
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
      const pts = this._findHighwayPath(stations[edge.u], stations[edge.v]);
      if (pts && pts.length >= 3) {
        highways.push({
          from: stations[edge.u].id,
          to: stations[edge.v].id,
          points: pts
        });
      }
    }
    return highways;
  }

  _findHighwayPath(stA, stB) {
    const t = this.terrain;
    const stride = 2;
    const cw = Math.floor(t.cols / stride);
    const ch = Math.floor(t.rows / stride);
    const total = cw * ch;

    const sc = Math.min(cw - 1, Math.floor(stA.c / stride));
    const sr = Math.min(ch - 1, Math.floor(stA.r / stride));
    const gc = Math.min(cw - 1, Math.floor(stB.c / stride));
    const gr = Math.min(ch - 1, Math.floor(stB.r / stride));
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

        let unitCost = 1.0;
        if (nh < -0.5) {
          unitCost = nh > -18 ? 9.5 + (-nh) * 0.45 : 42.0;
        } else {
          const grad = (Math.abs(nh - Math.max(0, curH)) / distM) * 1000;
          unitCost = 1.0 + (grad <= 45 ? grad * 0.032 : 1.5 + Math.pow((grad - 45) * 0.14, 1.8));
          if (t.riverMask[t.idx(tc, tr)] > 0.34) unitCost += 2.6;
        }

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
    raw[0] = { x: stA.x, z: stA.z };
    raw[raw.length - 1] = { x: stB.x, z: stB.z };

    for (let pass = 0; pass < 5; pass++) {
      for (let i = 1; i < raw.length - 1; i++) {
        const cx = raw[i - 1].x * 0.25 + raw[i].x * 0.5 + raw[i + 1].x * 0.25;
        const cz = raw[i - 1].z * 0.25 + raw[i].z * 0.5 + raw[i + 1].z * 0.25;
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
