// Planar Topological Road Graph Engine (Strict Zero-Overlap + Guaranteed Graph Connectivity)
// Invariants enforced on every active edge e = (u, v):
//   1. Exact Planar Topology: roads ONLY meet at shared graph vertices (never cross unsplit).
//   2. Zero Acute V-Overlap: any two edges sharing a vertex must have angle >= minIncidentAngleRad (~33°).
//   3. Zero Parallel / Side-by-Side Overlap: any two edges NOT sharing a vertex must satisfy
//      segToSegDist(e1, e2) >= e1.halfW + e2.halfW + minCurbGapM.
//   4. Connect-Instead-of-Overlap: endpoints landing near an existing street snap cleanly into a T-junction.

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export function pointToSegProjection(px, pz, ax, az, bx, bz) {
  const dx = bx - ax;
  const dz = bz - az;
  const lenSq = dx * dx + dz * dz;
  if (lenSq < 1e-8) {
    return { t: 0, x: ax, z: az, dist: Math.hypot(px - ax, pz - az) };
  }
  const t = clamp(((px - ax) * dx + (pz - az) * dz) / lenSq, 0, 1);
  const qx = ax + dx * t;
  const qz = az + dz * t;
  return { t, x: qx, z: qz, dist: Math.hypot(px - qx, pz - qz) };
}

export function unsignedAngleBetween(dx1, dz1, dx2, dz2) {
  const l1 = Math.hypot(dx1, dz1) || 1;
  const l2 = Math.hypot(dx2, dz2) || 1;
  const c = Math.min(1, Math.abs((dx1 * dx2 + dz1 * dz2) / (l1 * l2)));
  return Math.acos(c);
}

/**
 * Signed/interior angle in [0, PI] between two rays (dx1, dz1) and (dx2, dz2) leaving the same vertex.
 */
export function rayAngleBetween(dx1, dz1, dx2, dz2) {
  const l1 = Math.hypot(dx1, dz1) || 1;
  const l2 = Math.hypot(dx2, dz2) || 1;
  const c = clamp((dx1 * dx2 + dz1 * dz2) / (l1 * l2), -1, 1);
  return Math.acos(c);
}

/**
 * Exact minimum Euclidean distance between segment AB and segment CD in 2D.
 */
export function segToSegDist(ax, az, bx, bz, cx, cz, dx, dz) {
  const rx = bx - ax;
  const rz = bz - az;
  const sx = dx - cx;
  const sz = dz - cz;
  const denom = rx * sz - rz * sx;
  if (Math.abs(denom) > 1e-6) {
    const qpx = cx - ax;
    const qpz = cz - az;
    const t = (qpx * sz - qpz * sx) / denom;
    const u = (qpx * rz - qpz * rx) / denom;
    if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return 0;
  }
  const d1 = pointToSegProjection(ax, az, cx, cz, dx, dz).dist;
  const d2 = pointToSegProjection(bx, bz, cx, cz, dx, dz).dist;
  const d3 = pointToSegProjection(cx, cz, ax, az, bx, bz).dist;
  const d4 = pointToSegProjection(dx, dz, ax, az, bx, bz).dist;
  return Math.min(d1, d2, d3, d4);
}

function properOrNearIntersection(ax, az, bx, bz, cx, cz, dx, dz, tolM = 5.0) {
  const rx = bx - ax;
  const rz = bz - az;
  const sx = dx - cx;
  const sz = dz - cz;
  const lenR = Math.hypot(rx, rz);
  const lenS = Math.hypot(sx, sz);
  if (lenR < 1e-4 || lenS < 1e-4) return null;

  const denom = rx * sz - rz * sx;
  if (Math.abs(denom) > 1e-5) {
    const qpx = cx - ax;
    const qpz = cz - az;
    const t = (qpx * sz - qpz * sx) / denom;
    const u = (qpx * rz - qpz * rx) / denom;
    const epsT = tolM / lenR;
    const epsU = tolM / lenS;
    if (t >= -epsT && t <= 1 + epsT && u >= -epsU && u <= 1 + epsU) {
      const tc = clamp(t, 0, 1);
      const uc = clamp(u, 0, 1);
      const px = ax + rx * tc;
      const pz = az + rz * tc;
      const qx = cx + sx * uc;
      const qz = cz + sz * uc;
      if (Math.hypot(px - qx, pz - qz) <= tolM) {
        return { t: tc, u: uc, x: qx, z: qz };
      }
    }
  }
  return null;
}

function packGridKey(cx, cz) {
  return ((cx + 32768) << 16) | ((cz + 32768) & 0xffff);
}

export class PlanarRoadGraph {
  constructor({
    snapTolM = 5.5,
    nodeCellM = 24,
    edgeCellM = 80,
    minIncidentAngleRad = 0.56, // ~32.1 deg: allows clean corner spokes & diagonal avenues while preventing acute V-wedges
    minCurbGapM = 3.6           // >= 3.6m clear ground between outer curbs of non-incident streets
  } = {}) {
    this.snapTolM = snapTolM;
    this.nodeCellM = nodeCellM;
    this.edgeCellM = edgeCellM;
    this.minIncidentAngleRad = minIncidentAngleRad;
    this.minCurbGapM = minCurbGapM;

    /** @type {Array<{id:number, x:number, z:number, adj:Set<number>, isPlazaLoop:boolean, stationId:string|null}>} */
    this.nodes = [];
    /** @type {Array<{id:number, u:number, v:number, isArterial:boolean, halfW:number, kind:string, stationId:string|null, active:boolean, len:number}>} */
    this.edges = [];

    this.nodeGrid = new Map();
    this.edgeGrid = new Map();
    this._edgeSeenStamp = new Int32Array(8192);
    this._edgeStampCounter = 1;
  }

  _halfW(isArterial) {
    return isArterial ? 5.6 : 3.4;
  }

  _insertNodeGrid(node) {
    const cx = Math.floor(node.x / this.nodeCellM);
    const cz = Math.floor(node.z / this.nodeCellM);
    const k = packGridKey(cx, cz);
    let bkt = this.nodeGrid.get(k);
    if (!bkt) {
      bkt = [];
      this.nodeGrid.set(k, bkt);
    }
    bkt.push(node.id);
  }

  _insertEdgeGrid(edge) {
    if (edge.id >= this._edgeSeenStamp.length) {
      const next = new Int32Array(this._edgeSeenStamp.length * 2);
      next.set(this._edgeSeenStamp);
      this._edgeSeenStamp = next;
    }
    const a = this.nodes[edge.u];
    const b = this.nodes[edge.v];
    const pad = 16;
    const c0 = Math.floor((Math.min(a.x, b.x) - pad) / this.edgeCellM);
    const c1 = Math.floor((Math.max(a.x, b.x) + pad) / this.edgeCellM);
    const r0 = Math.floor((Math.min(a.z, b.z) - pad) / this.edgeCellM);
    const r1 = Math.floor((Math.max(a.z, b.z) + pad) / this.edgeCellM);
    for (let cx = c0; cx <= c1; cx++) {
      for (let cz = r0; cz <= r1; cz++) {
        const k = packGridKey(cx, cz);
        let bkt = this.edgeGrid.get(k);
        if (!bkt) {
          bkt = [];
          this.edgeGrid.set(k, bkt);
        }
        bkt.push(edge.id);
      }
    }
  }

  findNearestNode(x, z, tolM = this.snapTolM) {
    const c0 = Math.floor((x - tolM) / this.nodeCellM);
    const c1 = Math.floor((x + tolM) / this.nodeCellM);
    const r0 = Math.floor((z - tolM) / this.nodeCellM);
    const r1 = Math.floor((z + tolM) / this.nodeCellM);
    let best = null;
    let bestD = tolM;
    for (let cx = c0; cx <= c1; cx++) {
      for (let cz = r0; cz <= r1; cz++) {
        const bkt = this.nodeGrid.get(packGridKey(cx, cz));
        if (!bkt) continue;
        for (let i = 0; i < bkt.length; i++) {
          const nd = this.nodes[bkt[i]];
          const dx = x - nd.x;
          const dz = z - nd.z;
          if (Math.abs(dx) > bestD || Math.abs(dz) > bestD) continue;
          const d = Math.hypot(dx, dz);
          if (d <= bestD) {
            bestD = d;
            best = nd;
          }
        }
      }
    }
    return best;
  }

  queryActiveEdgesInBox(minX, minZ, maxX, maxZ, padM = 16) {
    const c0 = Math.floor((minX - padM) / this.edgeCellM);
    const c1 = Math.floor((maxX + padM) / this.edgeCellM);
    const r0 = Math.floor((minZ - padM) / this.edgeCellM);
    const r1 = Math.floor((maxZ + padM) / this.edgeCellM);
    let stamp = ++this._edgeStampCounter;
    if (stamp >= 0x7ffffffe) {
      this._edgeSeenStamp.fill(0);
      this._edgeStampCounter = 1;
      stamp = 1;
    }
    const seen = this._edgeSeenStamp;
    const out = [];
    for (let cx = c0; cx <= c1; cx++) {
      for (let cz = r0; cz <= r1; cz++) {
        const bkt = this.edgeGrid.get(packGridKey(cx, cz));
        if (!bkt) continue;
        for (let i = 0; i < bkt.length; i++) {
          const eid = bkt[i];
          if (seen[eid] === stamp) continue;
          seen[eid] = stamp;
          const e = this.edges[eid];
          if (e && e.active) out.push(e);
        }
      }
    }
    return out;
  }

  _createNodeRaw(x, z, meta = null) {
    const id = this.nodes.length;
    const nd = {
      id,
      x,
      z,
      adj: new Set(),
      isPlazaLoop: Boolean(meta?.isPlazaLoop),
      isOrthoCurve: Boolean(meta?.isOrthoCurve),
      fixedAxisDir: meta?.fixedAxisDir ?? null,
      stationId: meta?.stationId ?? null
    };
    this.nodes.push(nd);
    this._insertNodeGrid(nd);
    return nd;
  }

  _insertRawEdgeUnchecked(u, v, isArterial, kind, stationId = null, halfWOverride = null) {
    if (u === v) return null;
    const nu = this.nodes[u];
    const nv = this.nodes[v];
    const targetHalfW = halfWOverride ?? this._halfW(isArterial);
    for (const eid of nu.adj) {
      const e = this.edges[eid];
      if (!e.active) continue;
      if ((e.u === u && e.v === v) || (e.u === v && e.v === u)) {
        if (isArterial && !e.isArterial) {
          e.isArterial = true;
        }
        if (targetHalfW > e.halfW) e.halfW = targetHalfW;
        if (kind === 'station_loop') e.kind = 'station_loop';
        return e;
      }
    }
    const len = Math.hypot(nv.x - nu.x, nv.z - nu.z);
    if (len < 1e-3) return null;
    const id = this.edges.length;
    const edge = {
      id,
      u,
      v,
      isArterial: Boolean(isArterial),
      halfW: targetHalfW,
      kind,
      stationId,
      active: true,
      len
    };
    this.edges.push(edge);
    nu.adj.add(id);
    nv.adj.add(id);
    this._insertEdgeGrid(edge);
    return edge;
  }

  deactivateEdge(edgeId) {
    const e = this.edges[edgeId];
    if (!e || !e.active) return;
    e.active = false;
    this.nodes[e.u].adj.delete(edgeId);
    this.nodes[e.v].adj.delete(edgeId);
  }

  splitEdgeAt(edgeId, px, pz, meta = null) {
    const e = this.edges[edgeId];
    if (!e || !e.active) {
      return this.getOrCreateNode(px, pz, this.snapTolM, meta);
    }
    const nu = this.nodes[e.u];
    const nv = this.nodes[e.v];
    // Use wider endpoint snap (8.5m) when splitting so we don't create tiny <8m sub-edges next to intersections
    const endSnap = Math.max(this.snapTolM, 8.0);
    if (Math.hypot(px - nu.x, pz - nu.z) <= endSnap) {
      if (meta?.isPlazaLoop) nu.isPlazaLoop = true;
      if (meta?.stationId && !nu.stationId) nu.stationId = meta.stationId;
      return nu.id;
    }
    if (Math.hypot(px - nv.x, pz - nv.z) <= endSnap) {
      if (meta?.isPlazaLoop) nv.isPlazaLoop = true;
      if (meta?.stationId && !nv.stationId) nv.stationId = meta.stationId;
      return nv.id;
    }

    const existingNear = this.findNearestNode(px, pz, this.snapTolM);
    const midNode = existingNear || this._createNodeRaw(px, pz, {
      isPlazaLoop: e.kind === 'station_loop' || Boolean(meta?.isPlazaLoop),
      stationId: e.stationId ?? meta?.stationId ?? null
    });
    if (e.kind === 'station_loop') midNode.isPlazaLoop = true;

    this.deactivateEdge(edgeId);
    const sub1 = this._insertRawEdgeUnchecked(nu.id, midNode.id, e.isArterial, e.kind, e.stationId, e.halfW);
    const sub2 = this._insertRawEdgeUnchecked(midNode.id, nv.id, e.isArterial, e.kind, e.stationId, e.halfW);
    if (e.keepLocked) {
      if (sub1) sub1.keepLocked = true;
      if (sub2) sub2.keepLocked = true;
    }
    return midNode.id;
  }

  getOrCreateNode(x, z, tolM = this.snapTolM, meta = null) {
    const existing = this.findNearestNode(x, z, tolM);
    if (existing) {
      if (meta?.isPlazaLoop) existing.isPlazaLoop = true;
      if (meta?.stationId && !existing.stationId) existing.stationId = meta.stationId;
      return existing.id;
    }

    // Snap onto existing active edge within tolM -> split into exact T-junction!
    const nearEdges = this.queryActiveEdgesInBox(x, z, x, z, tolM + 4);
    let bestE = null;
    let bestProj = null;
    let bestD = tolM;
    for (let i = 0; i < nearEdges.length; i++) {
      const e = nearEdges[i];
      const a = this.nodes[e.u];
      const b = this.nodes[e.v];
      const proj = pointToSegProjection(x, z, a.x, a.z, b.x, b.z);
      if (proj.dist <= bestD) {
        bestD = proj.dist;
        bestE = e;
        bestProj = proj;
      }
    }
    if (bestE) {
      return this.splitEdgeAt(bestE.id, bestProj.x, bestProj.z, meta);
    }

    return this._createNodeRaw(x, z, meta).id;
  }

  /**
   * Strict non-overlap check before committing sub-edge (u, v).
   */
  _canCommitSubEdge(u, v, isArterial, kind) {
    if (u === v) return false;
    const nu = this.nodes[u];
    const nv = this.nodes[v];
    const len = Math.hypot(nv.x - nu.x, nv.z - nu.z);
    if (len < (kind === 'station_loop' ? 6.0 : 7.5)) return false;

    // Duplicate edge check (already connected is fine)
    for (const eid of nu.adj) {
      const e = this.edges[eid];
      if (!e.active) continue;
      if ((e.u === u && e.v === v) || (e.u === v && e.v === u)) return true;
    }

    const halfW = this._halfW(isArterial);
    const minAng = kind === 'station_loop' ? 0.68 : this.minIncidentAngleRad;

    // 1. Check incident angles at u
    for (const eid of nu.adj) {
      const e = this.edges[eid];
      if (!e.active) continue;
      const other = this.nodes[e.u === u ? e.v : e.u];
      const ang = rayAngleBetween(nv.x - nu.x, nv.z - nu.z, other.x - nu.x, other.z - nu.z);
      if (ang < minAng) return false;
    }
    // 2. Check incident angles at v
    for (const eid of nv.adj) {
      const e = this.edges[eid];
      if (!e.active) continue;
      const other = this.nodes[e.u === v ? e.v : e.u];
      const ang = rayAngleBetween(nu.x - nv.x, nu.z - nv.z, other.x - nv.x, other.z - nv.z);
      if (ang < minAng) return false;
    }

    // 3. Strict clearance against ALL non-incident active edges (ZERO parallel or near-miss road overlap!)
    const minX = Math.min(nu.x, nv.x);
    const maxX = Math.max(nu.x, nv.x);
    const minZ = Math.min(nu.z, nv.z);
    const maxZ = Math.max(nu.z, nv.z);
    const pad = halfW + 5.6 + this.minCurbGapM + 2;
    const nearEdges = this.queryActiveEdgesInBox(minX, minZ, maxX, maxZ, pad);
    const curbGap = kind === 'station_loop' ? 3.2 : this.minCurbGapM;

    for (let i = 0; i < nearEdges.length; i++) {
      const o = nearEdges[i];
      if (o.u === u || o.v === u || o.u === v || o.v === v) continue;
      const oa = this.nodes[o.u];
      const ob = this.nodes[o.v];
      const dist = segToSegDist(nu.x, nu.z, nv.x, nv.z, oa.x, oa.z, ob.x, ob.z);
      if (dist < halfW + o.halfW + curbGap) {
        return false;
      }
    }

    return true;
  }

  /**
   * Snap a free endpoint (px, pz) onto any nearby street within connectRadiusM
   * primarily by extending DEAD STRAIGHT along the segment's own axis (ux, uz) so straight
   * streets NEVER swerve sideways right before an intersection.
   */
  _snapEndpointToNearbyStreet(px, pz, fromX, fromZ, connectRadiusM = 15.5, allowLateralSnap = false) {
    const rdx = px - fromX;
    const rdz = pz - fromZ;
    const segLen = Math.hypot(rdx, rdz);
    if (segLen < 1e-3) return { x: px, z: pz, snapped: false };
    const ux = rdx / segLen;
    const uz = rdz / segLen;
    const maxLatNodeM = allowLateralSnap ? connectRadiusM : 3.6;

    const nearEdges = this.queryActiveEdgesInBox(
      px - connectRadiusM,
      pz - connectRadiusM,
      px + connectRadiusM,
      pz + connectRadiusM,
      4
    );
    const extStartX = fromX + ux * Math.max(2.0, segLen - connectRadiusM * 0.65);
    const extStartZ = fromZ + uz * Math.max(2.0, segLen - connectRadiusM * 0.65);
    const extEndX = px + ux * connectRadiusM;
    const extEndZ = pz + uz * connectRadiusM;

    let bestRayHit = null;
    let bestRayDelta = Infinity;
    for (let i = 0; i < nearEdges.length; i++) {
      const e = nearEdges[i];
      const a = this.nodes[e.u];
      const b = this.nodes[e.v];
      if (Math.hypot(fromX - a.x, fromZ - a.z) < 2.0 || Math.hypot(fromX - b.x, fromZ - b.z) < 2.0) continue;
      const ang = unsignedAngleBetween(rdx, rdz, b.x - a.x, b.z - a.z);
      if (ang < this.minIncidentAngleRad) continue;

      const hit = properOrNearIntersection(extStartX, extStartZ, extEndX, extEndZ, a.x, a.z, b.x, b.z, 2.2);
      if (!hit) continue;
      const along = (hit.x - fromX) * ux + (hit.z - fromZ) * uz;
      const delta = Math.abs(along - segLen);
      if (along > 4.0 && delta <= connectRadiusM + 1.0 && delta < bestRayDelta) {
        let hx = hit.x;
        let hz = hit.z;
        const latA = Math.abs((a.x - fromX) * uz - (a.z - fromZ) * ux);
        const latB = Math.abs((b.x - fromX) * uz - (b.z - fromZ) * ux);
        if (Math.hypot(hx - a.x, hz - a.z) <= 7.5 && latA <= maxLatNodeM) {
          hx = a.x;
          hz = a.z;
        } else if (Math.hypot(hx - b.x, hz - b.z) <= 7.5 && latB <= maxLatNodeM) {
          hx = b.x;
          hz = b.z;
        }
        bestRayDelta = delta;
        bestRayHit = { x: hx, z: hz, snapped: true };
      }
    }
    if (bestRayHit) return bestRayHit;

    const nearNode = this.findNearestNode(px, pz, connectRadiusM);
    if (nearNode && Math.hypot(nearNode.x - fromX, nearNode.z - fromZ) > 3.5) {
      const lat = Math.abs((nearNode.x - fromX) * uz - (nearNode.z - fromZ) * ux);
      if (lat <= maxLatNodeM) {
        return { x: nearNode.x, z: nearNode.z, snapped: true };
      }
    }

    let bestPt = null;
    let bestD = connectRadiusM;
    for (let i = 0; i < nearEdges.length; i++) {
      const e = nearEdges[i];
      const a = this.nodes[e.u];
      const b = this.nodes[e.v];
      if (Math.hypot(fromX - a.x, fromZ - a.z) < 2.0 || Math.hypot(fromX - b.x, fromZ - b.z) < 2.0) continue;
      const proj = pointToSegProjection(px, pz, a.x, a.z, b.x, b.z);
      if (proj.dist <= bestD) {
        const lat = Math.abs((proj.x - fromX) * uz - (proj.z - fromZ) * ux);
        if (lat > maxLatNodeM) continue;
        const ang = unsignedAngleBetween(rdx, rdz, b.x - a.x, b.z - a.z);
        if (ang >= this.minIncidentAngleRad) {
          bestD = proj.dist;
          bestPt = { x: proj.x, z: proj.z, snapped: true };
        }
      }
    }
    return bestPt || { x: px, z: pz, snapped: false };
  }

  /**
   * Insert a straight road segment into the planar graph:
   * - Connects endpoints cleanly onto nearby streets/nodes without sideways swerving
   * - Splits any crossed street at >= minCrossingAngle into a 4-way vertex (rejects shallow crossings!)
   * - Guarantees ZERO overlap with existing streets
   */
  addSegment(x0, z0, x1, z1, opts = {}) {
    const {
      isArterial = false,
      kind = 'spoke',
      stationId = null,
      stopAtFirstHit = false,
      snapEndRadiusM = 15.5,
      allowLateralSnap = false,
      minLenM = 8.0,
      isSubSegAllowed = null,
      nodeMeta = null
    } = opts;

    const rdx0 = x1 - x0;
    const rdz0 = z1 - z0;
    const rLen0 = Math.hypot(rdx0, rdz0) || 1;
    const rux0 = rdx0 / rLen0;
    const ruz0 = rdz0 / rLen0;

    const startNear = this.findNearestNode(x0, z0, Math.max(this.snapTolM, 6.5));
    const startLat = startNear ? Math.abs((startNear.x - x0) * ruz0 - (startNear.z - z0) * rux0) : Infinity;
    const useStartNear = startNear && (allowLateralSnap || startLat <= 3.6 || Math.hypot(startNear.x - x0, startNear.z - z0) <= 3.6);
    const sx0 = useStartNear ? startNear.x : x0;
    const sz0 = useStartNear ? startNear.z : z0;

    let sx1 = x1;
    let sz1 = z1;
    let endSnapped = false;
    if (snapEndRadiusM > 0) {
      const snappedEnd = this._snapEndpointToNearbyStreet(x1, z1, sx0, sz0, snapEndRadiusM, allowLateralSnap);
      sx1 = snappedEnd.x;
      sz1 = snappedEnd.z;
      endSnapped = snappedEnd.snapped;
    } else {
      const endNear = this.findNearestNode(x1, z1, this.snapTolM);
      if (endNear) {
        sx1 = endNear.x;
        sz1 = endNear.z;
      }
    }

    const dx = sx1 - sx0;
    const dz = sz1 - sz0;
    const totalLen = Math.hypot(dx, dz);
    if (totalLen < minLenM) {
      return { added: false, stopped: endSnapped, endX: sx1, endZ: sz1, endNodeId: startNear?.id ?? null };
    }

    const minX = Math.min(sx0, sx1);
    const maxX = Math.max(sx0, sx1);
    const minZ = Math.min(sz0, sz1);
    const maxZ = Math.max(sz0, sz1);
    const candidates = this.queryActiveEdgesInBox(minX, minZ, maxX, maxZ, this.snapTolM + 6);

    const hits = [];
    const endVertexTol = Math.max(this.snapTolM, 8.2);
    for (let i = 0; i < candidates.length; i++) {
      const e = candidates[i];
      const a = this.nodes[e.u];
      const b = this.nodes[e.v];
      const hit = properOrNearIntersection(sx0, sz0, sx1, sz1, a.x, a.z, b.x, b.z, this.snapTolM);
      if (!hit) continue;

      // Ignore hit right at our starting vertex
      if (Math.hypot(hit.x - sx0, hit.z - sz0) <= this.snapTolM + 0.5) continue;

      const nearA = Math.hypot(hit.x - a.x, hit.z - a.z) <= endVertexTol;
      const nearB = Math.hypot(hit.x - b.x, hit.z - b.z) <= endVertexTol;
      if (!nearA && !nearB) {
        const crossAng = unsignedAngleBetween(dx, dz, b.x - a.x, b.z - a.z);
        // Shallow interior 4-way crossing (< 32 deg) would create overlapping X-smear: disallow crossing!
        if (crossAng < this.minIncidentAngleRad && Math.hypot(hit.x - sx1, hit.z - sz1) > this.snapTolM) {
          return { added: false, stopped: true, endX: sx0, endZ: sz0, endNodeId: startNear?.id ?? null };
        }
      }

      hits.push({
        t: hit.t,
        x: nearA ? a.x : nearB ? b.x : hit.x,
        z: nearA ? a.z : nearB ? b.z : hit.z,
        edgeId: e.id
      });
    }

    hits.sort((a, b) => a.t - b.t);

    let stopped = endSnapped;
    let finalEnd = { t: 1, x: sx1, z: sz1, edgeId: null };
    if (stopAtFirstHit && hits.length > 0) {
      finalEnd = hits[0];
      stopped = true;
      hits.length = 1;
    }

    const rawWaypoints = [{ t: 0, x: sx0, z: sz0, edgeId: null }];
    for (let i = 0; i < hits.length; i++) {
      if (hits[i].t <= finalEnd.t + 1e-5) rawWaypoints.push(hits[i]);
    }
    rawWaypoints.push(finalEnd);

    const mergeDist = Math.max(this.snapTolM, 7.5);
    const waypoints = [];
    for (let i = 0; i < rawWaypoints.length; i++) {
      const wp = rawWaypoints[i];
      if (waypoints.length === 0) {
        waypoints.push({ ...wp });
      } else {
        const prev = waypoints[waypoints.length - 1];
        if (Math.hypot(wp.x - prev.x, wp.z - prev.z) <= mergeDist) {
          if (!prev.edgeId && wp.edgeId) {
            prev.edgeId = wp.edgeId;
            prev.x = wp.x;
            prev.z = wp.z;
          }
        } else {
          waypoints.push({ ...wp });
        }
      }
    }

    if (waypoints.length < 2) {
      return { added: false, stopped, endX: sx1, endZ: sz1, endNodeId: startNear?.id ?? null };
    }

    // Pre-validate all sub-segments BEFORE mutating/splitting existing edges so failed segments leave zero artifacts!
    for (let i = 0; i < waypoints.length - 1; i++) {
      const pA = waypoints[i];
      const pB = waypoints[i + 1];
      if (isSubSegAllowed && !isSubSegAllowed(pA.x, pA.z, pB.x, pB.z)) {
        if (i === 0) {
          return { added: false, stopped: true, endX: sx0, endZ: sz0, endNodeId: startNear?.id ?? null };
        }
        waypoints.length = i + 1;
        stopped = true;
        break;
      }
    }

    if (waypoints.length < 2) {
      return { added: false, stopped, endX: sx0, endZ: sz0, endNodeId: startNear?.id ?? null };
    }

    const meta = nodeMeta || { isPlazaLoop: kind === 'station_loop', stationId };
    const nodeIds = [];
    for (let i = 0; i < waypoints.length; i++) {
      const wp = waypoints[i];
      let nid = null;
      const nearNd = this.findNearestNode(wp.x, wp.z, mergeDist);
      if (nearNd) {
        if (meta.isPlazaLoop) nearNd.isPlazaLoop = true;
        if (meta.stationId && !nearNd.stationId) nearNd.stationId = meta.stationId;
        nid = nearNd.id;
      } else if (wp.edgeId != null && this.edges[wp.edgeId]?.active) {
        nid = this.splitEdgeAt(wp.edgeId, wp.x, wp.z, meta);
      } else {
        nid = this.getOrCreateNode(wp.x, wp.z, mergeDist, meta);
      }
      if (nodeIds.length === 0 || nodeIds[nodeIds.length - 1] !== nid) {
        nodeIds.push(nid);
      }
    }

    let addedAny = false;
    let lastNodeId = nodeIds[0] ?? null;

    for (let i = 0; i < nodeIds.length - 1; i++) {
      const u = nodeIds[i];
      const v = nodeIds[i + 1];
      const nu = this.nodes[u];
      const nv = this.nodes[v];

      if (isSubSegAllowed && !isSubSegAllowed(nu.x, nu.z, nv.x, nv.z)) {
        stopped = true;
        break;
      }
      if (!this._canCommitSubEdge(u, v, isArterial, kind)) {
        stopped = true;
        break;
      }

      const created = this._insertRawEdgeUnchecked(u, v, isArterial, kind, stationId);
      if (created) {
        addedAny = true;
        lastNodeId = v;
      }
    }

    const endNode = lastNodeId != null ? this.nodes[lastNodeId] : null;
    return {
      added: addedAny,
      stopped,
      endX: endNode ? endNode.x : sx1,
      endZ: endNode ? endNode.z : sz1,
      endNodeId: lastNodeId
    };
  }

  /**
   * Stitch degree-1 dead-end vertices onto nearby streets within maxDistM (strictly respecting non-overlap!).
   */
  stitchDeadEnds(maxDistM = 52, canConnectBridge = null, opts = {}) {
    const allowOrthogonal = Boolean(opts.allowOrthogonal);
    let stitched = 0;
    const nCount = this.nodes.length;
    for (let uid = 0; uid < nCount; uid++) {
      const u = this.nodes[uid];
      if (u.adj.size !== 1) continue;

      const [onlyEid] = u.adj;
      const e0 = this.edges[onlyEid];
      if (!e0 || !e0.active) continue;
      const pid = e0.u === uid ? e0.v : e0.u;
      const p = this.nodes[pid];
      const dirLen = Math.hypot(u.x - p.x, u.z - p.z) || 1;
      const dirX = (u.x - p.x) / dirLen;
      const dirZ = (u.z - p.z) / dirLen;

      const nearEdges = this.queryActiveEdgesInBox(
        u.x - maxDistM,
        u.z - maxDistM,
        u.x + maxDistM,
        u.z + maxDistM,
        4
      );

      let bestTarget = null;
      let bestScore = Infinity;

      for (let i = 0; i < nearEdges.length; i++) {
        const e = nearEdges[i];
        if (e.id === e0.id || e.u === uid || e.v === uid) continue;
        if (e.u === pid || e.v === pid) continue;

        const a = this.nodes[e.u];
        const b = this.nodes[e.v];
        const proj = pointToSegProjection(u.x, u.z, a.x, a.z, b.x, b.z);
        if (proj.dist < 6.5 || proj.dist > maxDistM) continue;

        const distToA = Math.hypot(proj.x - a.x, proj.z - a.z);
        const distToB = Math.hypot(proj.x - b.x, proj.z - b.z);
        const nearA = distToA <= 8.5;
        const nearB = !nearA && distToB <= 8.5;
        if (!nearA && !nearB && (distToA < 16.5 || distToB < 16.5)) continue;

        const tx = nearA ? a.x : nearB ? b.x : proj.x;
        const tz = nearA ? a.z : nearB ? b.z : proj.z;
        const tDist = Math.hypot(tx - u.x, tz - u.z);
        if (tDist < 6.5 || tDist > maxDistM) continue;

        const vx = (tx - u.x) / tDist;
        const vz = (tz - u.z) / tDist;
        const dot = dirX * vx + dirZ * vz;
        if (allowOrthogonal) {
          if (!(dot >= 0.78 || Math.abs(dot) <= 0.28)) continue;
        } else {
          const minDot = e0.kind === 'rural_road' ? 0.15 : 0.78;
          if (dot < minDot) continue;
        }

        const minJoinAng = Math.max(0.72, this.minIncidentAngleRad);
        // Also check angle at source node `u` against `e0` (`p -> u`) so we don't fold back < 72 deg
        if (rayAngleBetween(p.x - u.x, p.z - u.z, tx - u.x, tz - u.z) < 1.25) continue;

        if (nearA || nearB) {
          const hitNd = nearA ? a : b;
          const hitId = nearA ? e.u : e.v;
          if (hitNd.adj.size >= 4) continue;
          let allArmsClear = true;
          for (const adjEid of hitNd.adj) {
            const ae = this.edges[adjEid];
            if (!ae || !ae.active) continue;
            const otherNd = this.nodes[ae.u === hitId ? ae.v : ae.u];
            if (rayAngleBetween(u.x - hitNd.x, u.z - hitNd.z, otherNd.x - hitNd.x, otherNd.z - hitNd.z) < minJoinAng) {
              allArmsClear = false;
              break;
            }
          }
          if (!allArmsClear) continue;
        } else {
          const targetCrossAng = unsignedAngleBetween(vx, vz, b.x - a.x, b.z - a.z);
          if (targetCrossAng < 0.80) continue;
        }

        if (canConnectBridge && !canConnectBridge(u.x, u.z, tx, tz)) continue;

        const score = tDist / (0.35 + 0.65 * Math.max(0, dot));
        if (score < bestScore) {
          bestScore = score;
          bestTarget = { x: tx, z: tz };
        }
      }

      if (bestTarget) {
        const res = this.addSegment(u.x, u.z, bestTarget.x, bestTarget.z, {
          isArterial: e0.isArterial,
          kind: e0.kind,
          stationId: e0.stationId,
          stopAtFirstHit: true,
          snapEndRadiusM: 8.5,
          minLenM: 7.5,
          isSubSegAllowed: canConnectBridge
        });
        if (res.added) stitched++;
      }
    }
    return stitched;
  }

  /**
   * Trim dangling degree-1 dead-end stubs shorter than maxStubLenM back to their parent ring/junction.
   */
  pruneDanglingStubs(maxStubLenM = 76, passes = 5, shouldKeepLeafFn = null) {
    let pruned = 0;
    for (let pass = 0; pass < passes; pass++) {
      let changed = false;
      for (let i = 0; i < this.edges.length; i++) {
        const e = this.edges[i];
        if (!e.active || e.kind === 'station_loop' || e.keepLocked) continue;
        const degU = this.nodes[e.u].adj.size;
        const degV = this.nodes[e.v].adj.size;
        if (degU !== 1 && degV !== 1) continue;

        const effMaxStub = (e.kind === 'district_connector' || e.kind === 'highway_spur')
          ? Math.max(maxStubLenM, 950)
          : maxStubLenM;
        const leaf = degU === 1 ? e.u : e.v;
        if (shouldKeepLeafFn && shouldKeepLeafFn(this.nodes[leaf], e)) continue;
        let chainLen = 0;
        let cur = leaf;
        let prevEdge = -1;
        let steps = 0;
        while (steps < 24) {
          const nd = this.nodes[cur];
          if (steps > 0 && (nd.adj.size !== 2 || nd.isPlazaLoop)) break;
          let nextE = null;
          for (const eid of nd.adj) {
            if (eid !== prevEdge) {
              nextE = this.edges[eid];
              break;
            }
          }
          if (!nextE || !nextE.active) break;
          if (nextE.keepLocked) { chainLen = effMaxStub + 999; break; }
          chainLen += nextE.len;
          prevEdge = nextE.id;
          cur = nextE.u === cur ? nextE.v : nextE.u;
          steps++;
          if (chainLen > effMaxStub) break;
        }

        if (chainLen <= effMaxStub) {
          this.deactivateEdge(e.id);
          pruned++;
          changed = true;
        }
      }
      if (!changed) break;
    }
    return pruned;
  }

  computeComponents() {
    const nodeComp = new Int32Array(this.nodes.length).fill(-1);
    const components = [];
    const queue = [];

    for (let i = 0; i < this.nodes.length; i++) {
      if (this.nodes[i].adj.size === 0 || nodeComp[i] !== -1) continue;
      const cid = components.length;
      nodeComp[i] = cid;
      queue.length = 0;
      queue.push(i);
      let head = 0;
      const memberNodes = [];
      let edgeDegreeSum = 0;

      while (head < queue.length) {
        const u = queue[head++];
        memberNodes.push(u);
        const adj = this.nodes[u].adj;
        edgeDegreeSum += adj.size;
        for (const eid of adj) {
          const e = this.edges[eid];
          if (!e.active) continue;
          const v = e.u === u ? e.v : e.u;
          if (nodeComp[v] === -1) {
            nodeComp[v] = cid;
            queue.push(v);
          }
        }
      }

      components.push({
        id: cid,
        nodes: memberNodes,
        edgeCount: edgeDegreeSum >> 1
      });
    }

    return { nodeComp, components };
  }

  /**
   * Guarantees every station's `station_loop` (`回形道路`) connects outward across all surrounding
   * directional sectors to its adjacent `Ring 0`, `rail_flank`, and radial/collector streets (`其他几个道路`).
   */
  connectPlazaLoopsToSurroundingStreets(maxSearchDistM = 155, canConnectBridge = null) {
    const loopsByStation = new Map();
    for (let i = 0; i < this.nodes.length; i++) {
      const nd = this.nodes[i];
      if (nd.isPlazaLoop && nd.stationId && nd.adj.size > 0) {
        let list = loopsByStation.get(nd.stationId);
        if (!list) {
          list = [];
          loopsByStation.set(nd.stationId, list);
        }
        list.push(nd);
      }
    }

    const NUM_SECTORS = 6;
    const TWO_PI = Math.PI * 2;
    const sectorOf = (ang) => {
      let a = ang % TWO_PI;
      if (a < 0) a += TWO_PI;
      return Math.min(NUM_SECTORS - 1, Math.floor((a / TWO_PI) * NUM_SECTORS));
    };

    let connected = 0;
    for (const [stId, pNodes] of loopsByStation.entries()) {
      if (pNodes.length < 2) continue;
      let cx = 0, cz = 0;
      const plazaIdSet = new Set();
      for (let i = 0; i < pNodes.length; i++) {
        cx += pNodes[i].x;
        cz += pNodes[i].z;
        plazaIdSet.add(pNodes[i].id);
      }
      cx /= pNodes.length;
      cz /= pNodes.length;

      const sectorConnected = new Uint8Array(NUM_SECTORS);
      let totalOut = 0;
      for (let i = 0; i < pNodes.length; i++) {
        const u = pNodes[i];
        for (const eid of u.adj) {
          const e = this.edges[eid];
          if (!e || !e.active || e.kind === 'station_loop') continue;
          const vid = e.u === u.id ? e.v : e.u;
          if (plazaIdSet.has(vid)) continue;
          const v = this.nodes[vid];
          const sec = sectorOf(Math.atan2(v.x - cx, v.z - cz));
          sectorConnected[sec] = 1;
          totalOut++;
        }
      }

      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (let i = 0; i < pNodes.length; i++) {
        if (pNodes[i].x < minX) minX = pNodes[i].x;
        if (pNodes[i].x > maxX) maxX = pNodes[i].x;
        if (pNodes[i].z < minZ) minZ = pNodes[i].z;
        if (pNodes[i].z > maxZ) maxZ = pNodes[i].z;
      }

      const tryConnectSector = (targetSec, searchDistM) => {
        const nearEdges = this.queryActiveEdgesInBox(
          minX - searchDistM,
          minZ - searchDistM,
          maxX + searchDistM,
          maxZ + searchDistM,
          4
        );
        let best = null;
        let bestScore = Infinity;

        for (let pi = 0; pi < pNodes.length; pi++) {
          const u = pNodes[pi];
          const uOutLen = Math.hypot(u.x - cx, u.z - cz) || 1;
          const uOutX = (u.x - cx) / uOutLen;
          const uOutZ = (u.z - cz) / uOutLen;

          for (let ei = 0; ei < nearEdges.length; ei++) {
            const e = nearEdges[ei];
            if (e.kind === 'station_loop' || e.stationId === stId && plazaIdSet.has(e.u) && plazaIdSet.has(e.v)) continue;
            if (plazaIdSet.has(e.u) || plazaIdSet.has(e.v)) continue;

            const a = this.nodes[e.u];
            const b = this.nodes[e.v];
            const proj = pointToSegProjection(u.x, u.z, a.x, a.z, b.x, b.z);
            if (proj.dist < 7.5 || proj.dist > searchDistM) continue;

            const nearA = Math.hypot(proj.x - a.x, proj.z - a.z) <= 8.5;
            const nearB = Math.hypot(proj.x - b.x, proj.z - b.z) <= 8.5;
            const tx = nearA ? a.x : nearB ? b.x : proj.x;
            const tz = nearA ? a.z : nearB ? b.z : proj.z;
            const d = Math.hypot(tx - u.x, tz - u.z);
            if (d < 7.5 || d > searchDistM) continue;

            if (targetSec >= 0) {
              const sec = sectorOf(Math.atan2(tx - cx, tz - cz));
              if (sec !== targetSec) continue;
            }

            const dirX = (tx - u.x) / d;
            const dirZ = (tz - u.z) / d;
            const outDot = dirX * uOutX + dirZ * uOutZ;
            if (outDot < 0.15) continue;

            // Check incident angle against u's existing edges
            let angOk = true;
            for (const uEid of u.adj) {
              const ue = this.edges[uEid];
              if (!ue || !ue.active) continue;
              const o = this.nodes[ue.u === u.id ? ue.v : ue.u];
              if (rayAngleBetween(tx - u.x, tz - u.z, o.x - u.x, o.z - u.z) < this.minIncidentAngleRad) {
                angOk = false;
                break;
              }
            }
            if (!angOk) continue;

            if (nearA) {
              for (const aEid of a.adj) {
                const ae = this.edges[aEid];
                if (!ae || !ae.active) continue;
                const o = this.nodes[ae.u === a.id ? ae.v : ae.u];
                if (rayAngleBetween(u.x - a.x, u.z - a.z, o.x - a.x, o.z - a.z) < this.minIncidentAngleRad) {
                  angOk = false;
                  break;
                }
              }
            } else if (nearB) {
              for (const bEid of b.adj) {
                const be = this.edges[bEid];
                if (!be || !be.active) continue;
                const o = this.nodes[be.u === b.id ? be.v : be.u];
                if (rayAngleBetween(u.x - b.x, u.z - b.z, o.x - b.x, o.z - b.z) < this.minIncidentAngleRad) {
                  angOk = false;
                  break;
                }
              }
            } else if (unsignedAngleBetween(dirX, dirZ, b.x - a.x, b.z - a.z) < this.minIncidentAngleRad) {
              angOk = false;
            }
            if (!angOk) continue;

            if (canConnectBridge && !canConnectBridge(u.x, u.z, tx, tz)) continue;

            const artBonus = e.isArterial ? 0.84 : 1.0;
            const score = (d * artBonus) / (0.55 + 0.45 * outDot);
            if (score < bestScore) {
              bestScore = score;
              best = { ux: u.x, uz: u.z, tx, tz, isArterial: Boolean(e.isArterial) };
            }
          }
        }

        if (best) {
          const res = this.addSegment(best.ux, best.uz, best.tx, best.tz, {
            isArterial: best.isArterial,
            kind: 'spoke',
            stationId: stId,
            stopAtFirstHit: true,
            snapEndRadiusM: 8.5,
            minLenM: 7.5,
            isSubSegAllowed: canConnectBridge
          });
          if (res.added) {
            connected++;
            totalOut++;
            return true;
          }
        }
        return false;
      };

      for (let sec = 0; sec < NUM_SECTORS; sec++) {
        if (!sectorConnected[sec]) {
          if (tryConnectSector(sec, maxSearchDistM)) {
            sectorConnected[sec] = 1;
          }
        }
      }
      if (totalOut === 0) {
        tryConnectSector(-1, Math.max(maxSearchDistM, 320));
      }
    }
    return connected;
  }

  /**
   * Ensures dark-gray arterial roads (`深色道路`, `isArterial === true`) connect continuously
   * into `station_loop` (`回形道路`) or another arterial trunk instead of chopping off 1-2 blocks short
   * or floating as isolated dark stubs.
   */
  ensureArterialContinuity(maxPathM = 420) {
    const artDegree = (nid) => {
      const nd = this.nodes[nid];
      let c = 0;
      for (const eid of nd.adj) {
        const e = this.edges[eid];
        if (e && e.active && e.isArterial) c++;
      }
      return c;
    };

    let promotedPaths = 0;
    const distArr = new Float32Array(this.nodes.length).fill(Infinity);
    const prevNode = new Int32Array(this.nodes.length).fill(-1);
    const prevEdge = new Int32Array(this.nodes.length).fill(-1);
    const touched = [];

    for (let startId = 0; startId < this.nodes.length; startId++) {
      const startNd = this.nodes[startId];
      if (startNd.isPlazaLoop || startNd.adj.size < 2) continue;
      if (artDegree(startId) !== 1) continue;

      let ownArtEid = -1;
      for (const eid of startNd.adj) {
        const e = this.edges[eid];
        if (e && e.active && e.isArterial) {
          ownArtEid = eid;
          break;
        }
      }
      if (ownArtEid < 0) continue;

      for (let i = 0; i < touched.length; i++) {
        const tid = touched[i];
        distArr[tid] = Infinity;
        prevNode[tid] = -1;
        prevEdge[tid] = -1;
      }
      touched.length = 0;

      distArr[startId] = 0;
      touched.push(startId);
      // Simple binary-heap / sorted frontier for bounded local radius (<= 420m -> ~25-80 nodes)
      const frontier = [{ id: startId, d: 0 }];
      let hitTarget = -1;

      while (frontier.length > 0) {
        let bestIdx = 0;
        for (let i = 1; i < frontier.length; i++) {
          if (frontier[i].d < frontier[bestIdx].d) bestIdx = i;
        }
        const cur = frontier[bestIdx];
        frontier[bestIdx] = frontier[frontier.length - 1];
        frontier.pop();

        if (cur.d > distArr[cur.id] + 1e-5) continue;
        if (cur.id !== startId) {
          const cNd = this.nodes[cur.id];
          if (cNd.isPlazaLoop || artDegree(cur.id) >= 1) {
            hitTarget = cur.id;
            break;
          }
        }

        const u = this.nodes[cur.id];
        for (const eid of u.adj) {
          if (eid === ownArtEid) continue;
          const e = this.edges[eid];
          if (!e || !e.active) continue;
          const vid = e.u === cur.id ? e.v : e.u;
          const ndist = cur.d + e.len;
          if (ndist <= maxPathM && ndist < distArr[vid]) {
            if (distArr[vid] === Infinity) touched.push(vid);
            distArr[vid] = ndist;
            prevNode[vid] = cur.id;
            prevEdge[vid] = eid;
            frontier.push({ id: vid, d: ndist });
          }
        }
      }

      if (hitTarget >= 0) {
        let cur = hitTarget;
        while (cur !== startId && cur >= 0) {
          const eid = prevEdge[cur];
          if (eid >= 0 && this.edges[eid]) {
            this.edges[eid].isArterial = true;
            this.edges[eid].halfW = this._halfW(true);
          }
          cur = prevNode[cur];
        }
        promotedPaths++;
      }
    }

    // Demote tiny isolated dark-road islands (< 3 edges & < 220m total) that touch no plaza loop
    const visitedArt = new Uint8Array(this.nodes.length);
    let demotedStubs = 0;
    for (let i = 0; i < this.nodes.length; i++) {
      if (visitedArt[i] || artDegree(i) === 0) continue;
      const q = [i];
      visitedArt[i] = 1;
      let head = 0;
      let hasPlaza = false;
      const compEdges = new Set();
      while (head < q.length) {
        const uid = q[head++];
        const u = this.nodes[uid];
        if (u.isPlazaLoop) hasPlaza = true;
        for (const eid of u.adj) {
          const e = this.edges[eid];
          if (!e || !e.active || !e.isArterial) continue;
          compEdges.add(eid);
          const vid = e.u === uid ? e.v : e.u;
          if (!visitedArt[vid]) {
            visitedArt[vid] = 1;
            q.push(vid);
          }
        }
      }
      if (!hasPlaza && compEdges.size <= 3) {
        let sumLen = 0;
        for (const eid of compEdges) sumLen += this.edges[eid].len;
        if (sumLen < 220) {
          for (const eid of compEdges) {
            const e = this.edges[eid];
            if (e.kind !== 'station_loop') {
              e.isArterial = false;
              e.halfW = this._halfW(false);
              demotedStubs++;
            }
          }
        }
      }
    }

    return { promotedPaths, demotedStubs };
  }

  bridgeAndCleanComponents({ maxBridgeDistM = 340, minComponentEdges = 6, canConnectBridge = null } = {}) {
    let bridged = 0;

    for (let round = 0; round < 5; round++) {
      const { nodeComp, components } = this.computeComponents();
      if (components.length <= 1) break;

      const order = [...components].sort((a, b) => a.edgeCount - b.edgeCount);
      const mergedComps = new Set();

      for (const comp of order) {
        if (comp.edgeCount === 0 || comp.edgeCount > 25000 || mergedComps.has(comp.id)) continue;
        const probeIds = [];
        for (let k = 0; k < comp.nodes.length && probeIds.length < 44; k++) {
          const nid = comp.nodes[k];
          const nd = this.nodes[nid];
          if (nd.adj.size === 1 || nd.isPlazaLoop) probeIds.push(nid);
        }
        const stride = Math.max(1, Math.floor(comp.nodes.length / 64));
        for (let idx = 0; idx < comp.nodes.length && probeIds.length < 108; idx += stride) {
          probeIds.push(comp.nodes[idx]);
        }

        let bestPair = null;
        let bestDist = maxBridgeDistM;

        for (let pi = 0; pi < probeIds.length; pi++) {
          const u = this.nodes[probeIds[pi]];
          const nearEdges = this.queryActiveEdgesInBox(
            u.x - bestDist,
            u.z - bestDist,
            u.x + bestDist,
            u.z + bestDist,
            2
          );
          for (let j = 0; j < nearEdges.length; j++) {
            const e = nearEdges[j];
            const otherCid = nodeComp[e.u];
            if (otherCid === comp.id || otherCid === -1) continue;
            const a = this.nodes[e.u];
            const b = this.nodes[e.v];
            const proj = pointToSegProjection(u.x, u.z, a.x, a.z, b.x, b.z);
            if (proj.dist >= 7.5 && proj.dist < bestDist) {
              if (!canConnectBridge || canConnectBridge(u.x, u.z, proj.x, proj.z)) {
                bestDist = proj.dist;
                bestPair = { ux: u.x, uz: u.z, tx: proj.x, tz: proj.z, isArterial: Boolean(e.isArterial || comp.edgeCount >= 40) };
              }
            }
          }
        }

        if (bestPair) {
          const res = this.addSegment(bestPair.ux, bestPair.uz, bestPair.tx, bestPair.tz, {
            isArterial: bestPair.isArterial,
            kind: 'connector',
            stopAtFirstHit: true,
            snapEndRadiusM: 8.5,
            minLenM: 7.5,
            isSubSegAllowed: canConnectBridge
          });
          if (res.added) {
            bridged++;
            mergedComps.add(comp.id);
          }
        }
      }
      if (mergedComps.size === 0) break;
    }

    let removedOrphans = 0;
    const { components } = this.computeComponents();
    for (const comp of components) {
      if (comp.edgeCount < minComponentEdges) {
        let hasPlaza = false;
        for (let i = 0; i < comp.nodes.length; i++) {
          if (this.nodes[comp.nodes[i]].isPlazaLoop) {
            hasPlaza = true;
            break;
          }
        }
        if (hasPlaza) continue;
        for (let i = 0; i < comp.nodes.length; i++) {
          const nd = this.nodes[comp.nodes[i]];
          for (const eid of [...nd.adj]) {
            this.deactivateEdge(eid);
            removedOrphans++;
          }
        }
      }
    }

    return { bridged, removedOrphans };
  }

  /**
   * Pre-curves non-orthogonal roads BEFORE they enter intersections so streets meet at clean 90° right angles:
   * - Assigns each degree >= 3 junction (and any highway-crossing node carrying `fixedAxisDir`) an orthogonal
   *   4-slot cross frame (+T, +N, -T, -N) aligned with through-arterials / station loops / highway tangent.
   * - Any approaching road deviating > 8° from its 90° slot curves smoothly ahead of the junction via an
   *   orthogonal collar + C1-continuous Cubic Bezier transition so the final junction approach is perpendicular.
   */
  orthogonalizeIntersections({
    minSkewDeg = 8,
    maxSkewDeg = 76,
    curveSegments = 4,
    isPointAllowed = null,
    isSubSegAllowed = null
  } = {}) {
    const cosMinSkew = Math.cos((minSkewDeg * Math.PI) / 180);
    const cosMaxSkew = Math.cos((maxSkewDeg * Math.PI) / 180);
    const origNodeCount = this.nodes.length;
    const origEdgeCount = this.edges.length;

    // Map: edgeId -> { dirU: {x, z} | null, dirV: {x, z} | null, uFixedHwy: bool, vFixedHwy: bool }
    const edgeTargets = new Map();
    const setEdgeEndTarget = (eid, atNodeId, dirX, dirZ, isHwyNode) => {
      const e = this.edges[eid];
      if (!e || !e.active) return;
      // Keep tight polygonal station plaza loop perimeter edges crisp around canopy footprints
      if (e.kind === 'station_loop') return;
      let rec = edgeTargets.get(eid);
      if (!rec) {
        rec = { dirU: null, dirV: null, uFixedHwy: false, vFixedHwy: false };
        edgeTargets.set(eid, rec);
      }
      if (e.u === atNodeId) {
        rec.dirU = { x: dirX, z: dirZ };
        rec.uFixedHwy = isHwyNode;
      } else if (e.v === atNodeId) {
        rec.dirV = { x: dirX, z: dirZ };
        rec.vFixedHwy = isHwyNode;
      }
    };

    for (let vid = 0; vid < origNodeCount; vid++) {
      const v = this.nodes[vid];
      if (!v) continue;
      const deg = v.adj.size;
      const hasFixedHwy = Boolean(v.fixedAxisDir);
      if (!hasFixedHwy && deg < 3) continue;
      if (deg === 0 || deg > 6) continue;

      const inc = [];
      for (const eid of v.adj) {
        const e = this.edges[eid];
        if (!e || !e.active) continue;
        const oid = e.u === vid ? e.v : e.u;
        const o = this.nodes[oid];
        const dx = o.x - v.x;
        const dz = o.z - v.z;
        const len = Math.hypot(dx, dz);
        if (len < 1e-3) continue;
        const rx = dx / len;
        const rz = dz / len;
        const tierW = e.kind === 'station_loop' ? 10.0 : e.isArterial ? 4.0 : 1.0;
        inc.push({
          eid,
          e,
          rx,
          rz,
          len,
          ang: Math.atan2(rz, rx),
          weight: tierW * Math.min(len, 65)
        });
      }
      if (inc.length === 0) continue;

      // Case A: Highway crossing or T-connector on ground intercity highway -> force perpendicular 90° normal to highway!
      if (hasFixedHwy) {
        const htx = v.fixedAxisDir.tx;
        const htz = v.fixedAxisDir.tz;
        const hnx = -htz;
        const hnz = htx;
        for (let i = 0; i < inc.length; i++) {
          const item = inc[i];
          const dotN = item.rx * hnx + item.rz * hnz;
          const sign = dotN >= 0 ? 1 : -1;
          const tx = hnx * sign;
          const tz = hnz * sign;
          const align = item.rx * tx + item.rz * tz;
          if (align < cosMinSkew && align > cosMaxSkew) {
            setEdgeEndTarget(item.eid, vid, tx, tz, true);
          }
        }
        continue;
      }

      if (inc.length < 3 || inc.length > 4) continue;
      inc.sort((a, b) => a.ang - b.ang);

      // Determine primary through-axis (+T / -T) of the junction
      let axisTx = 1, axisTz = 0;
      let straightPair = null;
      let bestPairScore = -Infinity;
      for (let i = 0; i < inc.length; i++) {
        for (let j = i + 1; j < inc.length; j++) {
          const dot = inc[i].rx * inc[j].rx + inc[i].rz * inc[j].rz;
          if (dot < -0.68) {
            // Favor collinear station_loop / arterial pairs as the undisturbed through-road
            const collinearity = -dot; // 0.68 .. 1.0
            const score = collinearity * 120 + (inc[i].weight + inc[j].weight) * 0.25;
            if (score > bestPairScore) {
              bestPairScore = score;
              straightPair = [i, j];
            }
          }
        }
      }

      if (straightPair) {
        const a = inc[straightPair[0]];
        const b = inc[straightPair[1]];
        const sx = a.rx - b.rx;
        const sz = a.rz - b.rz;
        const sl = Math.hypot(sx, sz) || 1;
        axisTx = sx / sl;
        axisTz = sz / sl;
      } else {
        let bestIdx = 0;
        for (let i = 1; i < inc.length; i++) {
          if (inc[i].weight > inc[bestIdx].weight) bestIdx = i;
        }
        axisTx = inc[bestIdx].rx;
        axisTz = inc[bestIdx].rz;
      }

      // 4 orthogonal 90° slots sorted in CCW cyclic order
      const rawSlots = [
        { x: axisTx, z: axisTz },
        { x: -axisTz, z: axisTx },
        { x: -axisTx, z: -axisTz },
        { x: axisTz, z: -axisTx }
      ].map(s => ({ ...s, ang: Math.atan2(s.z, s.x) }));
      rawSlots.sort((a, b) => a.ang - b.ang);

      // Find order-preserving cyclic assignment of `inc` (length 3 or 4) into the 4 orthogonal 90° slots
      let bestAssign = null;
      let bestSum = -Infinity;

      if (inc.length === 4) {
        for (let rot = 0; rot < 4; rot++) {
          let sum = 0;
          let valid = true;
          for (let k = 0; k < 4; k++) {
            const s = rawSlots[(k + rot) % 4];
            const dot = inc[k].rx * s.x + inc[k].rz * s.z;
            if (dot < cosMaxSkew) { valid = false; break; }
            sum += dot * (1 + inc[k].weight * 0.01);
          }
          if (valid && sum > bestSum) {
            bestSum = sum;
            bestAssign = [0, 1, 2, 3].map(k => rawSlots[(k + rot) % 4]);
          }
        }
      } else if (inc.length === 3) {
        // Choose which 1 of the 4 orthogonal slots is unused, preserving CCW order over the remaining 3 slots
        for (let skip = 0; skip < 4; skip++) {
          const sub3 = rawSlots.filter((_, idx) => idx !== skip);
          for (let rot = 0; rot < 3; rot++) {
            // Only cyclic shifts that don't wrap past the skipped slot preserve strict non-crossing order;
            // rot === 0 always preserves sorted atan2 order, and rot === 1/2 may wrap around -PI..PI cleanly.
            let sum = 0;
            let valid = true;
            for (let k = 0; k < 3; k++) {
              const s = sub3[(k + rot) % 3];
              const dot = inc[k].rx * s.x + inc[k].rz * s.z;
              if (dot < cosMaxSkew) { valid = false; break; }
              sum += dot * (1 + inc[k].weight * 0.01);
            }
            // Verify cyclic CCW order is preserved (no two neighbors cross over each other)
            if (valid) {
              const s0 = sub3[rot % 3], s1 = sub3[(1 + rot) % 3], s2 = sub3[(2 + rot) % 3];
              const cross01 = s0.x * s1.z - s0.z * s1.x;
              const cross12 = s1.x * s2.z - s1.z * s2.x;
              const cross20 = s2.x * s0.z - s2.z * s0.x;
              const negCount = (cross01 < -0.01 ? 1 : 0) + (cross12 < -0.01 ? 1 : 0) + (cross20 < -0.01 ? 1 : 0);
              if (negCount > 1) valid = false;
            }
            if (valid && sum > bestSum) {
              bestSum = sum;
              bestAssign = [0, 1, 2].map(k => sub3[(k + rot) % 3]);
            }
          }
        }
      }

      if (!bestAssign) continue;

      // Keep collinear through-road pair straight if already within ~13° of 180°
      const keepIdxA = straightPair && (inc[straightPair[0]].rx * inc[straightPair[1]].rx + inc[straightPair[0]].rz * inc[straightPair[1]].rz < -0.974)
        ? straightPair[0] : -1;
      const keepIdxB = keepIdxA >= 0 ? straightPair[1] : -1;

      for (let k = 0; k < inc.length; k++) {
        if (k === keepIdxA || k === keepIdxB) continue;
        const item = inc[k];
        const slot = bestAssign[k];
        const align = item.rx * slot.x + item.rz * slot.z;
        if (align < cosMinSkew && align > cosMaxSkew) {
          setEdgeEndTarget(item.eid, vid, slot.x, slot.z, false);
        }
      }
    }

    // Apply pre-junction 90° approach curves across collected skewed edges
    const evalBezier = (p0x, p0z, p1x, p1z, p2x, p2z, p3x, p3z, t) => {
      const m = 1 - t;
      const m2 = m * m, t2 = t * t;
      const c0 = m2 * m, c1 = 3 * m2 * t, c2 = 3 * m * t2, c3 = t2 * t;
      return {
        x: c0 * p0x + c1 * p1x + c2 * p2x + c3 * p3x,
        z: c0 * p0z + c1 * p1z + c2 * p2z + c3 * p3z
      };
    };

    let curvedCount = 0;
    for (const [eid, rec] of edgeTargets.entries()) {
      if (eid >= origEdgeCount) continue;
      const e = this.edges[eid];
      if (!e || !e.active) continue;
      if (!rec.dirU && !rec.dirV) continue;

      const u = this.nodes[e.u];
      const v = this.nodes[e.v];
      const dx = v.x - u.x, dz = v.z - u.z;
      const L = Math.hypot(dx, dz);
      if (L < 12.5) continue;
      const ex = dx / L, ez = dz / L;
      const halfW = e.halfW;
      const touchesHwy = Boolean(rec.uFixedHwy || rec.vFixedHwy || u.fixedAxisDir || v.fixedAxisDir);

      // Try generous architectural lead-in curve first, falling back to tighter radii where blocks are compact
      let builtPts = null;
      for (const scale of [1.0, 0.68, 0.45]) {
        const pts = [{ x: u.x, z: u.z }];
        const collarBase = e.isArterial ? 7.2 : 5.2;

        if (rec.dirU && rec.dirV) {
          if (L >= 66 * scale) {
            const d = Math.min(L * 0.38, 34.0 * scale);
            const col = Math.min(collarBase * scale, d * 0.26);
            const cuX = u.x + rec.dirU.x * col, cuZ = u.z + rec.dirU.z * col;
            const auX = u.x + ex * d, auZ = u.z + ez * d;
            const spanU = Math.hypot(auX - cuX, auZ - cuZ);
            pts.push({ x: cuX, z: cuZ });
            for (let s = 1; s <= curveSegments; s++) {
              pts.push(evalBezier(
                cuX, cuZ,
                cuX + rec.dirU.x * (spanU * 0.42), cuZ + rec.dirU.z * (spanU * 0.42),
                auX - ex * (spanU * 0.38), auZ - ez * (spanU * 0.38),
                auX, auZ,
                s / curveSegments
              ));
            }
            const avX = v.x - ex * d, avZ = v.z - ez * d;
            const cvX = v.x + rec.dirV.x * col, cvZ = v.z + rec.dirV.z * col;
            const spanV = Math.hypot(avX - cvX, avZ - cvZ);
            for (let s = 0; s < curveSegments; s++) {
              pts.push(evalBezier(
                avX, avZ,
                avX + ex * (spanV * 0.38), avZ + ez * (spanV * 0.38),
                cvX + rec.dirV.x * (spanV * 0.42), cvZ + rec.dirV.z * (spanV * 0.42),
                cvX, cvZ,
                s / curveSegments
              ));
            }
            pts.push({ x: cvX, z: cvZ });
          } else {
            // Single full-span S-curve entering both intersections at 90°
            const col = Math.min(collarBase * scale, L * 0.17);
            const cuX = u.x + rec.dirU.x * col, cuZ = u.z + rec.dirU.z * col;
            const cvX = v.x + rec.dirV.x * col, cvZ = v.z + rec.dirV.z * col;
            const span = Math.hypot(cvX - cuX, cvZ - cuZ);
            const segs = Math.max(curveSegments, 5);
            pts.push({ x: cuX, z: cuZ });
            for (let s = 1; s < segs; s++) {
              pts.push(evalBezier(
                cuX, cuZ,
                cuX + rec.dirU.x * (span * 0.38), cuZ + rec.dirU.z * (span * 0.38),
                cvX + rec.dirV.x * (span * 0.38), cvZ + rec.dirV.z * (span * 0.38),
                cvX, cvZ,
                s / segs
              ));
            }
            pts.push({ x: cvX, z: cvZ });
          }
        } else if (rec.dirU) {
          const d = Math.min(L * 0.76, Math.max(10.5, 34.0 * scale));
          const useFull = d >= L - 4.5;
          const endX = useFull ? v.x : u.x + ex * d;
          const endZ = useFull ? v.z : u.z + ez * d;
          const col = Math.min(collarBase * scale, d * 0.25);
          const cuX = u.x + rec.dirU.x * col, cuZ = u.z + rec.dirU.z * col;
          const span = Math.hypot(endX - cuX, endZ - cuZ);
          pts.push({ x: cuX, z: cuZ });
          for (let s = 1; s <= curveSegments; s++) {
            if (useFull && s === curveSegments) break;
            pts.push(evalBezier(
              cuX, cuZ,
              cuX + rec.dirU.x * (span * 0.44), cuZ + rec.dirU.z * (span * 0.44),
              endX - ex * (span * 0.38), endZ - ez * (span * 0.38),
              endX, endZ,
              s / curveSegments
            ));
          }
        } else if (rec.dirV) {
          const d = Math.min(L * 0.76, Math.max(10.5, 34.0 * scale));
          const useFull = d >= L - 4.5;
          const startX = useFull ? u.x : v.x - ex * d;
          const startZ = useFull ? u.z : v.z - ez * d;
          const col = Math.min(collarBase * scale, d * 0.25);
          const cvX = v.x + rec.dirV.x * col, cvZ = v.z + rec.dirV.z * col;
          const span = Math.hypot(cvX - startX, cvZ - startZ);
          if (!useFull) pts.push({ x: startX, z: startZ });
          for (let s = 1; s < curveSegments; s++) {
            pts.push(evalBezier(
              startX, startZ,
              startX + ex * (span * 0.38), startZ + ez * (span * 0.38),
              cvX + rec.dirV.x * (span * 0.44), cvZ + rec.dirV.z * (span * 0.44),
              cvX, cvZ,
              s / curveSegments
            ));
          }
          pts.push({ x: cvX, z: cvZ });
        }

        pts.push({ x: v.x, z: v.z });

        // Validate point & segment constraints + curb separation against neighboring roads
        let ok = true;
        let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
        for (let i = 0; i < pts.length; i++) {
          const p = pts[i];
          if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
          if (p.z < minZ) minZ = p.z; if (p.z > maxZ) maxZ = p.z;
          if (i > 0 && i < pts.length - 1 && isPointAllowed && !isPointAllowed(p.x, p.z, touchesHwy)) {
            ok = false; break;
          }
        }
        if (ok && isSubSegAllowed) {
          for (let i = 0; i < pts.length - 1; i++) {
            if (!isSubSegAllowed(pts[i].x, pts[i].z, pts[i + 1].x, pts[i + 1].z, halfW, touchesHwy)) {
              ok = false; break;
            }
          }
        }
        if (ok) {
          const near = this.queryActiveEdgesInBox(minX, minZ, maxX, maxZ, halfW + 8.5);
          for (let ni = 0; ni < near.length && ok; ni++) {
            const o = near[ni];
            if (o.id === eid) continue;
            const sharesU = o.u === e.u || o.v === e.u;
            const sharesV = o.u === e.v || o.v === e.v;
            const oa = this.nodes[o.u], ob = this.nodes[o.v];
            const reqSep = halfW + o.halfW + 1.2;
            // At a 90° junction, a point at distance r from the shared node is at distance ~r from the perpendicular sibling edge,
            // so exempt the junction throat radius `reqSep * 1.45 + 2.5` against sibling edges sharing u or v!
            const throatR = reqSep * 1.45 + 2.5;
            for (let si = 0; si < pts.length - 1; si++) {
              const a = pts[si], b = pts[si + 1];
              if (sharesU && (Math.hypot(a.x - u.x, a.z - u.z) < throatR || Math.hypot(b.x - u.x, b.z - u.z) < throatR)) continue;
              if (sharesV && (Math.hypot(a.x - v.x, a.z - v.z) < throatR || Math.hypot(b.x - v.x, b.z - v.z) < throatR)) continue;
              if (segToSegDist(a.x, a.z, b.x, b.z, oa.x, oa.z, ob.x, ob.z) < reqSep) {
                ok = false; break;
              }
            }
          }
        }
        if (ok) {
          builtPts = pts;
          break;
        }
      }

      if (!builtPts || builtPts.length < 3) continue;

      this.deactivateEdge(eid);
      const chainIds = [e.u];
      for (let i = 1; i < builtPts.length - 1; i++) {
        const p = builtPts[i];
        const prevNode = this.nodes[chainIds[chainIds.length - 1]];
        if (Math.hypot(p.x - prevNode.x, p.z - prevNode.z) < 2.2) continue;
        if (Math.hypot(p.x - v.x, p.z - v.z) < 2.2) continue;
        chainIds.push(this._createNodeRaw(p.x, p.z, {
          isOrthoCurve: true,
          stationId: e.stationId
        }).id);
      }
      chainIds.push(e.v);

      for (let i = 0; i < chainIds.length - 1; i++) {
        this._insertRawEdgeUnchecked(chainIds[i], chainIds[i + 1], e.isArterial, e.kind, e.stationId);
      }
      curvedCount++;
    }

    return curvedCount;
  }

  /**
   * Smoothly rounds degree-2 sharp bends into natural Quadratic Bezier circular-arc street curves
   * before exportNetwork() so both roads and adjacent building frontages curve organically.
   */
  filletSharpBends({ minTurnDeg = 12, arcSegments = 3, isPointAllowed = null } = {}) {
    const maxInteriorRad = ((180 - minTurnDeg) * Math.PI) / 180;
    const origNodeCount = this.nodes.length;
    let filleted = 0;

    for (let vid = 0; vid < origNodeCount; vid++) {
      const v = this.nodes[vid];
      if (v.isOrthoCurve || v.adj.size !== 2) continue;
      const [eid1, eid2] = [...v.adj];
      const e1 = this.edges[eid1];
      const e2 = this.edges[eid2];
      if (!e1 || !e2 || !e1.active || !e2.active) continue;

      const uid = e1.u === vid ? e1.v : e1.u;
      const wid = e2.u === vid ? e2.v : e2.u;
      if (uid === wid) continue;
      const u = this.nodes[uid];
      const w = this.nodes[wid];

      const dx1 = u.x - v.x, dz1 = u.z - v.z;
      const dx2 = w.x - v.x, dz2 = w.z - v.z;
      const l1 = Math.hypot(dx1, dz1);
      const l2 = Math.hypot(dx2, dz2);
      if (l1 < 6.5 || l2 < 6.5) continue;

      const ang = rayAngleBetween(dx1, dz1, dx2, dz2);
      if (ang > maxInteriorRad) continue;

      const isArt = Boolean(e1.isArterial || e2.isArterial);
      const maxSetback = v.isPlazaLoop ? 11.5 : isArt ? 24.0 : 16.5;
      const d1 = Math.min(l1 * 0.38, maxSetback);
      const d2 = Math.min(l2 * 0.38, maxSetback);
      if (d1 < 2.6 || d2 < 2.6) continue;

      const ax = v.x + (dx1 / l1) * d1;
      const az = v.z + (dz1 / l1) * d1;
      const bx = v.x + (dx2 / l2) * d2;
      const bz = v.z + (dz2 / l2) * d2;

      const arcPts = [];
      let validArc = true;
      for (let s = 0; s <= arcSegments; s++) {
        const t = s / arcSegments;
        const omt = 1 - t;
        const px = omt * omt * ax + 2 * omt * t * v.x + t * t * bx;
        const pz = omt * omt * az + 2 * omt * t * v.z + t * t * bz;
        if (s > 0 && s < arcSegments && isPointAllowed && !isPointAllowed(px, pz)) {
          validArc = false;
          break;
        }
        arcPts.push({ x: px, z: pz });
      }
      if (!validArc) continue;

      // Ensure the rounded curve maintains clean curb separation from unrelated neighboring streets
      const halfW = this._halfW(isArt);
      const minX = Math.min(ax, bx, v.x), maxX = Math.max(ax, bx, v.x);
      const minZ = Math.min(az, bz, v.z), maxZ = Math.max(az, bz, v.z);
      const near = this.queryActiveEdgesInBox(minX, minZ, maxX, maxZ, halfW + 9.0);
      for (let i = 0; i < near.length && validArc; i++) {
        const o = near[i];
        if (o.id === eid1 || o.id === eid2 || o.u === vid || o.v === vid) continue;
        const oa = this.nodes[o.u], ob = this.nodes[o.v];
        for (let s = 0; s < arcPts.length - 1; s++) {
          if (segToSegDist(arcPts[s].x, arcPts[s].z, arcPts[s + 1].x, arcPts[s + 1].z, oa.x, oa.z, ob.x, ob.z) < halfW + o.halfW + 2.4) {
            validArc = false;
            break;
          }
        }
      }
      if (!validArc) continue;

      const meta = {
        isPlazaLoop: Boolean(v.isPlazaLoop || e1.kind === 'station_loop' || e2.kind === 'station_loop'),
        stationId: v.stationId ?? e1.stationId ?? e2.stationId ?? null
      };
      const arcKind = (e1.kind === 'station_loop' || e2.kind === 'station_loop') ? 'station_loop' : e1.kind;
      this.deactivateEdge(eid1);
      this.deactivateEdge(eid2);

      const chainIds = [uid];
      for (let s = 0; s < arcPts.length; s++) {
        const p = arcPts[s];
        if (s === 0 && Math.hypot(p.x - u.x, p.z - u.z) < 3.2) continue;
        if (s === arcPts.length - 1 && Math.hypot(p.x - w.x, p.z - w.z) < 3.2) continue;
        chainIds.push(this._createNodeRaw(p.x, p.z, meta).id);
      }
      chainIds.push(wid);

      for (let s = 0; s < chainIds.length - 1; s++) {
        const segArt = s === 0 ? e1.isArterial : s === chainIds.length - 2 ? e2.isArterial : isArt;
        const segKind = s === 0 ? e1.kind : s === chainIds.length - 2 ? e2.kind : arcKind;
        this._insertRawEdgeUnchecked(chainIds[s], chainIds[s + 1], segArt, segKind, meta.stationId);
      }
      filleted++;
    }
    return filleted;
  }

  exportNetwork(allTodNodes = []) {
    const avenues = [];
    const localStreets = [];
    const allSegments = [];

    for (let i = 0; i < this.edges.length; i++) {
      const e = this.edges[i];
      if (!e.active) continue;
      const a = this.nodes[e.u];
      const b = this.nodes[e.v];
      const seg = {
        x0: a.x,
        z0: a.z,
        x1: b.x,
        z1: b.z,
        u: e.u,
        v: e.v,
        isArterial: e.isArterial,
        halfW: e.halfW,
        kind: e.kind,
        stationId: e.stationId
      };
      (e.isArterial ? avenues : localStreets).push(seg);
      allSegments.push(seg);
    }

    const { nodeComp, components } = this.computeComponents();
    let activeNodes = 0;
    let deadEndNodes = 0;
    const loopNodesByStation = new Map();

    for (let i = 0; i < this.nodes.length; i++) {
      const gn = this.nodes[i];
      const deg = gn.adj.size;
      if (deg > 0) {
        activeNodes++;
        if (deg === 1) deadEndNodes++;
        if (gn.isPlazaLoop && gn.stationId) {
          let list = loopNodesByStation.get(gn.stationId);
          if (!list) {
            list = [];
            loopNodesByStation.set(gn.stationId, list);
          }
          list.push(gn.id);
        }
      }
    }

    const stationCompMap = new Map();
    let stationsWithPlazaLoop = 0;
    let stationsUnifiedPlazaLoop = 0;
    for (const nd of allTodNodes) {
      const targetId = nd.sharedPlazaId || nd.id;
      const lNodes = loopNodesByStation.get(targetId);
      if (lNodes && lNodes.length > 0) {
        stationsWithPlazaLoop++;
        const c0 = nodeComp[lNodes[0]];
        stationCompMap.set(nd.id, c0);
        if (lNodes.every((id) => nodeComp[id] === c0 && this.nodes[id].adj.size >= 2)) {
          stationsUnifiedPlazaLoop++;
        }
      }
    }

    return {
      avenues,
      localStreets,
      allSegments,
      stationCompMap,
      topologyReport: {
        activeNodes,
        activeEdges: allSegments.length,
        deadEndNodes,
        deadEndPct: activeNodes > 0 ? +((deadEndNodes / activeNodes) * 100).toFixed(2) : 0,
        componentCount: components.length,
        largestComponentEdges: components.reduce((m, c) => Math.max(m, c.edgeCount), 0),
        stationsTotal: allTodNodes.length,
        stationsWithPlazaLoop,
        stationsUnifiedPlazaLoop
      }
    };
  }
}
