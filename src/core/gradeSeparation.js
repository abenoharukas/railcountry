// Urban Elevated Viaducts, Rural Ground Descent & Multi-Level Grade Separation Solver
// 1. Raises intercity & urban railways onto elevated viaducts inside city centers, smoothly
//    descending back to ground level in suburban/rural corridors.
// 2. Detects every 2D railway-to-railway crossing (Urban x Urban, Urban x Intercity,
//    Intercity x Intercity) and enforces >= 7.8m vertical deck separation with smooth
//    grade-limited ramps so no two lines ever collide on the same vertical level.

const VERTICAL_CLEARANCE_M = 7.8; // Safe vertical clearance: lower train (~3.1m) + upper box girder (~2.3m) + air gap (~2.4m)
const CROSSING_PROXIMITY_M = 18.0; // Treat two tracks within 18m as crossing/conflicting laterally

function segToSegDistSq(ax, az, bx, bz, cx, cz, dx, dz) {
  const ux = bx - ax;
  const uz = bz - az;
  const vx = dx - cx;
  const vz = dz - cz;
  const wx = ax - cx;
  const wz = az - cz;

  const a = ux * ux + uz * uz;
  const b = ux * vx + uz * vz;
  const c = vx * vx + vz * vz;
  const d = ux * wx + uz * wz;
  const e = vx * wx + vz * wz;
  const D = a * c - b * b;

  let sN;
  let sD = D;
  let tN;
  let tD = D;

  if (D < 1e-8) {
    sN = 0.0;
    sD = 1.0;
    tN = e;
    tD = c;
  } else {
    sN = b * e - c * d;
    tN = a * e - b * d;
    if (sN < 0.0) {
      sN = 0.0;
      tN = e;
      tD = c;
    } else if (sN > sD) {
      sN = sD;
      tN = e + b;
      tD = c;
    }
  }

  if (tN < 0.0) {
    tN = 0.0;
    if (-d < 0.0) sN = 0.0;
    else if (-d > a) sN = sD;
    else {
      sN = -d;
      sD = a;
    }
  } else if (tN > tD) {
    tN = tD;
    if (-d + b < 0.0) sN = 0.0;
    else if (-d + b > a) sN = sD;
    else {
      sN = -d + b;
      sD = a;
    }
  }

  const sc = Math.abs(sN) < 1e-8 ? 0.0 : sN / sD;
  const tc = Math.abs(tN) < 1e-8 ? 0.0 : tN / tD;
  const dpx = wx + sc * ux - tc * vx;
  const dpz = wz + sc * uz - tc * vz;
  return { distSq: dpx * dpx + dpz * dpz, sc, tc };
}

function smoothstep01(t) {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

function computeUrbanRadiusM(st) {
  const pop = st.populationWan || 25;
  if (pop >= 95) return 2350;
  if (pop >= 55) return 1650;
  if (pop >= 30) return 1100;
  return 780;
}

function computeUrbanFactor(x, z, cityZones, rampWidthM = 650) {
  let best = 0;
  for (let i = 0; i < cityZones.length; i++) {
    const cz = cityZones[i];
    const d = Math.hypot(x - cz.x, z - cz.z);
    if (d <= cz.elevR) return 1.0;
    if (d < cz.elevR + rampWidthM) {
      const f = 1.0 - smoothstep01((d - cz.elevR) / rampWidthM);
      if (f > best) best = f;
    }
  }
  return best;
}

function computeBBox(stakes) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < stakes.length; i++) {
    const s = stakes[i];
    if (s.x < minX) minX = s.x;
    if (s.x > maxX) maxX = s.x;
    if (s.z < minZ) minZ = s.z;
    if (s.z > maxZ) maxZ = s.z;
  }
  return { minX, maxX, minZ, maxZ };
}

function sampleElevationAtStakeIndex(stakes, segIdx, t) {
  const a = stakes[segIdx];
  const b = stakes[Math.min(stakes.length - 1, segIdx + 1)];
  return a.designY + (b.designY - a.designY) * t;
}

function isDeepTunnelAt(stakes, segIdx) {
  const a = stakes[segIdx];
  const b = stakes[Math.min(stakes.length - 1, segIdx + 1)];
  const depthA = (a.terrainY ?? 0) - (a.designY ?? 0);
  const depthB = (b.terrainY ?? 0) - (b.designY ?? 0);
  return (a.struct === 'tunnel' || b.struct === 'tunnel') && Math.max(depthA, depthB) > 10.5;
}

function arcDist(stakes, isLoop, dA, dB) {
  const diff = Math.abs(dA - dB);
  if (!isLoop) return diff;
  const totalM = stakes[stakes.length - 1].distM || 1;
  return Math.min(diff, totalM - diff);
}

/**
 * Applies urban-center viaduct elevation, rural ground descent, and strict pairwise
 * grade separation across all intercity & urban railway corridors.
 */
export function applyUrbanViaductsAndGradeSeparation(terrain, stations, railwayLines, urbanRailData) {
  const urbanLines = urbanRailData?.urbanLines || [];
  const cityZones = stations.map(st => ({
    id: st.id,
    x: st.x,
    z: st.z,
    elevR: computeUrbanRadiusM(st),
    elevation: st.elevation
  }));

  // =========================================================================
  // PHASE A: Urban-Center Viaduct Elevation & Rural Ground-Level Descent
  // =========================================================================

  // 1. Lock a shared elevated viaduct deck height for every primary intercity station
  const stationIntercityY = new Map();
  for (const st of stations) {
    const h = terrain.sampleElevationWorld(st.x, st.z);
    const deckY = Math.max(9.5, h + 8.0);
    stationIntercityY.set(st.id, deckY);
    st.intercityDesignY = deckY;
  }

  // 2. Intercity lines: elevated viaduct (+8.0m) inside city centers, smooth descent to ground (+1.6m) in rural stretches
  for (const line of railwayLines) {
    const stakes = line.stakes;
    const n = stakes.length;
    if (n < 2) continue;

    const origStruct = stakes.map(s => s.struct);
    const targetY = new Float32Array(n);
    const minFloorY = new Float32Array(n);

    for (let i = 0; i < n; i++) {
      const s = stakes[i];
      const h = s.terrainY ?? terrain.sampleElevationWorld(s.x, s.z);
      s.terrainY = h;
      const rf = terrain.sampleRiverWorld(s.x, s.z);
      const isDeepTunnel = origStruct[i] === 'tunnel' && h - s.designY > 11.0;

      if (isDeepTunnel) {
        targetY[i] = s.designY;
        minFloorY[i] = -Infinity;
      } else {
        const uFac = computeUrbanFactor(s.x, s.z, cityZones, 720);
        const urbanRelH = 1.6 + uFac * 6.4; // +1.6m rural ground -> +8.0m urban viaduct
        const waterClear = h < 0 ? 14.5 : rf > 0.34 ? h + 8.5 : -Infinity;
        const baseDeck = Math.max(s.designY, h + urbanRelH, waterClear);
        targetY[i] = baseDeck;
        minFloorY[i] = Math.max(waterClear, uFac > 0.85 ? h + 7.6 : -Infinity);
      }
    }

    // Pin exact station endpoints so all intercity lines meeting at a hub share 0.000m step
    if (line.fromStation && stationIntercityY.has(line.fromStation.id)) {
      const y0 = stationIntercityY.get(line.fromStation.id);
      targetY[0] = y0;
      minFloorY[0] = y0;
    }
    if (line.toStation && stationIntercityY.has(line.toStation.id)) {
      const y1 = stationIntercityY.get(line.toStation.id);
      targetY[n - 1] = y1;
      minFloorY[n - 1] = y1;
    }

    // Grade-smooth transitions (intercity viaduct ramp <= 24‰) while preserving urban decks & water bridges
    const maxSlope = Math.max(0.022, (line.trackSpec?.maxGradePermille || 18) / 1000 * 1.25);
    const y = new Float32Array(targetY);
    for (let pass = 0; pass < 6; pass++) {
      for (let i = 1; i < n - 1; i++) {
        if (origStruct[i] === 'tunnel' && stakes[i].terrainY - stakes[i].designY > 11.0) continue;
        const avg = y[i - 1] * 0.25 + y[i] * 0.5 + y[i + 1] * 0.25;
        y[i] = Math.max(minFloorY[i], avg);
      }
      for (let i = 1; i < n; i++) {
        const ds = Math.max(1, stakes[i].distM - stakes[i - 1].distM);
        if (y[i] < y[i - 1] - maxSlope * ds) y[i] = y[i - 1] - maxSlope * ds;
        if (y[i] > y[i - 1] + maxSlope * ds && minFloorY[i] < y[i - 1] + maxSlope * ds) {
          y[i] = Math.max(minFloorY[i], y[i - 1] + maxSlope * ds);
        }
      }
      for (let i = n - 2; i >= 0; i--) {
        const ds = Math.max(1, stakes[i + 1].distM - stakes[i].distM);
        if (y[i] < y[i + 1] - maxSlope * ds) y[i] = y[i + 1] - maxSlope * ds;
        if (y[i] > y[i + 1] + maxSlope * ds && minFloorY[i] < y[i + 1] + maxSlope * ds) {
          y[i] = Math.max(minFloorY[i], y[i + 1] + maxSlope * ds);
        }
      }
    }

    for (let i = 0; i < n; i++) {
      stakes[i].designY = y[i];
    }
  }

  // 3. Urban lines: urban_tram ground (+0.8m); urban_loop elevated (+8.0m); metro & coastal elevated in cities, ground outside!
  for (const ul of urbanLines) {
    const stakes = ul.stakes;
    const n = stakes.length;
    if (n < 2) continue;
    const code = ul.spec?.code || 'urban_metro';

    for (let i = 0; i < n; i++) {
      const s = stakes[i];
      const h = s.terrainY ?? terrain.sampleElevationWorld(s.x, s.z);
      s.terrainY = h;
      const rf = terrain.sampleRiverWorld(s.x, s.z);
      const waterClear = h < 0 ? 7.8 : rf > 0.34 ? h + 6.5 : -Infinity;

      if (code === 'urban_tram') {
        s.designY = Math.max(waterClear, h + 0.8);
      } else if (code === 'urban_loop') {
        s.designY = Math.max(waterClear, h + 8.0);
      } else {
        // urban_metro & coastal_rail: elevated viaduct (+8.0m) in urban cores, smooth descent to ground (+1.1m) in remote/suburban areas
        const uFac = computeUrbanFactor(s.x, s.z, cityZones, 600);
        const relH = 1.1 + uFac * 6.9;
        s.designY = Math.max(waterClear, h + relH);
      }
    }
  }

  // =========================================================================
  // PHASE B: Pairwise 2D Crossing Detection & Multi-Level Grade Separation
  // =========================================================================

  const corridors = [];
  // Priority order (lowest tier -> highest tier):
  // 0..99: urban_tram (stays on ground; elevated lines fly over trams!)
  // 100..199: intercity railways (Layer 1 elevated in cities, ground in rural)
  // 200..299: coastal_rail
  // 300..499: urban_metro (each line gets unique priority so crossing metro lines separate cleanly!)
  // 500..599: urban_loop (highest scenic viaduct deck)
  let tramP = 0;
  let icP = 100;
  let coastP = 200;
  let metroP = 300;
  let loopP = 500;

  for (const line of railwayLines) {
    corridors.push({
      id: line.id,
      kind: 'intercity',
      priority: icP++,
      isLoop: false,
      isBranch: false,
      parentLineId: null,
      fromId: line.fromStation?.id || null,
      toId: line.toStation?.id || null,
      maxRampSlope: 0.028,
      rampHalfM: 320,
      plateauHalfM: 90,
      stakes: line.stakes,
      bbox: computeBBox(line.stakes),
      ref: line
    });
  }

  // Process urban trunks before branches so branches can cleanly inherit parent elevation at junction
  const sortedUrban = [...urbanLines].sort((a, b) => Number(Boolean(a.isBranch)) - Number(Boolean(b.isBranch)));
  for (const ul of sortedUrban) {
    const code = ul.spec?.code || 'urban_metro';
    let prio;
    if (code === 'urban_tram') prio = tramP++;
    else if (code === 'coastal_rail') prio = coastP++;
    else if (code === 'urban_loop') prio = loopP++;
    else prio = metroP++;

    corridors.push({
      id: ul.id,
      kind: code,
      priority: prio,
      isLoop: Boolean(ul.isLoop),
      isBranch: Boolean(ul.isBranch),
      parentLineId: ul.parentLineId || null,
      junctionX: ul.junctionX ?? ul.stakes[0]?.x ?? 0,
      junctionZ: ul.junctionZ ?? ul.stakes[0]?.z ?? 0,
      fromId: null,
      toId: null,
      maxRampSlope: 0.042,
      rampHalfM: 250,
      plateauHalfM: 82,
      stakes: ul.stakes,
      bbox: computeBBox(ul.stakes),
      ref: ul
    });
  }

  corridors.sort((a, b) => a.priority - b.priority);
  const corridorById = new Map(corridors.map(c => [c.id, c]));

  const shouldIgnoreCrossing = (cLo, cHi, cx, cz) => {
    // 1. Two intercity lines sharing a station endpoint run on the same intercity deck at that station
    if (cLo.kind === 'intercity' && cHi.kind === 'intercity') {
      const sharedIds = [];
      if (cLo.fromId && (cLo.fromId === cHi.fromId || cLo.fromId === cHi.toId)) sharedIds.push(cLo.fromId);
      if (cLo.toId && (cLo.toId === cHi.fromId || cLo.toId === cHi.toId)) sharedIds.push(cLo.toId);
      for (const sid of sharedIds) {
        const st = stations.find(s => s.id === sid);
        if (st && Math.hypot(cx - st.x, cz - st.z) < 260) return true;
      }
    }
    // 2. Branch line & its parent line share tracks at the branch junction
    if (cHi.isBranch && cHi.parentLineId === cLo.id) {
      if (Math.hypot(cx - cHi.junctionX, cz - cHi.junctionZ) < 160) return true;
    }
    if (cLo.isBranch && cLo.parentLineId === cHi.id) {
      if (Math.hypot(cx - cLo.junctionX, cz - cLo.junctionZ) < 160) return true;
    }
    return false;
  };

  // Run up to 5 full sweeps in ascending priority order so multi-line hubs (3+ lines) stack cleanly
  // (e.g., Tram +0.8m -> Intercity +8.0m -> Metro A +15.8m -> Metro B +23.6m -> Loop +31.4m)
  let totalCrossingsSeparated = 0;

  for (let sweep = 0; sweep < 5; sweep++) {
    let sweepLifts = 0;
    for (let hiIdx = 0; hiIdx < corridors.length; hiIdx++) {
      const cHi = corridors[hiIdx];
      const sHi = cHi.stakes;
      const nHi = sHi.length;
      if (nHi < 2) continue;

      // Sync branch junction start elevation to parent line before checking other crossings
      if (cHi.isBranch && cHi.parentLineId && corridorById.has(cHi.parentLineId)) {
        const parent = corridorById.get(cHi.parentLineId);
        let bestD = Infinity;
        let parentY = sHi[0].designY;
        for (let pi = 0; pi < parent.stakes.length; pi++) {
          const ps = parent.stakes[pi];
          const d = Math.hypot(ps.x - sHi[0].x, ps.z - sHi[0].z);
          if (d < bestD) {
            bestD = d;
            parentY = ps.designY;
          }
        }
        if (bestD < 120) {
          const delta = parentY - sHi[0].designY;
          if (Math.abs(delta) > 0.2) {
            for (let k = 0; k < nHi; k++) {
              const d0 = sHi[k].distM;
              if (d0 >= 220) break;
              sHi[k].designY += delta * (1 - smoothstep01(d0 / 220));
            }
          }
        }
      }

      const baseY = new Float32Array(nHi);
      const reqFloor = new Float32Array(nHi);
      for (let i = 0; i < nHi; i++) {
        baseY[i] = sHi[i].designY;
        reqFloor[i] = sHi[i].designY;
      }

      let hadLift = false;

      for (let loIdx = 0; loIdx < hiIdx; loIdx++) {
        const cLo = corridors[loIdx];
        const bHi = cHi.bbox;
        const bLo = cLo.bbox;
        const pad = CROSSING_PROXIMITY_M + 10;
        if (
          bHi.maxX + pad < bLo.minX ||
          bLo.maxX + pad < bHi.minX ||
          bHi.maxZ + pad < bLo.minZ ||
          bLo.maxZ + pad < bHi.minZ
        ) {
          continue;
        }

        const sLo = cLo.stakes;
        const nLo = sLo.length;
        const proxSq = CROSSING_PROXIMITY_M * CROSSING_PROXIMITY_M;

        for (let i = 0; i < nHi - 1; i++) {
          if (isDeepTunnelAt(sHi, i)) continue;
          const a = sHi[i];
          const b = sHi[i + 1];
          const segMinX = Math.min(a.x, b.x) - pad;
          const segMaxX = Math.max(a.x, b.x) + pad;
          const segMinZ = Math.min(a.z, b.z) - pad;
          const segMaxZ = Math.max(a.z, b.z) + pad;

          for (let j = 0; j < nLo - 1; j++) {
            const c = sLo[j];
            const d = sLo[j + 1];
            if (
              Math.max(c.x, d.x) < segMinX ||
              Math.min(c.x, d.x) > segMaxX ||
              Math.max(c.z, d.z) < segMinZ ||
              Math.min(c.z, d.z) > segMaxZ
            ) {
              continue;
            }
            if (isDeepTunnelAt(sLo, j)) continue;

            const res = segToSegDistSq(a.x, a.z, b.x, b.z, c.x, c.z, d.x, d.z);
            if (res.distSq > proxSq) continue;

            const cx = a.x + (b.x - a.x) * res.sc;
            const cz = a.z + (b.z - a.z) * res.sc;
            if (shouldIgnoreCrossing(cLo, cHi, cx, cz)) continue;

            const loY = sampleElevationAtStakeIndex(sLo, j, res.tc);
            const hiY = sampleElevationAtStakeIndex(sHi, i, res.sc);

            // If cHi is ALREADY safely above or below by >= VERTICAL_CLEARANCE_M, no lift needed
            if (Math.abs(hiY - loY) >= VERTICAL_CLEARANCE_M - 0.15) continue;

            const targetY = loY + VERTICAL_CLEARANCE_M;
            const crossDistM = a.distM + (b.distM - a.distM) * res.sc;

            // Apply plateau + smooth cosine approach ramps along cHi
            const platH = cHi.plateauHalfM;
            const rampH = cHi.rampHalfM;
            for (let k = 0; k < nHi; k++) {
              const dk = arcDist(sHi, cHi.isLoop, sHi[k].distM, crossDistM);
              if (dk > rampH) continue;
              const needAtK =
                dk <= platH
                  ? targetY
                  : sHi[k].designY + Math.max(0, targetY - sHi[k].designY) * (1 - smoothstep01((dk - platH) / (rampH - platH)));
              if (needAtK > reqFloor[k]) {
                reqFloor[k] = needAtK;
                hadLift = true;
              }
            }
            if (sweep === 0) totalCrossingsSeparated++;
          }
        }
      }

      if (hadLift) {
        sweepLifts++;
        // Propagate smooth grade-limited ramps ONLY on the incremental crossing lift
        // so steep hillside corridors don't drag peak terrain elevations across valleys
        const maxSlope = cHi.maxRampSlope;
        const reqLift = new Float32Array(nHi);
        const lift = new Float32Array(nHi);
        for (let i = 0; i < nHi; i++) {
          const l = Math.max(0, reqFloor[i] - baseY[i]);
          reqLift[i] = l;
          lift[i] = l;
        }

        const enforceLiftRampGrades = () => {
          for (let i = 1; i < nHi; i++) {
            const ds = Math.max(1, Math.abs(sHi[i].distM - sHi[i - 1].distM));
            if (lift[i] < lift[i - 1] - maxSlope * ds) lift[i] = lift[i - 1] - maxSlope * ds;
          }
          for (let i = nHi - 2; i >= 0; i--) {
            const ds = Math.max(1, Math.abs(sHi[i + 1].distM - sHi[i].distM));
            if (lift[i] < lift[i + 1] - maxSlope * ds) lift[i] = lift[i + 1] - maxSlope * ds;
          }
          if (cHi.isLoop && nHi > 2) {
            const wrapL = Math.max(lift[0], lift[nHi - 1]);
            lift[0] = wrapL;
            lift[nHi - 1] = wrapL;
          }
        };

        enforceLiftRampGrades();
        for (let pass = 0; pass < 3; pass++) {
          for (let i = 1; i < nHi - 1; i++) {
            const avg = lift[i - 1] * 0.25 + lift[i] * 0.5 + lift[i + 1] * 0.25;
            lift[i] = Math.max(reqLift[i], avg);
          }
          enforceLiftRampGrades();
        }

        for (let i = 0; i < nHi; i++) {
          sHi[i].designY = baseY[i] + Math.max(reqLift[i], lift[i]);
        }
      }
    }
    if (sweepLifts === 0) break;
  }

  // =========================================================================
  // PHASE C: Reclassify Struct ('ground'|'bridge'|'tunnel') & Rebuild Segments
  // =========================================================================

  // 1. Intercity lines
  for (const line of railwayLines) {
    const stakes = line.stakes;
    const n = stakes.length;
    if (n < 2) continue;

    const structs = new Array(n);
    for (let i = 0; i < n; i++) {
      const s = stakes[i];
      const h = s.terrainY;
      const z = s.designY;
      const rf = terrain.sampleRiverWorld(s.x, s.z);
      if (h < 0.2 || rf > 0.34 || z - h >= 3.8) {
        structs[i] = 'bridge';
      } else if (h - z > 10.5) {
        structs[i] = 'tunnel';
      } else {
        structs[i] = 'ground';
      }
    }

    // Debounce isolated 1-stake flickers (never demote a high viaduct >= 3.8m)
    for (let i = 1; i < n - 1; i++) {
      if (structs[i - 1] === structs[i + 1] && structs[i] !== structs[i - 1]) {
        if (structs[i] === 'bridge' && stakes[i].designY - stakes[i].terrainY >= 3.8) continue;
        structs[i] = structs[i - 1];
      }
    }

    let bridgeM = 0;
    let tunnelM = 0;
    let maxGradePermille = 0;
    for (let i = 0; i < n; i++) {
      stakes[i].struct = structs[i];
      if (i > 0) {
        const ds = Math.max(1, stakes[i].distM - stakes[i - 1].distM);
        const g = (Math.abs(stakes[i].designY - stakes[i - 1].designY) / ds) * 1000;
        stakes[i].gradePermille = g;
        if (g > maxGradePermille) maxGradePermille = g;
        if (structs[i] === 'bridge' || structs[i - 1] === 'bridge') {
          bridgeM += ds * (structs[i] === structs[i - 1] ? 1.0 : 0.5);
        }
        if (structs[i] === 'tunnel' || structs[i - 1] === 'tunnel') {
          tunnelM += ds * (structs[i] === structs[i - 1] ? 1.0 : 0.5);
        }
      } else {
        stakes[i].gradePermille = 0;
      }
    }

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
        if (type === 'bridge' && spanLenM >= 100) bridgeCount++;
        if (type === 'tunnel' && spanLenM >= 150) tunnelCount++;
        segments.push({ type, startIndex: i0, endIndex: i1, lengthM: spanLenM });
        segStart = i;
      }
    }

    line.segments = segments;
    if (line.stats) {
      const lengthKm = stakes[n - 1].distM / 1000;
      const bridgeKm = bridgeM / 1000;
      const tunnelKm = tunnelM / 1000;
      line.stats.bridgeKm = Number(bridgeKm.toFixed(2));
      line.stats.tunnelKm = Number(tunnelKm.toFixed(2));
      line.stats.bridgeCount = bridgeCount;
      line.stats.tunnelCount = tunnelCount;
      line.stats.bridgeTunnelRatio =
        lengthKm > 0 ? Number((((bridgeKm + tunnelKm) / lengthKm) * 100).toFixed(1)) : 0;
    }

    // Update station intercityDesignY with final solved endpoint height
    if (line.fromStation) line.fromStation.intercityDesignY = stakes[0].designY;
    if (line.toStation) line.toStation.intercityDesignY = stakes[n - 1].designY;
  }

  // 2. Urban lines
  for (const ul of urbanLines) {
    const stakes = ul.stakes;
    const n = stakes.length;
    if (n < 2) continue;

    for (let i = 0; i < n; i++) {
      const s = stakes[i];
      const h = s.terrainY;
      const z = s.designY;
      const rf = terrain.sampleRiverWorld(s.x, s.z);
      if (h < 0.2 || rf > 0.34 || z - h >= 3.6) {
        s.struct = 'bridge';
      } else if (h - z > 10.5) {
        s.struct = 'tunnel';
      } else {
        s.struct = 'ground';
      }
    }
    for (let i = 1; i < n - 1; i++) {
      if (stakes[i - 1].struct === stakes[i + 1].struct && stakes[i].struct !== stakes[i - 1].struct) {
        if (stakes[i].struct === 'bridge' && stakes[i].designY - stakes[i].terrainY >= 3.6) continue;
        stakes[i].struct = stakes[i - 1].struct;
      }
    }
  }

  return { totalCrossingsSeparated };
}
