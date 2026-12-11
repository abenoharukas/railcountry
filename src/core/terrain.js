import { createRNG, SimplexNoise2D } from './noise.js';

const PREFIX_COAST = ['苍湾', '星崎', '汐音', '潮歌', '白沙', '晴海', '南屿', '鲸湾', '青屿', '鹤津', '鸥汀', '风崎', '霞湾', '琴浦', '浪崎', '星浦'];
const PREFIX_PLAIN = ['澄泽', '晴川', '锦原', '绫川', '秋野', '星都', '绿野', '长洲', '澄川', '风原', '葵野', '东原', '穗波', '南原', '盛川', '花野'];
const PREFIX_VALLEY = ['翠谷', '云川', '溪口', '岚谷', '岩门', '樟溪', '栖云', '澈水', '枫溪', '桐川', '澄溪', '丹谷', '柳溪', '碧津', '萤谷', '鹿溪'];
const PREFIX_MOUNTAIN = ['北岭', '云岳', '铁岭', '松峰', '鹰岳', '峻岭', '雪岳', '磐岭', '雾峰', '苍岳', '翠峰', '铜岭', '霜岳', '黑岩', '风岭', '银岳'];

export class TerrainSystem {
  /**
   * @param {object} opts
   * @param {number} opts.widthKm - default 80 km
   * @param {number} opts.heightKm - default 50 km
   * @param {number} opts.cellSizeM - adaptive ~125-200 m
   * @param {number} opts.seed
   * @param {string} opts.preset - 'bay_mountain' | 'strait_basin' | 'peninsula_range'
   * @param {number} opts.seaLevelOffset - [-0.25, +0.25]
   * @param {number} opts.mountainScale - [0.6, 1.5]
   */
  constructor(opts = {}) {
    this.widthKm = opts.widthKm ?? 80;
    this.heightKm = opts.heightKm ?? 50;
    this.widthM = this.widthKm * 1000;
    this.heightM = this.heightKm * 1000;
    const autoCell = Math.max(125, Math.round(Math.max(this.widthM / 460, this.heightM / 290) / 25) * 25);
    this.cellSizeM = opts.cellSizeM ?? autoCell;

    this.cols = Math.round(this.widthM / this.cellSizeM);
    this.rows = Math.round(this.heightM / this.cellSizeM);

    this.seed = opts.seed ?? 202608;
    this.preset = opts.preset ?? 'bay_mountain';
    this.seaLevelOffset = opts.seaLevelOffset ?? 0.0;
    this.mountainScale = opts.mountainScale ?? 1.0;

    const total = this.cols * this.rows;
    this.elevation = new Float32Array(total);      // meters, < 0 is sea
    this.baseElevation = new Float32Array(total);  // valley-floor envelope for tunnel depth analysis
    this.riverMask = new Float32Array(total);      // 0 = none, >0 = river width/flux
    this.slope = new Float32Array(total);          // gradient in permille (‰)
    this.rivers = [];                              // polyline arrays in world meters

    this.generate();
  }

  idx(c, r) {
    return r * this.cols + c;
  }

  inBounds(c, r) {
    return c >= 0 && c < this.cols && r >= 0 && r < this.rows;
  }

  gridToWorld(c, r) {
    return {
      x: (c + 0.5) * this.cellSizeM - this.widthM * 0.5,
      z: (r + 0.5) * this.cellSizeM - this.heightM * 0.5
    };
  }

  worldToGrid(x, z) {
    const c = Math.floor((x + this.widthM * 0.5) / this.cellSizeM);
    const r = Math.floor((z + this.heightM * 0.5) / this.cellSizeM);
    return {
      c: Math.max(0, Math.min(this.cols - 1, c)),
      r: Math.max(0, Math.min(this.rows - 1, r))
    };
  }

  sampleElevationWorld(x, z) {
    const gx = (x + this.widthM * 0.5) / this.cellSizeM - 0.5;
    const gz = (z + this.heightM * 0.5) / this.cellSizeM - 0.5;
    const c0 = Math.max(0, Math.min(this.cols - 1, Math.floor(gx)));
    const r0 = Math.max(0, Math.min(this.rows - 1, Math.floor(gz)));
    const c1 = Math.min(this.cols - 1, c0 + 1);
    const r1 = Math.min(this.rows - 1, r0 + 1);
    const tx = Math.max(0, Math.min(1, gx - c0));
    const tz = Math.max(0, Math.min(1, gz - r0));

    const h00 = this.elevation[this.idx(c0, r0)];
    const h10 = this.elevation[this.idx(c1, r0)];
    const h01 = this.elevation[this.idx(c0, r1)];
    const h11 = this.elevation[this.idx(c1, r1)];

    const h0 = h00 * (1 - tx) + h10 * tx;
    const h1 = h01 * (1 - tx) + h11 * tx;
    return h0 * (1 - tz) + h1 * tz;
  }

  sampleRiverWorld(x, z) {
    const { c, r } = this.worldToGrid(x, z);
    return this.riverMask[this.idx(c, r)];
  }

  generate() {
    const rng = createRNG(this.seed);
    const nContinent = new SimplexNoise2D(this.seed + 11);
    const nWarp = new SimplexNoise2D(this.seed + 37);
    const nRidge = new SimplexNoise2D(this.seed + 89);
    const nDetail = new SimplexNoise2D(this.seed + 157);

    // Random tectonic orientation tweaks so every seed feels fresh
    const bayCenterU = 0.28 + rng() * 0.44;
    const bayAngle = (rng() - 0.5) * 0.6;
    const ridgeShift = (rng() - 0.5) * 0.22;

    for (let r = 0; r < this.rows; r++) {
      const v = r / (this.rows - 1); // 0 (North) -> 1 (South)
      for (let c = 0; c < this.cols; c++) {
        const u = c / (this.cols - 1); // 0 (West) -> 1 (East)

        // World km coordinates normalized roughly
        const kmX = u * this.widthKm;
        const kmY = v * this.heightKm;

        // Domain warp for realistic tectonic folds & coastlines
        const wx = kmX + nWarp.fbm(kmX * 0.032, kmY * 0.032, 3) * 6.5;
        const wy = kmY + nWarp.fbm((kmX + 97) * 0.032, (kmY - 53) * 0.032, 3) * 6.5;

        let tectonic = 0;
        let mountainMask = 0;

        if (this.preset === 'strait_basin') {
          // A narrow marine strait cutting NW-SE or SW-NE, separating two landmasses with inland basins & mountain spines
          const axis = (u - 0.48) * Math.cos(0.45 + bayAngle) + (v - 0.5) * Math.sin(0.45 + bayAngle);
          const straitChannel = 1.0 - Math.exp(-(axis * axis) / 0.016);
          const edgeSea = Math.min(u * 5.5, (1 - u) * 5.5, (1 - v) * 4.5, v * 4.5);
          const islandEnvelope = Math.min(1.0, edgeSea * 0.45 + 0.35);
          tectonic = (straitChannel * 0.85 - 0.32) * islandEnvelope;
          mountainMask = Math.max(0, Math.min(1, Math.abs(axis) * 2.4 - 0.25));
        } else if (this.preset === 'peninsula_range') {
          // Dramatic rugged peninsula jutting into surrounding sea with central spine & coastal plains
          const dx = (u - 0.46) / 0.46;
          const dy = (v - 0.45) / 0.48;
          const dist2 = dx * dx * 0.85 + dy * dy;
          tectonic = 0.52 - dist2 * 0.72;
          mountainMask = Math.max(0, 1.0 - dist2 * 1.45);
        } else {
          // Default 'bay_mountain': Realistic deep coastal bay in South/Southeast, coastal plains, inland basin, high mountain backbone North/Northwest
          const dxBay = (u - bayCenterU) * 1.15;
          const dyBay = (v - 0.88) * 1.45;
          const bayIndent = Math.exp(-(dxBay * dxBay * 2.6 + dyBay * dyBay * 2.2)) * 0.78;

          // Secondary smaller harbor cove
          const dxCove = u - (bayCenterU > 0.5 ? 0.16 : 0.84);
          const dyCove = v - 0.76;
          const coveIndent = Math.exp(-(dxCove * dxCove * 9.0 + dyCove * dyCove * 5.0)) * 0.45;

          // Southward slope toward sea + inland basin pocket
          const northSouthGrad = 0.62 - v * 0.76 + (u - 0.5) * bayAngle * 0.35;
          const basinDx = u - (0.5 - ridgeShift);
          const basinDy = v - 0.42;
          const inlandBasin = Math.exp(-(basinDx * basinDx * 8.5 + basinDy * basinDy * 11.0)) * 0.22;

          tectonic = northSouthGrad - bayIndent - coveIndent - inlandBasin * 0.35;

          // Mountain backbone across northern/central-west highlands + coastal headland spur
          const spineDist = Math.abs((v - (0.24 + ridgeShift * 0.4)) + Math.sin(u * 4.2) * 0.11);
          const mainSpine = Math.exp(-(spineDist * spineDist) / 0.045);
          const spurDx = u - (bayCenterU + 0.26);
          const spurDy = v - 0.55;
          const coastalSpur = Math.exp(-(spurDx * spurDx * 14.0 + spurDy * spurDy * 7.0)) * 0.72;
          mountainMask = Math.min(1.15, mainSpine * (1.0 - inlandBasin * 1.7) + coastalSpur);
        }

        const macroFbm = nContinent.fbm(wx * 0.028, wy * 0.028, 5, 2.05, 0.52);
        const landSignal = tectonic + macroFbm * 0.42 - this.seaLevelOffset;

        let hMeters = 0;
        if (landSignal < 0) {
          // Marine bathymetry: gentle continental shelf (-2m..-35m) then deeper ocean (-160m)
          const depthNorm = Math.min(1.5, -landSignal * 1.75);
          hMeters = -2.5 - Math.pow(depthNorm, 1.35) * 125.0 + nDetail.fbm(kmX * 0.15, kmY * 0.15, 2) * 2.5;
        } else {
          // Terrestrial hypsometry: flat alluvial coastal plain -> rolling hills -> sharp tectonic ridges
          const plainHeight = Math.min(48, landSignal * 105) + Math.max(0, nDetail.fbm(kmX * 0.12, kmY * 0.12, 3)) * 14;

          const ridgePrimary = nRidge.ridged(wx * 0.052, wy * 0.052, 5, 2.12, 0.54);
          const ridgeSecondary = nRidge.ridged((wx + 31.4) * 0.11, (wy - 18.7) * 0.11, 3, 2.1, 0.5);

          const mFactor = Math.pow(Math.max(0, landSignal), 0.78) * Math.max(0.08, mountainMask);
          const mountainHeight = (ridgePrimary * 980 + ridgeSecondary * 240) * mFactor * this.mountainScale;

          // Foothill rolling transition
          const hills = Math.max(0, macroFbm + 0.25) * 145 * Math.min(1, landSignal * 1.8) * this.mountainScale;

          hMeters = 1.8 + plainHeight * 0.65 + hills + mountainHeight;
        }

        this.elevation[this.idx(c, r)] = hMeters;
      }
    }

    // Carve natural river valleys from alpine catchments down to the sea
    this._carveRivers(rng);

    // Compute valley-floor base envelope (heavily smoothed morphological lower-envelope)
    // Used by the engineering planner to identify ridges suitable for tunneling vs wide plateaus
    this._computeValleyBaseEnvelope();

    // Compute local terrain slope in permille (‰ = m rise per 1000m run)
    this._computeSlopes();
  }

  _carveRivers(rng) {
    this.rivers = [];
    this.riverMask.fill(0);

    // Pick 4 to 7 high-elevation headwater candidates well-spaced across mountain areas
    const candidates = [];
    for (let r = 8; r < this.rows - 8; r += 6) {
      for (let c = 8; c < this.cols - 8; c += 6) {
        const h = this.elevation[this.idx(c, r)];
        if (h > 260 * this.mountainScale && h < 920 * this.mountainScale) {
          candidates.push({ c, r, h: h + rng() * 60 });
        }
      }
    }
    candidates.sort((a, b) => b.h - a.h);

    const chosenSources = [];
    const areaKm2 = this.widthKm * this.heightKm;
    const targetRivers = Math.min(11, Math.max(6, Math.round(areaKm2 / 460)));
    const minSourceDistCells = Math.round(7800 / this.cellSizeM);

    for (const cand of candidates) {
      if (chosenSources.length >= targetRivers) break;
      let tooClose = false;
      for (const s of chosenSources) {
        const dc = cand.c - s.c;
        const dr = cand.r - s.r;
        if (dc * dc + dr * dr < minSourceDistCells * minSourceDistCells) {
          tooClose = true;
          break;
        }
      }
      if (!tooClose) chosenSources.push(cand);
    }

    const visitedGlobal = new Uint8Array(this.cols * this.rows);

    for (const src of chosenSources) {
      const pathCells = [];
      let cc = src.c;
      let cr = src.r;
      let prevDx = 0;
      let prevDy = 0;
      const localVisited = new Set();
      let reachedSea = false;

      for (let step = 0; step < 900; step++) {
        const id = this.idx(cc, cr);
        pathCells.push({ c: cc, r: cr });
        localVisited.add(id);

        if (this.elevation[id] <= 0.5) {
          reachedSea = true;
          break;
        }
        if (visitedGlobal[id] && step > 10) {
          // Tributary merged into an existing major river!
          reachedSea = true;
          break;
        }
        if (cc <= 1 || cc >= this.cols - 2 || cr <= 1 || cr >= this.rows - 2) {
          reachedSea = pathCells.length > 25;
          break;
        }

        // Find steepest descent with gentle momentum in a 2-ring neighborhood
        let bestScore = Infinity;
        let nextC = -1;
        let nextR = -1;
        const curH = this.elevation[id];

        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            if (dc === 0 && dr === 0) continue;
            if (Math.abs(dc) === 2 && Math.abs(dr) === 2) continue;
            const nc = cc + dc;
            const nr = cr + dr;
            if (!this.inBounds(nc, nr)) continue;
            const nid = this.idx(nc, nr);
            if (localVisited.has(nid)) continue;

            const dist = Math.hypot(dc, dr);
            const nh = this.elevation[nid];
            // Forbid sharp >75-deg turns so rivers never zig-zag or spiral in triangles on flat coastal plains!
            const dot = (dc * prevDx + dr * prevDy) / (dist || 1);
            if (step > 0 && dot < 0.25) continue;
            const score = (nh - curH) / dist - dot * 1.8;
            if (score < bestScore) {
              bestScore = score;
              nextC = nc;
              nextR = nr;
            }
          }
        }

        if (nextC < 0) break;

        // Enforce monotonic downstream elevation so rivers never flow uphill out of pits
        const nextId = this.idx(nextC, nextR);
        if (this.elevation[nextId] >= curH && this.elevation[nextId] > 1.5) {
          this.elevation[nextId] = Math.max(0.8, curH - 0.6);
        }

        const stepLen = Math.hypot(nextC - cc, nextR - cr) || 1;
        prevDx = (nextC - cc) / stepLen;
        prevDy = (nextR - cr) / stepLen;
        cc = nextC;
        cr = nextR;
      }

      if (!reachedSea || pathCells.length < 22) continue;

      // Interpolate dense cell chain & carve smooth V/U-shaped river valley into terrain!
      const denseCells = [];
      for (let i = 0; i < pathCells.length - 1; i++) {
        const a = pathCells[i];
        const b = pathCells[i + 1];
        const steps = Math.max(Math.abs(b.c - a.c), Math.abs(b.r - a.r));
        for (let s = 0; s < steps; s++) {
          const t = s / steps;
          denseCells.push({
            c: Math.round(a.c + (b.c - a.c) * t),
            r: Math.round(a.r + (b.r - a.r) * t)
          });
        }
      }
      denseCells.push(pathCells[pathCells.length - 1]);

      // Monotonically smooth river bed profile from source to mouth
      const bedProfile = new Float32Array(denseCells.length);
      for (let i = 0; i < denseCells.length; i++) {
        bedProfile[i] = this.elevation[this.idx(denseCells[i].c, denseCells[i].r)];
      }
      for (let i = 1; i < bedProfile.length; i++) {
        bedProfile[i] = Math.min(bedProfile[i], Math.max(0.4, bedProfile[i - 1] - 0.15));
      }
      bedProfile[bedProfile.length - 1] = Math.min(bedProfile[bedProfile.length - 1], 0.0);

      // Carve valley cross-section (crucial so railway pathfinder naturally discovers river valleys!)
      const valleyRadius = 7; // ~875m valley half-width
      const worldPts = [];

      for (let i = 0; i < denseCells.length; i++) {
        const { c, r } = denseCells[i];
        const progress = i / Math.max(1, denseCells.length - 1); // 0 headwater -> 1 estuary
        const targetBed = bedProfile[i];
        const id = this.idx(c, r);
        visitedGlobal[id] = 1;

        // River channel flux width (wider near mouth)
        const channelFlux = 0.45 + progress * 1.15;
        this.riverMask[id] = Math.max(this.riverMask[id], channelFlux);

        // Also mark immediate neighbors near estuary for wider river channel
        if (progress > 0.55) {
          for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            if (this.inBounds(c + dc, r + dr)) {
              const nid = this.idx(c + dc, r + dr);
              if (this.elevation[nid] >= -1) {
                this.riverMask[nid] = Math.max(this.riverMask[nid], channelFlux * 0.65);
              }
            }
          }
        }

        for (let dr = -valleyRadius; dr <= valleyRadius; dr++) {
          for (let dc = -valleyRadius; dc <= valleyRadius; dc++) {
            const nc = c + dc;
            const nr = r + dr;
            if (!this.inBounds(nc, nr)) continue;
            const dist = Math.hypot(dc, dr);
            if (dist > valleyRadius) continue;
            const nid = this.idx(nc, nr);
            const curH = this.elevation[nid];
            if (curH <= 0.2) continue;

            // Smooth U-shaped alluvial valley floor near river, blending into hillside
            const t = dist / valleyRadius;
            const smoothT = t * t * (3 - 2 * t);
            const bankOffset = dist <= 1.2 ? 0.0 : (2.2 + progress * 1.5);
            const carvedH = (targetBed + bankOffset) * (1 - smoothT) + curH * smoothT;
            if (carvedH < curH) {
              this.elevation[nid] = Math.max(0.3, carvedH);
            }
          }
        }

        if (i % 2 === 0 || i === denseCells.length - 1) {
          const wp = this.gridToWorld(c, r);
          worldPts.push({ x: wp.x, z: wp.z, flux: channelFlux });
        }
      }

      if (worldPts.length >= 4) {
        // 2 passes of Chaikin corner-rounding so 2D vector rivers form natural smooth meanders
        let smoothedRiver = worldPts;
        for (let pass = 0; pass < 2; pass++) {
          const nextPts = [smoothedRiver[0]];
          for (let k = 0; k < smoothedRiver.length - 1; k++) {
            const p0 = smoothedRiver[k];
            const p1 = smoothedRiver[k + 1];
            nextPts.push({
              x: p0.x * 0.75 + p1.x * 0.25,
              z: p0.z * 0.75 + p1.z * 0.25,
              flux: p0.flux * 0.75 + p1.flux * 0.25
            });
            nextPts.push({
              x: p0.x * 0.25 + p1.x * 0.75,
              z: p0.z * 0.25 + p1.z * 0.75,
              flux: p0.flux * 0.25 + p1.flux * 0.75
            });
          }
          nextPts.push(smoothedRiver[smoothedRiver.length - 1]);
          smoothedRiver = nextPts;
        }
        this.rivers.push(smoothedRiver);
      }
    }
  }

  _computeValleyBaseEnvelope() {
    // Separable min-biased box blur (~2.5 km radius = 20 cells) to estimate underlying valley/pass base plane
    const cols = this.cols;
    const rows = this.rows;
    const tmp = new Float32Array(cols * rows);
    const rad = 14;

    // Pass 1: horizontal min-weighted average
    for (let r = 0; r < rows; r++) {
      const rowOff = r * cols;
      for (let c = 0; c < cols; c++) {
        let sum = 0;
        let wSum = 0;
        const c0 = Math.max(0, c - rad);
        const c1 = Math.min(cols - 1, c + rad);
        for (let k = c0; k <= c1; k++) {
          const h = Math.max(0, this.elevation[rowOff + k]);
          // Weight lower elevations more strongly so narrow ridges don't lift the tunnel grade!
          const w = 1.0 / (1.0 + h * 0.012);
          sum += h * w;
          wSum += w;
        }
        tmp[rowOff + c] = sum / wSum;
      }
    }

    // Pass 2: vertical min-weighted average
    for (let c = 0; c < cols; c++) {
      for (let r = 0; r < rows; r++) {
        let sum = 0;
        let wSum = 0;
        const r0 = Math.max(0, r - rad);
        const r1 = Math.min(rows - 1, r + rad);
        for (let k = r0; k <= r1; k++) {
          const h = tmp[k * cols + c];
          const w = 1.0 / (1.0 + h * 0.012);
          sum += h * w;
          wSum += w;
        }
        this.baseElevation[r * cols + c] = sum / wSum;
      }
    }
  }

  _computeSlopes() {
    const cols = this.cols;
    const rows = this.rows;
    const dx = this.cellSizeM * 2;
    for (let r = 0; r < rows; r++) {
      const rPrev = Math.max(0, r - 1);
      const rNext = Math.min(rows - 1, r + 1);
      for (let c = 0; c < cols; c++) {
        const cPrev = Math.max(0, c - 1);
        const cNext = Math.min(cols - 1, c + 1);
        const dhdc = (this.elevation[r * cols + cNext] - this.elevation[r * cols + cPrev]) / dx;
        const dhdr = (this.elevation[rNext * cols + c] - this.elevation[rPrev * cols + c]) / dx;
        // Permille ‰ (1000 * tan(theta))
        this.slope[r * cols + c] = Math.hypot(dhdc, dhdr) * 1000;
      }
    }
  }

  /**
   * Automatically site realistic cities, ports, valley junctions & mountain towns across the 50x30km region
   * @param {number} targetCount - e.g. 9
   * @param {number} seedOffset
   */
  generateStations(targetCount = 9, seedOffset = 0) {
    const rng = createRNG(this.seed + 7919 + seedOffset);
    const candidates = [];

    // Precompute coastal proximity & river proximity on coarse stride
    const marginCells = Math.round(2400 / this.cellSizeM);
    const seaSearchRad = Math.round(1600 / this.cellSizeM);

    for (let r = marginCells; r < this.rows - marginCells; r += 4) {
      for (let c = marginCells; c < this.cols - marginCells; c += 4) {
        const id = this.idx(c, r);
        const h = this.elevation[id];
        const slp = this.slope[id];

        // Stations must be on solid buildable land (not sea, not active wide river channel, not extreme cliff)
        if (h < 2.5 || h > 480 || slp > 48 || this.riverMask[id] > 0.35) continue;

        let nearSea = 0;
        let nearRiver = 0;
        let flatArea = 0;

        for (let dr = -seaSearchRad; dr <= seaSearchRad; dr += 2) {
          for (let dc = -seaSearchRad; dc <= seaSearchRad; dc += 2) {
            const nc = c + dc;
            const nr = r + dr;
            if (!this.inBounds(nc, nr)) continue;
            const nid = this.idx(nc, nr);
            const nh = this.elevation[nid];
            if (nh < -2.0) nearSea++;
            if (this.riverMask[nid] > 0.3) nearRiver++;
            if (nh > 1.5 && this.slope[nid] < 22) flatArea++;
          }
        }

        // Classify urban geography archetype & suitability score
        let archetype = 'plain';
        let score = flatArea * 1.2 - slp * 1.1 + rng() * 16;

        if (nearSea >= 4 && nearRiver >= 2 && h < 45) {
          archetype = 'estuary_metro'; // River-mouth port metropolis (highest priority!)
          score += 95;
        } else if (nearSea >= 6 && h < 55) {
          archetype = 'port'; // Coastal harbor city
          score += 62;
        } else if (nearRiver >= 3 && h >= 35 && h < 220) {
          archetype = 'valley'; // River valley junction town
          score += 48;
        } else if (h >= 165) {
          archetype = 'mountain'; // Foothill / pass town (makes scenic mountain routes!)
          score += 34 + Math.min(25, (h - 165) * 0.12);
        } else {
          archetype = 'plain'; // Alluvial plain city
          score += 38;
        }

        candidates.push({ c, r, h, slp, archetype, score });
      }
    }

    candidates.sort((a, b) => b.score - a.score);

    // Adaptive minimum spacing based on map area and requested station count
    const areaKm2 = this.widthKm * this.heightKm;
    const idealSpacingKm = Math.max(4.4, Math.min(10.5, Math.sqrt(areaKm2 / (targetCount * 1.45))));
    const minSpacingCells = idealSpacingKm * 1000 / this.cellSizeM;

    const picked = [];
    // Ensure geographic diversity: try to include at least 1-2 mountain/valley stations so lines traverse terrain!
    const pickWithFilter = (filterFn, maxToAdd, spacingScale = 1.0) => {
      const minD2 = (minSpacingCells * spacingScale) ** 2;
      let added = 0;
      for (const cand of candidates) {
        if (picked.length >= targetCount || added >= maxToAdd) break;
        if (filterFn && !filterFn(cand)) continue;
        let ok = true;
        for (const p of picked) {
          const dc = cand.c - p.c;
          const dr = cand.r - p.r;
          if (dc * dc + dr * dr < minD2) {
            ok = false;
            break;
          }
        }
        if (ok) {
          picked.push(cand);
          added++;
        }
      }
    };

    // 1. Pick top coastal/estuary metropolises
    pickWithFilter(c => c.archetype === 'estuary_metro' || c.archetype === 'port', Math.ceil(targetCount * 0.35));
    // 2. Pick inland mountain / foothill pass towns so routes climb into hills & punch tunnels
    pickWithFilter(c => c.archetype === 'mountain' || (c.archetype === 'valley' && c.h > 85), Math.max(2, Math.floor(targetCount * 0.28)));
    // 3. Fill remaining stations with best overall candidates
    pickWithFilter(null, targetCount, 1.0);
    // 4. Fallback with slightly relaxed spacing if terrain had large ocean area
    if (picked.length < targetCount) {
      pickWithFilter(null, targetCount - picked.length, 0.72);
    }

    // Assign realistic names, population, and station classification
    const usedNames = new Set();
    const pickName = (pool, suffix) => {
      for (let tries = 0; tries < 28; tries++) {
        const base = pool[Math.floor(rng() * pool.length)];
        if (suffix && (base === suffix || base.endsWith(suffix) || base.endsWith(suffix.slice(-1)))) continue;
        const name = base + suffix;
        if (!usedNames.has(base)) {
          usedNames.add(base);
          return name;
        }
      }
      const fallback = `第${usedNames.size + 1}${suffix}`;
      usedNames.add(fallback);
      return fallback;
    };

    // Sort picked roughly by score to assign prime hub tiers
    picked.sort((a, b) => b.score - a.score);

    return picked.map((p, idx) => {
      const wp = this.gridToWorld(p.c, p.r);
      let name = '';
      let populationWan = 15; // 万人
      let tier = '二等站';
      let roleLabel = '区域城镇';

      if (idx === 0) {
        name = pickName(p.archetype === 'port' || p.archetype === 'estuary_metro' ? PREFIX_COAST : PREFIX_PLAIN, '中央');
        populationWan = Math.round(145 + rng() * 95);
        tier = '特等枢纽';
        roleLabel = p.archetype === 'estuary_metro' ? '河口核心都会' : '首府综合枢纽';
      } else if (idx === 1 || (idx === 2 && targetCount >= 8)) {
        const pool = p.archetype === 'port' || p.archetype === 'estuary_metro' ? PREFIX_COAST : PREFIX_PLAIN;
        name = pickName(pool, p.archetype === 'port' ? '港' : '新都');
        populationWan = Math.round(82 + rng() * 58);
        tier = '一等干线站';
        roleLabel = p.archetype === 'port' ? '深水枢纽港' : '副中心都市';
      } else if (p.archetype === 'port' || p.archetype === 'estuary_metro') {
        name = pickName(PREFIX_COAST, '港');
        populationWan = Math.round(36 + rng() * 38);
        tier = '二等区段站';
        roleLabel = '海岸港湾城';
      } else if (p.archetype === 'mountain') {
        name = pickName(PREFIX_MOUNTAIN, '');
        populationWan = Math.round(12 + rng() * 20);
        tier = '三等山岳站';
        roleLabel = '山岳门户·工矿镇';
      } else if (p.archetype === 'valley') {
        name = pickName(PREFIX_VALLEY, '');
        populationWan = Math.round(24 + rng() * 28);
        tier = '二等区段站';
        roleLabel = '河谷交通要冲';
      } else {
        name = pickName(PREFIX_PLAIN, '');
        populationWan = Math.round(30 + rng() * 36);
        tier = '二等区段站';
        roleLabel = '平原中心镇';
      }

      return {
        id: `ST-${String(idx + 1).padStart(2, '0')}`,
        index: idx,
        name,
        tier,
        roleLabel,
        archetype: p.archetype,
        populationWan,
        c: p.c,
        r: p.r,
        x: wp.x,
        z: wp.z,
        elevation: Math.round(p.h)
      };
    });
  }
}
