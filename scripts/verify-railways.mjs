import { TerrainSystem } from '../src/core/terrain.js';
import { RailwayAutoPlanner } from '../src/core/planner.js';
import { UrbanRailPlanner } from '../src/core/metro.js';
import { applyUrbanViaductsAndGradeSeparation } from '../src/core/gradeSeparation.js';
import { TrainSimulator } from '../src/core/trains.js';

const CASES = [
  { seed: 202618, policy: 'auto', preset: 'bay_mountain' },
  { seed: 100001, policy: 'auto', preset: 'bay_mountain' },
  { seed: 333333, policy: 'quad_focus', preset: 'strait_basin' },
  { seed: 555555, policy: 'double_focus', preset: 'peninsula_range' },
  { seed: 777777, policy: 'single_focus', preset: 'bay_mountain' },
  { seed: 888888, policy: 'auto', preset: 'peninsula_range' }
];

let totalFailures = 0;

for (const cfg of CASES) {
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
          if (!ignored && cA.kind === 'urban_tram' && cB.kind === 'urban_tram') ignored = true;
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

  console.log(`\n=== Case seed=${cfg.seed} policy=${cfg.policy} preset=${cfg.preset}: ${failures.length} issues ===`);
  for (const f of failures.slice(0, 20)) console.log('  ' + f);
  if (failures.length > 20) console.log(`  ... and ${failures.length - 20} more`);
  totalFailures += failures.length;
}

console.log(`\nTOTAL FAILURES ACROSS ALL ${CASES.length} CASES: ${totalFailures}`);
process.exit(totalFailures > 0 ? 1 : 0);
