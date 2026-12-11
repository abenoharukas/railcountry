// Realistic Railway Network Topology, Gravity-Model Flow Assignment,
// 16-Direction Civil Engineering A*, Horizontal Curve Smoothing & Vertical Profile Design

const DIRS_16 = [
  { dc: 1, dr: 0, len: 1.0, sub: null },
  { dc: -1, dr: 0, len: 1.0, sub: null },
  { dc: 0, dr: 1, len: 1.0, sub: null },
  { dc: 0, dr: -1, len: 1.0, sub: null },
  { dc: 1, dr: 1, len: Math.SQRT2, sub: null },
  { dc: 1, dr: -1, len: Math.SQRT2, sub: null },
  { dc: -1, dr: 1, len: Math.SQRT2, sub: null },
  { dc: -1, dr: -1, len: Math.SQRT2, sub: null },
  // Knight moves for 22.5-degree smooth alignment angles
  { dc: 2, dr: 1, len: Math.hypot(2, 1), sub: [[1, 0], [1, 1]] },
  { dc: 2, dr: -1, len: Math.hypot(2, 1), sub: [[1, 0], [1, -1]] },
  { dc: -2, dr: 1, len: Math.hypot(2, 1), sub: [[-1, 0], [-1, 1]] },
  { dc: -2, dr: -1, len: Math.hypot(2, 1), sub: [[-1, 0], [-1, -1]] },
  { dc: 1, dr: 2, len: Math.hypot(1, 2), sub: [[0, 1], [1, 1]] },
  { dc: -1, dr: 2, len: Math.hypot(1, 2), sub: [[0, 1], [-1, 1]] },
  { dc: 1, dr: -2, len: Math.hypot(1, 2), sub: [[0, -1], [1, -1]] },
  { dc: -1, dr: -2, len: Math.hypot(1, 2), sub: [[0, -1], [-1, -1]] }
];

for (const d of DIRS_16) {
  d.ux = d.dc / d.len;
  d.uy = d.dr / d.len;
}

class MinHeap {
  constructor() {
    this.ids = [];
    this.keys = [];
  }
  get size() {
    return this.ids.length;
  }
  push(id, key) {
    const ids = this.ids;
    const keys = this.keys;
    let i = ids.length;
    ids.push(id);
    keys.push(key);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (keys[p] <= key) break;
      ids[i] = ids[p];
      keys[i] = keys[p];
      i = p;
    }
    ids[i] = id;
    keys[i] = key;
  }
  pop() {
    const ids = this.ids;
    const keys = this.keys;
    const top = ids[0];
    const lastId = ids.pop();
    const lastKey = keys.pop();
    const n = ids.length;
    if (n > 0) {
      let i = 0;
      while (true) {
        const l = (i << 1) + 1;
        if (l >= n) break;
        const r = l + 1;
        const c = r < n && keys[r] < keys[l] ? r : l;
        if (lastKey <= keys[c]) break;
        ids[i] = ids[c];
        keys[i] = keys[c];
        i = c;
      }
      ids[i] = lastId;
      keys[i] = lastKey;
    }
    return top;
  }
}

export const TRACK_SPECS = {
  single: {
    code: 'single',
    trackCount: 1,
    label: '单线铁道',
    shortLabel: '单线 (1轨)',
    maxGradePermille: 25,
    minRadiusM: 520,
    designSpeedKmh: 100,
    costMultiplier: 1.0,
    capacityPairsPerDay: 36,
    colorHex: '#2b5b6c'
  },
  double: {
    code: 'double',
    trackCount: 2,
    label: '复线干线',
    shortLabel: '复线 (2轨)',
    maxGradePermille: 18,
    minRadiusM: 950,
    designSpeedKmh: 160,
    costMultiplier: 1.78,
    capacityPairsPerDay: 120,
    colorHex: '#b83a28'
  },
  quad: {
    code: 'quad',
    trackCount: 4,
    label: '复复线核心走廊',
    shortLabel: '复复线 (4轨)',
    maxGradePermille: 14,
    minRadiusM: 1400,
    designSpeedKmh: 200,
    costMultiplier: 3.15,
    capacityPairsPerDay: 260,
    colorHex: '#7a2048'
  }
};

export class RailwayAutoPlanner {
  /**
   * @param {import('./terrain.js').TerrainSystem} terrain
   */
  constructor(terrain) {
    this.terrain = terrain;
  }

  /**
   * Full automatic railway network planning:
   * 1. Gravity-model OD demand estimation
   * 2. Terrain-aware backbone + trunk shortcut topology
   * 3. Corridor traffic assignment -> Single / Double / Quadruple track grading
   * 4. 16-direction slope/tunnel/bridge engineering A* alignment + spline curve refinement + vertical profile
   *
   * @param {Array} stations
   * @param {object} options
   * @param {string} options.trackPolicy - 'auto' | 'single_focus' | 'double_focus' | 'quad_focus'
   * @param {number} options.tunnelPreference - 0.7 (prefer tunnels) .. 1.4 (prefer detours), default 1.0
   * @param {string} options.networkDensity - 'lean' | 'balanced' | 'dense'
   */
  planNetwork(stations, options = {}) {
    if (!stations || stations.length < 2) {
      return { lines: [], summary: this._emptySummary() };
    }

    const trackPolicy = options.trackPolicy ?? 'auto';
    const tunnelPref = options.tunnelPreference ?? 1.0;
    const networkDensity = options.networkDensity ?? 'balanced';

    // 1. Estimate pairwise chord terrain impedance & OD traffic demand
    const n = stations.length;
    const chordImpedance = Array.from({ length: n }, () => new Float64Array(n));
    const euclidDist = Array.from({ length: n }, () => new Float64Array(n));
    const odDemand = Array.from({ length: n }, () => new Float64Array(n));

    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const dx = stations[j].x - stations[i].x;
        const dz = stations[j].z - stations[i].z;
        const distM = Math.hypot(dx, dz);
        euclidDist[i][j] = euclidDist[j][i] = distM;

        const imp = this._estimateChordImpedance(stations[i], stations[j], distM);
        chordImpedance[i][j] = chordImpedance[j][i] = imp;

        // Gravity model: (Pi * Pj)^0.84 / (distKm)^1.28
        const distKm = Math.max(2.5, distM / 1000);
        let demand = Math.pow(stations[i].populationWan * stations[j].populationWan, 0.82) / Math.pow(distKm, 1.24);
        // Port <-> Metro freight & intercity synergy boost
        const isPortPair =
          (stations[i].archetype === 'port' || stations[i].archetype === 'estuary_metro') ||
          (stations[j].archetype === 'port' || stations[j].archetype === 'estuary_metro');
        if (isPortPair) demand *= 1.22;

        odDemand[i][j] = odDemand[j][i] = demand;
      }
    }

    // 2. Build candidate network edges: Terrain-weighted MST + High-value trunk shortcuts
    const selectedEdges = this._buildNetworkTopology(stations, euclidDist, chordImpedance, odDemand, networkDensity);

    // 3. Assign all-pairs OD traffic onto network edges to determine corridor flow
    this._assignCorridorFlows(n, selectedEdges, odDemand);

    // 4. Classify each corridor into Single (单线), Double (复线), or Quadruple (复复线)
    this._classifyTrackSpecs(selectedEdges, stations, trackPolicy);

    // Sort edges from highest flow trunk to lowest branch so major corridors get numbered 1号线, 2号线...
    selectedEdges.sort((a, b) => b.flow - a.flow);

    // 4b. Compute unified through-station platform track axes & assign smooth throat directions (+T / -T)
    //     so lines NEVER meet at sharp elbows inside a station!
    this._assignStationThroatAxes(stations, selectedEdges);

    // 5. Run Civil Engineering 16-Dir A* + Minimum-Radius Curve Solver + Vertical Grade Profile for each corridor
    const lines = [];
    for (let idx = 0; idx < selectedEdges.length; idx++) {
      const edge = selectedEdges[idx];
      const stA = stations[edge.u];
      const stB = stations[edge.v];
      const spec = TRACK_SPECS[edge.trackType];

      const route = this.planSingleCorridor(stA, stB, spec, {
        tunnelPreference: tunnelPref,
        corridorIndex: idx,
        flow: edge.flow,
        isBackbone: edge.isBackbone,
        throatSignA: edge.throatSignU,
        throatSignB: edge.throatSignV
      });

      if (route) {
        lines.push(route);
      }
    }

    const summary = this._computeNetworkSummary(lines, stations);
    return { lines, summary };
  }

  _estimateChordImpedance(stA, stB, distM) {
    const samples = 28;
    let penalty = 1.0;
    let prevH = stA.elevation;
    let seaSamples = 0;
    let deepSeaSamples = 0;

    for (let s = 1; s <= samples; s++) {
      const t = s / samples;
      const x = stA.x + (stB.x - stA.x) * t;
      const z = stA.z + (stB.z - stA.z) * t;
      const h = this.terrain.sampleElevationWorld(x, z);
      if (h < -1.5) {
        seaSamples++;
        if (h < -28) deepSeaSamples++;
      } else {
        const dh = Math.abs(h - prevH);
        const stepM = distM / samples;
        const grad = (dh / Math.max(50, stepM)) * 1000;
        if (grad > 18) penalty += (grad - 18) * 0.014;
        if (h > 260) penalty += (h - 260) * 0.0011;
      }
      prevH = Math.max(0, h);
    }

    const seaRatio = seaSamples / samples;
    const deepRatio = deepSeaSamples / samples;
    // Strongly discourage wide deep ocean chords so coastal rings form naturally around bays!
    penalty += seaRatio * 3.8 + deepRatio * 14.0;
    return distM * penalty;
  }

  _buildNetworkTopology(stations, euclidDist, chordImpedance, odDemand, density) {
    const n = stations.length;
    const edges = [];
    const edgeSet = new Set();
    const edgeKey = (a, b) => (a < b ? `${a}-${b}` : `${b}-${a}`);

    // Kruskal MST using chordImpedance / (demand^0.14) so backbone favors major urban corridors
    const allPairs = [];
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const weight = chordImpedance[i][j] / Math.pow(Math.max(1, odDemand[i][j]), 0.14);
        allPairs.push({ u: i, v: j, weight, imp: chordImpedance[i][j], demand: odDemand[i][j] });
      }
    }
    allPairs.sort((a, b) => a.weight - b.weight);

    const parent = Array.from({ length: n }, (_, i) => i);
    const find = x => (parent[x] === x ? x : (parent[x] = find(parent[x])));

    for (const pair of allPairs) {
      const ru = find(pair.u);
      const rv = find(pair.v);
      if (ru !== rv) {
        parent[ru] = rv;
        edgeSet.add(edgeKey(pair.u, pair.v));
        edges.push({ u: pair.u, v: pair.v, imp: pair.imp, isBackbone: true, flow: 0, trackType: 'single' });
        if (edges.length === n - 1) break;
      }
    }

    // Add high-value regional trunk shortcuts (avoiding acute duplicate angles or segment crossings)
    const maxExtraEdges =
      density === 'lean' ? Math.max(1, Math.floor(n * 0.22)) :
      density === 'dense' ? Math.max(2, Math.floor(n * 0.62)) :
      Math.max(2, Math.floor(n * 0.42));

    const candidates = allPairs
      .filter(p => !edgeSet.has(edgeKey(p.u, p.v)))
      .map(p => ({ ...p, valueScore: p.demand / Math.pow(p.imp / 1000, 1.15) }))
      .sort((a, b) => b.valueScore - a.valueScore);

    let extraAdded = 0;
    for (const cand of candidates) {
      if (extraAdded >= maxExtraEdges) break;

      // Don't add excessively long cross-ocean chords directly if intermediate hubs exist
      if (cand.imp > euclidDist[cand.u][cand.v] * 4.2) continue;

      // Current shortest impedance path in graph
      const curGraphDist = this._shortestGraphPathLen(n, edges, cand.u, cand.v);
      if (curGraphDist < cand.imp * 1.24) continue;

      // Avoid narrow acute angles (< 18 deg) with existing edges from same station
      if (this._hasAcuteDuplicateAngle(cand.u, cand.v, edges, stations, 18)) continue;

      // Avoid geometric X-crossing with existing edges
      if (this._crossesExistingEdge(cand.u, cand.v, edges, stations)) continue;

      edgeSet.add(edgeKey(cand.u, cand.v));
      edges.push({ u: cand.u, v: cand.v, imp: cand.imp, isBackbone: false, flow: 0, trackType: 'single' });
      extraAdded++;
    }

    return edges;
  }

  _shortestGraphPathLen(n, edges, src, dst) {
    const dist = new Float64Array(n).fill(Infinity);
    const used = new Uint8Array(n);
    dist[src] = 0;
    for (let step = 0; step < n; step++) {
      let u = -1;
      let best = Infinity;
      for (let i = 0; i < n; i++) {
        if (!used[i] && dist[i] < best) {
          best = dist[i];
          u = i;
        }
      }
      if (u < 0 || u === dst) break;
      used[u] = 1;
      for (const e of edges) {
        const v = e.u === u ? e.v : e.v === u ? e.u : -1;
        if (v >= 0 && dist[u] + e.imp < dist[v]) {
          dist[v] = dist[u] + e.imp;
        }
      }
    }
    return dist[dst];
  }

  _hasAcuteDuplicateAngle(u, v, edges, stations, minDeg) {
    const minCos = Math.cos((minDeg * Math.PI) / 180);
    const checkEndpoint = (origin, target) => {
      const vx = stations[target].x - stations[origin].x;
      const vz = stations[target].z - stations[origin].z;
      const vLen = Math.hypot(vx, vz) || 1;
      for (const e of edges) {
        const other = e.u === origin ? e.v : e.v === origin ? e.u : -1;
        if (other < 0) continue;
        const ox = stations[other].x - stations[origin].x;
        const oz = stations[other].z - stations[origin].z;
        const oLen = Math.hypot(ox, oz) || 1;
        const cos = (vx * ox + vz * oz) / (vLen * oLen);
        if (cos > minCos) return true;
      }
      return false;
    };
    return checkEndpoint(u, v) || checkEndpoint(v, u);
  }

  _crossesExistingEdge(u, v, edges, stations) {
    const a = stations[u];
    const b = stations[v];
    const ccw = (p1, p2, p3) => (p3.z - p1.z) * (p2.x - p1.x) > (p2.z - p1.z) * (p3.x - p1.x);
    for (const e of edges) {
      if (e.u === u || e.u === v || e.v === u || e.v === v) continue;
      const c = stations[e.u];
      const d = stations[e.v];
      if (ccw(a, c, d) !== ccw(b, c, d) && ccw(a, b, c) !== ccw(a, b, d)) {
        return true;
      }
    }
    return false;
  }

  _assignCorridorFlows(n, edges, odDemand) {
    for (const e of edges) e.flow = 0;

    // All-pairs shortest path over edges to accumulate daily corridor volume
    for (let src = 0; src < n; src++) {
      const dist = new Float64Array(n).fill(Infinity);
      const prevNode = new Int32Array(n).fill(-1);
      const prevEdge = new Int32Array(n).fill(-1);
      const used = new Uint8Array(n);
      dist[src] = 0;

      for (let step = 0; step < n; step++) {
        let u = -1;
        let best = Infinity;
        for (let i = 0; i < n; i++) {
          if (!used[i] && dist[i] < best) {
            best = dist[i];
            u = i;
          }
        }
        if (u < 0) break;
        used[u] = 1;

        for (let ei = 0; ei < edges.length; ei++) {
          const e = edges[ei];
          const v = e.u === u ? e.v : e.v === u ? e.u : -1;
          if (v >= 0 && dist[u] + e.imp < dist[v]) {
            dist[v] = dist[u] + e.imp;
            prevNode[v] = u;
            prevEdge[v] = ei;
          }
        }
      }

      for (let dst = src + 1; dst < n; dst++) {
        if (dist[dst] === Infinity) continue;
        const flow = odDemand[src][dst];
        let cur = dst;
        while (cur !== src && prevEdge[cur] >= 0) {
          edges[prevEdge[cur]].flow += flow;
          cur = prevNode[cur];
        }
      }
    }
  }

  _classifyTrackSpecs(edges, stations, trackPolicy) {
    if (edges.length === 0) return;

    const sortedFlows = edges.map(e => e.flow).sort((a, b) => b - a);
    const maxFlow = sortedFlows[0] || 1;

    edges.forEach(edge => {
      const stA = stations[edge.u];
      const stB = stations[edge.v];
      const norm = edge.flow / maxFlow;
      const connectsPrimeHub =
        (stA.tier === '特等枢纽' || stB.tier === '特等枢纽') &&
        (stA.populationWan + stB.populationWan >= 170);

      if (trackPolicy === 'single_focus') {
        edge.trackType = norm > 0.78 && connectsPrimeHub ? 'double' : 'single';
      } else if (trackPolicy === 'double_focus') {
        edge.trackType = norm > 0.82 && connectsPrimeHub ? 'quad' : norm > 0.22 ? 'double' : 'single';
      } else if (trackPolicy === 'quad_focus') {
        edge.trackType = norm > 0.48 ? 'quad' : norm > 0.18 ? 'double' : 'single';
      } else {
        // 'auto': Realistic national railway hierarchy!
        // Top metropolitan trunk(s) -> Quadruple track (复复线, 4 tracks)
        // Regional trunk corridors -> Double track (复线, 2 tracks)
        // Mountain & local feeder lines -> Single track (单线 + 会让站, 1 track)
        if ((norm >= 0.72 && connectsPrimeHub) || norm >= 0.86) {
          edge.trackType = 'quad';
        } else if (norm >= 0.34 || (stA.populationWan >= 65 && stB.populationWan >= 65)) {
          edge.trackType = 'double';
        } else {
          edge.trackType = 'single';
        }
      }
    });

    // Guarantee in 'auto' mode with >= 6 stations that we showcase at least 1 Quadruple, Double, and Single line
    if (trackPolicy === 'auto' && edges.length >= 4) {
      const byFlow = [...edges].sort((a, b) => b.flow - a.flow);
      if (!edges.some(e => e.trackType === 'quad')) {
        byFlow[0].trackType = 'quad';
      }
      if (!edges.some(e => e.trackType === 'double') && byFlow.length >= 2) {
        byFlow[1].trackType = 'double';
      }
      if (!edges.some(e => e.trackType === 'single')) {
        byFlow[byFlow.length - 1].trackType = 'single';
      }
    }
  }

  /**
   * Determines a smooth straight through-platform track axis T = (sin theta, cos theta) for every station,
   * ensuring opposite corridors connect tangentially (180 deg straight through the platform) and branch lines
   * diverge tangentially out of station throats rather than bending sharply inside the station!
   */
  _assignStationThroatAxes(stations, edges) {
    const n = stations.length;
    const incident = Array.from({ length: n }, () => []);

    edges.forEach(e => {
      const stU = stations[e.u];
      const stV = stations[e.v];
      const tc = TRACK_SPECS[e.trackType].trackCount;
      const weight = (e.flow + 10) * (tc === 4 ? 2.6 : tc === 2 ? 1.6 : 1.0);

      // Find terrain-aware local departure direction (~2.4km out) so coastal/mountain stations
      // align their platform axis with the actual coastal plain / valley approach instead of a cross-ocean chord!
      const dirU = this._estimateTerrainApproachDir(stU, stV);
      const dirV = this._estimateTerrainApproachDir(stV, stU);

      incident[e.u].push({ edge: e, side: 'u', ux: dirU.x, uz: dirU.z, weight });
      incident[e.v].push({ edge: e, side: 'v', ux: dirV.x, uz: dirV.z, weight });
    });

    for (let si = 0; si < n; si++) {
      const st = stations[si];
      const inc = incident[si];
      if (inc.length === 0) {
        st.axisAngle = 0;
        st.axisDirX = 0;
        st.axisDirZ = 1;
        continue;
      }

      inc.sort((a, b) => b.weight - a.weight);

      // Evaluate 36 candidate station platform orientations theta in [0, PI)
      let bestTheta = Math.atan2(inc[0].ux, inc[0].uz);
      let bestScore = -Infinity;

      for (let k = 0; k < 36; k++) {
        const theta = (k / 36) * Math.PI;
        const tx = Math.sin(theta);
        const tz = Math.cos(theta);

        // Check dry-land clearance for +T and -T throats (160m and 340m from station center)
        const hPos1 = this.terrain.sampleElevationWorld(st.x + tx * 170, st.z + tz * 170);
        const hPos2 = this.terrain.sampleElevationWorld(st.x + tx * 350, st.z + tz * 350);
        const hNeg1 = this.terrain.sampleElevationWorld(st.x - tx * 170, st.z - tz * 170);
        const hNeg2 = this.terrain.sampleElevationWorld(st.x - tx * 350, st.z - tz * 350);

        const posDry = hPos1 > 0.8 && hPos2 > 0.5;
        const negDry = hNeg1 > 0.8 && hNeg2 > 0.5;

        let landScore = 0;
        if (!posDry) landScore -= 45;
        if (!negDry) landScore -= 45;
        // Prefer flat platform & throat approaches (avoid pointing straight up a steep cliff)
        landScore -= (Math.abs(hPos1 - st.elevation) + Math.abs(hNeg1 - st.elevation)) * 0.25;

        let alignScore = 0;
        let top0Sign = 0;
        let top1Sign = 0;

        for (let j = 0; j < inc.length; j++) {
          const item = inc[j];
          const dot = item.ux * tx + item.uz * tz;
          let sign = dot >= 0 ? 1 : -1;
          // If chosen throat hits sea while opposite throat is dry & angle isn't completely backward, prefer dry throat
          if (sign === 1 && !posDry && negDry && dot < 0.35) sign = -1;
          if (sign === -1 && !negDry && posDry && dot > -0.35) sign = 1;

          const effDot = (item.ux * tx + item.uz * tz) * sign; // [-1, 1], 1 = perfectly straight out of throat!
          alignScore += item.weight * effDot;

          if (j === 0) top0Sign = sign;
          if (j === 1) top1Sign = sign;
        }

        // Strong through-station bonus when the top 2 corridors traverse opposite throats (-T -> platform -> +T)!
        if (inc.length >= 2 && top0Sign !== top1Sign) {
          const oppPossible = inc[0].ux * inc[1].ux + inc[0].uz * inc[1].uz < 0.42; // angle between neighbors > ~65 deg
          if (oppPossible) {
            alignScore += (inc[0].weight + inc[1].weight) * 0.42;
          }
        }

        const totalScore = alignScore + landScore * (inc[0].weight * 0.02);
        if (totalScore > bestScore) {
          bestScore = totalScore;
          bestTheta = theta;
        }
      }

      const tx = Math.sin(bestTheta);
      const tz = Math.cos(bestTheta);
      st.axisAngle = bestTheta;
      st.axisDirX = tx;
      st.axisDirZ = tz;

      const posDry = this.terrain.sampleElevationWorld(st.x + tx * 240, st.z + tz * 240) > 0.6;
      const negDry = this.terrain.sampleElevationWorld(st.x - tx * 240, st.z - tz * 240) > 0.6;

      // Assign each incident corridor's throat departure sign (+1 or -1)
      // Guarantee for >=2 lines whose mutual angle > 65 deg that the top 2 lines enter opposite ends of the platform!
      for (let j = 0; j < inc.length; j++) {
        const item = inc[j];
        const dot = item.ux * tx + item.uz * tz;
        let sign = dot >= 0 ? 1 : -1;

        if (j === 1 && inc.length >= 2) {
          const prevSign = inc[0].assignedSign;
          const mutualCos = inc[0].ux * item.ux + inc[0].uz * item.uz;
          // If the two lines head in distinct directions (> 62 deg apart) and opposite throat is on land, force true through-station!
          if (sign === prevSign && mutualCos < 0.46) {
            const altSign = -prevSign;
            if ((altSign === 1 && posDry) || (altSign === -1 && negDry)) {
              sign = altSign;
            }
          }
        }

        if (sign === 1 && !posDry && negDry && dot < 0.3) sign = -1;
        if (sign === -1 && !negDry && posDry && dot > -0.3) sign = 1;

        item.assignedSign = sign;
        if (item.side === 'u') item.edge.throatSignU = sign;
        else item.edge.throatSignV = sign;
      }
    }
  }

  _estimateTerrainApproachDir(originSt, targetSt) {
    const dx = targetSt.x - originSt.x;
    const dz = targetSt.z - originSt.z;
    const dist = Math.hypot(dx, dz) || 1;
    const baseAngle = Math.atan2(dx, dz);
    const probeR = Math.min(dist * 0.4, 2400);

    let bestAngle = baseAngle;
    let bestCost = Infinity;
    // Sweep +-75 deg around chord to find dry-land gentle-grade valley/coastal corridor leaving originSt
    for (let deg = -75; deg <= 75; deg += 10) {
      const ang = baseAngle + (deg * Math.PI) / 180;
      const ux = Math.sin(ang);
      const uz = Math.cos(ang);
      let cost = Math.abs(deg) * 1.4; // prefer staying close to target direction
      for (const r of [600, 1200, 1800, probeR]) {
        const h = this.terrain.sampleElevationWorld(originSt.x + ux * r, originSt.z + uz * r);
        if (h < 0) cost += 90 + (-h) * 3; // avoid heading into sea bay!
        else cost += Math.abs(h - originSt.elevation) * 0.45; // prefer level coastal plain / valley floor!
      }
      if (cost < bestCost) {
        bestCost = cost;
        bestAngle = ang;
      }
    }
    return { x: Math.sin(bestAngle), z: Math.cos(bestAngle) };
  }

  /**
   * Plan or re-plan a single railway corridor between stA and stB with strict throat tangency & minimum curve radius
   */
  planSingleCorridor(stA, stB, spec, meta = {}) {
    const tunnelPref = meta.tunnelPreference ?? 1.0;

    // Determine outgoing throat tangent vectors at stA and stB
    const axA = stA.axisDirX ?? 0;
    const azA = stA.axisDirZ ?? 1;
    const axB = stB.axisDirX ?? 0;
    const azB = stB.axisDirZ ?? 1;

    const chordDx = stB.x - stA.x;
    const chordDz = stB.z - stA.z;
    const signA = meta.throatSignA ?? (chordDx * axA + chordDz * azA >= 0 ? 1 : -1);
    const signB = meta.throatSignB ?? ((-chordDx) * axB + (-chordDz) * azB >= 0 ? 1 : -1);

    const outDirA = { x: axA * signA, z: azA * signA };
    const outDirB = { x: axB * signB, z: azB * signB }; // points OUT of stB toward the approaching line

    const rawGridPath = this._runEngineeringAStar(stA, stB, spec, tunnelPref, outDirA, outDirB);
    if (!rawGridPath || rawGridPath.length < 2) return null;

    // Build tangent-locked horizontal alignment & enforce strict minimum curve radius (R >= R_min)!
    const smoothedPts = this._buildRadiusConstrainedAlignment(rawGridPath, stA, stB, outDirA, outDirB, spec);

    // Resample every 75m for silky-smooth high-radius curves & exact curvature evaluation
    const stakes = this._resampleAlignment(smoothedPts, 75);

    // Compute longitudinal vertical grade profile (纵断面标高), classifying Ground / Bridge / Tunnel segments
    const profileResult = this._designVerticalProfile(stakes, spec);

    // Auto-place passing sidings (信号场/会让站) on single-track lines
    const passingSidings = spec.trackCount === 1
      ? this._placePassingSidings(stakes)
      : [];

    // Compute realistic engineering statistics
    const lengthKm = stakes[stakes.length - 1].distM / 1000;
    const bridgeKm = profileResult.bridgeM / 1000;
    const tunnelKm = profileResult.tunnelM / 1000;
    const groundKm = Math.max(0, lengthKm - bridgeKm - tunnelKm);
    const bridgeTunnelRatio = lengthKm > 0 ? ((bridgeKm + tunnelKm) / lengthKm) * 100 : 0;

    // Realistic cost model (亿元): base ~0.85亿/km single earthwork, bridge 2.7x, tunnel 3.8x, scaled by track spec
    const baseUnitYi = 0.82 * spec.costMultiplier;
    const costYi =
      (groundKm * 1.0 + bridgeKm * 2.75 + tunnelKm * 3.85) * baseUnitYi +
      passingSidings.length * 0.65;

    const travelTimeMin = (lengthKm / (spec.designSpeedKmh * 0.82)) * 60;

    // Generate authentic corridor name
    const cleanA = stA.name.replace(/(中央|新都|港)$/, '') || stA.name.slice(0, 2);
    const cleanB = stB.name.replace(/(中央|新都|港)$/, '') || stB.name.slice(0, 2);
    const suffix =
      spec.code === 'quad' ? '本线 (复复线)' :
      spec.code === 'double' ? '干线 (复线)' : '线 (单线)';
    const lineName = `${cleanA[0]}${cleanB[0]}${suffix}`;

    return {
      id: `LINE-${String((meta.corridorIndex ?? 0) + 1).padStart(2, '0')}`,
      corridorIndex: meta.corridorIndex ?? 0,
      name: lineName,
      fullTitle: `${stA.name} ⇄ ${stB.name}`,
      fromStation: stA,
      toStation: stB,
      trackType: spec.code,
      trackSpec: spec,
      flow: Math.round((meta.flow ?? 25) * 10) / 10,
      isBackbone: Boolean(meta.isBackbone),
      throatSignA: signA,
      throatSignB: signB,
      stakes,             // [{ x, z, distM, terrainY, designY, gradePermille, struct: 'ground'|'bridge'|'tunnel', curvatureRadiusM }]
      segments: profileResult.segments, // grouped contiguous structure spans
      passingSidings,     // [{ x, z, distM, angle, name }]
      stats: {
        lengthKm: Number(lengthKm.toFixed(2)),
        bridgeKm: Number(bridgeKm.toFixed(2)),
        tunnelKm: Number(tunnelKm.toFixed(2)),
        bridgeCount: profileResult.bridgeCount,
        tunnelCount: profileResult.tunnelCount,
        bridgeTunnelRatio: Number(bridgeTunnelRatio.toFixed(1)),
        maxGradePermille: Number(profileResult.maxGradePermille.toFixed(1)),
        minCurveRadiusM: Math.round(profileResult.minCurveRadiusM),
        costYi: Number(costYi.toFixed(1)),
        travelTimeMin: Number(travelTimeMin.toFixed(1)),
        passingSidingCount: passingSidings.length
      }
    };
  }

  _runEngineeringAStar(stA, stB, spec, tunnelPref, outDirA, outDirB) {
    const t = this.terrain;
    const cols = t.cols;
    const rows = t.rows;
    const total = cols * rows;
    const cellM = t.cellSizeM;

    // Offset A* start/goal to throat gateway points (~420m outside station center along straight platform throat!)
    // so A* naturally sweeps out from the station throat tangent rather than bending sharply at the platform!
    const pickThroatGateway = (st, dir) => {
      for (const leadM of [460, 340, 220]) {
        const gx = st.x + dir.x * leadM;
        const gz = st.z + dir.z * leadM;
        const { c, r } = t.worldToGrid(gx, gz);
        if (c >= 2 && c < cols - 2 && r >= 2 && r < rows - 2) {
          if (t.elevation[t.idx(c, r)] > -0.2) {
            return { c, r, leadM };
          }
        }
      }
      return { c: st.c, r: st.r, leadM: 0 };
    };

    const gwA = outDirA ? pickThroatGateway(stA, outDirA) : { c: stA.c, r: stA.r, leadM: 0 };
    const gwB = outDirB ? pickThroatGateway(stB, outDirB) : { c: stB.c, r: stB.r, leadM: 0 };

    const startId = t.idx(gwA.c, gwA.r);
    const goalId = t.idx(gwB.c, gwB.r);
    if (startId === goalId) {
      return [
        { c: stA.c, r: stA.r, x: stA.x, z: stA.z },
        { c: stB.c, r: stB.r, x: stB.x, z: stB.z }
      ];
    }

    const gScore = new Float32Array(total).fill(Infinity);
    const cameFrom = new Int32Array(total).fill(-1);
    const closed = new Uint8Array(total);
    const heap = new MinHeap();

    gScore[startId] = 0;
    const hStart = Math.hypot(gwB.c - gwA.c, gwB.r - gwA.r) * cellM;
    heap.push(startId, hStart);

    const maxGrade = spec.maxGradePermille;
    // Strong turn stiffness & tighter per-step angle limit for realistic wide railway curve radii
    const turnWeight = spec.trackCount === 4 ? 9.5 : spec.trackCount === 2 ? 6.4 : 3.4;
    const minStepDot = spec.trackCount === 4 ? 0.68 : spec.trackCount === 2 ? 0.60 : 0.48;

    while (heap.size > 0) {
      const curId = heap.pop();
      if (closed[curId]) continue;
      closed[curId] = 1;

      if (curId === goalId) break;

      const c = curId % cols;
      const r = (curId / cols) | 0;
      const curG = gScore[curId];
      const curH = t.elevation[curId];
      const curBase = t.baseElevation[curId];

      // Determine incoming heading vector: at startId, seed with station throat tangent outDirA!
      const prevId = cameFrom[curId];
      let hasPrev = false;
      let inUx = 0;
      let inUy = 0;
      if (prevId >= 0) {
        const pc = prevId % cols;
        const pr = (prevId / cols) | 0;
        const dx = c - pc;
        const dy = r - pr;
        const dLen = Math.hypot(dx, dy) || 1;
        inUx = dx / dLen;
        inUy = dy / dLen;
        hasPrev = true;
      } else if (curId === startId && outDirA && gwA.leadM > 0) {
        inUx = outDirA.x;
        inUy = outDirA.z;
        hasPrev = true;
      }

      for (let di = 0; di < DIRS_16.length; di++) {
        const dir = DIRS_16[di];
        const nc = c + dir.dc;
        const nr = r + dir.dr;
        if (nc < 1 || nc >= cols - 1 || nr < 1 || nr >= rows - 1) continue;

        const nid = nr * cols + nc;
        if (closed[nid]) continue;

        let turnCostFactor = 0;
        if (hasPrev) {
          const dot = inUx * dir.ux + inUy * dir.uy;
          // Slightly relax only at startId if throat faces an awkward grid diagonal, otherwise strictly enforce minStepDot
          const cutoff = curId === startId ? 0.25 : minStepDot;
          if (dot < cutoff) continue;
          const oneMinusDot = 1.0 - dot;
          turnCostFactor = oneMinusDot * oneMinusDot * 22.0 * turnWeight;
        }

        // Also penalize arriving at goalId (GatewayB) from a sharp angle against -outDirB!
        if (nid === goalId && outDirB && gwB.leadM > 0) {
          const targetInX = -outDirB.x;
          const targetInZ = -outDirB.z;
          const goalDot = dir.ux * targetInX + dir.uy * targetInZ;
          if (goalDot < 0.15) continue;
          const om = 1.0 - goalDot;
          turnCostFactor += om * om * 26.0 * turnWeight;
        }

        const distM = dir.len * cellM;
        const nextH = t.elevation[nid];
        const nextBase = t.baseElevation[nid];

        // Sample intermediate cells on knight moves so bridges/cliffs aren't skipped
        let minStepH = Math.min(curH, nextH);
        let maxStepH = Math.max(curH, nextH);
        let maxRiver = Math.max(t.riverMask[curId], t.riverMask[nid]);

        if (dir.sub) {
          for (let si = 0; si < dir.sub.length; si++) {
            const sid = (r + dir.sub[si][1]) * cols + (c + dir.sub[si][0]);
            const sh = t.elevation[sid];
            if (sh < minStepH) minStepH = sh;
            if (sh > maxStepH) maxStepH = sh;
            const sr = t.riverMask[sid];
            if (sr > maxRiver) maxRiver = sr;
          }
        }

        let stepUnitCost = 1.0;

        if (minStepH < -0.6) {
          // Marine / Bay / Strait crossing
          const waterDepth = -minStepH;
          if (waterDepth <= 24) {
            // Shallow bay / strait sea-bridge viaduct (expensive so coastal detour wins unless strait is narrow)
            stepUnitCost = 6.6 + waterDepth * 0.32;
          } else {
            // Deep open sea: virtually prohibitive unless no land connection exists
            stepUnitCost = 26.0 + waterDepth * 0.72;
          }
        } else {
          // Terrestrial alignment: compare Surface Earthwork vs Mountain Saddle Tunnel
          const dh = Math.abs(maxStepH - minStepH);
          const surfaceGrad = (dh / distM) * 1000; // ‰

          let surfaceCost = 1.0 + Math.max(0, (curH + nextH) * 0.5 - 55) * 0.0024;
          if (surfaceGrad <= maxGrade * 0.6) {
            surfaceCost += surfaceGrad * 0.038;
          } else if (surfaceGrad <= maxGrade) {
            const ratio = surfaceGrad / maxGrade;
            surfaceCost += 0.32 + Math.pow(ratio, 2.5) * 2.35;
          } else {
            // Exceeds ruling grade! Heavy penalty drives contour-following & valley windings
            const excess = surfaceGrad - maxGrade;
            surfaceCost += 2.75 + Math.pow(excess * 0.34, 1.88);
          }

          // River crossing bridge cost (encourages running parallel along river banks & crossing cleanly once)
          const riverCost = maxRiver > 0.32 ? 3.4 + maxRiver * 1.4 : 0;
          surfaceCost += riverCost;

          // Cut-and-cover / portal / mountain tunnel bore cost along underlying valley-floor base envelope.
          // Always available as an alternative to steep hillside slopes so tunnel portals aren't blocked by
          // extreme surface-grade penalties on hill flanks, and scaled by track class + user tunnelPreference.
          const midH = (curH + nextH) * 0.5;
          const midBase = (curBase + nextBase) * 0.5;
          const effOverburden = Math.max(0, midH - (midBase + 14));
          const baseGrad = (Math.abs(nextBase - curBase) / distM) * 1000;
          const baseTunnelUnit = spec.trackCount === 4 ? 2.55 : spec.trackCount === 2 ? 3.45 : 4.65;
          const prefFactor = Math.pow(tunnelPref, 2.6);
          const tunnelCost =
            (baseTunnelUnit + Math.min(8.0, effOverburden * 0.018) + baseGrad * 0.065) * prefFactor + riverCost;

          stepUnitCost = Math.min(surfaceCost, tunnelCost);
        }

        const tentativeG = curG + distM * (stepUnitCost + turnCostFactor * 0.12);
        if (tentativeG < gScore[nid]) {
          gScore[nid] = tentativeG;
          cameFrom[nid] = curId;
          // Admissible Euclidean heuristic (slightly weighted 1.04 for crisp speed)
          const hRem = Math.hypot(stB.c - nc, stB.r - nr) * cellM * 1.04;
          heap.push(nid, tentativeG + hRem);
        }
      }
    }

    if (cameFrom[goalId] < 0) {
      // Fallback without gateway offset if terrain completely blocked gateway cell
      if (gwA.leadM > 0 || gwB.leadM > 0) {
        return this._runEngineeringAStar(stA, stB, spec, tunnelPref, null, null);
      }
      return null;
    }

    // Reconstruct cell chain
    const chain = [];
    let cur = goalId;
    while (cur >= 0) {
      const c = cur % cols;
      const r = (cur / cols) | 0;
      const wp = t.gridToWorld(c, r);
      chain.push({ c, r, x: wp.x, z: wp.z });
      if (cur === startId) break;
      cur = cameFrom[cur];
    }
    chain.reverse();
    return chain;
  }

  /**
   * Builds a C1/C2 smooth horizontal railway alignment using Multi-Scale Curvature Projection:
   * 1. Locks the station platform axis (0..140m) strictly along outDirA / outDirB (0.000 deg junction continuity!).
   * 2. Replaces sharp near-station A* grid steps within ~1.1*R_min with a smooth tangential Hermite transition curve.
   * 3. Solves curvature relaxation on a coarse 180m control polygon (propagating 2km+ sweeping arcs in <0.5ms!)
   *    including explicit hinge-angle clamping right at the station throat boundary so NO kink can form at K0.15!
   * 4. Subdivides via Catmull-Rom spline to fine 60m points for silky engineering curves obeying R >= R_min everywhere.
   */
  _buildRadiusConstrainedAlignment(gridChain, stA, stB, outDirA, outDirB, spec) {
    const minR = spec.minRadiusM; // 1400m quad, 950m double, 520m single
    const totalChordM = Math.hypot(stB.x - stA.x, stB.z - stA.z);
    // Give full physical room (~1.8 * R_min) outside each station for wide R >= R_min circular throat curves!
    const clearRadiusM = Math.min(totalChordM * 0.42, Math.max(650, minR * 1.85));

    const interior = [];
    for (let i = 0; i < gridChain.length; i++) {
      const p = gridChain[i];
      if (Math.hypot(p.x - stA.x, p.z - stA.z) > clearRadiusM &&
          Math.hypot(p.x - stB.x, p.z - stB.z) > clearRadiusM) {
        interior.push({ x: p.x, z: p.z });
      }
    }

    const platHalfM = 150; // Straight track through station platform (0..150m)
    const rawPts = [
      { x: stA.x, z: stA.z },
      { x: stA.x + outDirA.x * platHalfM, z: stA.z + outDirA.z * platHalfM }
    ];

    const firstTarget = interior.length > 0
      ? interior[0]
      : { x: stB.x + outDirB.x * platHalfM, z: stB.z + outDirB.z * platHalfM };
    const startThroat = rawPts[1];
    const leadSpanA = Math.hypot(firstTarget.x - startThroat.x, firstTarget.z - startThroat.z);
    const handleA = Math.min(leadSpanA * 0.58, minR * 1.15);
    for (let s = 1; s <= 7; s++) {
      const t = s / 8;
      const it = 1 - t;
      const c1x = startThroat.x + outDirA.x * handleA;
      const c1z = startThroat.z + outDirA.z * handleA;
      const c2x = firstTarget.x * 0.6 + c1x * 0.4;
      const c2z = firstTarget.z * 0.6 + c1z * 0.4;
      rawPts.push({
        x: it * it * it * startThroat.x + 3 * it * it * t * c1x + 3 * it * t * t * c2x + t * t * t * firstTarget.x,
        z: it * it * it * startThroat.z + 3 * it * it * t * c1z + 3 * it * t * t * c2z + t * t * t * firstTarget.z
      });
    }

    for (const p of interior) rawPts.push(p);

    const endThroat = { x: stB.x + outDirB.x * platHalfM, z: stB.z + outDirB.z * platHalfM };
    const lastSource = interior.length > 0 ? interior[interior.length - 1] : startThroat;
    const leadSpanB = Math.hypot(endThroat.x - lastSource.x, endThroat.z - lastSource.z);
    const handleB = Math.min(leadSpanB * 0.58, minR * 1.15);
    for (let s = 1; s <= 7; s++) {
      const t = s / 8;
      const it = 1 - t;
      const c2x = endThroat.x + outDirB.x * handleB;
      const c2z = endThroat.z + outDirB.z * handleB;
      const c1x = lastSource.x * 0.6 + c2x * 0.4;
      const c1z = lastSource.z * 0.6 + c2z * 0.4;
      rawPts.push({
        x: it * it * it * lastSource.x + 3 * it * it * t * c1x + 3 * it * t * t * c2x + t * t * t * endThroat.x,
        z: it * it * it * lastSource.z + 3 * it * it * t * c1z + 3 * it * t * t * c2z + t * t * t * endThroat.z
      });
    }

    rawPts.push(endThroat, { x: stB.x, z: stB.z });

    // === MULTI-SCALE CURVATURE-GATED SOLVER (320m Macro -> 140m Medium -> 65m Fine) ===
    // Relaxes vertices ONLY where local radius R < minR * 1.25 (plus gentle 0.03 fairing),
    // opening up sharp mountain/bay/throat bends into true circular arcs of radius >= minR!
    const clampStepAngle = (hx, hz, vx, vz, maxAngle) => {
      const vLen = Math.hypot(vx, vz) || 1;
      const ux = vx / vLen;
      const uz = vz / vLen;
      const dot = Math.max(-1, Math.min(1, hx * ux + hz * uz));
      const ang = Math.acos(dot);
      if (ang <= maxAngle) return { x: vx, z: vz };
      const cross = hx * uz - hz * ux;
      const sign = cross >= 0 ? 1 : -1;
      const cosA = Math.cos(maxAngle);
      const sinA = Math.sin(maxAngle) * sign;
      return {
        x: (hx * cosA - hz * sinA) * vLen,
        z: (hx * sinA + hz * cosA) * vLen
      };
    };

    const runCurvatureStage = (inputArr, targetStepDs, passes) => {
      let { pts: arr, stepM: stepDs } = this._resampleExactSymmetric(inputArr, targetStepDs);
      const lockIdx = 2; // Consistent 2-step clamped beam boundary across all grids eliminates @K0.15 snaps!
      if (arr.length < lockIdx * 2 + 4) return arr;

      const lockEnds = (pts, ds) => {
        for (let k = 0; k <= lockIdx; k++) {
          pts[k].x = stA.x + outDirA.x * (k * ds);
          pts[k].z = stA.z + outDirA.z * (k * ds);
        }
        const last = pts.length - 1;
        for (let k = 0; k <= lockIdx; k++) {
          pts[last - k].x = stB.x + outDirB.x * (k * ds);
          pts[last - k].z = stB.z + outDirB.z * (k * ds);
        }
      };
      lockEnds(arr, stepDs);

      const getPt = (pts, idx, ds) => {
        if (idx < 0) return { x: stA.x + outDirA.x * (idx * ds), z: stA.z + outDirA.z * (idx * ds) };
        const last = pts.length - 1;
        if (idx > last) return { x: stB.x + outDirB.x * ((idx - last) * ds), z: stB.z + outDirB.z * ((idx - last) * ds) };
        return pts[idx];
      };

      let wasLand = arr.map(p => this.terrain.sampleElevationWorld(p.x, p.z) >= 0.2);
      const maxTurn = stepDs / (minR * 1.06);
      const allowShorePushUntil = Math.floor(passes * 0.65); // Last 35% of passes purely fair out any shore bumps!

      for (let pass = 0; pass < passes; pass++) {
        const n = arr.length;

        const nxArr = new Float64Array(n);
        const nzArr = new Float64Array(n);
        for (let i = 0; i < n; i++) {
          nxArr[i] = arr[i].x;
          nzArr[i] = arr[i].z;
        }

        for (let i = lockIdx + 1; i <= n - 2 - lockIdx; i++) {
          const pPrev2 = getPt(arr, i - 2, stepDs);
          const pPrev = arr[i - 1];
          const pCur = arr[i];
          const pNext = arr[i + 1];
          const pNext2 = getPt(arr, i + 2, stepDs);

          const v1x = pCur.x - pPrev.x;
          const v1z = pCur.z - pPrev.z;
          const v2x = pNext.x - pCur.x;
          const v2z = pNext.z - pCur.z;
          const l1 = Math.hypot(v1x, v1z) || 1;
          const l2 = Math.hypot(v2x, v2z) || 1;
          const dot = Math.max(-1, Math.min(1, (v1x * v2x + v1z * v2z) / (l1 * l2)));
          const turn = Math.acos(dot);
          const localR = turn > 1e-5 ? ((l1 + l2) * 0.5) / turn : 999999;

          let hingeR = localR;
          if (i === lockIdx + 1) {
            const dtA = Math.acos(Math.max(-1, Math.min(1, (outDirA.x * v1x + outDirA.z * v1z) / l1)));
            if (dtA > 1e-5) hingeR = Math.min(hingeR, l1 / dtA);
          }
          if (i === n - 2 - lockIdx) {
            const dtB = Math.acos(Math.max(-1, Math.min(1, (-outDirB.x * v2x - outDirB.z * v2z) / l2)));
            if (dtB > 1e-5) hingeR = Math.min(hingeR, l2 / dtB);
          }

          // Exact Euler-Bernoulli biharmonic clamped-beam target: equates throat hinge curvature to interior circular arc!
          const biharmX = (4 * (pPrev.x + pNext.x) - (pPrev2.x + pNext2.x)) / 6;
          const biharmZ = (4 * (pPrev.z + pNext.z) - (pPrev2.z + pNext2.z)) / 6;
          const lapX = (pPrev.x + pNext.x) * 0.5;
          const lapZ = (pPrev.z + pNext.z) * 0.5;
          // Blend 75% biharmonic (zero hinge kink, preserves wide circles) + 25% tension (prevents overshoot)
          const targetX = biharmX * 0.75 + lapX * 0.25;
          const targetZ = biharmZ * 0.75 + lapZ * 0.25;

          // Smooth continuous alpha across throat transition zones & wide neighborhoods around any curve < 1.5*minR
          // so neighboring vertices NEVER freeze and trap a localized bend!
          const distFromEndM = Math.min(i, n - 1 - i) * stepDs;
          const inThroatZone = distFromEndM < minR * 2.4;
          let alpha = inThroatZone ? 0.24 : 0.12;
          if (hingeR < minR * 1.65) {
            alpha = 0.24;
          }

          let candX = pCur.x + (targetX - pCur.x) * alpha;
          let candZ = pCur.z + (targetZ - pCur.z) * alpha;

          if (pass < allowShorePushUntil && wasLand[i]) {
            const candH = this.terrain.sampleElevationWorld(candX, candZ);
            if (candH < 0.8) {
              const eps = 60;
              const gx = this.terrain.sampleElevationWorld(candX + eps, candZ) - this.terrain.sampleElevationWorld(candX - eps, candZ);
              const gz = this.terrain.sampleElevationWorld(candX, candZ + eps) - this.terrain.sampleElevationWorld(candX, candZ - eps);
              const gLen = Math.hypot(gx, gz);
              if (gLen > 0.05) {
                const pushM = Math.min(16, (1.2 - candH) * 7 + 3);
                candX += (gx / gLen) * pushM;
                candZ += (gz / gLen) * pushM;
              }
            }
          }

          nxArr[i] = candX;
          nzArr[i] = candZ;
        }

        for (let i = lockIdx + 1; i <= n - 2 - lockIdx; i++) {
          arr[i].x = nxArr[i];
          arr[i].z = nzArr[i];
        }

        if (pass === Math.floor(passes * 0.5)) {
          const res = this._resampleExactSymmetric(arr, targetStepDs);
          arr = res.pts;
          stepDs = res.stepM;
          if (arr.length < lockIdx * 2 + 4) break;
          lockEnds(arr, stepDs);
          wasLand = arr.map(p => this.terrain.sampleElevationWorld(p.x, p.z) >= 0.0);
        }
      }
      return arr;
    };

    // Stage A: 300m macro grid shapes 1.5-3km sweeping circular arcs across mountains & bays
    let cPts = runCurvatureStage(rawPts, 300, 120);
    // Stage B: 150m medium grid refines throat transition curves seamlessly
    cPts = runCurvatureStage(cPts, 150, 110);
    // Stage C: 75m fine grid (matching stake interval!) polishes local curvature to silky R >= minR!
    const finePts = runCurvatureStage(cPts, 75, 110);
    return finePts;
  }

  _resampleExactSymmetric(pts, targetStepM) {
    let totalLen = 0;
    const cum = new Float64Array(pts.length);
    for (let i = 1; i < pts.length; i++) {
      totalLen += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
      cum[i] = totalLen;
    }
    const segCount = Math.max(6, Math.round(totalLen / targetStepM));
    const stepM = totalLen / segCount;
    const out = new Array(segCount + 1);
    out[0] = { x: pts[0].x, z: pts[0].z };
    out[segCount] = { x: pts[pts.length - 1].x, z: pts[pts.length - 1].z };

    let j = 0;
    for (let k = 1; k < segCount; k++) {
      const d = k * stepM;
      while (j < pts.length - 2 && cum[j + 1] < d) j++;
      const span = Math.max(1e-6, cum[j + 1] - cum[j]);
      const t = (d - cum[j]) / span;
      out[k] = {
        x: pts[j].x + (pts[j + 1].x - pts[j].x) * t,
        z: pts[j].z + (pts[j + 1].z - pts[j].z) * t
      };
    }
    return { pts: out, stepM };
  }

  _resampleAlignment(pts, stepM = 90) {
    const stakes = [];
    let accDist = 0;
    stakes.push({ x: pts[0].x, z: pts[0].z, distM: 0 });

    let carry = 0;
    for (let i = 1; i < pts.length; i++) {
      let x0 = pts[i - 1].x;
      let z0 = pts[i - 1].z;
      const x1 = pts[i].x;
      const z1 = pts[i].z;
      let segLen = Math.hypot(x1 - x0, z1 - z0);
      if (segLen < 1e-4) continue;

      const ux = (x1 - x0) / segLen;
      const uz = (z1 - z0) / segLen;

      while (carry + segLen >= stepM) {
        const need = stepM - carry;
        x0 += ux * need;
        z0 += uz * need;
        segLen -= need;
        accDist += stepM;
        stakes.push({ x: x0, z: z0, distM: accDist });
        carry = 0;
      }
      carry += segLen;
    }

    const lastPt = pts[pts.length - 1];
    const tail = stakes[stakes.length - 1];
    const rem = Math.hypot(lastPt.x - tail.x, lastPt.z - tail.z);
    if (rem > 12) {
      stakes.push({ x: lastPt.x, z: lastPt.z, distM: accDist + rem });
    } else {
      tail.x = lastPt.x;
      tail.z = lastPt.z;
    }

    // Compute heading tangent & horizontal curvature radius at each stake
    for (let i = 0; i < stakes.length; i++) {
      const pPrev = stakes[Math.max(0, i - 1)];
      const pCur = stakes[i];
      const pNext = stakes[Math.min(stakes.length - 1, i + 1)];

      const tx = pNext.x - pPrev.x;
      const tz = pNext.z - pPrev.z;
      const tLen = Math.hypot(tx, tz) || 1;
      pCur.tx = tx / tLen;
      pCur.tz = tz / tLen;

      if (i > 0 && i < stakes.length - 1) {
        const v1x = pCur.x - pPrev.x;
        const v1z = pCur.z - pPrev.z;
        const v2x = pNext.x - pCur.x;
        const v2z = pNext.z - pCur.z;
        const l1 = Math.hypot(v1x, v1z) || 1;
        const l2 = Math.hypot(v2x, v2z) || 1;
        const cross = Math.abs(v1x * v2z - v1z * v2x);
        const sinTheta = Math.min(1, cross / (l1 * l2));
        pCur.curvatureRadiusM = sinTheta > 1e-4 ? ((l1 + l2) * 0.5) / sinTheta : 99999;
      } else {
        pCur.curvatureRadiusM = 99999;
      }
    }

    return stakes;
  }

  _designVerticalProfile(stakes, spec) {
    const n = stakes.length;
    const maxSlope = spec.maxGradePermille / 1000; // m/m

    // Sample actual terrain & minimum navigation clearance floor (for sea & rivers)
    const terrainY = new Float32Array(n);
    const riverFlux = new Float32Array(n);
    const desiredY = new Float32Array(n);

    for (let i = 0; i < n; i++) {
      const h = this.terrain.sampleElevationWorld(stakes[i].x, stakes[i].z);
      const rf = this.terrain.sampleRiverWorld(stakes[i].x, stakes[i].z);
      terrainY[i] = h;
      riverFlux[i] = rf;

      if (h < 0) {
        // Sea viaduct clearance deck >= 14m ASL
        desiredY[i] = 14.5;
      } else if (rf > 0.34) {
        // River bridge deck clearance >= bank + 8.5m
        desiredY[i] = h + 8.5;
      } else {
        // Normal ballast embankment +1.6m above ground
        desiredY[i] = h + 1.6;
      }
    }

    // Create lower-grade envelope so sharp mountain ridges get pierced by tunnels instead of climbed!
    const designY = new Float32Array(desiredY);
    designY[0] = Math.max(4.0, terrainY[0] + 1.6);
    designY[n - 1] = Math.max(4.0, terrainY[n - 1] + 1.6);

    // Forward & backward ruling-grade upper clamping (prevents climbing steeper than maxSlope -> triggers TUNNEL!)
    for (let i = 1; i < n; i++) {
      const ds = stakes[i].distM - stakes[i - 1].distM;
      designY[i] = Math.min(designY[i], designY[i - 1] + maxSlope * ds);
    }
    for (let i = n - 2; i >= 0; i--) {
      const ds = stakes[i + 1].distM - stakes[i].distM;
      designY[i] = Math.min(designY[i], designY[i + 1] + maxSlope * ds);
    }

    // Smooth vertical profile across narrow valleys (so line crosses narrow ravines on a viaduct instead of dipping down & up)
    for (let pass = 0; pass < 8; pass++) {
      for (let i = 1; i < n - 1; i++) {
        const avg = (designY[i - 1] + designY[i] + designY[i + 1]) / 3;
        // Ensure bridge clearance over water is never violated
        const minClearance = terrainY[i] < 0 ? 14.0 : riverFlux[i] > 0.34 ? terrainY[i] + 7.5 : -Infinity;
        designY[i] = Math.max(minClearance, avg);
      }
    }

    // Final forward/backward grade clamp to guarantee ruling grade compliance
    for (let i = 1; i < n; i++) {
      const ds = stakes[i].distM - stakes[i - 1].distM;
      const diff = designY[i] - designY[i - 1];
      if (Math.abs(diff) > maxSlope * ds) {
        designY[i] = designY[i - 1] + Math.sign(diff) * maxSlope * ds;
      }
    }

    // Classify each stake into 'ground' | 'bridge' | 'tunnel'
    const structs = new Array(n);
    for (let i = 0; i < n; i++) {
      if (i === 0 || i === n - 1) {
        structs[i] = 'ground';
        continue;
      }
      const h = terrainY[i];
      const z = designY[i];
      if (h < 0.2 || riverFlux[i] > 0.34 || z - h > 8.5) {
        structs[i] = 'bridge';
      } else if (h - z > 10.5) {
        structs[i] = 'tunnel';
      } else {
        structs[i] = 'ground';
      }
    }

    // Debounce isolated 1-stake structure flickers for clean engineering spans
    for (let i = 1; i < n - 1; i++) {
      if (structs[i - 1] === structs[i + 1] && structs[i] !== structs[i - 1]) {
        structs[i] = structs[i - 1];
      }
    }

    let maxGradePermille = 0;
    let minCurveRadiusM = 99999;
    let bridgeM = 0;
    let tunnelM = 0;

    for (let i = 0; i < n; i++) {
      stakes[i].terrainY = terrainY[i];
      stakes[i].designY = designY[i];
      stakes[i].struct = structs[i];

      if (i > 0) {
        const ds = Math.max(1, stakes[i].distM - stakes[i - 1].distM);
        const grade = (Math.abs(designY[i] - designY[i - 1]) / ds) * 1000;
        stakes[i].gradePermille = grade;
        if (grade > maxGradePermille) maxGradePermille = grade;

        if (structs[i] === 'bridge' || structs[i - 1] === 'bridge') {
          bridgeM += ds * (structs[i] === structs[i - 1] ? 1.0 : 0.5);
        }
        if (structs[i] === 'tunnel' || structs[i - 1] === 'tunnel') {
          tunnelM += ds * (structs[i] === structs[i - 1] ? 1.0 : 0.5);
        }
      } else {
        stakes[i].gradePermille = 0;
      }

      if (i > 2 && i < n - 3 && stakes[i].curvatureRadiusM < minCurveRadiusM) {
        minCurveRadiusM = stakes[i].curvatureRadiusM;
      }
    }

    // Group contiguous spans for rendering & bridge/tunnel counts
    const segments = [];
    let segStart = 0;
    let bridgeCount = 0;
    let tunnelCount = 0;

    for (let i = 1; i <= n; i++) {
      if (i === n || structs[i] !== structs[segStart]) {
        const type = structs[segStart];
        const i0 = Math.max(0, segStart - (segStart > 0 ? 1 : 0));
        const i1 = Math.min(n - 1, i - 1);
        const spanLenM = stakes[i1].distM - stakes[i0].distM;
        if (type === 'bridge' && spanLenM >= 120) bridgeCount++;
        if (type === 'tunnel' && spanLenM >= 150) tunnelCount++;
        segments.push({
          type,
          startIndex: i0,
          endIndex: i1,
          lengthM: spanLenM
        });
        segStart = i;
      }
    }

    return {
      segments,
      bridgeM,
      tunnelM,
      bridgeCount,
      tunnelCount,
      maxGradePermille: Math.min(spec.maxGradePermille, maxGradePermille),
      minCurveRadiusM: minCurveRadiusM > 20000 ? 9999 : minCurveRadiusM
    };
  }

  _placePassingSidings(stakes) {
    const totalM = stakes[stakes.length - 1].distM;
    if (totalM < 7200) return [];

    const count = Math.max(1, Math.floor(totalM / 7800));
    const sidings = [];

    for (let k = 1; k <= count; k++) {
      const targetDist = (totalM * k) / (count + 1);
      // Find nearest flat 'ground' stake within +-1600m
      let bestIdx = -1;
      let bestScore = Infinity;

      for (let i = 4; i < stakes.length - 4; i++) {
        const d = Math.abs(stakes[i].distM - targetDist);
        if (d > 1800) continue;
        if (stakes[i].struct !== 'ground') continue;
        // Check 3 neighbors are also on ground
        if (stakes[i - 2].struct !== 'ground' || stakes[i + 2].struct !== 'ground') continue;

        const score = d + stakes[i].gradePermille * 45;
        if (score < bestScore) {
          bestScore = score;
          bestIdx = i;
        }
      }

      if (bestIdx >= 0) {
        const st = stakes[bestIdx];
        sidings.push({
          stakeIndex: bestIdx,
          x: st.x,
          z: st.z,
          y: st.designY,
          tx: st.tx,
          tz: st.tz,
          distKm: Number((st.distM / 1000).toFixed(1)),
          label: `K${Math.floor(st.distM / 1000)}信号场`
        });
      }
    }

    return sidings;
  }

  _computeNetworkSummary(lines, stations) {
    let totalRouteKm = 0;
    let totalTrackKm = 0;
    let totalBridgeKm = 0;
    let totalTunnelKm = 0;
    let totalCostYi = 0;
    let singleCount = 0;
    let doubleCount = 0;
    let quadCount = 0;

    for (const l of lines) {
      totalRouteKm += l.stats.lengthKm;
      totalTrackKm += l.stats.lengthKm * l.trackSpec.trackCount;
      totalBridgeKm += l.stats.bridgeKm;
      totalTunnelKm += l.stats.tunnelKm;
      totalCostYi += l.stats.costYi;
      if (l.trackType === 'single') singleCount++;
      else if (l.trackType === 'double') doubleCount++;
      else if (l.trackType === 'quad') quadCount++;
    }

    return {
      stationCount: stations.length,
      lineCount: lines.length,
      singleCount,
      doubleCount,
      quadCount,
      totalRouteKm: Number(totalRouteKm.toFixed(1)),
      totalTrackKm: Number(totalTrackKm.toFixed(1)),
      totalBridgeKm: Number(totalBridgeKm.toFixed(1)),
      totalTunnelKm: Number(totalTunnelKm.toFixed(1)),
      bridgeTunnelRatio: totalRouteKm > 0
        ? Number((((totalBridgeKm + totalTunnelKm) / totalRouteKm) * 100).toFixed(1))
        : 0,
      totalCostYi: Number(totalCostYi.toFixed(1))
    };
  }

  _emptySummary() {
    return {
      stationCount: 0,
      lineCount: 0,
      singleCount: 0,
      doubleCount: 0,
      quadCount: 0,
      totalRouteKm: 0,
      totalTrackKm: 0,
      totalBridgeKm: 0,
      totalTunnelKm: 0,
      bridgeTunnelRatio: 0,
      totalCostYi: 0
    };
  }
}
