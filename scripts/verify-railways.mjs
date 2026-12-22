import { TerrainSystem } from '../src/core/terrain.js';
import { RailwayAutoPlanner } from '../src/core/planner.js';
import { UrbanRailPlanner } from '../src/core/metro.js';
import { applyUrbanViaductsAndGradeSeparation } from '../src/core/gradeSeparation.js';
import { TrainSimulator } from '../src/core/trains.js';
import { UrbanWorldGenerator } from '../src/core/urban.js';
import { buildUnifiedPlanarRoadGeometries } from '../src/scene/roadNetworkMesh.js';
import { buildMultiTrackStationComplexGeometry } from '../src/scene/archGeometries.js';
import { TrackDetailChunkSystem } from '../src/scene/trackDetails.js';

const CASES = [
  { seed: 202618, policy: 'auto', preset: 'bay_mountain' },
  { seed: 100001, policy: 'auto', preset: 'bay_mountain' },
  { seed: 333333, policy: 'quad_focus', preset: 'strait_basin' },
  { seed: 555555, policy: 'double_focus', preset: 'peninsula_range' },
  { seed: 777777, policy: 'single_focus', preset: 'bay_mountain' },
  { seed: 888888, policy: 'auto', preset: 'peninsula_range' }
];

let totalFailures = 0;

function runAuditCase(cfg) {
  const failures = [];
  const terrain = new TerrainSystem({
    widthKm: 80,
    heightKm: 50,
    seed: cfg.seed,
    preset: cfg.preset,
    mountainScale: 1.0
  });
  const planner = new RailwayAutoPlanner(terrain);
  const urbanRailPlanner = new UrbanRailPlanner(terrain);
  const stations = terrain.generateStations(12);
  const res = planner.planNetwork(stations, {
    trackPolicy: cfg.policy,
    tunnelPreference: 1.0,
    networkDensity: 'balanced'
  });
  const lines = res.lines;
  const urbanRailData = urbanRailPlanner.planAllCities(stations, lines);
  applyUrbanViaductsAndGradeSeparation(terrain, stations, lines, urbanRailData);

  const sim = new TrainSimulator();
  sim.buildFleet(lines, urbanRailData.urbanLines);

  // 1. Check station endpoint elevation & position continuity across all intercity lines
  const stationEndpoints = new Map();
  for (const l of lines) {
    const s0 = l.stakes[0];
    const sEnd = l.stakes[l.stakes.length - 1];
    for (const [st, stake, sign] of [
      [l.fromStation, s0, l.throatSignA],
      [l.toStation, sEnd, l.throatSignB]
    ]) {
      if (!stationEndpoints.has(st.id)) stationEndpoints.set(st.id, []);
      stationEndpoints.get(st.id).push({
        lineName: l.name,
        tc: l.trackSpec.trackCount,
        sign,
        x: stake.x,
        z: stake.z,
        y: stake.designY,
        struct: stake.struct
      });
    }
  }

  for (const [stId, eps] of stationEndpoints) {
    const st = stations.find(s => s.id === stId);
    const ys = eps.map(e => e.y);
    const ySpan = Math.max(...ys) - Math.min(...ys);
    if (ySpan > 0.15) {
      failures.push(
        `[STATION_Y_STEP] ${st.name}: max-min=${ySpan.toFixed(2)}m (${eps.map(e => `${e.lineName}:${e.y.toFixed(1)}`).join(', ')})`
      );
    }
    for (const e of eps) {
      const d = Math.hypot(e.x - st.x, e.z - st.z);
      if (d > 1.0) {
        failures.push(`[STATION_XY_GAP] ${st.name} ${e.lineName}: gap=${d.toFixed(2)}m`);
      }
    }
  }

  // 2. Check render-clip continuity (s0/s1 & b0/b1 vs throat turnout ranges)
  for (const l of lines) {
    const stakes = l.stakes;
    const totalM = stakes[stakes.length - 1].distM;
    const tc = l.trackSpec.trackCount;
    if (tc === 1 && totalM > 800) {
      const dOuterStart = Math.max(305, stakes[4].distM + 4);
      const dOuterEnd = Math.max(305, totalM - stakes[stakes.length - 5].distM + 4);
      if (stakes[4].distM > dOuterStart + 0.1) {
        failures.push(`[SINGLE_CLIP_GAP] ${l.name}: stakes[4].distM=${stakes[4].distM.toFixed(1)}m > ${dOuterStart.toFixed(1)}m`);
      }
      const tailDist = totalM - stakes[stakes.length - 5].distM;
      if (tailDist > dOuterEnd + 0.1) {
        failures.push(`[SINGLE_CLIP_GAP] ${l.name}: tail=${tailDist.toFixed(1)}m > ${dOuterEnd.toFixed(1)}m`);
      }
    }
    if (tc === 4 && totalM > 1100) {
      if (stakes[5].distM > 381) {
        failures.push(`[QUAD_CLIP_GAP] ${l.name}: stakes[5].distM=${stakes[5].distM.toFixed(1)}m > 380m`);
      }
      const tailDist = totalM - stakes[stakes.length - 6].distM;
      if (tailDist > 381) {
        failures.push(`[QUAD_CLIP_GAP] ${l.name}: tail=${tailDist.toFixed(1)}m > 380m`);
      }
    }
  }

  // 3. Check every train across every leg junction (both directions!)
  const seenJumps = new Set();
  for (const tr of sim.trains) {
    if (tr.isUrban || !tr.route) continue;
    const route = tr.route;
    for (let i = 0; i < route.legs.length - 1; i++) {
      const legA = route.legs[i];
      const legB = route.legs[i + 1];
      const sBound = legA.endS;
      for (const testDir of [1, -1]) {
        const savedDir = tr.routeDir;
        tr.routeDir = testDir;
        const pA = sim.sampleRouteRailPoint(tr, sBound - 0.5, 0.045, 0.01);
        const pB = sim.sampleRouteRailPoint(tr, sBound + 0.5, 0.045, 0.01);
        tr.routeDir = savedDir;

        const dLane = Math.abs(pB.routeLane - pA.routeLane);
        const dPos = Math.hypot(pB.wx - pA.wx, pB.wz - pA.wz);
        const dY = Math.abs(pB.designY - pA.designY);
        if (dLane > 0.05 || dPos > 0.025 || dY > 0.15) {
          const key = `${legA.endStation.name}|${legA.line.id}|${legB.line.id}|${tr.cls.code}|${testDir}`;
          if (!seenJumps.has(key)) {
            seenJumps.add(key);
            failures.push(
              `[TRAIN_JUMP] ${tr.trainNo}(${tr.cls.code},dir=${testDir}) @ ${legA.endStation.name} (${legA.line.name}[tc=${legA.trackCount}] -> ${legB.line.name}[tc=${legB.trackCount}]): lane ${pA.routeLane.toFixed(2)}->${pB.routeLane.toFixed(2)}, dPos=${dPos.toFixed(4)}, dY=${dY.toFixed(2)}m`
            );
          }
        }
      }
    }
  }

  // 4. Check urban rail continuity (loop closure & branch junction)
  for (const ul of urbanRailData.urbanLines) {
    const stakes = ul.stakes;
    if (!stakes || stakes.length < 2) continue;
    if (ul.isLoop) {
      const a = stakes[0], b = stakes[stakes.length - 1];
      const d = Math.hypot(a.x - b.x, a.z - b.z);
      const dy = Math.abs(a.designY - b.designY);
      if (d > 2.0 || dy > 0.5) {
        failures.push(`[URBAN_LOOP_GAP] ${ul.name}: d=${d.toFixed(2)}m, dy=${dy.toFixed(2)}m`);
      }
    }
    if (ul.isBranch && ul.parentLineId) {
      const parent = urbanRailData.urbanLines.find(p => p.id === ul.parentLineId);
      if (parent && parent.stakes?.length >= 2) {
        const distToParentPolyline = pt => {
          let bestD = Infinity, bestDy = 0;
          for (let pi = 0; pi < parent.stakes.length - 1; pi++) {
            const a = parent.stakes[pi], b = parent.stakes[pi + 1];
            const vx = b.x - a.x, vz = b.z - a.z;
            const len2 = vx * vx + vz * vz || 1;
            const t = Math.max(0, Math.min(1, ((pt.x - a.x) * vx + (pt.z - a.z) * vz) / len2));
            const px = a.x + vx * t, pz = a.z + vz * t, py = a.designY + (b.designY - a.designY) * t;
            const d = Math.hypot(px - pt.x, pz - pt.z);
            if (d < bestD) {
              bestD = d;
              bestDy = Math.abs(py - pt.designY);
            }
          }
          return { bestD, bestDy };
        };
        const hitStart = distToParentPolyline(stakes[0]);
        const hitEnd = distToParentPolyline(stakes[stakes.length - 1]);
        const best = hitEnd.bestD < hitStart.bestD ? hitEnd : hitStart;
        if (best.bestD > 3.0 || best.bestDy > 0.5) {
          failures.push(`[URBAN_BRANCH_GAP] ${ul.name}: d=${best.bestD.toFixed(2)}m, dy=${best.bestDy.toFixed(2)}m`);
        }
      }
    }
  }

  // 5. Strict 3D Track-to-Track Overlap Audit (6m+ physical width per track, >= 6.4m vertical clearance if overlapping)
  const segDist2D = (ax, az, bx, bz, cx, cz, dx, dz) => {
    const ux = bx - ax, uz = bz - az, vx = dx - cx, vz = dz - cz;
    const wx = ax - cx, wz = az - cz;
    const a = ux * ux + uz * uz, b = ux * vx + uz * vz, c = vx * vx + vz * vz;
    const d = ux * wx + uz * wz, e = vx * wx + vz * wz;
    const D = a * c - b * b;
    let sc, sN, sD = D, tc, tN, tD = D;
    if (D < 1e-8) { sN = 0; sD = 1; tN = e; tD = c; }
    else {
      sN = b * e - c * d; tN = a * e - b * d;
      if (sN < 0) { sN = 0; tN = e; tD = c; }
      else if (sN > sD) { sN = sD; tN = e + b; tD = c; }
    }
    if (tN < 0) {
      tN = 0;
      if (-d < 0) sN = 0;
      else if (-d > a) sN = sD;
      else { sN = -d; sD = a; }
    } else if (tN > tD) {
      tN = tD;
      if (-d + b < 0) sN = 0;
      else if (-d + b > a) sN = sD;
      else { sN = -d + b; sD = a; }
    }
    sc = Math.abs(sN) < 1e-8 ? 0 : sN / sD;
    tc = Math.abs(tN) < 1e-8 ? 0 : tN / tD;
    const dpx = wx + sc * ux - tc * vx;
    const dpz = wz + sc * uz - tc * vz;
    return { dist: Math.hypot(dpx, dpz), sc, tc };
  };

  const allCorridors = [];
  for (const l of lines) {
    const tc = l.trackSpec?.trackCount || 2;
    allCorridors.push({
      id: l.id,
      name: l.name,
      kind: 'intercity',
      halfW: tc === 4 ? 12.5 : tc === 2 ? 6.5 : 3.5,
      fromId: l.fromStation?.id,
      toId: l.toStation?.id,
      stakes: l.stakes
    });
  }
  for (const ul of urbanRailData.urbanLines) {
    allCorridors.push({
      id: ul.id,
      name: ul.name,
      kind: ul.spec?.code || 'urban_metro',
      halfW: (ul.trackCount || 2) >= 2 ? 6.2 : 3.5,
      isBranch: Boolean(ul.isBranch),
      parentLineId: ul.parentLineId || null,
      junctionX: ul.junctionX ?? ul.stakes[0]?.x ?? 0,
      junctionZ: ul.junctionZ ?? ul.stakes[0]?.z ?? 0,
      stakes: ul.stakes
    });
  }
  for (const c of allCorridors) {
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const s of c.stakes) {
      if (s.x < minX) minX = s.x; if (s.x > maxX) maxX = s.x;
      if (s.z < minZ) minZ = s.z; if (s.z > maxZ) maxZ = s.z;
    }
    c.bbox = { minX, maxX, minZ, maxZ };
  }

  for (let i = 0; i < allCorridors.length; i++) {
    const cA = allCorridors[i];
    for (let j = i + 1; j < allCorridors.length; j++) {
      const cB = allCorridors[j];
      const needSep = cA.halfW + cB.halfW;
      if (
        cA.bbox.maxX + needSep < cB.bbox.minX || cB.bbox.maxX + needSep < cA.bbox.minX ||
        cA.bbox.maxZ + needSep < cB.bbox.minZ || cB.bbox.maxZ + needSep < cA.bbox.minZ
      ) continue;

      let hits = 0, worstD = needSep, worstDy = 99;
      for (let a = 0; a < cA.stakes.length - 1; a++) {
        const sA0 = cA.stakes[a], sA1 = cA.stakes[a + 1];
        if (sA0.struct === 'tunnel' && sA1.struct === 'tunnel') continue;
        const aMinX = Math.min(sA0.x, sA1.x) - needSep, aMaxX = Math.max(sA0.x, sA1.x) + needSep;
        const aMinZ = Math.min(sA0.z, sA1.z) - needSep, aMaxZ = Math.max(sA0.z, sA1.z) + needSep;
        for (let b = 0; b < cB.stakes.length - 1; b++) {
          const sB0 = cB.stakes[b], sB1 = cB.stakes[b + 1];
          if (sB0.struct === 'tunnel' && sB1.struct === 'tunnel') continue;
          if (Math.max(sB0.x, sB1.x) < aMinX || Math.min(sB0.x, sB1.x) > aMaxX ||
              Math.max(sB0.z, sB1.z) < aMinZ || Math.min(sB0.z, sB1.z) > aMaxZ) continue;
          const res = segDist2D(sA0.x, sA0.z, sA1.x, sA1.z, sB0.x, sB0.z, sB1.x, sB1.z);
          if (res.dist >= needSep - 0.1) continue;
          const cx = sA0.x + (sA1.x - sA0.x) * res.sc;
          const cz = sA0.z + (sA1.z - sA0.z) * res.sc;

          // Ignore shared station yards (155m) and branch junctions (125m)
          let ignored = false;
          if (cA.kind === 'intercity' && cB.kind === 'intercity') {
            for (const sid of [cA.fromId, cA.toId]) {
              if (sid && (sid === cB.fromId || sid === cB.toId)) {
                const st = stations.find(s => s.id === sid);
                if (st && Math.hypot(cx - st.x, cz - st.z) < 158) { ignored = true; break; }
              }
            }
          }
          if (!ignored && cA.isBranch && cA.parentLineId === cB.id && Math.hypot(cx - cA.junctionX, cz - cA.junctionZ) < 168) ignored = true;
          if (!ignored && cB.isBranch && cB.parentLineId === cA.id && Math.hypot(cx - cB.junctionX, cz - cB.junctionZ) < 168) ignored = true;
          if (!ignored && cA.isBranch && cB.isBranch && cA.parentLineId && cA.parentLineId === cB.parentLineId &&
              Math.hypot(cA.junctionX - cB.junctionX, cA.junctionZ - cB.junctionZ) < 35 &&
              Math.hypot(cx - cA.junctionX, cz - cA.junctionZ) < 120) ignored = true;
          // All rail crossings (including tram x tram) must be strictly grade-separated!
          if (ignored) continue;

          const yA = sA0.designY + (sA1.designY - sA0.designY) * res.sc;
          const yB = sB0.designY + (sB1.designY - sB0.designY) * res.tc;
          const dy = Math.abs(yA - yB);
          if (dy < 6.4) {
            hits++;
            if (res.dist < worstD) { worstD = res.dist; worstDy = dy; }
          }
        }
      }
      if (hits > 0) {
        failures.push(
          `[TRACK_3D_OVERLAP] ${cA.name}(${cA.kind}) <-> ${cB.name}(${cB.kind}): hits=${hits}, d=${worstD.toFixed(1)}m(need>=${needSep.toFixed(1)}m), dy=${worstDy.toFixed(1)}m`
        );
      }
    }
  }

  // 6. Verify Passing-Station Platform & Canopy Physical Clearance against Outer Track (±1.5) & Train Body
  const REAL_TRACK_SPACING_M = 4.6;
  const OUTER_TRACK_CENTER_M = 1.5 * REAL_TRACK_SPACING_M; // 6.90m
  const TRAIN_BODY_OUTER_M = OUTER_TRACK_CENTER_M + 1.55;  // 8.45m
  const PLAT_CENTER_M = 2.48 * REAL_TRACK_SPACING_M;       // 11.408m
  const PLAT_INNER_M = PLAT_CENTER_M - 2.20;               // 9.208m
  const CANOPY_INNER_M = PLAT_CENTER_M - 1.90;             // 9.508m
  if (PLAT_INNER_M < TRAIN_BODY_OUTER_M + 0.45) {
    failures.push(`[PLATFORM_ENCROACHMENT] platInner=${PLAT_INNER_M.toFixed(2)}m < trainOuter+0.45=${(TRAIN_BODY_OUTER_M + 0.45).toFixed(2)}m`);
  }
  if (CANOPY_INNER_M < TRAIN_BODY_OUTER_M + 0.60) {
    failures.push(`[CANOPY_ENCROACHMENT] canopyInner=${CANOPY_INNER_M.toFixed(2)}m < trainOuter+0.60=${(TRAIN_BODY_OUTER_M + 0.60).toFixed(2)}m`);
  }

  // 7–10. Automated 3D Road Intersection, Curb-Intrusion, 3D Triangle Z-Fighting & Building Proportion Audit
  const urbanGen = new UrbanWorldGenerator(terrain);
  const urbanData = urbanGen.generate(stations, lines, urbanRailData);

  // Audit building H:W proportions (routine <= 3.0, peak < 4.0)
  for (const b of (urbanData.buildings || [])) {
    if (b.category === 'pier') continue;
    const ratio = b.h / Math.max(1, Math.min(b.w, b.d));
    const lim = b.isLandmarkPeak ? 3.99 : 3.01;
    if (ratio > lim) {
      failures.push(`[BLDG_RATIO] (${b.x.toFixed(0)},${b.z.toFixed(0)}) shape=${b.shape} ratio=${ratio.toFixed(2)} > ${lim}`);
    }
  }

  // Collect ground highway segments (matching RailwayScene: skip water/elevated bridge spans, tag bridge abutments)
  const hwyGroundSegs = [];
  for (const hwy of (urbanData.highways || [])) {
    const pts = hwy.points || [];
    for (let i = 0; i < pts.length - 1; i++) {
      if (pts[i].isBridge && pts[i + 1].isBridge) continue;
      const keepEnd0 = i > 0 && Boolean(pts[i - 1].isBridge && pts[i].isBridge);
      const keepEnd1 = i + 2 < pts.length && Boolean(pts[i + 1].isBridge && pts[i + 2].isBridge);
      hwyGroundSegs.push({ x0: pts[i].x, z0: pts[i].z, x1: pts[i + 1].x, z1: pts[i + 1].z, tier: 3.0, keepEnd0, keepEnd1 });
    }
  }

  // Polygon clipping helper (Sutherland-Hodgman 2D XZ intersection area in m^2)
  const polyArea2D = (pts) => {
    if (pts.length < 3) return 0;
    let a = 0;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i], q = pts[(i + 1) % pts.length];
      a += p[0] * q[1] - q[0] * p[1];
    }
    return Math.abs(a) * 0.5;
  };
  const clipPolyAgainstHalfPlane = (poly, ax, az, bx, bz) => {
    const out = [];
    const ex = bx - ax, ez = bz - az;
    const inside = (p) => ex * (p[1] - az) - ez * (p[0] - ax) >= -1e-7;
    for (let i = 0; i < poly.length; i++) {
      const cur = poly[i], prv = poly[(i + poly.length - 1) % poly.length];
      const curIn = inside(cur), prvIn = inside(prv);
      if (curIn !== prvIn) {
        const dx = cur[0] - prv[0], dz = cur[1] - prv[1];
        const denom = ex * dz - ez * dx;
        const t = Math.abs(denom) > 1e-12 ? ((ax - prv[0]) * ez - (az - prv[1]) * ex) / (-denom) : 0.5;
        out.push([prv[0] + dx * t, prv[1] + dz * t]);
      }
      if (curIn) out.push(cur);
    }
    return out;
  };
  const convexPolyOverlapAreaM2 = (polyA, polyB) => {
    let sArea = 0;
    for (let i = 0; i < polyB.length; i++) {
      const p = polyB[i], q = polyB[(i + 1) % polyB.length];
      sArea += p[0] * q[1] - q[0] * p[1];
    }
    if (Math.abs(sArea) < 1e-6) return 0;
    const clipB = sArea > 0 ? polyB : [...polyB].reverse();
    let res = polyA;
    for (let i = 0; i < clipB.length && res.length >= 3; i++) {
      const a = clipB[i], b = clipB[(i + 1) % clipB.length];
      res = clipPolyAgainstHalfPlane(res, a[0], a[1], b[0], b[1]);
    }
    return polyArea2D(res);
  };

  // Select top 3 major urban chunks in this seed (primary city hubs & transfer stations)
  const hubStations = [...stations]
    .sort((a, b) => (b.ridershipWan || 0) - (a.ridershipWan || 0))
    .slice(0, 3);
  const auditedChunks = new Set();
  const CHUNK_M = 5000;

  for (const hSt of hubStations) {
    const cx = Math.floor(hSt.x / CHUNK_M);
    const cz = Math.floor(hSt.z / CHUNK_M);
    const cKey = `${cx},${cz}`;
    if (auditedChunks.has(cKey)) continue;
    auditedChunks.add(cKey);

    const minXM = cx * CHUNK_M, maxXM = minXM + CHUNK_M;
    const minZM = cz * CHUNK_M, maxZM = minZM + CHUNK_M;
    const haloM = 200;

    const roadState = urbanData.ensureChunkRoads(cx, cz, CHUNK_M);
    const bldgState = urbanData.ensureChunkBuildingsAndTrees(cx, cz, CHUNK_M);
    const haloLocals = (roadState.haloLocalStreets || roadState.localStreets || []).map(s => ({
      x0: s.x0, z0: s.z0, x1: s.x1, z1: s.z1, tier: 1.0
    }));
    const macroInBox = [];
    for (const av of (urbanData.avenues || [])) {
      if (Math.max(av.x0, av.x1) < minXM - haloM || Math.min(av.x0, av.x1) > maxXM + haloM ||
          Math.max(av.z0, av.z1) < minZM - haloM || Math.min(av.z0, av.z1) > maxZM + haloM) continue;
      macroInBox.push({ x0: av.x0, z0: av.z0, x1: av.x1, z1: av.z1, tier: 2.0 });
    }
    for (const hw of hwyGroundSegs) {
      if (Math.max(hw.x0, hw.x1) < minXM - haloM || Math.min(hw.x0, hw.x1) > maxXM + haloM ||
          Math.max(hw.z0, hw.z1) < minZM - haloM || Math.min(hw.z0, hw.z1) > maxZM + haloM) continue;
      macroInBox.push(hw);
    }

    const built = buildUnifiedPlanarRoadGeometries({
      segments: [...macroInBox, ...haloLocals],
      clipBox: { minX: minXM, minZ: minZM, maxX: maxXM, maxZ: maxZM },
      worldScale: 0.01,
      evalRoadYFn: (ux, uz) => Math.max(0.005, terrain.sampleElevationWorld(ux * 100, uz * 100) * 0.0128) + 0.018
    });

    // Check 7: Verify planar graph has 0 unsplit interior edge crossings inside chunk
    const activeEdges = built.graph.edges.filter(e => e.active);
    const gNodes = built.graph.nodes;
    let unsplitCrossCount = 0;
    for (let i = 0; i < activeEdges.length; i++) {
      const eA = activeEdges[i];
      const a0 = gNodes[eA.u], a1 = gNodes[eA.v];
      const mxA = (a0.x + a1.x) * 0.5, mzA = (a0.z + a1.z) * 0.5;
      if (mxA < minXM || mxA >= maxXM || mzA < minZM || mzA >= maxZM) continue;
      const minXA = Math.min(a0.x, a1.x), maxXA = Math.max(a0.x, a1.x);
      const minZA = Math.min(a0.z, a1.z), maxZA = Math.max(a0.z, a1.z);
      for (let j = i + 1; j < activeEdges.length; j++) {
        const eB = activeEdges[j];
        if (eA.u === eB.u || eA.u === eB.v || eA.v === eB.u || eA.v === eB.v) continue;
        const b0 = gNodes[eB.u], b1 = gNodes[eB.v];
        if (Math.max(b0.x, b1.x) < minXA || Math.min(b0.x, b1.x) > maxXA ||
            Math.max(b0.z, b1.z) < minZA || Math.min(b0.z, b1.z) > maxZA) continue;
        const rx = a1.x - a0.x, rz = a1.z - a0.z, sx = b1.x - b0.x, sz = b1.z - b0.z;
        const denom = rx * sz - rz * sx;
        if (Math.abs(denom) > 1e-5) {
          const qpx = b0.x - a0.x, qpz = b0.z - a0.z;
          const t = (qpx * sz - qpz * sx) / denom;
          const u = (qpx * rz - qpz * rx) / denom;
          if (t > 0.02 && t < 0.98 && u > 0.02 && u < 0.98) {
            unsplitCrossCount++;
          }
        }
      }
    }
    if (unsplitCrossCount > 0) {
      failures.push(`[ROAD_UNSPLIT_CROSSING] chunk(${cx},${cz}) near ${hSt.name}: ${unsplitCrossCount} unsplit road crossings`);
    }

    // Extract all 3D triangles (converted back to meters) across sidewalk, arterial asphalt & local asphalt
    const tris = [];
    const swTris = [];
    const asphTris = [];
    const extractTris = (geo, kind) => {
      if (!geo) return;
      const pos = geo.getAttribute('position').array;
      const idx = geo.getIndex().array;
      for (let i = 0; i < idx.length; i += 3) {
        const i0 = idx[i] * 3, i1 = idx[i + 1] * 3, i2 = idx[i + 2] * 3;
        const p0 = [pos[i0] * 100, pos[i0 + 2] * 100];
        const p1 = [pos[i1] * 100, pos[i1 + 2] * 100];
        const p2 = [pos[i2] * 100, pos[i2 + 2] * 100];
        const area = polyArea2D([p0, p1, p2]);
        if (area < 0.01) continue;
        const yAvgM = ((pos[i0 + 1] + pos[i1 + 1] + pos[i2 + 1]) / 3) * 100;
        const tObj = {
          kind,
          pts: [p0, p1, p2],
          yM: yAvgM,
          minX: Math.min(p0[0], p1[0], p2[0]),
          maxX: Math.max(p0[0], p1[0], p2[0]),
          minZ: Math.min(p0[1], p1[1], p2[1]),
          maxZ: Math.max(p0[1], p1[1], p2[1])
        };
        tris.push(tObj);
        if (kind === 'sidewalk') swTris.push(tObj);
        else asphTris.push(tObj);
      }
    };
    extractTris(built.sidewalkGeo, 'sidewalk');
    extractTris(built.arterialAsphaltGeo, 'arterial');
    extractTris(built.localAsphaltGeo, 'local');

    // Spatial hash over 3D road & sidewalk triangles (12m cells)
    const TCELL = 12.0;
    const tGrid = new Map();
    const swGrid = new Map();
    const asphGrid = new Map();
    const packCell = (c, r) => ((c + 32768) << 16) | ((r + 32768) & 0xffff);
    for (let ti = 0; ti < tris.length; ti++) {
      const t = tris[ti];
      const c0 = Math.floor(t.minX / TCELL), c1 = Math.floor(t.maxX / TCELL);
      const r0 = Math.floor(t.minZ / TCELL), r1 = Math.floor(t.maxZ / TCELL);
      for (let c = c0; c <= c1; c++) {
        for (let r = r0; r <= r1; r++) {
          const k = packCell(c, r);
          let bkt = tGrid.get(k);
          if (!bkt) { bkt = []; tGrid.set(k, bkt); }
          bkt.push(ti);
        }
      }
    }
    for (let si = 0; si < swTris.length; si++) {
      const t = swTris[si];
      const c0 = Math.floor(t.minX / TCELL), c1 = Math.floor(t.maxX / TCELL);
      const r0 = Math.floor(t.minZ / TCELL), r1 = Math.floor(t.maxZ / TCELL);
      for (let c = c0; c <= c1; c++) {
        for (let r = r0; r <= r1; r++) {
          const k = packCell(c, r);
          let bkt = swGrid.get(k);
          if (!bkt) { bkt = []; swGrid.set(k, bkt); }
          bkt.push(si);
        }
      }
    }
    for (let ai = 0; ai < asphTris.length; ai++) {
      const t = asphTris[ai];
      const c0 = Math.floor(t.minX / TCELL), c1 = Math.floor(t.maxX / TCELL);
      const r0 = Math.floor(t.minZ / TCELL), r1 = Math.floor(t.maxZ / TCELL);
      for (let c = c0; c <= c1; c++) {
        for (let r = r0; r <= r1; r++) {
          const k = packCell(c, r);
          let bkt = asphGrid.get(k);
          if (!bkt) { bkt = []; asphGrid.set(k, bkt); }
          bkt.push(ai);
        }
      }
    }

    // Check 8: Verify ZERO sidewalk curbs intrude across any connected intersection carriageway mouth or circular bend!
    let curbMouthIntrusions = 0;
    let sampleCurbLoc = '';
    const swStamp = new Int32Array(swTris.length);
    let curSwStamp = 1;
    const testCarriagewayBoxClearOfSidewalks = (boxPoly, locX, locZ) => {
      const pMinX = Math.min(boxPoly[0][0], boxPoly[1][0], boxPoly[2][0], boxPoly[3][0]);
      const pMaxX = Math.max(boxPoly[0][0], boxPoly[1][0], boxPoly[2][0], boxPoly[3][0]);
      const pMinZ = Math.min(boxPoly[0][1], boxPoly[1][1], boxPoly[2][1], boxPoly[3][1]);
      const pMaxZ = Math.max(boxPoly[0][1], boxPoly[1][1], boxPoly[2][1], boxPoly[3][1]);
      curSwStamp++;
      for (let c = Math.floor(pMinX / TCELL); c <= Math.floor(pMaxX / TCELL); c++) {
        for (let r = Math.floor(pMinZ / TCELL); r <= Math.floor(pMaxZ / TCELL); r++) {
          const bkt = swGrid.get(packCell(c, r));
          if (!bkt) continue;
          for (const si of bkt) {
            if (swStamp[si] === curSwStamp) continue;
            swStamp[si] = curSwStamp;
            const sw = swTris[si];
            if (sw.maxX < pMinX || sw.minX > pMaxX || sw.maxZ < pMinZ || sw.minZ > pMaxZ) continue;
            const ov = convexPolyOverlapAreaM2(sw.pts, boxPoly);
            if (ov > 0.12) {
              curbMouthIntrusions++;
              if (!sampleCurbLoc) sampleCurbLoc = `(${locX.toFixed(1)},${locZ.toFixed(1)}) ov=${ov.toFixed(2)}m2`;
            }
          }
        }
      }
    };

    for (const nd of gNodes) {
      if (!nd.active || !nd.sortedArms || nd.sortedArms.length < 2) continue;
      if (nd.x < minXM || nd.x >= maxXM || nd.z < minZM || nd.z >= maxZM) continue;
      if (nd.sortedArms.length >= 3) {
        for (const arm of nd.sortedArms) {
          const reach = Math.min(arm.edge.len * 0.92, Math.max(1.8, arm.trim + 1.0));
          const wTest = Math.max(1.2, arm.asphW * 0.68);
          const bx = nd.x + arm.ux * reach;
          const bz = nd.z + arm.uz * reach;
          testCarriagewayBoxClearOfSidewalks([
            [nd.x - arm.lx * wTest, nd.z - arm.lz * wTest],
            [bx - arm.lx * wTest, bz - arm.lz * wTest],
            [bx + arm.lx * wTest, bz + arm.lz * wTest],
            [nd.x + arm.lx * wTest, nd.z + arm.lz * wTest]
          ], nd.x, nd.z);
        }
      } else {
        for (const arm of nd.sortedArms) {
          const d0 = arm.miterShared ? 0.0 : Math.max(0.0, arm.trim - 0.35);
          const d1 = Math.min(arm.edge.len * 0.92, arm.trim + 1.4);
          if (d1 - d0 < 0.4) continue;
          const wTest = Math.max(1.2, arm.asphW * 0.68);
          const ax = nd.x + arm.ux * d0, az = nd.z + arm.uz * d0;
          const bx = nd.x + arm.ux * d1, bz = nd.z + arm.uz * d1;
          testCarriagewayBoxClearOfSidewalks([
            [ax - arm.lx * wTest, az - arm.lz * wTest],
            [bx - arm.lx * wTest, bz - arm.lz * wTest],
            [bx + arm.lx * wTest, bz + arm.lz * wTest],
            [ax + arm.lx * wTest, az + arm.lz * wTest]
          ], ax, az);
        }
        if (nd.bendArcMid) {
          const bm = nd.bendArcMid;
          const wTest = Math.max(1.2, bm.asphW * 0.65);
          const hAlong = 0.9;
          const ax = bm.x - bm.tx * hAlong, az = bm.z - bm.tz * hAlong;
          const bx = bm.x + bm.tx * hAlong, bz = bm.z + bm.tz * hAlong;
          testCarriagewayBoxClearOfSidewalks([
            [ax - bm.lx * wTest, az - bm.lz * wTest],
            [bx - bm.lx * wTest, bz - bm.lz * wTest],
            [bx + bm.lx * wTest, bz + bm.lz * wTest],
            [ax + bm.lx * wTest, az + bm.lz * wTest]
          ], bm.x, bm.z);
        }
      }
    }
    if (curbMouthIntrusions > 0) {
      failures.push(`[ROAD_CURB_ACROSS_MOUTH] chunk(${cx},${cz}) near ${hSt.name}: ${curbMouthIntrusions} curb intrusions across connected roads @ ${sampleCurbLoc}`);
    }

    // Check 9: Verify ZERO coplanar 3D road/sidewalk triangle overlaps (Z-fighting detector!)
    let zFightPairs = 0;
    let sampleZFight = '';
    const pairStamp = new Int32Array(tris.length);
    let curStamp = 1;
    for (let i = 0; i < tris.length; i++) {
      const tA = tris[i];
      curStamp++;
      const c0 = Math.floor(tA.minX / TCELL), c1 = Math.floor(tA.maxX / TCELL);
      const r0 = Math.floor(tA.minZ / TCELL), r1 = Math.floor(tA.maxZ / TCELL);
      for (let c = c0; c <= c1; c++) {
        for (let r = r0; r <= r1; r++) {
          const bkt = tGrid.get(packCell(c, r));
          if (!bkt) continue;
          for (let bi = 0; bi < bkt.length; bi++) {
            const j = bkt[bi];
            if (j <= i || pairStamp[j] === curStamp) continue;
            pairStamp[j] = curStamp;
            const tB = tris[j];
            if (tA.maxX <= tB.minX + 1e-3 || tA.minX >= tB.maxX - 1e-3 ||
                tA.maxZ <= tB.minZ + 1e-3 || tA.minZ >= tB.maxZ - 1e-3) continue;
            if (Math.abs(tA.yM - tB.yM) > 0.45) continue;
            const ov = convexPolyOverlapAreaM2(tA.pts, tB.pts);
            if (ov > 0.15) {
              zFightPairs++;
              if (!sampleZFight) {
                sampleZFight = `${tA.kind}<->${tB.kind} @ (${tA.pts[0][0].toFixed(1)},${tA.pts[0][1].toFixed(1)}) area=${ov.toFixed(2)}m2 dY=${Math.abs(tA.yM - tB.yM).toFixed(3)}m`;
              }
            }
          }
        }
      }
    }
    if (zFightPairs > 0) {
      failures.push(`[ROAD_3D_Z_FIGHT] chunk(${cx},${cz}) near ${hSt.name}: ${zFightPairs} overlapping coplanar 3D triangles (${sampleZFight})`);
    }

    // Check 10: Verify ZERO buildings encroach onto road carriageways (`先地形 -> 道路 -> 最后房子，房子严格迁就道路`)
    let bldgOnRoadCount = 0;
    let sampleBldgRoad = '';
    const allPlacedChunkBldgs = [
      ...(urbanData.buildings || []).filter(b => b.category !== 'pier' && b.x >= minXM && b.x < maxXM && b.z >= minZM && b.z < maxZM),
      ...(bldgState.buildings || [])
    ];
    const asphStamp = new Int32Array(asphTris.length);
    let curAsphStamp = 1;
    for (const b of allPlacedChunkBldgs) {
      const sa = Math.sin(b.angle || 0), ca = Math.cos(b.angle || 0);
      const hw = b.w * 0.5 * 0.90, hd = b.d * 0.5 * 0.90;
      const bPoly = [
        [b.x - sa * hw + ca * hd, b.z - ca * hw - sa * hd],
        [b.x + sa * hw + ca * hd, b.z + ca * hw - sa * hd],
        [b.x + sa * hw - ca * hd, b.z + ca * hw + sa * hd],
        [b.x - sa * hw - ca * hd, b.z - ca * hw + sa * hd]
      ];
      const bMinX = Math.min(bPoly[0][0], bPoly[1][0], bPoly[2][0], bPoly[3][0]);
      const bMaxX = Math.max(bPoly[0][0], bPoly[1][0], bPoly[2][0], bPoly[3][0]);
      const bMinZ = Math.min(bPoly[0][1], bPoly[1][1], bPoly[2][1], bPoly[3][1]);
      const bMaxZ = Math.max(bPoly[0][1], bPoly[1][1], bPoly[2][1], bPoly[3][1]);
      curAsphStamp++;
      let hitRoad = false;
      for (let c = Math.floor(bMinX / TCELL); c <= Math.floor(bMaxX / TCELL) && !hitRoad; c++) {
        for (let r = Math.floor(bMinZ / TCELL); r <= Math.floor(bMaxZ / TCELL) && !hitRoad; r++) {
          const bkt = asphGrid.get(packCell(c, r));
          if (!bkt) continue;
          for (const ai of bkt) {
            if (asphStamp[ai] === curAsphStamp) continue;
            asphStamp[ai] = curAsphStamp;
            const at = asphTris[ai];
            if (at.maxX < bMinX || at.minX > bMaxX || at.maxZ < bMinZ || at.minZ > bMaxZ) continue;
            const ov = convexPolyOverlapAreaM2(at.pts, bPoly);
            if (ov > 0.35) {
              bldgOnRoadCount++;
              if (!sampleBldgRoad) sampleBldgRoad = `(${b.x.toFixed(1)},${b.z.toFixed(1)}) shape=${b.shape} ov=${ov.toFixed(2)}m2`;
              hitRoad = true;
              break;
            }
          }
        }
      }
    }
    if (bldgOnRoadCount > 0) {
      failures.push(`[BLDG_ON_ROAD] chunk(${cx},${cz}) near ${hSt.name}: ${bldgOnRoadCount} buildings encroaching on roads @ ${sampleBldgRoad}`);
    }

    // Check 19: Verify ZERO city-center / station-area dead-end roads across ALL road tiers (`tier = 1, 2, 3`, `deg === 1` within 280m of any station or tram stop)
    const allStopsForDeadEnd = [...stations, ...(urbanRailData.wardStations || [])];
    let stationDeadEnds = 0;
    let sampleDeadEnd = '';
    for (const nd of gNodes) {
      if (!nd.active || nd.keepLeaf || nd.arms.length !== 1) continue;
      if (nd.x < minXM + 140 || nd.x > maxXM - 140 || nd.z < minZM + 140 || nd.z > maxZM - 140) continue;
      const onlyE = built.graph.edges[nd.arms[0]];
      if (!onlyE || !onlyE.active) continue;
      for (let si = 0; si < allStopsForDeadEnd.length; si++) {
        const st = allStopsForDeadEnd[si];
        const dSt = Math.hypot(nd.x - st.x, nd.z - st.z);
        if (dSt < 280) {
          stationDeadEnds++;
          if (!sampleDeadEnd) {
            sampleDeadEnd = `${st.name} (d=${dSt.toFixed(0)}m) @ (${nd.x.toFixed(1)},${nd.z.toFixed(1)}) tier=${onlyE.tier}`;
          }
          break;
        }
      }
    }
    // Also audit a multi-chunk ±950m hub-centered window whenever hSt sits within 500m of a 5000m chunk border!
    if (
      hSt.x - minXM < 500 || maxXM - hSt.x < 500 ||
      hSt.z - minZM < 500 || maxZM - hSt.z < 500
    ) {
      const wMinX = hSt.x - 950, wMaxX = hSt.x + 950, wMinZ = hSt.z - 950, wMaxZ = hSt.z + 950;
      const multiSegs = [];
      for (const av of (urbanData.avenues || [])) {
        if (Math.max(av.x0, av.x1) < wMinX - 200 || Math.min(av.x0, av.x1) > wMaxX + 200 ||
            Math.max(av.z0, av.z1) < wMinZ - 200 || Math.min(av.z0, av.z1) > wMaxZ + 200) continue;
        multiSegs.push({ x0: av.x0, z0: av.z0, x1: av.x1, z1: av.z1, tier: 2.0 });
      }
      for (const hw of hwyGroundSegs) {
        if (Math.max(hw.x0, hw.x1) < wMinX - 200 || Math.min(hw.x0, hw.x1) > wMaxX + 200 ||
            Math.max(hw.z0, hw.z1) < wMinZ - 200 || Math.min(hw.z0, hw.z1) > wMaxZ + 200) continue;
        multiSegs.push(hw);
      }
      for (let mcx = Math.floor((wMinX - 200) / CHUNK_M); mcx <= Math.floor((wMaxX + 200) / CHUNK_M); mcx++) {
        for (let mcz = Math.floor((wMinZ - 200) / CHUNK_M); mcz <= Math.floor((wMaxZ + 200) / CHUNK_M); mcz++) {
          const mrs = urbanData.ensureChunkRoads(mcx, mcz, CHUNK_M);
          for (const ls of (mrs.localStreets || [])) {
            if (Math.max(ls.x0, ls.x1) < wMinX - 200 || Math.min(ls.x0, ls.x1) > wMaxX + 200 ||
                Math.max(ls.z0, ls.z1) < wMinZ - 200 || Math.min(ls.z0, ls.z1) > wMaxZ + 200) continue;
            multiSegs.push({ x0: ls.x0, z0: ls.z0, x1: ls.x1, z1: ls.z1, tier: 1.0 });
          }
        }
      }
      const hubWin = buildUnifiedPlanarRoadGeometries({
        segments: multiSegs,
        clipBox: { minX: wMinX, minZ: wMinZ, maxX: wMaxX, maxZ: wMaxZ },
        worldScale: 0.01,
        evalRoadYFn: () => 0.1
      });
      for (const nd of hubWin.graph.nodes) {
        if (!nd.active || nd.keepLeaf || nd.arms.length !== 1) continue;
        if (nd.x < wMinX + 180 || nd.x > wMaxX - 180 || nd.z < wMinZ + 180 || nd.z > wMaxZ - 180) continue;
        const onlyE = hubWin.graph.edges[nd.arms[0]];
        if (!onlyE || !onlyE.active) continue;
        for (let si = 0; si < allStopsForDeadEnd.length; si++) {
          const st = allStopsForDeadEnd[si];
          const dSt = Math.hypot(nd.x - st.x, nd.z - st.z);
          if (dSt < 280) {
            stationDeadEnds++;
            if (!sampleDeadEnd) {
              sampleDeadEnd = `${st.name} (d=${dSt.toFixed(0)}m) @ (${nd.x.toFixed(1)},${nd.z.toFixed(1)}) tier=${onlyE.tier}`;
            }
            break;
          }
        }
      }
    }
    if (stationDeadEnds > 0) {
      failures.push(`[STATION_AREA_DEAD_END_ROAD] chunk(${cx},${cz}) near ${hSt.name}: ${stationDeadEnds} dead-end roads near stations (${sampleDeadEnd})`);
    }
  }

  // 11. [RAIL_ROAD_LEVEL_CROSSING] All non-tunnel rails must be elevated viaducts (>= 3.5m above ground) where roads can exist
  let levelCrossViolations = 0;
  let sampleLevelCross = '';
  for (const c of allCorridors) {
    const sts = c.stakes;
    for (let i = 0; i < sts.length; i++) {
      const s = sts[i];
      if (s.struct === 'tunnel') continue;
      // Ignore mountain tunnel portal approach transitions (no flat city roads at tunnel mouths)
      let nearTun = false;
      for (let ti = Math.max(0, i - 10); ti <= Math.min(sts.length - 1, i + 10); ti++) {
        if (sts[ti].struct === 'tunnel') { nearTun = true; break; }
      }
      if (nearTun) continue;
      const h = terrain.sampleElevationWorld(s.x, s.z);
      const relH = s.designY - h;
      if (relH < 3.5) {
        levelCrossViolations++;
        if (!sampleLevelCross) {
          sampleLevelCross = `${c.name}(${c.kind}) @ (${s.x.toFixed(0)},${s.z.toFixed(0)}) relH=${relH.toFixed(2)}m struct=${s.struct}`;
        }
      }
    }
  }
  if (levelCrossViolations > 0) {
    failures.push(`[RAIL_ROAD_LEVEL_CROSSING] ${levelCrossViolations} non-tunnel rail stakes below 3.5m viaduct clearance (${sampleLevelCross})`);
  }

  // 12. [RAIL_COPLANAR_CROSSING] No two non-parallel surface railway segments cross with dy < 6.0m
  let coplanarCrossings = 0;
  let sampleCoplanar = '';
  for (let i = 0; i < allCorridors.length; i++) {
    const cA = allCorridors[i];
    for (let j = i + 1; j < allCorridors.length; j++) {
      const cB = allCorridors[j];
      if (cA.bbox.maxX + 6 < cB.bbox.minX || cB.bbox.maxX + 6 < cA.bbox.minX ||
          cA.bbox.maxZ + 6 < cB.bbox.minZ || cB.bbox.maxZ + 6 < cA.bbox.minZ) continue;
      for (let a = 0; a < cA.stakes.length - 1; a++) {
        const a0 = cA.stakes[a], a1 = cA.stakes[a + 1];
        if (a0.struct === 'tunnel' && a1.struct === 'tunnel') continue;
        const dax = a1.x - a0.x, daz = a1.z - a0.z;
        const la = Math.hypot(dax, daz);
        if (la < 0.5) continue;
        for (let b = 0; b < cB.stakes.length - 1; b++) {
          const b0 = cB.stakes[b], b1 = cB.stakes[b + 1];
          if (b0.struct === 'tunnel' && b1.struct === 'tunnel') continue;
          const dbx = b1.x - b0.x, dbz = b1.z - b0.z;
          const lb = Math.hypot(dbx, dbz);
          if (lb < 0.5) continue;
          // Non-parallel crossings only (angle >= ~22 deg)
          const cosAng = Math.abs((dax * dbx + daz * dbz) / (la * lb));
          if (cosAng > 0.927) continue;
          const res = segDist2D(a0.x, a0.z, a1.x, a1.z, b0.x, b0.z, b1.x, b1.z);
          if (res.dist > 4.0) continue;
          const cx = a0.x + dax * res.sc;
          const cz = a0.z + daz * res.sc;
          // Ignore branch junctions to parent and sibling branches sharing the exact same parent turnout
          if (cA.isBranch && cA.parentLineId === cB.id && Math.hypot(cx - cA.junctionX, cz - cA.junctionZ) < 120) continue;
          if (cB.isBranch && cB.parentLineId === cA.id && Math.hypot(cx - cB.junctionX, cz - cB.junctionZ) < 120) continue;
          if (cA.isBranch && cB.isBranch && cA.parentLineId && cA.parentLineId === cB.parentLineId &&
              Math.hypot(cA.junctionX - cB.junctionX, cA.junctionZ - cB.junctionZ) < 35 &&
              Math.hypot(cx - cA.junctionX, cz - cA.junctionZ) < 120) continue;
          const yA = a0.designY + (a1.designY - a0.designY) * res.sc;
          const yB = b0.designY + (b1.designY - b0.designY) * res.tc;
          const dy = Math.abs(yA - yB);
          if (dy < 6.0) {
            coplanarCrossings++;
            if (!sampleCoplanar) {
              sampleCoplanar = `${cA.name}(${cA.kind}) x ${cB.name}(${cB.kind}) @ (${cx.toFixed(0)},${cz.toFixed(0)}) dy=${dy.toFixed(2)}m`;
            }
          }
        }
      }
    }
  }
  if (coplanarCrossings > 0) {
    failures.push(`[RAIL_COPLANAR_CROSSING] ${coplanarCrossings} coplanar non-parallel crossings (${sampleCoplanar})`);
  }

  // 13. [STATION_3WAY_HUB_CONFLICT] No 3+ distinct non-tunnel lines converging at same (x,z) within 22m at dy < 6.0m
  let threeWayHubs = 0;
  let sampleThreeWay = '';
  const allCheckStations = [...stations, ...(urbanRailData.wardStations || [])];
  for (const st of allCheckStations) {
    const hits = [];
    for (const c of allCorridors) {
      let bestD = Infinity, bestY = 0;
      for (const s of c.stakes) {
        if (s.struct === 'tunnel') continue;
        const d = Math.hypot(s.x - st.x, s.z - st.z);
        if (d < bestD) { bestD = d; bestY = s.designY; }
      }
      if (bestD < 22.0) hits.push({ name: c.name, y: bestY, kind: c.kind });
    }
    if (hits.length >= 3) {
      // Check if 3+ non-intercity/mixed crossing lines sit at similar elevations (pairwise dy < 6.0m).
      // Multiple intercity lines terminating at the same central hub station share the intercity platform deck.
      hits.sort((p, q) => p.y - q.y);
      let maxCluster = 1;
      let mixedCluster = false;
      for (let i = 0; i < hits.length; i++) {
        let cluster = 1;
        const kinds = new Set([hits[i].kind]);
        for (let j = i + 1; j < hits.length; j++) {
          if (Math.abs(hits[j].y - hits[i].y) < 6.0) {
            cluster++;
            kinds.add(hits[j].kind);
          }
        }
        if (cluster > maxCluster) {
          maxCluster = cluster;
          mixedCluster = kinds.size > 1;
        }
      }
      if (maxCluster >= 3 && mixedCluster) {
        threeWayHubs++;
        if (!sampleThreeWay) {
          sampleThreeWay = `${st.name} (${hits.map(h => `${h.name}@${h.y.toFixed(1)}m`).join(', ')})`;
        }
      }
    }
  }
  if (threeWayHubs > 0) {
    failures.push(`[STATION_3WAY_HUB_CONFLICT] ${threeWayHubs} stations have 3+ coplanar lines (${sampleThreeWay})`);
  }

  // 14. [TRAIN_HEADROOM_BLOCKED] Build ACTUAL 3D station complex geometry and verify ZERO steel/glass
  //     triangles intrude into ANY non-tunnel train's 3D running envelope!
  const WORLD_S = 0.01;
  const ELEV_S = 0.0128;
  const SHED_H_S = 0.0115;
  const sampleTerrU = (ux, uz) => Math.max(0.003, terrain.sampleElevationWorld(ux / WORLD_S, uz / WORLD_S) * ELEV_S);
  const railSegs3D = [];
  for (const c of allCorridors) {
    const hwU = (c.halfW - 1.2) * WORLD_S;
    const sts = c.stakes;
    for (let i = 0; i < sts.length - 1; i++) {
      const s0 = sts[i], s1 = sts[i + 1];
      if (s0.struct === 'tunnel' && s1.struct === 'tunnel') continue;
      railSegs3D.push({
        lineId: c.id,
        name: c.name,
        x0: s0.x * WORLD_S, z0: s0.z * WORLD_S, y0: s0.designY * ELEV_S + 0.022,
        x1: s1.x * WORLD_S, z1: s1.z * WORLD_S, y1: s1.designY * ELEV_S + 0.022,
        hwU
      });
    }
  }
  const trackQuery = {
    maxRailYInRadius(ux, uz, radU) {
      let maxY = -Infinity;
      for (let i = 0; i < railSegs3D.length; i++) {
        const s = railSegs3D[i];
        const pad = radU + s.hwU;
        if (ux + pad < Math.min(s.x0, s.x1) || ux - pad > Math.max(s.x0, s.x1) ||
            uz + pad < Math.min(s.z0, s.z1) || uz - pad > Math.max(s.z0, s.z1)) continue;
        const vx = s.x1 - s.x0, vz = s.z1 - s.z0;
        const l2 = vx * vx + vz * vz;
        const t = l2 > 1e-12 ? Math.max(0, Math.min(1, ((ux - s.x0) * vx + (uz - s.z0) * vz) / l2)) : 0;
        const dx = ux - (s.x0 + vx * t), dz = uz - (s.z0 + vz * t);
        if (dx * dx + dz * dz <= pad * pad) {
          const y = s.y0 + (s.y1 - s.y0) * t;
          if (y > maxY) maxY = y;
        }
      }
      return maxY;
    },
    isBoxClearOfTracks(ux, uz, radU, yBot, yTop) {
      for (let i = 0; i < railSegs3D.length; i++) {
        const s = railSegs3D[i];
        const minY = Math.min(s.y0, s.y1);
        const maxY = Math.max(s.y0, s.y1) + 0.062;
        if (yTop <= minY || yBot >= maxY) continue;
        const pad = radU + s.hwU;
        if (ux + pad < Math.min(s.x0, s.x1) || ux - pad > Math.max(s.x0, s.x1) ||
            uz + pad < Math.min(s.z0, s.z1) || uz - pad > Math.max(s.z0, s.z1)) continue;
        const vx = s.x1 - s.x0, vz = s.z1 - s.z0;
        const l2 = vx * vx + vz * vz;
        const t = l2 > 1e-12 ? Math.max(0, Math.min(1, ((ux - s.x0) * vx + (uz - s.z0) * vz) / l2)) : 0;
        const dx = ux - (s.x0 + vx * t), dz = uz - (s.z0 + vz * t);
        if (dx * dx + dz * dz < pad * pad) return false;
      }
      return true;
    }
  };
  // Spatial index for ground roads (avenues + localStreets + ground highways) in scene units
  const roadSegsU = [];
  const roadGridU = new Map();
  const RCELL_U = 0.6;
  const packRU = (c, r) => `${c},${r}`;
  const addRoadCheckSeg = (x0, z0, x1, z1, halfWM) => {
    const rec = {
      ax: x0 * WORLD_S, az: z0 * WORLD_S,
      bx: x1 * WORLD_S, bz: z1 * WORLD_S,
      hwU: halfWM * WORLD_S
    };
    roadSegsU.push(rec);
    const c0 = Math.floor((Math.min(rec.ax, rec.bx) - rec.hwU - 0.06) / RCELL_U);
    const c1 = Math.floor((Math.max(rec.ax, rec.bx) + rec.hwU + 0.06) / RCELL_U);
    const r0 = Math.floor((Math.min(rec.az, rec.bz) - rec.hwU - 0.06) / RCELL_U);
    const r1 = Math.floor((Math.max(rec.az, rec.bz) + rec.hwU + 0.06) / RCELL_U);
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const k = packRU(c, r);
        let bkt = roadGridU.get(k);
        if (!bkt) { bkt = []; roadGridU.set(k, bkt); }
        bkt.push(rec);
      }
    }
  };
  for (const s of (urbanData.avenues || [])) addRoadCheckSeg(s.x0, s.z0, s.x1, s.z1, 5.6);
  for (const s of (urbanData.localStreets || [])) addRoadCheckSeg(s.x0, s.z0, s.x1, s.z1, 3.4);
  for (const s of hwyGroundSegs) addRoadCheckSeg(s.x0, s.z0, s.x1, s.z1, 6.8);

  trackQuery.isClearOfRoads = (ux, uz, radU, yBot) => {
    const terrY = sampleTerrU(ux, uz);
    if (yBot > terrY + 0.040) return true;
    const c0 = Math.floor((ux - radU) / RCELL_U), c1 = Math.floor((ux + radU) / RCELL_U);
    const r0 = Math.floor((uz - radU) / RCELL_U), r1 = Math.floor((uz + radU) / RCELL_U);
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const bkt = roadGridU.get(packRU(c, r));
        if (!bkt) continue;
        for (let i = 0; i < bkt.length; i++) {
          const rd = bkt[i];
          const vx = rd.bx - rd.ax, vz = rd.bz - rd.az;
          const l2 = vx * vx + vz * vz;
          const t = l2 > 1e-12 ? Math.max(0, Math.min(1, ((ux - rd.ax) * vx + (uz - rd.az) * vz) / l2)) : 0;
          const dx = ux - (rd.ax + vx * t), dz = uz - (rd.az + vz * t);
          const lim = radU + rd.hwU;
          if (dx * dx + dz * dz < lim * lim) return false;
        }
      }
    }
    return true;
  };

  // Spatial index for railSegs3D so 7-point triangle headroom check across 150+ stations runs in < 30ms
  const railGridU = new Map();
  for (let si = 0; si < railSegs3D.length; si++) {
    const s = railSegs3D[si];
    const c0 = Math.floor((Math.min(s.x0, s.x1) - s.hwU) / RCELL_U);
    const c1 = Math.floor((Math.max(s.x0, s.x1) + s.hwU) / RCELL_U);
    const r0 = Math.floor((Math.min(s.z0, s.z1) - s.hwU) / RCELL_U);
    const r1 = Math.floor((Math.max(s.z0, s.z1) + s.hwU) / RCELL_U);
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const k = packRU(c, r);
        let bkt = railGridU.get(k);
        if (!bkt) { bkt = []; railGridU.set(k, bkt); }
        bkt.push(s);
      }
    }
  }

  const allComplexes = (urbanData.stationStructures || []).filter(s => s.kind === 'station_complex');
  if (allComplexes.length === 0) {
    failures.push(`[STATION_MISSING] 0 station_complex structures found in urbanData.stationStructures`);
  }
  let headroomBlocked = 0;
  let sampleBlocked = '';
  let stationOnRoad = 0;
  let sampleStationRoad = '';
  if (allComplexes.length > 0) {
    const { frameGeo, glassGeo } = buildMultiTrackStationComplexGeometry(
      allComplexes, sampleTerrU, WORLD_S, SHED_H_S, ELEV_S, trackQuery
    );
    const checkGeo = (geo, label) => {
      const pos = geo.attributes.position.array;
      for (let ti = 0; ti < pos.length; ti += 9) {
        const x0 = pos[ti], y0 = pos[ti + 1], z0 = pos[ti + 2];
        const x1 = pos[ti + 3], y1 = pos[ti + 4], z1 = pos[ti + 5];
        const x2 = pos[ti + 6], y2 = pos[ti + 7], z2 = pos[ti + 8];
        const cx = (x0 + x1 + x2) / 3;
        const cy = (y0 + y1 + y2) / 3;
        const cz = (z0 + z1 + z2) / 3;
        const triMinY = Math.min(y0, y1, y2);

        // 7-point 3D sample on triangle (3 vertices + 3 edge midpoints + centroid)
        const pts7 = [
          [cx, cy, cz],
          [x0, y0, z0],
          [x1, y1, z1],
          [x2, y2, z2],
          [(x0 + x1) * 0.5, (y0 + y1) * 0.5, (z0 + z1) * 0.5],
          [(x1 + x2) * 0.5, (y1 + y2) * 0.5, (z1 + z2) * 0.5],
          [(x2 + x0) * 0.5, (y2 + y0) * 0.5, (z2 + z0) * 0.5]
        ];

        let hitTrain = false;
        for (let pi = 0; pi < pts7.length && !hitTrain; pi++) {
          const [px, py, pz] = pts7[pi];
          const bkt = railGridU.get(packRU(Math.floor(px / RCELL_U), Math.floor(pz / RCELL_U)));
          if (!bkt) continue;
          for (let bi = 0; bi < bkt.length; bi++) {
            const s = bkt[bi];
            const vx = s.x1 - s.x0, vz = s.z1 - s.z0;
            const l2 = vx * vx + vz * vz;
            const t = l2 > 1e-12 ? Math.max(0, Math.min(1, ((px - s.x0) * vx + (pz - s.z0) * vz) / l2)) : 0;
            const dx = px - (s.x0 + vx * t), dz = pz - (s.z0 + vz * t);
            // Strict train body gauge inside station (exclude platform outer margins)
            const gaugeU = Math.max(0.018, s.hwU - 0.012);
            if (dx * dx + dz * dz >= gaugeU * gaugeU) continue;
            const railY = s.y0 + (s.y1 - s.y0) * t;
            if (py > railY + 0.008 && py < railY + 0.055) {
              headroomBlocked++;
              if (!sampleBlocked) {
                sampleBlocked = `${label} @ (${(px / WORLD_S).toFixed(0)},${(pz / WORLD_S).toFixed(0)}) y=${((py - railY) / ELEV_S).toFixed(2)}m above ${s.name}`;
              }
              hitTrain = true;
              break;
            }
          }
        }

        // 15. [STATION_ON_ROAD] No station steel column or glass wall may drop onto ground roads!
        const terrAtC = sampleTerrU(cx, cz);
        if (triMinY < terrAtC + 0.038) {
          const rbkt = roadGridU.get(packRU(Math.floor(cx / RCELL_U), Math.floor(cz / RCELL_U)));
          if (rbkt) {
            for (let ri = 0; ri < rbkt.length; ri++) {
              const rd = rbkt[ri];
              const vx = rd.bx - rd.ax, vz = rd.bz - rd.az;
              const l2 = vx * vx + vz * vz;
              const t = l2 > 1e-12 ? Math.max(0, Math.min(1, ((cx - rd.ax) * vx + (cz - rd.az) * vz) / l2)) : 0;
              const dx = cx - (rd.ax + vx * t), dz = cz - (rd.az + vz * t);
              if (dx * dx + dz * dz < (rd.hwU - 0.003) * (rd.hwU - 0.003)) {
                stationOnRoad++;
                if (!sampleStationRoad) {
                  sampleStationRoad = `${label} @ (${(cx / WORLD_S).toFixed(0)},${(cz / WORLD_S).toFixed(0)}) relY=${((triMinY - terrAtC) / ELEV_S).toFixed(2)}m`;
                }
                break;
              }
            }
          }
        }
      }
    };
    checkGeo(frameGeo, 'steel');
    checkGeo(glassGeo, 'glass');
    frameGeo.dispose();
    glassGeo.dispose();
  }
  // 16. [STATION_FLOATING_IN_AIR] Audit EVERY station complex individually in 3D:
  //     (a) Every rendered station MUST be solidly grounded into the terrain (`minY <= localTerrY + 0.008`),
  //     (b) ZERO vertical steel columns (`triMaxY - triMinY > 0.030`) may dangle in mid-air (`triMinY > localTerrY + 0.008`)!
  let floatingStations = 0;
  let danglingColumns = 0;
  let sampleFloating = '';
  for (let sci = 0; sci < allComplexes.length; sci++) {
    const sc = allComplexes[sci];
    const { frameGeo: stFGeo, glassGeo: stGGeo } = buildMultiTrackStationComplexGeometry(
      [sc], sampleTerrU, WORLD_S, SHED_H_S, ELEV_S, trackQuery
    );
    const fArr = stFGeo.attributes.position.array;
    if (fArr.length > 0) {
      let minRelToGround = Infinity;
      for (let ti = 0; ti < fArr.length; ti += 9) {
        const x0 = fArr[ti], y0 = fArr[ti + 1], z0 = fArr[ti + 2];
        const x1 = fArr[ti + 3], y1 = fArr[ti + 4], z1 = fArr[ti + 5];
        const x2 = fArr[ti + 6], y2 = fArr[ti + 7], z2 = fArr[ti + 8];
        const triMinY = Math.min(y0, y1, y2);
        const triMaxY = Math.max(y0, y1, y2);
        const cx = (x0 + x1 + x2) / 3;
        const cz = (z0 + z1 + z2) / 3;
        const gY = sampleTerrU(cx, cz);
        const relBot = triMinY - gY;
        if (relBot < minRelToGround) minRelToGround = relBot;

        // Check any vertical column face (> 2.4m tall, narrow horizontal span < 1.5m): MUST root into ground!
        const hSpan = Math.max(
          Math.hypot(x1 - x0, z1 - z0),
          Math.hypot(x2 - x1, z2 - z1),
          Math.hypot(x0 - x2, z0 - z2)
        );
        if (triMaxY - triMinY > 0.031 && hSpan < 0.016 && relBot > 0.008) {
          danglingColumns++;
          if (!sampleFloating) {
            sampleFloating = `dangling column @ (${(cx / WORLD_S).toFixed(0)},${(cz / WORLD_S).toFixed(0)}) floating ${(relBot / ELEV_S).toFixed(2)}m above ground`;
          }
        }
      }
      if (minRelToGround > 0.008) {
        floatingStations++;
        if (!sampleFloating) {
          sampleFloating = `station ${sc.stationId} @ (${sc.x.toFixed(0)},${sc.z.toFixed(0)}) floating ${(minRelToGround / ELEV_S).toFixed(2)}m above ground`;
        }
      }
    }
    stFGeo.dispose();
    stGGeo.dispose();
  }

  if (headroomBlocked > 0) {
    failures.push(`[TRAIN_HEADROOM_BLOCKED] ${headroomBlocked} station steel/glass triangles inside train envelope (${sampleBlocked})`);
  }
  if (stationOnRoad > 0) {
    failures.push(`[STATION_ON_ROAD] ${stationOnRoad} station steel/glass triangles encroaching on ground roads (${sampleStationRoad})`);
  }
  if (floatingStations > 0 || danglingColumns > 0) {
    failures.push(`[STATION_FLOATING_IN_AIR] floatingStations=${floatingStations}, danglingColumns=${danglingColumns} (${sampleFloating})`);
  }

  // 17. [UNDERGROUND_TRACK_OR_STATION] Zero underground stakes on urban/coastal/tram lines & zero underground stations
  let undergroundUrbanStakes = 0;
  let sampleUnderground = '';
  for (const ul of urbanRailData.urbanLines) {
    for (const s of ul.stakes) {
      if (s.struct === 'tunnel' || s.designY < s.terrainY + 3.5) {
        undergroundUrbanStakes++;
        if (!sampleUnderground) {
          sampleUnderground = `${ul.name}(${ul.spec?.code}) @ (${s.x.toFixed(0)},${s.z.toFixed(0)}) struct=${s.struct} relY=${(s.designY - s.terrainY).toFixed(2)}m`;
        }
      }
    }
  }
  const undergroundStations = allComplexes.filter(sc => sc.isSubwayEntrance);
  if (undergroundUrbanStakes > 0 || undergroundStations.length > 0) {
    failures.push(
      `[UNDERGROUND_TRACK_OR_STATION] undergroundUrbanStakes=${undergroundUrbanStakes}, undergroundStations=${undergroundStations.length} (${sampleUnderground || undergroundStations[0]?.stationId})`
    );
  }

  // 18. [NON_DENSHA_TRAIN_NAMING] Verify 100% Japanese Densha train numbering & terminology
  const badTrain = sim.trains.find(t => !/^(特急|急行|普通|貨物|環状|電鉄|海電|都電)\d/.test(t.trainNo));
  if (badTrain) {
    failures.push(`[NON_DENSHA_TRAIN_NAMING] invalid trainNo=${badTrain.trainNo} (${badTrain.cls?.typeName})`);
  }

  // 20. [FLOATING_CATENARY_POLE] Verify 100% of viaduct catenary poles & signals land on viaduct deck or cantilevered concrete corbels
  const tdsAudit = new TrackDetailChunkSystem({ worldScale: WORLD_S });
  tdsAudit.recordAudit = true;
  tdsAudit.isClearOfTracksFn = (ux, uz, radU, yBot, yTop, skipLineId = null) => {
    const bkt = railGridU.get(packRU(Math.floor(ux / RCELL_U), Math.floor(uz / RCELL_U)));
    if (bkt) {
      for (let bi = 0; bi < bkt.length; bi++) {
        const s = bkt[bi];
        if (skipLineId && s.lineId === skipLineId) continue;
        const vx = s.x1 - s.x0, vz = s.z1 - s.z0;
        const l2 = vx * vx + vz * vz;
        const t = l2 > 1e-12 ? Math.max(0, Math.min(1, ((ux - s.x0) * vx + (uz - s.z0) * vz) / l2)) : 0;
        const dx = ux - (s.x0 + vx * t), dz = uz - (s.z0 + vz * t);
        const pad = radU + s.hwU;
        if (dx * dx + dz * dz < pad * pad) {
          const ry = s.y0 + (s.y1 - s.y0) * t;
          if (yTop >= ry + 0.0020 && yBot <= ry + 0.0455) return false;
        }
      }
    }
    return trackQuery.isClearOfRoads(ux, uz, radU, yBot);
  };
  for (const l of lines) {
    const tc = l.trackSpec?.trackCount || 2;
    const deckW = tc === 4 ? 0.118 : tc === 2 ? 0.068 : 0.044;
    const lanes = tc === 4 ? [-1.5, -0.5, 0.5, 1.5] : tc === 2 ? [-0.5, 0.5] : [0];
    for (let si = 1; si < l.stakes.length - 1; si += 3) {
      const s = l.stakes[si];
      if (s.struct !== 'bridge') continue;
      const tl = Math.hypot(s.tx, s.tz) || 1;
      const tx = s.tx / tl, tz = s.tz / tl;
      tdsAudit.addCatenarySupport3D({
        fc: { ux: s.x * WORLD_S, uy: s.designY * ELEV_S, uz: s.z * WORLD_S, tx, tz, nx: -tz, nz: tx, mode: 'slab' },
        minLane: lanes[0], maxLane: lanes[lanes.length - 1], activeLanes: lanes,
        physSpacing: 0.046, railYOffset: 0.0221, deckYOffset: 0.0195,
        deckLeftW: deckW, deckRightW: deckW, lineId: l.id
      });
    }
  }
  for (const ul of urbanRailData.urbanLines) {
    const isTram = ul.spec?.code === 'urban_tram';
    const isCoastal = ul.spec?.code === 'coastal_rail';
    const physSpacing = isTram ? 0.034 : isCoastal ? 0.042 : 0.040;
    const lanes = (ul.trackCount || 2) >= 2 ? [-0.5, 0.5] : [0];
    const deckW = (ul.isLoop || (ul.trackCount || 2) >= 2) ? 0.058 : 0.040;
    for (let si = 1; si < ul.stakes.length - 1; si += 2) {
      const s = ul.stakes[si];
      if (s.struct !== 'bridge') continue;
      const tl = Math.hypot(s.tx, s.tz) || 1;
      const tx = s.tx / tl, tz = s.tz / tl;
      tdsAudit.addCatenarySupport3D({
        fc: { ux: s.x * WORLD_S, uy: s.designY * ELEV_S, uz: s.z * WORLD_S, tx, tz, nx: -tz, nz: tx, mode: 'slab' },
        minLane: lanes[0], maxLane: lanes[lanes.length - 1], activeLanes: lanes,
        physSpacing, railYOffset: 0.0219, deckYOffset: 0.0172,
        deckLeftW: deckW, deckRightW: deckW, lineId: ul.id, isTram
      });
    }
  }
  let floatingCatenary = 0;
  let sampleFloatingCat = '';
  for (let mi = 0; mi < tdsAudit.auditSupports.length; mi++) {
    const m = tdsAudit.auditSupports[mi];
    if (m.mode !== 'slab') continue;
    const outerOverhang = (Math.abs(m.w) + m.halfW) - (m.deckSideW ?? 0);
    if ((outerOverhang > 0.0005 && !m.hasCorbel) || m.yBot > m.yDeckTop - 0.002) {
      floatingCatenary++;
      if (!sampleFloatingCat) {
        sampleFloatingCat = `${m.kind}(${m.lineId}) @ (${(m.ux / WORLD_S).toFixed(0)},${(m.uz / WORLD_S).toFixed(0)}) w=${(m.w / WORLD_S).toFixed(2)}m deckW=${((m.deckSideW ?? 0) / WORLD_S).toFixed(2)}m corbel=${m.hasCorbel}`;
      }
    }
  }
  tdsAudit.clear();
  if (floatingCatenary > 0) {
    failures.push(`[FLOATING_CATENARY_POLE] ${floatingCatenary} catenary masts/signals floating outside viaduct deck (${sampleFloatingCat})`);
  }

  console.log(`\n=== Case seed=${cfg.seed} policy=${cfg.policy} preset=${cfg.preset}: ${failures.length} issues ===`);
  for (const f of failures.slice(0, 20)) console.log('  ' + f);
  if (failures.length > 20) console.log(`  ... and ${failures.length - 20} more`);
  return failures.length;
}

for (const cfg of CASES) {
  totalFailures += runAuditCase(cfg);
}

console.log(`\nTOTAL FAILURES ACROSS ALL ${CASES.length} CASES: ${totalFailures}`);
process.exit(totalFailures > 0 ? 1 : 0);
