// Procedural Urban Morphology, City Street Grids, Intercity Highway Network,
// Station Platforms, Harbor Piers, Village Houses & Foothill Forests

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

export class UrbanWorldGenerator {
  /**
   * @param {import('./terrain.js').TerrainSystem} terrain
   */
  constructor(terrain) {
    this.terrain = terrain;
  }

  /**
   * Generates roads, city street networks, buildings/houses, station platforms, harbor piers & trees
   * @param {Array} stations
   * @param {Array} railwayLines
   */
  generate(stations, railwayLines) {
    const rng = createRNG(this.terrain.seed + 4242);

    // 1. Build spatial occupancy grid (80m resolution) to keep buildings clear of railway right-of-way!
    const occCellM = 80;
    const occCols = Math.ceil(this.terrain.widthM / occCellM);
    const occRows = Math.ceil(this.terrain.heightM / occCellM);
    const occGrid = new Uint8Array(occCols * occRows); // 1 = railway ROW, 2 = road/building occupied

    const markOcc = (wx, wz, radiusCells, val) => {
      const cx = Math.floor((wx + this.terrain.widthM * 0.5) / occCellM);
      const cz = Math.floor((wz + this.terrain.heightM * 0.5) / occCellM);
      for (let dz = -radiusCells; dz <= radiusCells; dz++) {
        const rz = cz + dz;
        if (rz < 0 || rz >= occRows) continue;
        for (let dx = -radiusCells; dx <= radiusCells; dx++) {
          const rx = cx + dx;
          if (rx < 0 || rx >= occCols) continue;
          occGrid[rz * occCols + rx] = Math.max(occGrid[rz * occCols + rx], val);
        }
      }
    };

    const getOcc = (wx, wz) => {
      const cx = Math.floor((wx + this.terrain.widthM * 0.5) / occCellM);
      const cz = Math.floor((wz + this.terrain.heightM * 0.5) / occCellM);
      if (cx < 0 || cx >= occCols || cz < 0 || cz >= occRows) return 2;
      return occGrid[cz * occCols + cx];
    };

    // Reserve railway right-of-way corridor so houses never sit on tracks
    for (const line of railwayLines) {
      const padCells = line.trackSpec.trackCount === 4 ? 2 : 1;
      for (const s of line.stakes) {
        markOcc(s.x, s.z, padCells, 1);
      }
    }

    // 2. Compute dominant railway alignment angle at each station & build Station Halls + Covered Platforms
    const stationStructures = [];
    const stationAngles = new Map();

    for (const st of stations) {
      let dirX = 1;
      let dirZ = 0;
      // Find highest-capacity line connected to this station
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

      const angle = Math.atan2(dirX, dirZ);
      stationAngles.set(st.id, angle);

      const isHub = st.tier === '特等枢纽';
      const isMajor = st.tier === '一等干线站';
      const platLenM = isHub ? 520 : isMajor ? 410 : 290;
      const platWidthM = isHub ? 170 : isMajor ? 125 : 85;
      const nx = -dirZ;
      const nz = dirX;

      // Station platform canopy straddling the tracks
      stationStructures.push({
        kind: 'canopy',
        x: st.x,
        z: st.z,
        y: st.elevation,
        w: platWidthM,
        d: platLenM,
        h: isHub ? 18 : 13,
        angle,
        colorHex: isHub ? 0xe3e8ed : 0xdce2e8
      });

      // Grand terminal station building beside the platform facing the station plaza
      const hallOffset = platWidthM * 0.5 + 75;
      const hx = st.x + nx * hallOffset;
      const hz = st.z + nz * hallOffset;
      const hallElev = this.terrain.sampleElevationWorld(hx, hz);
      if (hallElev > 1.0) {
        stationStructures.push({
          kind: 'terminal',
          x: hx,
          z: hz,
          y: hallElev,
          w: isHub ? 110 : isMajor ? 82 : 58,
          d: isHub ? 240 : isMajor ? 175 : 115,
          h: isHub ? 42 : isMajor ? 28 : 18,
          angle,
          colorHex: isHub ? 0xd9b3a6 : isMajor ? 0xb8cad8 : 0xcbc2b4
        });
        markOcc(hx, hz, 2, 2);
      }
      markOcc(st.x, st.z, 2, 1);
    }

    // 3. Build Intercity Highway Network (国道/省道) connecting neighboring cities & towns
    const highways = this._generateIntercityHighways(stations);
    for (const hwy of highways) {
      for (let i = 0; i < hwy.points.length; i += 2) {
        markOcc(hwy.points[i].x, hwy.points[i].z, 0, 2);
      }
    }

    // 4. Generate Urban Districts, Street Grids, Harbor Piers & City Buildings/Houses!
    const districts = [];
    const avenues = [];
    const localStreets = [];
    const buildings = []; // { x, z, y, w, d, h, angle, colorHex, category }

    // Clean 2D Digital Map / OSM Architectural Building Footprint Palettes
    const PALETTE_CBD = [0xc2ccd4, 0xc9d1d8, 0xd1cac0, 0xbec8d1, 0xcccbc4, 0xc7bfb2];
    const PALETTE_MID = [0xd5cec2, 0xdad3c7, 0xdcc7ba, 0xd0c9bc, 0xded7cb, 0xd2c6b8];
    const PALETTE_HOUSE = [0xdcd6cb, 0xe1dbd0, 0xd8cfc2, 0xdfd5c7, 0xd7d1c6, 0xe3ddd3, 0xdacbb9];

    for (const st of stations) {
      const baseAngle = (stationAngles.get(st.id) ?? 0) + (rng() - 0.5) * 0.16;
      const cosA = Math.cos(baseAngle);
      const sinA = Math.sin(baseAngle);

      // Urban radius scales realistically with city population (1.4 km town -> 4.6 km metropolis)
      const radiusM = Math.min(4800, Math.max(1350, 820 + Math.sqrt(st.populationWan) * 255));
      districts.push({ x: st.x, z: st.z, radiusM, stationId: st.id });

      const blockStep = st.populationWan >= 90 ? 230 : 210;
      const avenueEvery = 3; // Every 3rd street (~660m) is a wide arterial boulevard
      const halfSteps = Math.ceil(radiusM / blockStep);

      const isBuildableRoadPt = (wx, wz) => {
        const h = this.terrain.sampleElevationWorld(wx, wz);
        if (h < 1.6 || h > st.elevation + 155) return false;
        if (this.terrain.sampleRiverWorld(wx, wz) > 0.34) return false;
        const { c, r } = this.terrain.worldToGrid(wx, wz);
        return this.terrain.slope[this.terrain.idx(c, r)] < 68;
      };

      const toWorld = (u, v) => ({
        x: st.x + u * cosA + v * sinA,
        z: st.z - u * sinA + v * cosA
      });

      // Emit grid street segments clipped organically to shoreline, rivers, hills & circular/organic city envelope
      for (let iu = -halfSteps; iu <= halfSteps; iu++) {
        const u = iu * blockStep;
        const isAve = iu % avenueEvery === 0;
        for (let iv = -halfSteps; iv < halfSteps; iv++) {
          const v0 = iv * blockStep;
          const v1 = (iv + 1) * blockStep;
          const radial = Math.hypot(u, (v0 + v1) * 0.5) / radiusM;
          const angularNoise = 0.82 + 0.24 * Math.sin(Math.atan2(v0, u) * 3 + st.index);
          if (radial > angularNoise) continue;

          const p0 = toWorld(u, v0);
          const p1 = toWorld(u, v1);
          if (isBuildableRoadPt(p0.x, p0.z) && isBuildableRoadPt(p1.x, p1.z)) {
            (isAve ? avenues : localStreets).push({ x0: p0.x, z0: p0.z, x1: p1.x, z1: p1.z });
          }
        }
      }

      for (let iv = -halfSteps; iv <= halfSteps; iv++) {
        const v = iv * blockStep;
        const isAve = iv % avenueEvery === 0;
        for (let iu = -halfSteps; iu < halfSteps; iu++) {
          const u0 = iu * blockStep;
          const u1 = (iu + 1) * blockStep;
          const radial = Math.hypot((u0 + u1) * 0.5, v) / radiusM;
          const angularNoise = 0.82 + 0.24 * Math.sin(Math.atan2(v, u0) * 3 + st.index);
          if (radial > angularNoise) continue;

          const p0 = toWorld(u0, v);
          const p1 = toWorld(u1, v);
          if (isBuildableRoadPt(p0.x, p0.z) && isBuildableRoadPt(p1.x, p1.z)) {
            (isAve ? avenues : localStreets).push({ x0: p0.x, z0: p0.z, x1: p1.x, z1: p1.z });
          }
        }
      }

      // Populate buildings & houses inside street blocks!
      for (let iu = -halfSteps; iu < halfSteps; iu++) {
        for (let iv = -halfSteps; iv < halfSteps; iv++) {
          const bcU = (iu + 0.5) * blockStep;
          const bcV = (iv + 0.5) * blockStep;
          const distNorm = Math.hypot(bcU, bcV) / radiusM;
          const lobe = 0.84 + 0.22 * Math.sin(Math.atan2(bcV, bcU) * 3 + st.index);
          if (distNorm > lobe) continue;

          // Density tapers gracefully from downtown core to leafy suburbs
          const fillProb = Math.max(0.18, 0.96 - distNorm * 0.78);
          if (rng() > fillProb) continue;

          const blockCenter = toWorld(bcU, bcV);
          if (!isBuildableRoadPt(blockCenter.x, blockCenter.z)) continue;

          // Subdivide block into 2x2 or 3x2 lots depending on urban zone
          const isCore = distNorm < 0.26 && st.populationWan >= 65;
          const isMid = distNorm < 0.56 && st.populationWan >= 30;
          const subCols = isCore ? 2 : 3;
          const subRows = 2;

          for (let su = 0; su < subCols; su++) {
            for (let sv = 0; sv < subRows; sv++) {
              if (rng() > fillProb + 0.12) continue;
              const offU = ((su + 0.5) / subCols - 0.5) * (blockStep - 44);
              const offV = ((sv + 0.5) / subRows - 0.5) * (blockStep - 44);
              const lotPt = toWorld(bcU + offU + (rng() - 0.5) * 10, bcV + offV + (rng() - 0.5) * 10);

              if (getOcc(lotPt.x, lotPt.z) === 1) continue; // Keep clear of railway tracks!
              const h = this.terrain.sampleElevationWorld(lotPt.x, lotPt.z);
              if (h < 1.8 || this.terrain.sampleRiverWorld(lotPt.x, lotPt.z) > 0.3) continue;

              let w, d, bHeight, colorHex, category;
              if (isCore) {
                category = 'cbd';
                w = 42 + rng() * 38;
                d = 40 + rng() * 36;
                const peak = st.tier === '特等枢纽' ? 155 : 95;
                bHeight = 36 + Math.pow(rng(), 1.5) * peak;
                colorHex = PALETTE_CBD[Math.floor(rng() * PALETTE_CBD.length)];
              } else if (isMid) {
                category = 'mid';
                w = 28 + rng() * 28;
                d = 24 + rng() * 26;
                bHeight = 15 + rng() * 30;
                colorHex = PALETTE_MID[Math.floor(rng() * PALETTE_MID.length)];
              } else {
                category = 'house';
                w = 18 + rng() * 18;
                d = 16 + rng() * 18;
                bHeight = 7 + rng() * 10;
                colorHex = PALETTE_HOUSE[Math.floor(rng() * PALETTE_HOUSE.length)];
              }

              buildings.push({
                x: lotPt.x,
                z: lotPt.z,
                y: h,
                w,
                d,
                h: bHeight,
                angle: baseAngle + (rng() < 0.5 ? 0 : Math.PI * 0.5),
                colorHex,
                category
              });
            }
          }
        }
      }

      // Coastal Harbor Piers & Cargo Warehouses for port cities!
      if (st.archetype === 'port' || st.archetype === 'estuary_metro') {
        this._addHarborPiers(st, buildings, getOcc, rng);
      }
    }

    // 5. Add scattered Rural Villages & Farmhouses along Intercity Highways!
    for (const hwy of highways) {
      for (let i = 14; i < hwy.points.length - 14; i += 22) {
        if (rng() > 0.52) continue;
        const p = hwy.points[i];
        const pNext = hwy.points[i + 1];
        const dx = pNext.x - p.x;
        const dz = pNext.z - p.z;
        const len = Math.hypot(dx, dz) || 1;
        const nx = -dz / len;
        const nz = dx / len;
        const hwyAngle = Math.atan2(dx, dz);

        // Small cluster of 4-8 roadside village houses
        const houseCount = 4 + Math.floor(rng() * 5);
        for (let k = 0; k < houseCount; k++) {
          const side = k % 2 === 0 ? 1 : -1;
          const lateral = side * (48 + rng() * 55);
          const along = (rng() - 0.5) * 180;
          const hx = p.x + nx * lateral + (dx / len) * along;
          const hz = p.z + nz * lateral + (dz / len) * along;
          if (getOcc(hx, hz) === 1) continue;
          const elev = this.terrain.sampleElevationWorld(hx, hz);
          if (elev < 2.2 || elev > 340 || this.terrain.sampleRiverWorld(hx, hz) > 0.25) continue;

          buildings.push({
            x: hx,
            z: hz,
            y: elev,
            w: 17 + rng() * 14,
            d: 15 + rng() * 13,
            h: 6.5 + rng() * 6,
            angle: hwyAngle + (rng() - 0.5) * 0.2,
            colorHex: PALETTE_HOUSE[Math.floor(rng() * PALETTE_HOUSE.length)],
            category: 'house'
          });
        }
      }
    }

    // 6. Scatter lightweight 3D Forest Tree Clusters on foothills & mountains
    const trees = [];
    const targetTrees = Math.min(4500, Math.round(this.terrain.widthKm * this.terrain.heightKm * 0.95));
    let attempts = 0;
    while (trees.length < targetTrees && attempts < targetTrees * 4) {
      attempts++;
      const wx = (rng() - 0.5) * (this.terrain.widthM - 800);
      const wz = (rng() - 0.5) * (this.terrain.heightM - 800);
      const h = this.terrain.sampleElevationWorld(wx, wz);
      if (h < 42 || h > 680) continue;
      if (getOcc(wx, wz) > 0) continue;
      if (this.terrain.sampleRiverWorld(wx, wz) > 0.2) continue;

      // Keep clear of urban centers
      let insideCity = false;
      for (const d of districts) {
        if (Math.hypot(wx - d.x, wz - d.z) < d.radiusM * 0.88) {
          insideCity = true;
          break;
        }
      }
      if (insideCity) continue;

      trees.push({
        x: wx,
        z: wz,
        y: h,
        scale: 0.75 + rng() * 0.85
      });
    }

    return {
      districts,
      highways,
      avenues,
      localStreets,
      stationStructures,
      buildings,
      trees
    };
  }

  _addHarborPiers(st, buildings, getOcc, rng) {
    // Search outward in 16 directions for shallow harbor sea within 2.4 km
    for (let a = 0; a < 16; a++) {
      const theta = (a / 16) * Math.PI * 2;
      const ux = Math.sin(theta);
      const uz = Math.cos(theta);

      let coastDist = -1;
      for (let d = 250; d <= 2400; d += 120) {
        const tx = st.x + ux * d;
        const tz = st.z + uz * d;
        const h = this.terrain.sampleElevationWorld(tx, tz);
        if (h < -1.5 && h > -20) {
          coastDist = d;
          break;
        }
      }

      if (coastDist > 0) {
        // Place concrete cargo pier extending into the bay + port warehouse on shore
        const pierX = st.x + ux * (coastDist + 95);
        const pierZ = st.z + uz * (coastDist + 95);
        if (getOcc(pierX, pierZ) !== 1) {
          buildings.push({
            x: pierX,
            z: pierZ,
            y: 1.5,
            w: 44,
            d: 260,
            h: 4.5,
            angle: theta,
            colorHex: 0x9aa4ab,
            category: 'pier'
          });
        }
        const whX = st.x + ux * Math.max(180, coastDist - 120);
        const whZ = st.z + uz * Math.max(180, coastDist - 120);
        const whElev = this.terrain.sampleElevationWorld(whX, whZ);
        if (whElev > 1.0 && getOcc(whX, whZ) !== 1) {
          buildings.push({
            x: whX,
            z: whZ,
            y: whElev,
            w: 52,
            d: 96,
            h: 14,
            angle: theta + Math.PI * 0.5,
            colorHex: rng() < 0.5 ? 0x3b698a : 0x9c4a38,
            category: 'mid'
          });
        }
        if (rng() < 0.55) break; // 2-3 piers per harbor city is plenty
      }
    }
  }

  _generateIntercityHighways(stations) {
    const n = stations.length;
    if (n < 2) return [];

    // Connect each station to its nearest 2 neighbors (MST + short regional road links)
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
    // Coarse stride=2 A* for fast (<15ms total) terrain-hugging intercity asphalt highway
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

    // Simple binary min-heap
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
          // Highways avoid deep sea even more strongly than railways, hugging scenic coastlines!
          unitCost = nh > -18 ? 9.5 + (-nh) * 0.45 : 42.0;
        } else {
          const grad = (Math.abs(nh - Math.max(0, curH)) / distM) * 1000;
          // Roads tolerate up to 50‰ hillside switchbacks without tunneling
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

    // Smooth road curves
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
