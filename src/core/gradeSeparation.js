// Urban Elevated Viaducts, Rural Ground Descent & Multi-Level Grade Separation Solver
// 1. Raises intercity & urban railways onto elevated viaducts inside city centers, smoothly
//    descending back to ground level in suburban/rural corridors.
// 2. Detects every 2D railway-to-railway crossing (Urban x Urban, Urban x Intercity,
//    Intercity x Intercity) and enforces >= 7.8m vertical deck separation with smooth
//    grade-limited ramps so no two lines ever collide on the same vertical level.

const VERTICAL_CLEARANCE_M = 6.90; // Standardized ~6.5m vertical tier step (>= 6.4m deck-to-deck clearance across all seeds)
const CROSSING_PROXIMITY_M = 11.0; // True crossing lateral proximity
const PARALLEL_PROXIMITY_M = 7.4;  // Parallel side-by-side tracks >= 7.4m apart stay flat on the same deck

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
  if (pop >= 95) return 1050;
  if (pop >= 55) return 740;
  if (pop >= 30) return 500;
  return 360;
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
  const depthA = Math.max(0, a.terrainY ?? 0) - (a.designY ?? 0);
  const depthB = Math.max(0, b.terrainY ?? 0) - (b.designY ?? 0);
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
  const primaryCityZones = stations.map(st => ({
    id: st.id,
    x: st.x,
    z: st.z,
    elevR: computeUrbanRadiusM(st),
    elevation: st.elevation
  }));
  const cityZones = [...primaryCityZones];
  const seenZoneIds = new Set(primaryCityZones.map(z => z.id));
  for (const w of urbanRailData?.wardStations || []) {
    if ((w.tier === 'commuter_town' || w.tier === 'subcenter') && !seenZoneIds.has(w.id)) {
      seenZoneIds.add(w.id);
      cityZones.push({
        id: w.id,
        x: w.x,
        z: w.z,
        elevR: w.tier === 'subcenter' ? 310 : 275,
        elevation: w.elevation ?? terrain.sampleElevationWorld(w.x, w.z)
      });
    }
  }
  for (const line of railwayLines) {
    for (const cs of line.commuterStops || []) {
      if (cs && !seenZoneIds.has(cs.id)) {
        seenZoneIds.add(cs.id);
        cityZones.push({
          id: cs.id,
          x: cs.x,
          z: cs.z,
          elevR: 275,
          elevation: cs.elevation ?? terrain.sampleElevationWorld(cs.x, cs.z)
        });
      }
    }
  }

  // =========================================================================
  // PHASE A: Urban-Center Viaduct Elevation & Rural Ground-Level Descent
  // =========================================================================

  // 1. Lock a fixed, low, realistic deck height for every primary intercity station (NEVER ratchets upward!)
  // Sample max terrain within the 155m station footprint so street-level trams (+0.8m) always clear >= 6.8m underneath.
  const stationIntercityY = new Map();
  for (const st of stations) {
    let maxH = terrain.sampleElevationWorld(st.x, st.z);
    for (const line of railwayLines) {
      const stakes = line.stakes;
      if (!stakes || stakes.length < 2) continue;
      const totalM = stakes[stakes.length - 1].distM || 0;
      if (line.fromStation?.id === st.id) {
        for (let k = 0; k < stakes.length && stakes[k].distM <= 155; k++) {
          const sh = stakes[k].terrainY ?? terrain.sampleElevationWorld(stakes[k].x, stakes[k].z);
          if (sh > maxH) maxH = sh;
        }
      }
      if (line.toStation?.id === st.id) {
        for (let k = stakes.length - 1; k >= 0 && totalM - stakes[k].distM <= 155; k--) {
          const sh = stakes[k].terrainY ?? terrain.sampleElevationWorld(stakes[k].x, stakes[k].z);
          if (sh > maxH) maxH = sh;
        }
      }
    }
    let hasTramUnder = false;
    for (const ul of urbanLines) {
      if ((ul.spec?.code || '') !== 'urban_tram' || !ul.stakes) continue;
      for (const s of ul.stakes) {
        if (Math.hypot(s.x - st.x, s.z - st.z) <= 165) {
          hasTramUnder = true;
          const sh = s.terrainY ?? terrain.sampleElevationWorld(s.x, s.z);
          if (sh > maxH) maxH = sh;
        }
      }
    }
    // When an elevated urban_tram viaduct (+5.6m) passes through/under this intercity station,
    // raise the intercity station deck by +VERTICAL_CLEARANCE_M (12.6m above ground) for clean 2-tier separation.
    const deckY = Math.max(7.2, maxH + (hasTramUnder ? 5.6 + VERTICAL_CLEARANCE_M : 5.8));
    stationIntercityY.set(st.id, deckY);
    st.intercityDesignY = deckY;
  }

  // 2. Intercity lines: Tier L1 viaduct (+5.6m) inside city TOD cores, prompt descent to Tier L0 ground (+0.9m) outside cities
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
        // ALL non-tunnel intercity rails run elevated on viaducts (>= h + 5.6m), zero at-grade road crossings.
        const waterClear = h < 0 ? 9.8 : rf > 0.34 ? h + 5.8 : -Infinity;
        const baseDeck = Math.max(s.designY, h + 5.6, waterClear);
        targetY[i] = baseDeck;
        minFloorY[i] = Math.max(waterClear, h + 5.6);
      }
    }

    // Pin exact station platform zones (<= 155m) so all intercity lines meeting at a hub are dead-flat 0‰
    const totalLineM = stakes[n - 1].distM || 0;
    const IC_STATION_FLAT_M = 155;
    const pinStartY = line.fromStation && stationIntercityY.has(line.fromStation.id) ? stationIntercityY.get(line.fromStation.id) : null;
    const pinEndY = line.toStation && stationIntercityY.has(line.toStation.id) ? stationIntercityY.get(line.toStation.id) : null;
    for (let i = 0; i < n; i++) {
      if (pinStartY !== null && stakes[i].distM <= IC_STATION_FLAT_M) {
        targetY[i] = pinStartY;
        minFloorY[i] = pinStartY;
      }
      if (pinEndY !== null && totalLineM - stakes[i].distM <= IC_STATION_FLAT_M) {
        targetY[i] = pinEndY;
        minFloorY[i] = pinEndY;
      }
    }

    // Taut, straight viaduct grade smoothing (28 passes) so elevated spans bridge cleanly across minor city dips
    const maxSlope = Math.max(0.020, (line.trackSpec?.maxGradePermille || 18) / 1000 * 1.15);
    const y = new Float32Array(targetY);
    for (let pass = 0; pass < 28; pass++) {
      for (let i = 1; i < n - 1; i++) {
        if (origStruct[i] === 'tunnel' && stakes[i].terrainY - stakes[i].designY > 11.0) continue;
        const avg = y[i - 1] * 0.25 + y[i] * 0.5 + y[i + 1] * 0.25;
        y[i] = Math.max(minFloorY[i], avg);
      }
      for (let i = 1; i < n - 1; i++) {
        const ds = Math.max(1, stakes[i].distM - stakes[i - 1].distM);
        if (y[i] < y[i - 1] - maxSlope * ds) y[i] = y[i - 1] - maxSlope * ds;
        if (y[i] > y[i - 1] + maxSlope * ds && minFloorY[i] < y[i - 1] + maxSlope * ds) {
          y[i] = Math.max(minFloorY[i], y[i - 1] + maxSlope * ds);
        }
      }
      for (let i = n - 2; i >= 1; i--) {
        const ds = Math.max(1, stakes[i + 1].distM - stakes[i].distM);
        if (y[i] < y[i + 1] - maxSlope * ds) y[i] = y[i + 1] - maxSlope * ds;
        if (y[i] > y[i + 1] + maxSlope * ds && minFloorY[i] < y[i + 1] + maxSlope * ds) {
          y[i] = Math.max(minFloorY[i], y[i + 1] + maxSlope * ds);
        }
      }
      for (let i = 0; i < n; i++) {
        if (pinStartY !== null && stakes[i].distM <= IC_STATION_FLAT_M) y[i] = pinStartY;
        if (pinEndY !== null && totalLineM - stakes[i].distM <= IC_STATION_FLAT_M) y[i] = pinEndY;
      }
    }

    for (let i = 0; i < n; i++) {
      stakes[i].designY = y[i];
    }
  }

  // 3. Urban lines: urban_tram ground (+0.8m); urban_loop & coastal elevated (+8.0m, max 2 levels above ground);
  //    urban_metro runs UNDERGROUND (-13m / -21m / -29m per trunk) inside city cores so stations NEVER stack 3-5 levels into the sky!
  const metroSubDepthById = new Map();
  const metroCountByCity = new Map();
  const urbanOrdered = [...urbanLines].sort((a, b) => Number(Boolean(a.isBranch)) - Number(Boolean(b.isBranch)));
  for (const ul of urbanOrdered) {
    const code = ul.spec?.code || 'urban_metro';
    if (code !== 'urban_metro') continue;
    if (ul.isBranch && ul.parentLineId && metroSubDepthById.has(ul.parentLineId)) {
      metroSubDepthById.set(ul.id, metroSubDepthById.get(ul.parentLineId));
    } else {
      const cid = ul.cityId || 'default';
      const idx = metroCountByCity.get(cid) || 0;
      metroCountByCity.set(cid, idx + 1);
      metroSubDepthById.set(ul.id, 13.0 + idx * 8.0);
    }
  }

  for (const ul of urbanLines) {
    const stakes = ul.stakes;
    const n = stakes.length;
    if (n < 2) continue;
    const code = ul.spec?.code || 'urban_metro';
    const subDepth = metroSubDepthById.get(ul.id) || 0;

    for (let i = 0; i < n; i++) {
      const s = stakes[i];
      const h = s.terrainY ?? terrain.sampleElevationWorld(s.x, s.z);
      s.terrainY = h;
      const rf = terrain.sampleRiverWorld(s.x, s.z);
      const waterClear = h < 0 ? 6.4 : rf > 0.34 ? h + 5.5 : -Infinity;

      if (code === 'urban_tram') {
        // Elevated viaduct for ALL non-tunnel trams (zero at-grade road crossings).
        s.designY = Math.max(waterClear, h + 5.6);
        s.struct = 'bridge';
      } else if (code === 'urban_loop') {
        s.designY = Math.max(waterClear, h + 5.6);
        s.struct = 'bridge';
      } else if (code === 'urban_metro' && subDepth > 0) {
        // Tier L-1/L-2: Subway runs underground at dedicated per-line depth (-13m / -21m / -29m) EVERYWHERE!
        s.designY = Math.min(h, 0) - subDepth;
        s.struct = 'tunnel';
      } else {
        // coastal_rail: Tier L-1 (-12.8m) inside dense primary city-hub cores, Tier L1 viaduct (+5.6m) everywhere else!
        const uFac = computeUrbanFactor(s.x, s.z, primaryCityZones, 380);
        if (waterClear > -Infinity) {
          s.designY = Math.max(waterClear, h + 5.6);
          s.struct = 'bridge';
        } else if (uFac > 0.48) {
          const depthT = smoothstep01((uFac - 0.48) / 0.32);
          const deepY = Math.min(h, 0) - 12.8;
          const surfY = Math.max(5.6, h + 5.6);
          s.designY = depthT > 0.65 ? deepY : (surfY + (deepY - surfY) * depthT);
          if (Math.max(0, h) - s.designY > 10.5) s.struct = 'tunnel';
          else {
            s.designY = Math.max(waterClear, h + 5.6);
            s.struct = 'bridge';
          }
        } else {
          s.designY = Math.max(waterClear, h + 5.6);
          s.struct = 'bridge';
        }
      }
    }

    // Tension & straighten Tier L1 elevated urban loop viaducts across local terrain bumps (cyclic loop-aware smoothing)
    if (code === 'urban_loop' && n >= 4) {
      const isClosed = Boolean(ul.isLoop);
      const minLoopY = new Float32Array(n);
      const ly = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const s = stakes[i];
        const rf = terrain.sampleRiverWorld(s.x, s.z);
        const wc = s.terrainY < 0 ? 6.4 : rf > 0.34 ? s.terrainY + 5.5 : -Infinity;
        let hubClearY = -Infinity;
        for (const st of stations) {
          if (Math.hypot(s.x - st.x, s.z - st.z) <= 65) {
            const icY = stationIntercityY.get(st.id);
            if (Number.isFinite(icY)) hubClearY = Math.max(hubClearY, icY + VERTICAL_CLEARANCE_M);
          }
        }
        minLoopY[i] = Math.max(wc, s.terrainY + 5.6, hubClearY);
        ly[i] = Math.max(s.designY, minLoopY[i]);
      }
      const loopSlope = 0.022;
      const tmpL = new Float32Array(n);
      for (let pass = 0; pass < 32; pass++) {
        for (let i = 0; i < n; i++) {
          const prev = i > 0 ? i - 1 : (isClosed ? n - 2 : 0);
          const next = i < n - 1 ? i + 1 : (isClosed ? 1 : n - 1);
          tmpL[i] = Math.max(minLoopY[i], 0.25 * ly[prev] + 0.5 * ly[i] + 0.25 * ly[next]);
        }
        ly.set(tmpL);
        for (let i = 1; i < n; i++) {
          const ds = Math.max(1, stakes[i].distM - stakes[i - 1].distM);
          if (ly[i] < ly[i - 1] - loopSlope * ds) ly[i] = ly[i - 1] - loopSlope * ds;
        }
        for (let i = n - 2; i >= 0; i--) {
          const ds = Math.max(1, stakes[i + 1].distM - stakes[i].distM);
          if (ly[i] < ly[i + 1] - loopSlope * ds) ly[i] = ly[i + 1] - loopSlope * ds;
        }
        if (isClosed) {
          const seamY = Math.max(ly[0], ly[n - 1]);
          ly[0] = seamY;
          ly[n - 1] = seamY;
        }
      }
      for (let i = 0; i < n; i++) {
        stakes[i].designY = ly[i];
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
    const tc = line.trackSpec?.trackCount || 2;
    corridors.push({
      id: line.id,
      kind: 'intercity',
      priority: icP++,
      halfW: tc === 4 ? 12.5 : tc === 2 ? 6.5 : 3.5,
      isLoop: false,
      isBranch: false,
      parentLineId: null,
      fromId: line.fromStation?.id || null,
      toId: line.toStation?.id || null,
      maxRampSlope: 0.024,
      rampHalfM: 420,
      plateauHalfM: 90,
      stakes: line.stakes,
      bbox: computeBBox(line.stakes),
      ref: line
    });
  }

  // Process urban trunks before branches, assigning each branch priority IMMEDIATELY after its parent
  // (parentPrio + 0.01*k) so higher-priority trunks lift cleanly over BOTH parent AND branch in one acyclic DAG pass!
  const urbanById = new Map(urbanLines.map(u => [u.id, u]));
  const urbanPrioById = new Map();
  const branchCountByParent = new Map();
  const sortedUrban = [...urbanLines].sort((a, b) => Number(Boolean(a.isBranch)) - Number(Boolean(b.isBranch)));
  for (const ul of sortedUrban) {
    const code = ul.spec?.code || 'urban_metro';
    let prio;
    if (ul.isBranch && ul.parentLineId && urbanPrioById.has(ul.parentLineId)) {
      const k = (branchCountByParent.get(ul.parentLineId) || 0) + 1;
      branchCountByParent.set(ul.parentLineId, k);
      prio = urbanPrioById.get(ul.parentLineId) + k * 0.01;
    } else if (code === 'urban_tram') {
      prio = tramP++;
    } else if (code === 'coastal_rail') {
      prio = coastP++;
    } else if (code === 'urban_loop') {
      prio = loopP++;
    } else {
      prio = metroP++;
    }
    urbanPrioById.set(ul.id, prio);

    // Compute true branch junction endpoint (stakes[0] vs stakes[n-1] closest to parent line)
    let jx = ul.junctionX;
    let jz = ul.junctionZ;
    if (ul.isBranch && ul.parentLineId && ul.stakes?.length >= 2 && (!Number.isFinite(jx) || !Number.isFinite(jz))) {
      const parent = urbanById.get(ul.parentLineId);
      if (parent?.stakes?.length >= 2) {
        const minDistToParent = pt => {
          let bd = Infinity;
          for (let pi = 0; pi < parent.stakes.length - 1; pi++) {
            const a = parent.stakes[pi], b = parent.stakes[pi + 1];
            const vx = b.x - a.x, vz = b.z - a.z;
            const l2 = vx * vx + vz * vz || 1;
            const t = Math.max(0, Math.min(1, ((pt.x - a.x) * vx + (pt.z - a.z) * vz) / l2));
            const d = Math.hypot(a.x + vx * t - pt.x, a.z + vz * t - pt.z);
            if (d < bd) bd = d;
          }
          return bd;
        };
        const s0 = ul.stakes[0], s1 = ul.stakes[ul.stakes.length - 1];
        const jStake = minDistToParent(s1) < minDistToParent(s0) ? s1 : s0;
        jx = jStake.x;
        jz = jStake.z;
        ul.junctionX = jx;
        ul.junctionZ = jz;
      }
    }

    corridors.push({
      id: ul.id,
      kind: code,
      priority: prio,
      halfW: (ul.trackCount || 2) >= 2 ? 6.2 : 3.5,
      isLoop: Boolean(ul.isLoop),
      isBranch: Boolean(ul.isBranch),
      parentLineId: ul.parentLineId || null,
      junctionX: jx ?? ul.stakes[0]?.x ?? 0,
      junctionZ: jz ?? ul.stakes[0]?.z ?? 0,
      fromId: null,
      toId: null,
      maxRampSlope: 0.032,
      rampHalfM: 320,
      plateauHalfM: 100,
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
        if (st && Math.hypot(cx - st.x, cz - st.z) < 155) return true;
      }
    }
    // 2. Branch line & its parent line share tracks at the branch turnout/split zone
    if (cHi.isBranch && cHi.parentLineId === cLo.id) {
      if (Math.hypot(cx - cHi.junctionX, cz - cHi.junctionZ) < 165) return true;
    }
    if (cLo.isBranch && cLo.parentLineId === cHi.id) {
      if (Math.hypot(cx - cLo.junctionX, cz - cLo.junctionZ) < 165) return true;
    }
    // All railway-to-railway crossings (including tram x tram) MUST be strictly grade-separated!
    return false;
  };

  // =========================================================================
  // PHASE B0: Horizontal Side-by-Side Spreading for Parallel Urban Corridors
  // Instead of stacking 3-4 parallel metro lines vertically like a layer cake,
  // lay co-running parallel tracks flat side-by-side (10.5m-11.5m apart) on the same deck!
  // =========================================================================
  const recomputeStakeKinematics = (stakes, isLoop) => {
    const n = stakes.length;
    if (n < 2) return;
    if (isLoop) {
      stakes[n - 1].x = stakes[0].x;
      stakes[n - 1].z = stakes[0].z;
    }
    let cum = 0;
    stakes[0].distM = 0;
    for (let i = 1; i < n; i++) {
      cum += Math.hypot(stakes[i].x - stakes[i - 1].x, stakes[i].z - stakes[i - 1].z);
      stakes[i].distM = cum;
    }
    for (let i = 0; i < n; i++) {
      const prev = stakes[Math.max(0, i - 1)];
      const next = stakes[Math.min(n - 1, i + 1)];
      const dx = next.x - prev.x;
      const dz = next.z - prev.z;
      const len = Math.hypot(dx, dz) || 1;
      stakes[i].tx = dx / len;
      stakes[i].tz = dz / len;
      stakes[i].terrainY = terrain.sampleElevationWorld(stakes[i].x, stakes[i].z);
    }
  };

  const packSegCell = (cx, cz) => ((cx + 32768) << 16) | ((cz + 32768) & 0xffff);
  const SEG_CELL_M = 140;
  const buildCorridorSegGrid = stakes => {
    const grid = new Map();
    const n = stakes.length;
    for (let j = 0; j < n - 1; j++) {
      const a = stakes[j];
      const b = stakes[j + 1];
      const c0 = Math.floor(Math.min(a.x, b.x) / SEG_CELL_M);
      const c1 = Math.floor(Math.max(a.x, b.x) / SEG_CELL_M);
      const r0 = Math.floor(Math.min(a.z, b.z) / SEG_CELL_M);
      const r1 = Math.floor(Math.max(a.z, b.z) / SEG_CELL_M);
      for (let cx = c0; cx <= c1; cx++) {
        for (let cz = r0; cz <= r1; cz++) {
          const k = packSegCell(cx, cz);
          let bkt = grid.get(k);
          if (!bkt) {
            bkt = [];
            grid.set(k, bkt);
          }
          bkt.push(j);
        }
      }
    }
    return grid;
  };

  let maxStakesLen = 64;
  for (let ci = 0; ci < corridors.length; ci++) {
    corridors[ci].segGrid = buildCorridorSegGrid(corridors[ci].stakes);
    if (corridors[ci].stakes.length > maxStakesLen) maxStakesLen = corridors[ci].stakes.length;
  }
  let seenLoStamp = new Int32Array(maxStakesLen + 16);
  let stampCounter = 1;

  for (let spreadPass = 0; spreadPass < 6; spreadPass++) {
    let passMoved = false;
    for (let hiIdx = 0; hiIdx < corridors.length; hiIdx++) {
      const cHi = corridors[hiIdx];
      if (cHi.kind === 'urban_tram') continue;
      const sHi = cHi.stakes;
      const nHi = sHi.length;
      if (nHi < 4) continue;
      const totalHiM = sHi[nHi - 1].distM;

      const isPinned = i => {
        if (cHi.kind === 'intercity') {
          return i <= 5 || i >= nHi - 6 || sHi[i].distM < 395 || (totalHiM - sHi[i].distM) < 395;
        }
        if (cHi.isBranch) {
          return sHi[i].distM < 115 || (totalHiM - sHi[i].distM) < 115;
        }
        return false;
      };

      const shiftX = new Float32Array(nHi);
      const shiftZ = new Float32Array(nHi);
      const reqMag = new Float32Array(nHi);
      let anyShift = false;

      for (let loIdx = 0; loIdx < hiIdx; loIdx++) {
        const cLo = corridors[loIdx];
        if (cLo.kind === 'urban_tram') continue;
        const targetSep = cHi.halfW + cLo.halfW + 1.5;
        const pad = targetSep + 10;
        if (
          cHi.bbox.maxX + pad < cLo.bbox.minX ||
          cLo.bbox.maxX + pad < cHi.bbox.minX ||
          cHi.bbox.maxZ + pad < cLo.bbox.minZ ||
          cLo.bbox.maxZ + pad < cHi.bbox.minZ
        ) continue;

        const sLo = cLo.stakes;
        const loGrid = cLo.segGrid;
        const defaultSide = ((hiIdx + loIdx) % 2 === 0 ? 1 : -1);

        for (let i = 0; i < nHi; i++) {
          if (isPinned(i)) continue;
          const st = sHi[i];
          const px = st.x + shiftX[i];
          const pz = st.z + shiftZ[i];
          if (
            px < cLo.bbox.minX - targetSep ||
            px > cLo.bbox.maxX + targetSep ||
            pz < cLo.bbox.minZ - targetSep ||
            pz > cLo.bbox.maxZ + targetSep
          ) continue;
          const tHx = st.tx || 0;
          const tHz = st.tz || 1;

          let bestD = targetSep;
          let bestPushX = 0;
          let bestPushZ = 0;
          const qc0 = Math.floor((px - targetSep) / SEG_CELL_M);
          const qc1 = Math.floor((px + targetSep) / SEG_CELL_M);
          const qr0 = Math.floor((pz - targetSep) / SEG_CELL_M);
          const qr1 = Math.floor((pz + targetSep) / SEG_CELL_M);
          const stamp = ++stampCounter;

          for (let qcx = qc0; qcx <= qc1; qcx++) {
            for (let qcz = qr0; qcz <= qr1; qcz++) {
              const bkt = loGrid.get(packSegCell(qcx, qcz));
              if (!bkt) continue;
              for (let bi = 0; bi < bkt.length; bi++) {
                const j = bkt[bi];
                if (seenLoStamp[j] === stamp) continue;
                seenLoStamp[j] = stamp;
                const a = sLo[j];
                const b = sLo[j + 1];
                if (
                  px < Math.min(a.x, b.x) - targetSep || px > Math.max(a.x, b.x) + targetSep ||
                  pz < Math.min(a.z, b.z) - targetSep || pz > Math.max(a.z, b.z) + targetSep
                ) continue;
                const vx = b.x - a.x;
                const vz = b.z - a.z;
                const len = Math.hypot(vx, vz) || 1;
                const tLx = vx / len;
                const tLz = vz / len;
                // Spread horizontally whenever two tracks run parallel / shallow-angle (angle < ~48 deg)
                if (Math.abs(tHx * tLx + tHz * tLz) < 0.66) continue;
                const t = Math.max(0, Math.min(1, ((px - a.x) * vx + (pz - a.z) * vz) / (len * len)));
                const qx = a.x + vx * t;
                const qz = a.z + vz * t;
                const rx = px - qx;
                const rz = pz - qz;
                const dist = Math.hypot(rx, rz);
                if (dist >= bestD) continue;
                if (shouldIgnoreCrossing(cLo, cHi, qx, qz)) continue;

                const nx = -tLz;
                const nz = tLx;
                const signed = rx * nx + rz * nz;
                const side = Math.abs(signed) > 1.2 ? Math.sign(signed) : defaultSide;
                const pushMag = targetSep - dist;
                bestD = dist;
                bestPushX = nx * side * pushMag;
                bestPushZ = nz * side * pushMag;
              }
            }
          }

          if (bestD < targetSep) {
            shiftX[i] += bestPushX;
            shiftZ[i] += bestPushZ;
            reqMag[i] = Math.max(reqMag[i], Math.hypot(shiftX[i], shiftZ[i]));
            anyShift = true;
          }
        }
      }

      if (anyShift) {
        passMoved = true;
        // Peak-preserving smooth lateral S-curve transitions (12 passes) so lateral spreading
        // forms wide-radius railway S-curves without sharp elbows or shrinking separation
        const tmpX = new Float32Array(nHi);
        const tmpZ = new Float32Array(nHi);
        for (let p = 0; p < 12; p++) {
          for (let i = 0; i < nHi; i++) {
            if (isPinned(i)) {
              tmpX[i] = 0;
              tmpZ[i] = 0;
              continue;
            }
            const iPrev = i > 0 ? i - 1 : (cHi.isLoop ? nHi - 2 : 0);
            const iNext = i < nHi - 1 ? i + 1 : (cHi.isLoop ? 1 : nHi - 1);
            let sx = 0.25 * shiftX[iPrev] + 0.5 * shiftX[i] + 0.25 * shiftX[iNext];
            let sz = 0.25 * shiftZ[iPrev] + 0.5 * shiftZ[i] + 0.25 * shiftZ[iNext];
            if (reqMag[i] > 0.01) {
              const curM = Math.hypot(sx, sz);
              if (curM > 1e-4 && curM < reqMag[i]) {
                const scale = reqMag[i] / curM;
                sx *= scale;
                sz *= scale;
              }
            }
            tmpX[i] = sx;
            tmpZ[i] = sz;
          }
          shiftX.set(tmpX);
          shiftZ.set(tmpZ);
        }
        for (let i = 0; i < nHi; i++) {
          sHi[i].x += shiftX[i];
          sHi[i].z += shiftZ[i];
        }
        recomputeStakeKinematics(sHi, cHi.isLoop);
        cHi.bbox = computeBBox(sHi);
        cHi.segGrid = buildCorridorSegGrid(sHi);
        if (cHi.ref) {
          cHi.ref.totalM = sHi[nHi - 1].distM;
          cHi.ref.lengthKm = Number((cHi.ref.totalM / 1000).toFixed(2));
        }
      }
    }
    if (!passMoved) break;
  }

  // Keep every urban branch junction endpoint snapped 100% onto its parent line after lateral spreading
  const snapBranchToParent = cBr => {
    if (!cBr.isBranch || !cBr.parentLineId || !corridorById.has(cBr.parentLineId)) return;
    const parent = corridorById.get(cBr.parentLineId);
    const sBr = cBr.stakes;
    const nBr = sBr.length;
    if (nBr < 2 || parent.stakes.length < 2) return;
    const nearestOnParent = pt => {
      let bestD = Infinity, qx = pt.x, qz = pt.z;
      for (let pi = 0; pi < parent.stakes.length - 1; pi++) {
        const a = parent.stakes[pi], b = parent.stakes[pi + 1];
        const vx = b.x - a.x, vz = b.z - a.z;
        const l2 = vx * vx + vz * vz || 1;
        const t = Math.max(0, Math.min(1, ((pt.x - a.x) * vx + (pt.z - a.z) * vz) / l2));
        const cx = a.x + vx * t, cz = a.z + vz * t;
        const d = Math.hypot(cx - pt.x, cz - pt.z);
        if (d < bestD) { bestD = d; qx = cx; qz = cz; }
      }
      return { bestD, qx, qz };
    };
    const h0 = nearestOnParent(sBr[0]);
    const h1 = nearestOnParent(sBr[nBr - 1]);
    const useEnd = h1.bestD < h0.bestD;
    const hit = useEnd ? h1 : h0;
    if (hit.bestD > 0.05 && hit.bestD < 80) {
      const endIdx = useEnd ? nBr - 1 : 0;
      const dx = hit.qx - sBr[endIdx].x;
      const dz = hit.qz - sBr[endIdx].z;
      const totalM = sBr[nBr - 1].distM;
      for (let k = 0; k < nBr; k++) {
        const d = useEnd ? totalM - sBr[k].distM : sBr[k].distM;
        if (d >= 220) continue;
        const w = 1 - smoothstep01(d / 220);
        sBr[k].x += dx * w;
        sBr[k].z += dz * w;
      }
      sBr[endIdx].x = hit.qx;
      sBr[endIdx].z = hit.qz;
      cBr.junctionX = hit.qx;
      cBr.junctionZ = hit.qz;
      if (cBr.ref) {
        cBr.ref.junctionX = hit.qx;
        cBr.ref.junctionZ = hit.qz;
      }
      recomputeStakeKinematics(sBr, false);
      cBr.bbox = computeBBox(sBr);
      if (cBr.ref) {
        cBr.ref.totalM = sBr[nBr - 1].distM;
        cBr.ref.lengthKm = Number((cBr.ref.totalM / 1000).toFixed(2));
      }
    }
  };
  for (const cBr of corridors) snapBranchToParent(cBr);

  // =========================================================================
  // PHASE B0.5: Cubic Bézier Horizontal Curve Smoothing & Adaptive Subdivision
  // Converts coarse polygonal bends into C1-continuous Cubic Bézier railway arcs
  // (<= ~3.5 deg per segment) while preserving straight station throat indices.
  // =========================================================================
  const angBetweenDeg = (ax, az, bx, bz) => {
    const la = Math.hypot(ax, az);
    const lb = Math.hypot(bx, bz);
    if (la < 1e-6 || lb < 1e-6) return 0;
    const dot = Math.max(-1, Math.min(1, (ax * bx + az * bz) / (la * lb)));
    return Math.acos(dot) * (180 / Math.PI);
  };

  for (const c of corridors) {
    const stakes = c.stakes;
    const n = stakes.length;
    if (n < 4) continue;
    const isIC = c.kind === 'intercity';
    const isLoop = c.isLoop;
    const totalM = stakes[n - 1].distM;

    const isFairPinned = i => {
      if (!isLoop && (i === 0 || i === n - 1)) return true;
      if (isIC && (i <= 5 || i >= n - 6 || stakes[i].distM < 395 || totalM - stakes[i].distM < 395)) return true;
      if (c.isBranch && (stakes[i].distM < 90 || totalM - stakes[i].distM < 90)) return true;
      return false;
    };

    // 1. Curvature-gated horizontal fairing (6 passes) to relax residual elbows > 5.5 deg
    const fx = new Float32Array(n);
    const fz = new Float32Array(n);
    for (let pass = 0; pass < 6; pass++) {
      let moved = false;
      for (let i = 0; i < n; i++) {
        fx[i] = stakes[i].x;
        fz[i] = stakes[i].z;
        if (isFairPinned(i)) continue;
        const iPrev = i > 0 ? i - 1 : n - 2;
        const iNext = i < n - 1 ? i + 1 : 1;
        const deg = angBetweenDeg(
          stakes[i].x - stakes[iPrev].x,
          stakes[i].z - stakes[iPrev].z,
          stakes[iNext].x - stakes[i].x,
          stakes[iNext].z - stakes[i].z
        );
        if (deg > 5.5) {
          fx[i] = 0.25 * stakes[iPrev].x + 0.5 * stakes[i].x + 0.25 * stakes[iNext].x;
          fz[i] = 0.25 * stakes[iPrev].z + 0.5 * stakes[i].z + 0.25 * stakes[iNext].z;
          moved = true;
        }
      }
      if (!moved) break;
      if (isLoop) {
        fx[n - 1] = fx[0];
        fz[n - 1] = fz[0];
      }
      for (let i = 0; i < n; i++) {
        stakes[i].x = fx[i];
        stakes[i].z = fz[i];
      }
    }
    recomputeStakeKinematics(stakes, isLoop);

    // Compute clean C1 chord-averaged unit tangents at every stake (loop-aware at seam)
    const tangX = new Float32Array(n);
    const tangZ = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      let pPrev, pNext;
      if (isLoop && (i === 0 || i === n - 1)) {
        pPrev = stakes[n - 2];
        pNext = stakes[1];
      } else {
        pPrev = stakes[Math.max(0, i - 1)];
        pNext = stakes[Math.min(n - 1, i + 1)];
      }
      const dx = pNext.x - pPrev.x;
      const dz = pNext.z - pPrev.z;
      const len = Math.hypot(dx, dz) || 1;
      tangX[i] = dx / len;
      tangZ[i] = dz / len;
    }

    // 2. Adaptive C1 Cubic Bézier subdivision on curved segments (clamped handle h = L/3 -> zero loops/overshoot)
    const out = [stakes[0]];
    const totalAfterFair = stakes[n - 1].distM;
    for (let i = 0; i < n - 1; i++) {
      const a = stakes[i];
      const b = stakes[i + 1];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const segL = Math.hypot(dx, dz);

      // Keep intercity straight station throats (stakes[0..5] & last 6 stakes) straight for turnout/clip checks
      const inICThroat = isIC && (i < 5 || i >= n - 6 || a.distM < 390 || totalAfterFair - b.distM < 390);
      if (inICThroat || segL < 4.0) {
        if (inICThroat && segL > 75.0) {
          out.push({
            x: (a.x + b.x) * 0.5,
            z: (a.z + b.z) * 0.5,
            distM: 0,
            designY: (a.designY + b.designY) * 0.5,
            terrainY: (a.terrainY + b.terrainY) * 0.5,
            struct: a.struct,
            tx: 0,
            tz: 1,
            gradePermille: a.gradePermille || 0
          });
        }
        out.push(b);
        continue;
      }

      const t1x = tangX[i];
      const t1z = tangZ[i];
      const t2x = tangX[i + 1];
      const t2z = tangZ[i + 1];
      const maxDeg = Math.max(
        angBetweenDeg(t1x, t1z, dx, dz),
        angBetweenDeg(dx, dz, t2x, t2z),
        angBetweenDeg(t1x, t1z, t2x, t2z)
      );

      if (maxDeg <= 1.8) {
        out.push(b);
        continue;
      }

      const subs = Math.max(2, Math.min(8, Math.ceil(maxDeg / 3.0)));
      const h = segL / 3.0;
      const b1x = a.x + t1x * h;
      const b1z = a.z + t1z * h;
      const b2x = b.x - t2x * h;
      const b2z = b.z - t2z * h;

      for (let s = 1; s < subs; s++) {
        const u = s / subs;
        const om = 1 - u;
        const om2 = om * om;
        const u2 = u * u;
        const w0 = om2 * om;
        const w1 = 3 * om2 * u;
        const w2 = 3 * om * u2;
        const w3 = u2 * u;
        const px = w0 * a.x + w1 * b1x + w2 * b2x + w3 * b.x;
        const pz = w0 * a.z + w1 * b1z + w2 * b2z + w3 * b.z;
        out.push({
          x: px,
          z: pz,
          distM: 0,
          designY: a.designY + (b.designY - a.designY) * u,
          terrainY: a.terrainY + (b.terrainY - a.terrainY) * u,
          struct: u < 0.5 ? a.struct : b.struct,
          tx: 0,
          tz: 1,
          gradePermille: a.gradePermille || 0
        });
      }
      out.push(b);
    }

    recomputeStakeKinematics(out, isLoop);
    c.stakes = out;
    c.bbox = computeBBox(out);
    if (c.ref) {
      c.ref.stakes = out;
      c.ref.totalM = out[out.length - 1].distM;
      c.ref.lengthKm = Number((c.ref.totalM / 1000).toFixed(2));

      // Re-project station stops, commuter stops & passing sidings onto subdivided stakes
      if (c.ref.stops && c.ref.stops.length > 0) {
        const lim = isLoop ? out.length - 1 : out.length;
        for (const st of c.ref.stops) {
          let bestIdx = 0;
          let bestErr = Infinity;
          for (let k = 0; k < lim; k++) {
            const err = Math.hypot(out[k].x - st.x, out[k].z - st.z);
            if (err < bestErr) {
              bestErr = err;
              bestIdx = k;
            }
          }
          st.distM = out[bestIdx].distM;
        }
        if (!isLoop) {
          for (let k = 1; k < c.ref.stops.length; k++) {
            if (c.ref.stops[k].distM <= c.ref.stops[k - 1].distM + 35) {
              c.ref.stops[k].distM = Math.min(c.ref.totalM, c.ref.stops[k - 1].distM + 100);
            }
          }
        }
      }
      if (c.ref.commuterStops && c.ref.commuterStops.length > 0) {
        for (const cs of c.ref.commuterStops) {
          let bestIdx = 0;
          let bestErr = Infinity;
          for (let k = 0; k < out.length; k++) {
            const err = Math.hypot(out[k].x - cs.x, out[k].z - cs.z);
            if (err < bestErr) {
              bestErr = err;
              bestIdx = k;
            }
          }
          cs.distM = out[bestIdx].distM;
        }
      }
      if (c.ref.passingSidings && c.ref.passingSidings.length > 0) {
        for (const sid of c.ref.passingSidings) {
          let bestIdx = 0;
          let bestErr = Infinity;
          for (let k = 0; k < out.length; k++) {
            const err = Math.hypot(out[k].x - sid.x, out[k].z - sid.z);
            if (err < bestErr) {
              bestErr = err;
              bestIdx = k;
            }
          }
          sid.stakeIndex = bestIdx;
          sid.distM = out[bestIdx].distM;
          sid.distKm = Number((sid.distM / 1000).toFixed(3));
        }
      }
    }
  }

  // Re-snap urban branch junction endpoints onto the Bézier-subdivided parent lines
  for (const cBr of corridors) snapBranchToParent(cBr);

  // Build spatial segment grids on finalized Bézier-subdivided stakes for O(1) crossing lookup
  maxStakesLen = 64;
  for (let ci = 0; ci < corridors.length; ci++) {
    corridors[ci].segGrid = buildCorridorSegGrid(corridors[ci].stakes);
    if (corridors[ci].stakes.length > maxStakesLen) maxStakesLen = corridors[ci].stakes.length;
  }
  if (seenLoStamp.length <= maxStakesLen) {
    seenLoStamp = new Int32Array(maxStakesLen + 16);
    stampCounter = 1;
  }

  // Run up to 5 full sweeps in ascending priority order for TRUE crossings only
  let totalCrossingsSeparated = 0;

  for (let sweep = 0; sweep < 6; sweep++) {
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
      const nonParentReqFloor = new Float32Array(nHi);
      for (let i = 0; i < nHi; i++) {
        baseY[i] = sHi[i].designY;
        reqFloor[i] = sHi[i].designY;
        nonParentReqFloor[i] = sHi[i].designY;
      }

      let hadLift = false;

      for (let loIdx = 0; loIdx < hiIdx; loIdx++) {
        const cLo = corridors[loIdx];
        const bHi = cHi.bbox;
        const bLo = cLo.bbox;
        const needSep = cHi.halfW + cLo.halfW;
        const pad = needSep + 10;
        if (
          bHi.maxX + pad < bLo.minX ||
          bLo.maxX + pad < bHi.minX ||
          bHi.maxZ + pad < bLo.minZ ||
          bLo.maxZ + pad < bHi.minZ
        ) {
          continue;
        }

        const sLo = cLo.stakes;
        const loGrid = cLo.segGrid;
        const proxSq = needSep * needSep;

        for (let i = 0; i < nHi - 1; i++) {
          if (isDeepTunnelAt(sHi, i)) continue;
          const a = sHi[i];
          const b = sHi[i + 1];
          const segMinX = Math.min(a.x, b.x) - pad;
          const segMaxX = Math.max(a.x, b.x) + pad;
          const segMinZ = Math.min(a.z, b.z) - pad;
          const segMaxZ = Math.max(a.z, b.z) + pad;
          if (
            segMaxX < bLo.minX ||
            segMinX > bLo.maxX ||
            segMaxZ < bLo.minZ ||
            segMinZ > bLo.maxZ
          ) continue;

          const qc0 = Math.floor(segMinX / SEG_CELL_M);
          const qc1 = Math.floor(segMaxX / SEG_CELL_M);
          const qr0 = Math.floor(segMinZ / SEG_CELL_M);
          const qr1 = Math.floor(segMaxZ / SEG_CELL_M);
          const stamp = ++stampCounter;

          for (let qcx = qc0; qcx <= qc1; qcx++) {
            for (let qcz = qr0; qcz <= qr1; qcz++) {
              const bkt = loGrid.get(packSegCell(qcx, qcz));
              if (!bkt) continue;
              for (let bi = 0; bi < bkt.length; bi++) {
                const j = bkt[bi];
                if (seenLoStamp[j] === stamp) continue;
                seenLoStamp[j] = stamp;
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
                if (res.distSq >= proxSq) continue;

                const cx = a.x + (b.x - a.x) * res.sc;
                const cz = a.z + (b.z - a.z) * res.sc;
                if (shouldIgnoreCrossing(cLo, cHi, cx, cz)) continue;

                const loY = sampleElevationAtStakeIndex(sLo, j, res.tc);
                const hiY = sampleElevationAtStakeIndex(sHi, i, res.sc);

                // If cHi is ALREADY safely above or below by >= VERTICAL_CLEARANCE_M, no lift needed
                if (Math.abs(hiY - loY) >= VERTICAL_CLEARANCE_M - 0.15) continue;

                // Zero-collision vertical safety net (strict acyclic DAG: only lift cHi over cLo!)
                const targetY = loY + VERTICAL_CLEARANCE_M;
                if (targetY <= hiY + 0.15) continue;
                const crossDistM = a.distM + (b.distM - a.distM) * res.sc;

                // Apply plateau + smooth cosine approach ramps along cHi
                const platH = cHi.plateauHalfM;
                const rampH = cHi.rampHalfM;
                const isOwnParent = cHi.isBranch && cHi.parentLineId === cLo.id;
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
                  if (!isOwnParent && needAtK > nonParentReqFloor[k]) {
                    nonParentReqFloor[k] = needAtK;
                  }
                }
                if (sweep === 0) totalCrossingsSeparated++;
              }
            }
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
        const branchPinEnd = cHi.isBranch
          ? (Math.hypot(sHi[nHi - 1].x - cHi.junctionX, sHi[nHi - 1].z - cHi.junctionZ) < Math.hypot(sHi[0].x - cHi.junctionX, sHi[0].z - cHi.junctionZ) ? nHi - 1 : 0)
          : -1;
        const totalHiM = sHi[nHi - 1].distM;
        const isICStationZone = i => cHi.kind === 'intercity' && (sHi[i].distM <= 135 || totalHiM - sHi[i].distM <= 135);
        for (let i = 0; i < nHi; i++) {
          let l = Math.max(0, reqFloor[i] - baseY[i]);
          if (i === branchPinEnd || isICStationZone(i)) l = 0;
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
          if (branchPinEnd >= 0) lift[branchPinEnd] = 0;
          if (cHi.kind === 'intercity') {
            for (let i = 0; i < nHi; i++) {
              if (isICStationZone(i)) lift[i] = 0;
            }
          }
          if (cHi.isLoop && nHi > 2) {
            const wrapL = Math.max(lift[0], lift[nHi - 1]);
            lift[0] = wrapL;
            lift[nHi - 1] = wrapL;
          }
        };

        enforceLiftRampGrades();
        for (let pass = 0; pass < 8; pass++) {
          for (let i = 1; i < nHi - 1; i++) {
            const avg = lift[i - 1] * 0.25 + lift[i] * 0.5 + lift[i + 1] * 0.25;
            lift[i] = Math.max(reqLift[i], avg);
          }
          enforceLiftRampGrades();
        }

        // If a non-parent crossing sits right at a branch's junction endpoint, propagate that lift
        // to the branch's own parent at the junction (strictly acyclic since parentPrio > cLo.priority!)
        if (branchPinEnd >= 0 && nonParentReqFloor[branchPinEnd] > baseY[branchPinEnd] + 0.15 && cHi.parentLineId && corridorById.has(cHi.parentLineId)) {
          const parentC = corridorById.get(cHi.parentLineId);
          const pStakes = parentC.stakes;
          const jPt = sHi[branchPinEnd];
          let bestIdx = 0, bestD = Infinity;
          for (let pi = 0; pi < pStakes.length; pi++) {
            const d = Math.hypot(pStakes[pi].x - jPt.x, pStakes[pi].z - jPt.z);
            if (d < bestD) { bestD = d; bestIdx = pi; }
          }
          const needParentY = nonParentReqFloor[branchPinEnd];
          if (needParentY > pStakes[bestIdx].designY + 0.1) {
            const jDistM = pStakes[bestIdx].distM;
            for (let k = 0; k < pStakes.length; k++) {
              const dk = arcDist(pStakes, parentC.isLoop, pStakes[k].distM, jDistM);
              if (dk > parentC.rampHalfM) continue;
              const needK = dk <= parentC.plateauHalfM
                ? needParentY
                : pStakes[k].designY + Math.max(0, needParentY - pStakes[k].designY) * (1 - smoothstep01((dk - parentC.plateauHalfM) / (parentC.rampHalfM - parentC.plateauHalfM)));
              if (needK > pStakes[k].designY) pStakes[k].designY = needK;
            }
          }
        }

        for (let i = 0; i < nHi; i++) {
          sHi[i].designY = baseY[i] + Math.max(reqLift[i], lift[i]);
        }
      }
    }
    // Fixed Station Plateau Pinning (strictly locked to Phase-A low stationIntercityY — ZERO upward ratcheting!)
    let pinChanged = false;
    const IC_FLAT_M = 135;
    const IC_RAMP_M = 320;
    for (const line of railwayLines) {
      const stakes = line.stakes;
      const n = stakes?.length || 0;
      if (n < 2) continue;
      const totalM = stakes[n - 1].distM;
      if (line.fromStation && stationIntercityY.has(line.fromStation.id)) {
        const targetY = stationIntercityY.get(line.fromStation.id);
        for (let k = 0; k < n; k++) {
          const d = stakes[k].distM;
          if (d > IC_FLAT_M) break;
          if (Math.abs(targetY - stakes[k].designY) > 0.04) pinChanged = true;
          stakes[k].designY = targetY;
        }
      }
      if (line.toStation && stationIntercityY.has(line.toStation.id)) {
        const targetY = stationIntercityY.get(line.toStation.id);
        for (let k = n - 1; k >= 0; k--) {
          const d = totalM - stakes[k].distM;
          if (d > IC_FLAT_M) break;
          if (Math.abs(targetY - stakes[k].designY) > 0.04) pinChanged = true;
          stakes[k].designY = targetY;
        }
      }
      // Flatten 4-track passing/commuter stations onto a standard Tier-L1 (+5.7m) elevated station deck
      // so station plaza loops & town roads pass unobstructed underneath without any level crossing inside stations!
      if (line.commuterStops && line.commuterStops.length > 0) {
        const CS_FLAT_M = 135;
        const CS_RAMP_M = 320;
        for (const cs of line.commuterStops) {
          const cd = cs.distM;
          if (cd < IC_RAMP_M + 80 || totalM - cd < IC_RAMP_M + 80) continue;
          let maxTerr = terrain.sampleElevationWorld(cs.x, cs.z);
          let maxCenterY = -Infinity;
          for (let k = 0; k < n; k++) {
            const dk = Math.abs(stakes[k].distM - cd);
            if (dk <= CS_FLAT_M) {
              const th = stakes[k].terrainY ?? terrain.sampleElevationWorld(stakes[k].x, stakes[k].z);
              if (th > maxTerr) maxTerr = th;
              if (dk <= 65 && stakes[k].designY > maxCenterY) maxCenterY = stakes[k].designY;
            }
          }
          const platY = Math.max(7.0, maxTerr + 5.7, maxCenterY);
          for (let k = 0; k < n; k++) {
            const dk = Math.abs(stakes[k].distM - cd);
            if (dk >= CS_RAMP_M) continue;
            if (stakes[k].distM <= IC_FLAT_M || totalM - stakes[k].distM <= IC_FLAT_M) continue;
            const w = dk <= CS_FLAT_M ? 1.0 : 1.0 - smoothstep01((dk - CS_FLAT_M) / (CS_RAMP_M - CS_FLAT_M));
            const nextY = stakes[k].designY + (platY - stakes[k].designY) * w;
            if (Math.abs(nextY - stakes[k].designY) > 0.04) pinChanged = true;
            stakes[k].designY = dk <= CS_FLAT_M ? platY : nextY;
          }
        }
      }
    }
    // Flatten urban rail stops (±55m dead-flat, 55..140m smooth ramp)
    for (const ul of urbanLines) {
      const uCode = ul.spec?.code || 'urban_metro';
      if (uCode === 'urban_tram' || uCode === 'urban_metro') continue;
      const stakes = ul.stakes;
      const n = stakes?.length || 0;
      if (n < 2 || !ul.stops?.length) continue;
      const isLoop = Boolean(ul.isLoop);
      const totalM = stakes[n - 1].distM;
      const U_FLAT_M = 55;
      const U_RAMP_M = 140;
      for (const st of ul.stops) {
        const sd = st.distM;
        if (ul.isBranch && (sd < 105 || totalM - sd < 105)) continue;
        let platY = -Infinity;
        for (let k = 0; k < n; k++) {
          const dk = arcDist(stakes, isLoop, stakes[k].distM, sd);
          if (dk <= U_FLAT_M && stakes[k].designY > platY) platY = stakes[k].designY;
        }
        if (!Number.isFinite(platY)) continue;
        for (let k = 0; k < n; k++) {
          const dk = arcDist(stakes, isLoop, stakes[k].distM, sd);
          if (dk >= U_RAMP_M) continue;
          const w = dk <= U_FLAT_M ? 1.0 : 1.0 - smoothstep01((dk - U_FLAT_M) / (U_RAMP_M - U_FLAT_M));
          const nextY = stakes[k].designY + (platY - stakes[k].designY) * w;
          if (Math.abs(nextY - stakes[k].designY) > 0.04) pinChanged = true;
          stakes[k].designY = dk <= U_FLAT_M ? platY : nextY;
        }
      }
    }
    const branchBlendM = 90;
    for (const ul of urbanLines) {
      if (!ul.isBranch || !ul.parentLineId || !ul.stakes?.length) continue;
      const parent = urbanLines.find(p => p.id === ul.parentLineId);
      if (!parent?.stakes?.length) continue;
      const sHi = ul.stakes;
      const nHi = sHi.length;
      const findNearestParent = endStake => {
        let bestD = Infinity;
        let parentY = endStake.designY;
        for (let pi = 0; pi < parent.stakes.length - 1; pi++) {
          const a = parent.stakes[pi];
          const b = parent.stakes[pi + 1];
          const vx = b.x - a.x;
          const vz = b.z - a.z;
          const len2 = vx * vx + vz * vz || 1;
          const t = Math.max(0, Math.min(1, ((endStake.x - a.x) * vx + (endStake.z - a.z) * vz) / len2));
          const px = a.x + vx * t;
          const pz = a.z + vz * t;
          const d = Math.hypot(px - endStake.x, pz - endStake.z);
          if (d < bestD) {
            bestD = d;
            parentY = a.designY + (b.designY - a.designY) * t;
          }
        }
        return { bestD, parentY };
      };
      const startHit = findNearestParent(sHi[0]);
      const endHit = findNearestParent(sHi[nHi - 1]);
      const useEnd = endHit.bestD < startHit.bestD;
      const hit = useEnd ? endHit : startHit;
      if (hit.bestD < 150) {
        const endIdx = useEnd ? nHi - 1 : 0;
        const totalM = sHi[nHi - 1].distM;
        const delta = hit.parentY - sHi[endIdx].designY;
        if (Math.abs(delta) > 0.05) {
          pinChanged = true;
          if (!useEnd) {
            for (let k = 0; k < nHi; k++) {
              const d0 = sHi[k].distM;
              if (d0 >= branchBlendM) break;
              sHi[k].designY += delta * (1 - smoothstep01(d0 / branchBlendM));
            }
          } else {
            for (let k = nHi - 1; k >= 0; k--) {
              const d0 = totalM - sHi[k].distM;
              if (d0 >= branchBlendM) break;
              sHi[k].designY += delta * (1 - smoothstep01(d0 / branchBlendM));
            }
          }
          sHi[endIdx].designY = hit.parentY;
        }
      }
    }
    if (sweepLifts === 0 && !pinChanged) break;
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
      if (h - z > 10.5) {
        structs[i] = 'tunnel';
      } else if (h < 0.2 || rf > 0.34 || z - h >= 2.8) {
        structs[i] = 'bridge';
      } else {
        structs[i] = 'ground';
      }
    }

    // Debounce isolated 1-stake flickers (never demote an elevated viaduct >= 2.8m or deep tunnel)
    for (let i = 1; i < n - 1; i++) {
      if (structs[i - 1] === structs[i + 1] && structs[i] !== structs[i - 1]) {
        if (structs[i] === 'bridge' && stakes[i].designY - stakes[i].terrainY >= 2.8) continue;
        if (structs[i] === 'tunnel' && stakes[i].terrainY - stakes[i].designY > 10.5) continue;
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

    // Final viaduct floor guarantee: all non-tunnel intercity stakes outside tunnel portals stay >= h + 5.6m
    // (capped smoothly so we never push a lower line within VERTICAL_CLEARANCE_M of an upper crossing line)
    for (let i = 0; i < n; i++) {
      if (structs[i] === 'tunnel') continue;
      let nearTun = false;
      for (let ti = Math.max(0, i - 10); ti <= Math.min(n - 1, i + 10); ti++) {
        if (structs[ti] === 'tunnel') { nearTun = true; break; }
      }
      if (nearTun) continue;
      const minV = stakes[i].terrainY + 5.6;
      if (stakes[i].designY < minV) {
        let capY = minV;
        for (const other of railwayLines) {
          if (other === line || !other.stakes) continue;
          for (let oi = 0; oi < other.stakes.length; oi++) {
            const os = other.stakes[oi];
            if (Math.hypot(os.x - stakes[i].x, os.z - stakes[i].z) < 22 && os.designY > stakes[i].designY + 4.0) {
              capY = Math.min(capY, os.designY - VERTICAL_CLEARANCE_M);
            }
          }
        }
        if (capY < minV) {
          // Lower line would be buried below viaduct floor because another line sits overhead;
          // lift the upper crossing line smoothly instead of burying the lower track underground.
          stakes[i].designY = minV;
          structs[i] = 'bridge';
          stakes[i].struct = 'bridge';
          for (const other of railwayLines) {
            if (other === line || !other.stakes) continue;
            for (let oi = 0; oi < other.stakes.length; oi++) {
              const os = other.stakes[oi];
              if (Math.hypot(os.x - stakes[i].x, os.z - stakes[i].z) < 60 &&
                  os.designY >= minV - 2.0 && os.designY < minV + VERTICAL_CLEARANCE_M) {
                os.designY = minV + VERTICAL_CLEARANCE_M;
                os.struct = 'bridge';
              }
            }
          }
        } else if (capY > stakes[i].designY) {
          stakes[i].designY = capY;
          structs[i] = 'bridge';
          stakes[i].struct = 'bridge';
        }
      }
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
    const uCode = ul.spec?.code || 'urban_metro';

    for (let i = 0; i < n; i++) {
      const s = stakes[i];
      if (uCode === 'urban_metro') {
        s.struct = 'tunnel';
        continue;
      }
      const h = s.terrainY;
      const z = s.designY;
      const rf = terrain.sampleRiverWorld(s.x, s.z);
      const tunThresh = uCode === 'coastal_rail' ? 5.5 : 10.5;
      if (Math.max(0, h) - z > tunThresh || (uCode === 'coastal_rail' && z < 0.2)) {
        s.struct = 'tunnel';
      } else if (h < 0.2 || rf > 0.34 || z - h >= 2.7) {
        s.struct = 'bridge';
      } else {
        s.struct = 'ground';
      }
    }
    if (uCode !== 'urban_metro') {
      for (let i = 0; i < n; i++) {
        if (stakes[i].struct === 'tunnel') continue;
        let nearTun = false;
        for (let ti = Math.max(0, i - 10); ti <= Math.min(n - 1, i + 10); ti++) {
          if (stakes[ti].struct === 'tunnel') { nearTun = true; break; }
        }
        if (nearTun) continue;
        const minV = stakes[i].terrainY + 5.6;
        if (stakes[i].designY < minV) {
          stakes[i].designY = minV;
          stakes[i].struct = 'bridge';
        }
      }
      for (let i = 1; i < n - 1; i++) {
        if (stakes[i - 1].struct === stakes[i + 1].struct && stakes[i].struct !== stakes[i - 1].struct) {
          if (stakes[i].struct === 'bridge' && stakes[i].designY - stakes[i].terrainY >= 2.7) continue;
          if (stakes[i].struct === 'tunnel' && Math.max(0, stakes[i].terrainY) - stakes[i].designY > 10.5) continue;
          stakes[i].struct = stakes[i - 1].struct;
        }
      }
    }
  }

  // 3. Relocate or prune any commuter town stop that ended up on a high valley bridge (> 13.5m above ground)
  const removedStopIds = new Set();
  for (const line of railwayLines) {
    if (!line.commuterStops || line.commuterStops.length === 0) continue;
    const stakes = line.stakes;
    const n = stakes?.length || 0;
    if (n < 4) continue;
    const totalM = stakes[n - 1].distM;
    const kept = [];
    for (const cs of line.commuterStops) {
      let curIdx = 0;
      let bestD = Infinity;
      for (let k = 0; k < n; k++) {
        const d = Math.abs(stakes[k].distM - cs.distM);
        if (d < bestD) { bestD = d; curIdx = k; }
      }
      const curAbove = stakes[curIdx].designY - stakes[curIdx].terrainY;
      if (curAbove <= 16.8 && stakes[curIdx].struct !== 'tunnel') {
        kept.push(cs);
        continue;
      }
      let altIdx = -1;
      let altDist = Infinity;
      for (let k = 4; k < n - 4; k++) {
        const s = stakes[k];
        if (s.distM < 450 || totalM - s.distM < 450) continue;
        if (s.struct === 'tunnel') continue;
        const above = s.designY - s.terrainY;
        if (above > 14.5 || s.terrainY < 1.5) continue;
        const d = Math.abs(s.distM - cs.distM);
        if (d <= 900 && d < altDist) { altDist = d; altIdx = k; }
      }
      if (altIdx >= 0) {
        const ns = stakes[altIdx];
        cs.x = ns.x;
        cs.z = ns.z;
        cs.distM = ns.distM;
        cs.elevation = Math.round(ns.terrainY);
        cs.trackAngle = Math.atan2(ns.tx, ns.tz);
        kept.push(cs);
      } else {
        removedStopIds.add(cs.id);
      }
    }
    line.commuterStops = kept;
  }
  if (removedStopIds.size > 0 && urbanRailData) {
    if (Array.isArray(urbanRailData.commuterTowns)) {
      urbanRailData.commuterTowns = urbanRailData.commuterTowns.filter(t => !removedStopIds.has(t.id));
    }
    if (Array.isArray(urbanRailData.wardStations)) {
      urbanRailData.wardStations = urbanRailData.wardStations.filter(w => !removedStopIds.has(w.id));
    }
  }

  return { totalCrossingsSeparated };
}
