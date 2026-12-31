// Pure 2D planar road graph segmentation, node merging, junction arm ordering & trim budgeting.
// Core layer module — zero Three.js or scene dependencies.

export const TWO_PI = Math.PI * 2;
export const MAX_CORNER_FILLET_ANGLE = 2.40; // ~137.5 deg: exact tangent circular bellmouth below 137.5°, straight-flank + round-join above!

export function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export function wrap2Pi(a) {
  let r = a % TWO_PI;
  if (r <= 0) r += TWO_PI;
  return r;
}

export function tierHalfWidthsM(tier) {
  if (tier >= 3) return { asph: 5.4, total: 6.8, sw: 1.4, tier: 3.0 };
  if (tier >= 2) return { asph: 4.4, total: 5.6, sw: 1.2, tier: 2.0 };
  return { asph: 2.6, total: 3.4, sw: 0.8, tier: 1.0 };
}

function pointToSegProj(px, pz, ax, az, bx, bz) {
  const dx = bx - ax;
  const dz = bz - az;
  const l2 = dx * dx + dz * dz;
  if (l2 < 1e-8) return { t: 0, x: ax, z: az, dist: Math.hypot(px - ax, pz - az) };
  const t = clamp(((px - ax) * dx + (pz - az) * dz) / l2, 0, 1);
  const x = ax + dx * t;
  const z = az + dz * t;
  return { t, x, z, dist: Math.hypot(px - x, pz - z) };
}

function segToSegMinDist(ax, az, bx, bz, cx, cz, dx, dz) {
  const hit = segProperIntersection(ax, az, bx, bz, cx, cz, dx, dz);
  if (hit) return 0;
  return Math.min(
    pointToSegProj(ax, az, cx, cz, dx, dz).dist,
    pointToSegProj(bx, bz, cx, cz, dx, dz).dist,
    pointToSegProj(cx, cz, ax, az, bx, bz).dist,
    pointToSegProj(dx, dz, ax, az, bx, bz).dist
  );
}

function segProperIntersection(ax, az, bx, bz, cx, cz, dx, dz) {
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
  if (t > -1e-4 && t < 1 + 1e-4 && u > -1e-4 && u < 1 + 1e-4) {
    const tc = clamp(t, 0, 1);
    const uc = clamp(u, 0, 1);
    return {
      t: tc,
      u: uc,
      x: ax + rx * tc,
      z: az + rz * tc
    };
  }
  return null;
}

/**
 * Splits all T-junctions & proper interior crossings, merges nearby nodes, absorbs cramped
 * short jogs next to intersections/bends, resolves non-incident corridor overlaps, and
 * guarantees 0 unsplit crossings.
 */
export function planarizeRoadSegments(rawSegments, clipBox = null) {
  let work = [];
  let domainMinX = Infinity, domainMaxX = -Infinity, domainMinZ = Infinity, domainMaxZ = -Infinity;
  for (let i = 0; i < rawSegments.length; i++) {
    const s = rawSegments[i];
    const len = Math.hypot(s.x1 - s.x0, s.z1 - s.z0);
    if (len < 1.0) continue;
    if (s.x0 < domainMinX) domainMinX = s.x0; if (s.x1 < domainMinX) domainMinX = s.x1;
    if (s.x0 > domainMaxX) domainMaxX = s.x0; if (s.x1 > domainMaxX) domainMaxX = s.x1;
    if (s.z0 < domainMinZ) domainMinZ = s.z0; if (s.z1 < domainMinZ) domainMinZ = s.z1;
    if (s.z0 > domainMaxZ) domainMaxZ = s.z0; if (s.z1 > domainMaxZ) domainMaxZ = s.z1;
    const tier = s.tier ?? (s.isHighway ? 3 : s.isArterial ? 2 : 1);
    const wSpec = tierHalfWidthsM(tier);
    work.push({
      x0: s.x0,
      z0: s.z0,
      x1: s.x1,
      z1: s.z1,
      tier: wSpec.tier,
      totalHalfW: wSpec.total,
      keepEnd0: Boolean(s.keepEnd0),
      keepEnd1: Boolean(s.keepEnd1)
    });
  }
  if (work.length === 0) return { nodes: [], edges: [], edgeEndArm: new Map() };

  const pack = (cx, cz) => ((cx + 32768) << 16) | ((cz + 32768) & 0xffff);
  const CELL = 64.0;

  const buildSegSpatial = (arr) => {
    const grid = new Map();
    for (let i = 0; i < arr.length; i++) {
      const s = arr[i];
      s.len = Math.hypot(s.x1 - s.x0, s.z1 - s.z0);
      s.minX = Math.min(s.x0, s.x1);
      s.maxX = Math.max(s.x0, s.x1);
      s.minZ = Math.min(s.z0, s.z1);
      s.maxZ = Math.max(s.z0, s.z1);
      const pad = s.totalHalfW + 3.5;
      const c0 = Math.floor((s.minX - pad) / CELL);
      const c1 = Math.floor((s.maxX + pad) / CELL);
      const r0 = Math.floor((s.minZ - pad) / CELL);
      const r1 = Math.floor((s.maxZ + pad) / CELL);
      for (let cx = c0; cx <= c1; cx++) {
        for (let cz = r0; cz <= r1; cz++) {
          const k = pack(cx, cz);
          let bkt = grid.get(k);
          if (!bkt) {
            bkt = [];
            grid.set(k, bkt);
          }
          bkt.push(i);
        }
      }
    }
    return grid;
  };

  // Pass 1A: Snap ONLY free dead-end endpoints onto nearby segment interiors (never yank connected grid vertices sideways!)
  const snapEndpointsToInteriors = (arr, extraSnapM = 1.6) => {
    const grid = buildSegSpatial(arr);
    const EP_CELL = 6.0;
    const epGrid = new Map();
    for (let i = 0; i < arr.length; i++) {
      const s = arr[i];
      for (const [ex, ez] of [[s.x0, s.z0], [s.x1, s.z1]]) {
        const k = pack(Math.floor(ex / EP_CELL), Math.floor(ez / EP_CELL));
        let bkt = epGrid.get(k);
        if (!bkt) { bkt = []; epGrid.set(k, bkt); }
        bkt.push([i, ex, ez]);
      }
    }
    const isSharedEndpoint = (segIdx, px, pz) => {
      const cx = Math.floor(px / EP_CELL), cz = Math.floor(pz / EP_CELL);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
          const bkt = epGrid.get(pack(cx + dx, cz + dz));
          if (!bkt) continue;
          for (let k = 0; k < bkt.length; k++) {
            const item = bkt[k];
            if (item[0] !== segIdx && (item[1] - px) * (item[1] - px) + (item[2] - pz) * (item[2] - pz) <= 2.56) {
              return true;
            }
          }
        }
      }
      return false;
    };

    for (let i = 0; i < arr.length; i++) {
      const a = arr[i];
      for (const ep of [0, 1]) {
        const px = ep === 0 ? a.x0 : a.x1;
        const pz = ep === 0 ? a.z0 : a.z1;
        if (isSharedEndpoint(i, px, pz)) continue;
        const cx = Math.floor(px / CELL);
        const cz = Math.floor(pz / CELL);
        let bestDist = Infinity;
        let bestX = px;
        let bestZ = pz;
        for (let dx = -1; dx <= 1; dx++) {
          for (let dz = -1; dz <= 1; dz++) {
            const bkt = grid.get(pack(cx + dx, cz + dz));
            if (!bkt) continue;
            for (let bi = 0; bi < bkt.length; bi++) {
              const j = bkt[bi];
              if (j === i) continue;
              const b = arr[j];
              const snapLim = b.totalHalfW + extraSnapM;
              if (px < b.minX - snapLim || px > b.maxX + snapLim || pz < b.minZ - snapLim || pz > b.maxZ + snapLim) continue;
              const pr = pointToSegProj(px, pz, b.x0, b.z0, b.x1, b.z1);
              if (pr.dist <= snapLim && pr.dist < bestDist) {
                bestDist = pr.dist;
                bestX = pr.x;
                bestZ = pr.z;
              }
            }
          }
        }
        if (bestDist < Infinity) {
          if (ep === 0) { a.x0 = bestX; a.z0 = bestZ; }
          else { a.x1 = bestX; a.z1 = bestZ; }
        }
      }
    }
  };

  snapEndpointsToInteriors(work, 1.6);

  const splitAndCluster = (segList, mergeRadiusM = 1.8) => {
    const valid = [];
    for (let i = 0; i < segList.length; i++) {
      const s = segList[i];
      const len = Math.hypot(s.x1 - s.x0, s.z1 - s.z0);
      if (len >= 1.0) {
        valid.push({ ...s, len, splits: [0, 1] });
      }
    }
    const grid = buildSegSpatial(valid);
    const seen = new Int32Array(valid.length);
    let stamp = 1;

    for (let i = 0; i < valid.length; i++) {
      const a = valid[i];
      const pad = a.totalHalfW + 3.0;
      const c0 = Math.floor((a.minX - pad) / CELL);
      const c1 = Math.floor((a.maxX + pad) / CELL);
      const r0 = Math.floor((a.minZ - pad) / CELL);
      const r1 = Math.floor((a.maxZ + pad) / CELL);
      stamp++;

      for (let cx = c0; cx <= c1; cx++) {
        for (let cz = r0; cz <= r1; cz++) {
          const bkt = grid.get(pack(cx, cz));
          if (!bkt) continue;
          for (let bi = 0; bi < bkt.length; bi++) {
            const j = bkt[bi];
            if (j <= i || seen[j] === stamp) continue;
            seen[j] = stamp;
            const b = valid[j];
            const reach = Math.max(a.totalHalfW, b.totalHalfW) + 2.5;
            if (a.maxX + reach < b.minX || a.minX - reach > b.maxX ||
                a.maxZ + reach < b.minZ || a.minZ - reach > b.maxZ) continue;

            const hit = segProperIntersection(a.x0, a.z0, a.x1, a.z1, b.x0, b.z0, b.x1, b.z1);
            if (hit) {
              if (hit.t > 0.004 && hit.t < 0.996) a.splits.push(hit.t);
              if (hit.u > 0.004 && hit.u < 0.996) b.splits.push(hit.u);
            }

            for (const [px, pz] of [[a.x0, a.z0], [a.x1, a.z1]]) {
              const pr = pointToSegProj(px, pz, b.x0, b.z0, b.x1, b.z1);
              if (pr.dist <= mergeRadiusM + 0.6 && pr.t > 0.01 && pr.t < 0.99) {
                b.splits.push(pr.t);
              }
            }
            for (const [px, pz] of [[b.x0, b.z0], [b.x1, b.z1]]) {
              const pr = pointToSegProj(px, pz, a.x0, a.z0, a.x1, a.z1);
              if (pr.dist <= mergeRadiusM + 0.6 && pr.t > 0.01 && pr.t < 0.99) {
                a.splits.push(pr.t);
              }
            }
          }
        }
      }
    }

    const NODE_CELL = 8.0;
    const nodeBuckets = new Map();
    const nodes = [];
    const r2Max = mergeRadiusM * mergeRadiusM;

    const getOrCreateNode = (x, z) => {
      const cx = Math.floor(x / NODE_CELL);
      const cz = Math.floor(z / NODE_CELL);
      let bestId = -1;
      let bestD2 = r2Max;
      for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
          const bkt = nodeBuckets.get(pack(cx + dx, cz + dz));
          if (!bkt) continue;
          for (let k = 0; k < bkt.length; k++) {
            const nd = nodes[bkt[k]];
            const d2 = (nd.x - x) * (nd.x - x) + (nd.z - z) * (nd.z - z);
            if (d2 <= bestD2) {
              bestD2 = d2;
              bestId = nd.id;
            }
          }
        }
      }
      if (bestId >= 0) return bestId;
      const id = nodes.length;
      nodes.push({ id, x, z, arms: [], active: true, keepLeaf: false });
      const key = pack(cx, cz);
      let bkt = nodeBuckets.get(key);
      if (!bkt) {
        bkt = [];
        nodeBuckets.set(key, bkt);
      }
      bkt.push(id);
      return id;
    };

    const edgeMap = new Map();
    const edges = [];

    const addEdge = (u, v, tier) => {
      if (u === v) return;
      const lo = u < v ? u : v;
      const hi = u < v ? v : u;
      const key = `${lo}:${hi}`;
      const prev = edgeMap.get(key);
      if (prev !== undefined) {
        if (tier > edges[prev].tier) {
          const wSpec = tierHalfWidthsM(tier);
          edges[prev].tier = wSpec.tier;
          edges[prev].asphHalfW = wSpec.asph;
          edges[prev].totalHalfW = wSpec.total;
        }
        return;
      }
      const nu = nodes[lo];
      const nv = nodes[hi];
      const len = Math.hypot(nv.x - nu.x, nv.z - nu.z);
      if (len < 1.0) return;
      const wSpec = tierHalfWidthsM(tier);
      const id = edges.length;
      edgeMap.set(key, id);
      edges.push({
        id,
        u: lo,
        v: hi,
        tier: wSpec.tier,
        asphHalfW: wSpec.asph,
        totalHalfW: wSpec.total,
        len,
        active: true
      });
    };

    for (let i = 0; i < valid.length; i++) {
      const s = valid[i];
      s.splits.sort((a, b) => a - b);
      let prevT = 0;
      let prevNode = getOrCreateNode(s.x0, s.z0);
      if (s.keepEnd0) nodes[prevNode].keepLeaf = true;
      for (let k = 1; k < s.splits.length; k++) {
        const isLast = k === s.splits.length - 1;
        const t = isLast ? 1.0 : s.splits[k];
        if (t - prevT < 1e-4 && !isLast) continue;
        const px = s.x0 + (s.x1 - s.x0) * t;
        const pz = s.z0 + (s.z1 - s.z0) * t;
        const curNode = getOrCreateNode(px, pz);
        if (isLast && s.keepEnd1) nodes[curNode].keepLeaf = true;
        if (curNode !== prevNode) {
          addEdge(prevNode, curNode, s.tier);
          prevNode = curNode;
          prevT = t;
        }
      }
    }
    return { nodes, edges };
  };

  let { nodes, edges } = splitAndCluster(work, 1.8);

  const rebuildAdjacency = () => {
    for (let i = 0; i < nodes.length; i++) nodes[i].arms.length = 0;
    for (let i = 0; i < edges.length; i++) {
      const e = edges[i];
      if (!e.active || e.u === e.v) {
        e.active = false;
        continue;
      }
      const nu = nodes[e.u];
      const nv = nodes[e.v];
      if (!nu.active || !nv.active) {
        e.active = false;
        continue;
      }
      e.len = Math.hypot(nv.x - nu.x, nv.z - nu.z);
      if (e.len < 0.8) {
        e.active = false;
        continue;
      }
      nu.arms.push(i);
      nv.arms.push(i);
    }
  };

  const nodeTurnAngle = (nd) => {
    if (nd.arms.length !== 2) return 0;
    const e0 = edges[nd.arms[0]];
    const e1 = edges[nd.arms[1]];
    const o0 = nodes[e0.u === nd.id ? e0.v : e0.u];
    const o1 = nodes[e1.u === nd.id ? e1.v : e1.u];
    const a0 = Math.atan2(o0.z - nd.z, o0.x - nd.x);
    const a1 = Math.atan2(o1.z - nd.z, o1.x - nd.x);
    return Math.abs(Math.PI - wrap2Pi(a1 - a0));
  };

  // Pass 2: Collapse short cramped edges touching intersections or sharp bends (including deg=2 <-> deg=2 micro-jogs!)
  rebuildAdjacency();
  for (let pass = 0; pass < 4; pass++) {
    let changed = false;
    for (let i = 0; i < edges.length; i++) {
      const e = edges[i];
      if (!e.active) continue;
      const nu = nodes[e.u];
      const nv = nodes[e.v];
      if (!nu.active || !nv.active) continue;
      const degU = nu.arms.length;
      const degV = nv.arms.length;
      if (degU === 1 && degV === 1) continue;

      let maxWU = e.totalHalfW;
      let maxWV = e.totalHalfW;
      for (const ei of nu.arms) if (edges[ei].totalHalfW > maxWU) maxWU = edges[ei].totalHalfW;
      for (const ei of nv.arms) if (edges[ei].totalHalfW > maxWV) maxWV = edges[ei].totalHalfW;

      if ((degU === 1 && degV >= 3 && e.len < maxWV + 4.5) || (degV === 1 && degU >= 3 && e.len < maxWU + 4.5)) {
        e.active = false;
        changed = true;
        rebuildAdjacency();
        continue;
      }

      if (degU === 1 || degV === 1) continue;

      const isBendNextToJunc = (degU >= 3 && degV === 2) || (degV >= 3 && degU === 2);
      const isCloseJuncPair = degU >= 3 && degV >= 3;
      const isDoubleBendJog = degU === 2 && degV === 2 && (nodeTurnAngle(nu) > 0.30 || nodeTurnAngle(nv) > 0.30);
      if (!isBendNextToJunc && !isCloseJuncPair && !isDoubleBendJog) continue;

      const collapseThresh = Math.min(8.2, Math.max(maxWU, maxWV) + 2.2);
      if (e.len >= collapseThresh) continue;

      let keep = nu;
      let drop = nv;
      if (degV > degU || (degV === degU && maxWV > maxWU)) {
        keep = nv;
        drop = nu;
      } else if (degU === degV && Math.abs(maxWU - maxWV) < 0.05) {
        keep.x = (nu.x + nv.x) * 0.5;
        keep.z = (nu.z + nv.z) * 0.5;
      }

      const combinedNeighbors = new Set();
      for (const nd of [keep, drop]) {
        for (const ei of nd.arms) {
          if (ei === i || !edges[ei].active) continue;
          const oid = edges[ei].u === nd.id ? edges[ei].v : edges[ei].u;
          if (oid !== keep.id && oid !== drop.id) combinedNeighbors.add(oid);
        }
      }
      if (combinedNeighbors.size > 7) continue;

      drop.active = false;
      e.active = false;
      for (const ei of drop.arms) {
        const oe = edges[ei];
        if (!oe.active) continue;
        if (oe.u === drop.id) oe.u = keep.id;
        if (oe.v === drop.id) oe.v = keep.id;
        if (oe.u === oe.v) oe.active = false;
      }
      changed = true;
      rebuildAdjacency();
    }
    if (!changed) break;
  }

  // Re-snap & re-split any crossings introduced by hub absorption
  const postSegs = [];
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i];
    if (!e.active) continue;
    const nu = nodes[e.u];
    const nv = nodes[e.v];
    if (!nu.active || !nv.active) continue;
    postSegs.push({
      x0: nu.x,
      z0: nu.z,
      x1: nv.x,
      z1: nv.z,
      tier: e.tier,
      totalHalfW: e.totalHalfW,
      keepEnd0: Boolean(nu.keepLeaf),
      keepEnd1: Boolean(nv.keepLeaf)
    });
  }
  snapEndpointsToInteriors(postSegs, 1.4);
  ({ nodes, edges } = splitAndCluster(postSegs, 1.6));
  rebuildAdjacency();

  // Pass 3: Prune acute duplicate/collinear sliver arms sharing a vertex so sin(dAng) never vanishes and sidewalks never collide
  for (let ni = 0; ni < nodes.length; ni++) {
    const nd = nodes[ni];
    if (!nd.active || nd.arms.length < 2) continue;
    let dropped = true;
    while (dropped && nd.arms.length >= 2) {
      dropped = false;
      const armAngles = nd.arms.map(ei => {
        const e = edges[ei];
        const oid = e.u === nd.id ? e.v : e.u;
        const on = nodes[oid];
        return { ei, ang: Math.atan2(on.z - nd.z, on.x - nd.x) };
      }).sort((a, b) => a.ang - b.ang);

      for (let k = 0; k < armAngles.length; k++) {
        const cur = armAngles[k];
        const nxt = armAngles[(k + 1) % armAngles.length];
        const gap = wrap2Pi(nxt.ang - cur.ang);
        if (gap < 0.45) {
          const eA = edges[cur.ei];
          const eB = edges[nxt.ei];
          const dropEi =
            eA.tier !== eB.tier
              ? (eA.tier < eB.tier ? cur.ei : nxt.ei)
              : (eA.len <= eB.len ? cur.ei : nxt.ei);
          if (gap < 0.28 || edges[dropEi].len < 280.0) {
            edges[dropEi].active = false;
            rebuildAdjacency();
            dropped = true;
            break;
          }
        }
      }
    }
  }

  // Pass 4: Non-Incident Corridor Overlap Guard — guarantee ZERO two non-incident active edges (including +10% widened bends & bellmouth flares) collide!
  {
    const eGrid = new Map();
    for (let i = 0; i < edges.length; i++) {
      const e = edges[i];
      if (!e.active) continue;
      const a = nodes[e.u], b = nodes[e.v];
      const pad = e.totalHalfW + 9.5;
      const c0 = Math.floor((Math.min(a.x, b.x) - pad) / CELL);
      const c1 = Math.floor((Math.max(a.x, b.x) + pad) / CELL);
      const r0 = Math.floor((Math.min(a.z, b.z) - pad) / CELL);
      const r1 = Math.floor((Math.max(a.z, b.z) + pad) / CELL);
      for (let cx = c0; cx <= c1; cx++) {
        for (let cz = r0; cz <= r1; cz++) {
          const k = pack(cx, cz);
          let bkt = eGrid.get(k);
          if (!bkt) { bkt = []; eGrid.set(k, bkt); }
          bkt.push(i);
        }
      }
    }

    const order = [];
    for (let i = 0; i < edges.length; i++) if (edges[i].active) order.push(i);
    order.sort((ia, ib) => {
      const a = edges[ia], b = edges[ib];
      if (a.tier !== b.tier) return a.tier - b.tier;
      return a.len - b.len;
    });

    let droppedNonIncident = false;
    for (let oi = 0; oi < order.length; oi++) {
      const i = order[oi];
      const eA = edges[i];
      if (!eA.active) continue;
      const a0 = nodes[eA.u], a1 = nodes[eA.v];
      const pad = eA.totalHalfW + 9.0;
      const c0 = Math.floor((Math.min(a0.x, a1.x) - pad) / CELL);
      const c1 = Math.floor((Math.max(a0.x, a1.x) + pad) / CELL);
      const r0 = Math.floor((Math.min(a0.z, a1.z) - pad) / CELL);
      const r1 = Math.floor((Math.max(a0.z, a1.z) + pad) / CELL);

      let collides = false;
      for (let cx = c0; cx <= c1 && !collides; cx++) {
        for (let cz = r0; cz <= r1 && !collides; cz++) {
          const bkt = eGrid.get(pack(cx, cz));
          if (!bkt) continue;
          for (let bi = 0; bi < bkt.length; bi++) {
            const j = bkt[bi];
            if (j === i) continue;
            const eB = edges[j];
            if (!eB.active) continue;
            if (eB.tier < eA.tier || (eB.tier === eA.tier && eB.len < eA.len - 1e-4)) continue;
            if (eA.u === eB.u || eA.u === eB.v || eA.v === eB.u || eA.v === eB.v) continue;
            const b0 = nodes[eB.u], b1 = nodes[eB.v];
            const minSep = eA.totalHalfW + eB.totalHalfW + 2.35;
            if (
              Math.max(a0.x, a1.x) + minSep < Math.min(b0.x, b1.x) ||
              Math.min(a0.x, a1.x) - minSep > Math.max(b0.x, b1.x) ||
              Math.max(a0.z, a1.z) + minSep < Math.min(b0.z, b1.z) ||
              Math.min(a0.z, a1.z) - minSep > Math.max(b0.z, b1.z)
            ) {
              continue;
            }
            if (segToSegMinDist(a0.x, a0.z, a1.x, a1.z, b0.x, b0.z, b1.x, b1.z) < minSep) {
              collides = true;
              break;
            }
          }
        }
      }
      if (collides) {
        eA.active = false;
        droppedNonIncident = true;
      }
    }
    if (droppedNonIncident) {
      rebuildAdjacency();
    }
  }

  // Cascading interior dead-end stub & short floating fragment cleanup so Pass 3/4 edge drops
  // NEVER leave dangling downtown dead-end stubs or 1..N-edge floating road islands!
  const pruneInteriorDanglingChains = (maxChainM = 1250.0, maxPasses = 32) => {
    const bMinX = clipBox ? clipBox.minX - 115 : domainMinX + 95;
    const bMaxX = clipBox ? clipBox.maxX + 115 : domainMaxX - 95;
    const bMinZ = clipBox ? clipBox.minZ - 115 : domainMinZ + 95;
    const bMaxZ = clipBox ? clipBox.maxZ + 115 : domainMaxZ - 95;
    const isDomainBorderNode = nd =>
      nd.x < bMinX || nd.x > bMaxX || nd.z < bMinZ || nd.z > bMaxZ;
    let anyPruned = false;
    for (let pass = 0; pass < maxPasses; pass++) {
      let passChanged = false;
      for (let i = 0; i < edges.length; i++) {
        const e = edges[i];
        if (!e.active) continue;
        const nu = nodes[e.u], nv = nodes[e.v];
        const u1 = nu.arms.length === 1 && !nu.keepLeaf && !isDomainBorderNode(nu);
        const v1 = nv.arms.length === 1 && !nv.keepLeaf && !isDomainBorderNode(nv);
        if (!u1 && !v1) continue;
        const leaf = u1 ? nu : nv;
        let chainLen = 0;
        let cur = leaf;
        let prevEi = -1;
        let steps = 0;
        const effChainLim = Math.max(maxChainM, 1250.0);
        const maxIslandM = Math.max(1350.0, effChainLim + 100.0);
        while (steps < 64) {
          if (steps > 0 && cur.arms.length !== 2) break;
          const nextEi = cur.arms.find(ei => ei !== prevEi && edges[ei].active);
          if (nextEi === undefined) break;
          const ne = edges[nextEi];
          chainLen += ne.len;
          prevEi = nextEi;
          cur = nodes[ne.u === cur.id ? ne.v : ne.u];
          steps++;
          if (chainLen > maxIslandM) break;
        }
        const isAttachedStub = cur.arms.length >= 3 && chainLen <= effChainLim;
        const isIsolatedIsland = cur.arms.length === 1 && !isDomainBorderNode(cur) && chainLen <= maxIslandM;
        if (isAttachedStub || isIsolatedIsland) {
          e.active = false;
          passChanged = true;
          anyPruned = true;
        }
      }
      if (!passChanged) break;
      rebuildAdjacency();
    }
    return anyPruned;
  };
  pruneInteriorDanglingChains(1250.0, 32);

  const edgeEndArm = new Map();
  const setupNodeArmsAndTrimBudgets = () => {
    edgeEndArm.clear();
    for (let ni = 0; ni < nodes.length; ni++) {
      const nd = nodes[ni];
      nd.sortedArms = null;
      if (!nd.active || nd.arms.length === 0) continue;

      const sorted = [];
      let maxTierAtNode = 1.0;
      let maxTotalW = 0;
      for (let k = 0; k < nd.arms.length; k++) {
        const e = edges[nd.arms[k]];
        if (!e.active) continue;
        const otherId = e.u === nd.id ? e.v : e.u;
        const on = nodes[otherId];
        const dx = on.x - nd.x;
        const dz = on.z - nd.z;
        const l = Math.hypot(dx, dz) || 1;
        const ux = dx / l;
        const uz = dz / l;
        const lx = -uz;
        const lz = ux;
        const ang = Math.atan2(uz, ux);
        if (e.tier > maxTierAtNode) maxTierAtNode = e.tier;
        if (e.totalHalfW > maxTotalW) maxTotalW = e.totalHalfW;

        const arm = {
          nodeId: nd.id,
          edgeId: e.id,
          edge: e,
          ux,
          uz,
          lx,
          lz,
          ang,
          asphW: e.asphHalfW,
          totalW: e.totalHalfW,
          swW: e.totalHalfW - e.asphHalfW,
          minMiterTrim: 0,
          idealTrim: 0,
          trim: 0,
          px: nd.x,
          pz: nd.z,
          soR: null,
          siR: null,
          siL: null,
          soL: null,
          miterShared: false,
          taperStraight: false,
          bendArcMid: null
        };
        sorted.push(arm);
        edgeEndArm.set(`${e.id}:${nd.id}`, arm);
      }

      if (sorted.length === 0) continue;
      sorted.sort((a, b) => a.ang - b.ang);
      nd.sortedArms = sorted;
      nd.maxTier = maxTierAtNode;
      nd.maxTotalW = maxTotalW;

      const k = sorted.length;
      if (k === 1) {
        sorted[0].minMiterTrim = 0;
        sorted[0].idealTrim = 0;
      } else if (k === 2) {
        const a0 = sorted[0];
        const a1 = sorted[1];
        const dAng01 = wrap2Pi(a1.ang - a0.ang);
        const turn = Math.abs(Math.PI - dAng01);
        if (turn <= 0.06 && Math.abs(a0.totalW - a1.totalW) < 0.05 && Math.abs(a0.asphW - a1.asphW) < 0.05) {
          a0.miterShared = true;
          a1.miterShared = true;
        } else if (turn <= 0.14) {
          a0.taperStraight = true;
          a1.taperStraight = true;
          a0.minMiterTrim = 1.8;
          a1.minMiterTrim = 1.8;
          a0.idealTrim = 3.0;
          a1.idealTrim = 3.0;
        } else {
          // True vertex-centered SVG `stroke-linejoin="round"`:
          // Inner edges meet cleanly at the exact inner miter distance `tIn = (wOut + wIn*cos(g)) / sin(g)`;
          // outer edges run straight to vertex `nd` (`d = 0`) and wrap in a circular cap centered at `nd`.
          const aIn = dAng01 <= Math.PI ? a0 : a1;
          const aOut = dAng01 <= Math.PI ? a1 : a0;
          const insideGap = clamp(wrap2Pi(aOut.ang - aIn.ang), 0.28, Math.PI - 0.14);
          const sinG = Math.sin(insideGap);
          const cosG = Math.cos(insideGap);
          const tInTot = (aOut.totalW + aIn.totalW * cosG) / sinG;
          const tOutTot = (aIn.totalW + aOut.totalW * cosG) / sinG;
          const tInAsph = (aOut.asphW + aIn.asphW * cosG) / sinG;
          const tOutAsph = (aIn.asphW + aOut.asphW * cosG) / sinG;
          if (tInTot < 0 || tOutTot < 0 || tInAsph < 0 || tOutAsph < 0) {
            // Near-straight unequal-width step where exact inner miter lies behind the vertex:
            // use a clean convex taper quad across `nd` (zero self-overlap).
            const req = Math.max(2.6, Math.abs(aIn.totalW - aOut.totalW) * 1.45 + maxTotalW * Math.max(0, -cosG) * 0.35);
            aIn.taperStraight = true;
            aOut.taperStraight = true;
            aIn.minMiterTrim = req;
            aIn.idealTrim = req + 1.2;
            aOut.minMiterTrim = req;
            aOut.idealTrim = req + 1.2;
          } else {
            const reqIn = Math.min(maxTotalW * 4.5, Math.max(tInTot, tInAsph));
            const reqOut = Math.min(maxTotalW * 4.5, Math.max(tOutTot, tOutAsph));
            aIn.minMiterTrim = reqIn;
            aIn.idealTrim = reqIn;
            aOut.minMiterTrim = reqOut;
            aOut.idealTrim = reqOut;
          }
        }
      } else {
        for (let i = 0; i < k; i++) {
          const cur = sorted[i];
          const nxt = sorted[(i + 1) % k];
          const dAng = wrap2Pi(nxt.ang - cur.ang);
          const safeDAng = clamp(dAng, 0.26, MAX_CORNER_FILLET_ANGLE);
          const cosD = Math.cos(safeDAng);
          const numCur = nxt.totalW + cur.totalW * cosD;
          const numNxt = cur.totalW + nxt.totalW * cosD;
          if (dAng <= MAX_CORNER_FILLET_ANGLE && numCur > 0.15 && numNxt > 0.15) {
            const sinD = Math.sin(safeDAng);
            const tanHalf = Math.tan(safeDAng * 0.5);
            const tOutMiter = clamp(numCur / sinD, 0, maxTotalW * 4.2);
            const sOutMiter = clamp(numNxt / sinD, 0, maxTotalW * 4.2);
            const rOutIdeal = 2.8;
            const dTanIdeal = rOutIdeal / tanHalf;
            if (tOutMiter > cur.minMiterTrim) cur.minMiterTrim = tOutMiter;
            if (sOutMiter > nxt.minMiterTrim) nxt.minMiterTrim = sOutMiter;
            if (tOutMiter + dTanIdeal > cur.idealTrim) cur.idealTrim = tOutMiter + dTanIdeal;
            if (sOutMiter + dTanIdeal > nxt.idealTrim) nxt.idealTrim = sOutMiter + dTanIdeal;
          } else {
            const alpha = Math.max(0, Math.PI - dAng) * 0.5;
            const flatMin = alpha > 1e-4 ? Math.max(cur.totalW, nxt.totalW) * Math.tan(alpha) + 0.9 : 1.6;
            const flatIdeal = flatMin + 1.8;
            if (flatMin > cur.minMiterTrim) cur.minMiterTrim = flatMin;
            if (flatMin > nxt.minMiterTrim) nxt.minMiterTrim = flatMin;
            if (flatIdeal > cur.idealTrim) cur.idealTrim = flatIdeal;
            if (flatIdeal > nxt.idealTrim) nxt.idealTrim = flatIdeal;
          }
        }
      }
    }
  };

  setupNodeArmsAndTrimBudgets();

  // Safety pass (up to 4 iterations) inside planarizeRoadSegments so SSOT consumers see 100% identical final edges & nodes!
  for (let sPass = 0; sPass < 4; sPass++) {
    let modified = false;
    for (let i = 0; i < edges.length; i++) {
      const e = edges[i];
      if (!e.active) continue;
      const armU = edgeEndArm.get(`${e.id}:${e.u}`);
      const armV = edgeEndArm.get(`${e.id}:${e.v}`);
      if (!armU || !armV) continue;
      const nu = nodes[e.u], nv = nodes[e.v];
      const degU = nu.arms.length, degV = nv.arms.length;

      if (((degU === 1 && degV >= 2) || (degV === 1 && nu.arms.length >= 2)) && e.len < armU.minMiterTrim + armV.minMiterTrim + 2.2) {
        e.active = false;
        nu.arms = nu.arms.filter(ei => ei !== i);
        nv.arms = nv.arms.filter(ei => ei !== i);
        modified = true;
        continue;
      }

      const minTrimSum = armU.minMiterTrim + armV.minMiterTrim;
      const nbrU = new Set(nu.arms.map(ei => (edges[ei].u === e.u ? edges[ei].v : edges[ei].u)));
      const hasCommon = nv.arms.some(ei => ei !== i && nbrU.has(edges[ei].u === e.v ? edges[ei].v : edges[ei].u));
      if (e.len < minTrimSum + (hasCommon ? 0.65 : -0.12)) {
        if (hasCommon && degU >= 3 && degV >= 3) {
          e.active = false;
          nu.arms = nu.arms.filter(ei => ei !== i);
          nv.arms = nv.arms.filter(ei => ei !== i);
          modified = true;
          continue;
        }
        if (degU >= 2 && degV >= 2 && (degU === 2 || degV === 2) && (hasCommon || e.len < 15.0)) {
          const keep = degV > degU ? nv : nu;
          const drop = keep === nu ? nv : nu;
          if (degU === 2 && degV === 2) {
            keep.x = (nu.x + nv.x) * 0.5;
            keep.z = (nu.z + nv.z) * 0.5;
          }
          drop.active = false;
          e.active = false;
          keep.arms = keep.arms.filter(ei => ei !== i);
          for (const ei of drop.arms) {
            if (ei === i || !edges[ei].active) continue;
            const oe = edges[ei];
            const otherEnd = oe.u === drop.id ? oe.v : oe.u;
            if (otherEnd === keep.id) {
              oe.active = false;
              continue;
            }
            const dupEi = keep.arms.find(kei => {
              const ke = edges[kei];
              return ke.active && (ke.u === otherEnd || ke.v === otherEnd);
            });
            if (dupEi !== undefined) {
              if (oe.tier > edges[dupEi].tier) {
                edges[dupEi].tier = oe.tier;
                edges[dupEi].asphHalfW = oe.asphHalfW;
                edges[dupEi].totalHalfW = oe.totalHalfW;
              }
              oe.active = false;
              nodes[otherEnd].arms = nodes[otherEnd].arms.filter(aei => aei !== ei);
            } else {
              if (oe.u === drop.id) oe.u = keep.id;
              if (oe.v === drop.id) oe.v = keep.id;
              oe.len = Math.hypot(nodes[oe.v].x - nodes[oe.u].x, nodes[oe.v].z - nodes[oe.u].z);
              keep.arms.push(ei);
            }
          }
          drop.arms.length = 0;
          modified = true;
          break;
        }
      }
    }
    if (!modified) break;
    setupNodeArmsAndTrimBudgets();
  }
  if (pruneInteriorDanglingChains(1250.0, 20)) {
    setupNodeArmsAndTrimBudgets();
  }

  return { nodes, edges, edgeEndArm };
}
