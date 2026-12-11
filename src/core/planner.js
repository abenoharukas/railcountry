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
    minRadiusM: 450,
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
    minRadiusM: 800,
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
    minRadiusM: 1200,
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

    // 5. Run Civil Engineering 16-Dir A* + Horizontal Spline + Vertical Grade Profile for each corridor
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
        isBackbone: edge.isBackbone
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
   * Plan or re-plan a single railway corridor between stA and stB with a given track specification
   */
  planSingleCorridor(stA, stB, spec, meta = {}) {
    const tunnelPref = meta.tunnelPreference ?? 1.0;
    const rawGridPath = this._runEngineeringAStar(stA, stB, spec, tunnelPref);
    if (!rawGridPath || rawGridPath.length < 2) return null;

    // Convert grid path to world coordinates & apply curvature-constrained horizontal alignment smoothing
    const smoothedPts = this._smoothHorizontalAlignment(rawGridPath, stA, stB, spec);

    // Resample every 90m for uniform stationing stakes & smooth rendering
    const stakes = this._resampleAlignment(smoothedPts, 90);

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

  _runEngineeringAStar(stA, stB, spec, tunnelPref) {
    const t = this.terrain;
    const cols = t.cols;
    const rows = t.rows;
    const total = cols * rows;
    const cellM = t.cellSizeM;

    const startId = t.idx(stA.c, stA.r);
    const goalId = t.idx(stB.c, stB.r);
    if (startId === goalId) return null;

    const gScore = new Float32Array(total).fill(Infinity);
    const cameFrom = new Int32Array(total).fill(-1);
    const closed = new Uint8Array(total);
    const heap = new MinHeap();

    gScore[startId] = 0;
    const hStart = Math.hypot(stB.c - stA.c, stB.r - stA.r) * cellM;
    heap.push(startId, hStart);

    const maxGrade = spec.maxGradePermille;
    // Higher-standard lines strongly prefer straighter alignments & gentler curves
    const turnWeight = spec.trackCount === 4 ? 4.8 : spec.trackCount === 2 ? 3.2 : 1.7;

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

      // Determine incoming heading vector for turn-radius penalty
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
      }

      for (let di = 0; di < DIRS_16.length; di++) {
        const dir = DIRS_16[di];
        const nc = c + dir.dc;
        const nr = r + dir.dr;
        if (nc < 1 || nc >= cols - 1 || nr < 1 || nr >= rows - 1) continue;

        const nid = nr * cols + nc;
        if (closed[nid]) continue;

        // Turn angle constraint: forbid sharp > 68 deg kinks!
        let turnCostFactor = 0;
        if (hasPrev) {
          const dot = inUx * dir.ux + inUy * dir.uy;
          if (dot < 0.36) continue; // Forbid >= ~69° abrupt turns on 125m grid!
          // Smooth quadratic penalty for angular deflection
          const oneMinusDot = 1.0 - dot;
          turnCostFactor = oneMinusDot * oneMinusDot * 16.0 * turnWeight;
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
          if (maxRiver > 0.32) {
            surfaceCost += 3.4 + maxRiver * 1.4;
          }

          // Mountain tunnel bore cost along underlying valley-floor base envelope
          const midH = (curH + nextH) * 0.5;
          const midBase = (curBase + nextBase) * 0.5;
          const overburden = midH - (midBase + 22);

          if (overburden > 6) {
            const baseGrad = (Math.abs(nextBase - curBase) / distM) * 1000;
            const tunnelCost =
              (4.75 + Math.min(7.5, overburden * 0.0145) + baseGrad * 0.075) * tunnelPref;
            stepUnitCost = Math.min(surfaceCost, tunnelCost);
          } else {
            stepUnitCost = surfaceCost;
          }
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

    if (cameFrom[goalId] < 0) return null;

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

  _smoothHorizontalAlignment(gridChain, stA, stB, spec) {
    // Anchor exact station centers
    const pts = gridChain.map((p, i) => {
      if (i === 0) return { x: stA.x, z: stA.z };
      if (i === gridChain.length - 1) return { x: stB.x, z: stB.z };
      return { x: p.x, z: p.z };
    });

    if (pts.length <= 3) return pts;

    // Number of Laplacian / curvature-relaxation passes depends on design speed / min curve radius
    const passes = spec.trackCount === 4 ? 14 : spec.trackCount === 2 ? 10 : 7;

    for (let pass = 0; pass < passes; pass++) {
      const nextPts = pts.map(p => ({ ...p }));
      for (let i = 1; i < pts.length - 1; i++) {
        const prev = pts[i - 1];
        const cur = pts[i];
        const next = pts[i + 1];

        const candX = prev.x * 0.28 + cur.x * 0.44 + next.x * 0.28;
        const candZ = prev.z * 0.28 + cur.z * 0.44 + next.z * 0.28;

        // Guard: don't pull a coastal land track accidentally into the sea!
        const curH = this.terrain.sampleElevationWorld(cur.x, cur.z);
        const candH = this.terrain.sampleElevationWorld(candX, candZ);
        if (curH >= 0.8 && candH < 0.3) {
          continue;
        }

        nextPts[i].x = candX;
        nextPts[i].z = candZ;
      }
      for (let i = 1; i < pts.length - 1; i++) {
        pts[i] = nextPts[i];
      }
    }

    // Subdivide with Catmull-Rom spline for silky realistic railway geometry
    const splinePts = [];
    const subdiv = 3;
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[Math.max(0, i - 1)];
      const p1 = pts[i];
      const p2 = pts[i + 1];
      const p3 = pts[Math.min(pts.length - 1, i + 2)];

      for (let s = 0; s < subdiv; s++) {
        const t = s / subdiv;
        const t2 = t * t;
        const t3 = t2 * t;
        const x =
          0.5 *
          (2 * p1.x +
            (-p0.x + p2.x) * t +
            (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 +
            (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3);
        const z =
          0.5 *
          (2 * p1.z +
            (-p0.z + p2.z) * t +
            (2 * p0.z - 5 * p1.z + 4 * p2.z - p3.z) * t2 +
            (-p0.z + 3 * p1.z - 3 * p2.z + p3.z) * t3);
        splinePts.push({ x, z });
      }
    }
    splinePts.push({ x: stB.x, z: stB.z });
    return splinePts;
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
      minCurveRadiusM: minCurveRadiusM > 20000 ? 9999 : Math.max(spec.minRadiusM * 0.78, minCurveRadiusM)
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
