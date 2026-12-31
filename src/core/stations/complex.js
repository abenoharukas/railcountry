// Pure station complex planning module (zero Three.js / scene dependencies).
// Extracted from UrbanWorldGenerator.buildAndRegisterStationComplex with exact parity.

import { computeLinePassingZones } from '../trains.js';

const FLAT_WALLS = Object.freeze([0xeeeff2, 0xe8ecef, 0xf2efe9, 0xebe9e3]);
const FLAT_ROOFS = Object.freeze([0xd7dee5, 0xd0d7de, 0xdfdcd4, 0xcbd3da]);

function normTwoPi(a) {
  const r = a % (Math.PI * 2);
  return r < 0 ? r + Math.PI * 2 : r;
}

/**
 * Walk exact polyline arc-length (+1 or -1) from (segIdx, tSeg) along railway stakes,
 * preserving 3D designY elevation.
 */
export function walkPolylineFromSeg(stakes, isLoop, segIdx, tSeg, stepM, dir) {
  const n = stakes.length;
  const yAt = (idx) => stakes[idx]?.designY ?? stakes[idx]?.terrainY ?? 0;
  let cx = stakes[segIdx].x + (stakes[segIdx + 1].x - stakes[segIdx].x) * tSeg;
  let cz = stakes[segIdx].z + (stakes[segIdx + 1].z - stakes[segIdx].z) * tSeg;
  let cy = yAt(segIdx) + (yAt(segIdx + 1) - yAt(segIdx)) * tSeg;
  let rem = stepM;
  let i = segIdx;

  if (dir > 0) {
    const dFirst = Math.hypot(stakes[i + 1].x - cx, stakes[i + 1].z - cz);
    if (dFirst >= rem && dFirst > 1e-4) {
      const u = rem / dFirst;
      return {
        x: cx + (stakes[i + 1].x - cx) * u,
        z: cz + (stakes[i + 1].z - cz) * u,
        yM: cy + (yAt(i + 1) - cy) * u,
        moved: stepM
      };
    }
    rem -= dFirst;
    cx = stakes[i + 1].x;
    cz = stakes[i + 1].z;
    cy = yAt(i + 1);
    i = i + 1;
    let guard = 0;
    while (rem > 0 && guard++ < n) {
      if (i >= n - 1) {
        if (!isLoop) break;
        i = 0;
      }
      const nxPt = stakes[i + 1].x;
      const nzPt = stakes[i + 1].z;
      const nyPt = yAt(i + 1);
      const sl = Math.hypot(nxPt - cx, nzPt - cz);
      if (sl >= rem && sl > 1e-4) {
        const u = rem / sl;
        return {
          x: cx + (nxPt - cx) * u,
          z: cz + (nzPt - cz) * u,
          yM: cy + (nyPt - cy) * u,
          moved: stepM
        };
      }
      rem -= sl;
      cx = nxPt;
      cz = nzPt;
      cy = nyPt;
      i++;
    }
    return { x: cx, z: cz, yM: cy, moved: stepM - rem };
  }

  const dFirst = Math.hypot(cx - stakes[i].x, cz - stakes[i].z);
  if (dFirst >= rem && dFirst > 1e-4) {
    const u = rem / dFirst;
    return {
      x: cx + (stakes[i].x - cx) * u,
      z: cz + (stakes[i].z - cz) * u,
      yM: cy + (yAt(i) - cy) * u,
      moved: stepM
    };
  }
  rem -= dFirst;
  cx = stakes[i].x;
  cz = stakes[i].z;
  cy = yAt(i);
  let guard = 0;
  while (rem > 0 && guard++ < n) {
    if (i <= 0) {
      if (!isLoop) break;
      i = n - 1;
    }
    const pxPt = stakes[i - 1].x;
    const pzPt = stakes[i - 1].z;
    const pyPt = yAt(i - 1);
    const sl = Math.hypot(cx - pxPt, cz - pzPt);
    if (sl >= rem && sl > 1e-4) {
      const u = rem / sl;
      return {
        x: cx + (pxPt - cx) * u,
        z: cz + (pzPt - cz) * u,
        yM: cy + (pyPt - cy) * u,
        moved: stepM
      };
    }
    rem -= sl;
    cx = pxPt;
    cz = pzPt;
    cy = pyPt;
    i--;
  }
  return { x: cx, z: cz, yM: cy, moved: stepM - rem };
}

/**
 * Find closest point on a stake polyline to (x, z), optionally skipping pure-tunnel segments.
 */
export function closestPointOnStakes(stakes, x, z, allowTunnel = false) {
  let bestD = Infinity;
  let bestI = -1;
  let bestT = 0;
  if (!Array.isArray(stakes) || stakes.length < 2) {
    return { bestD, bestI, bestT };
  }
  for (let i = 0; i < stakes.length - 1; i++) {
    const a = stakes[i];
    const b = stakes[i + 1];
    if (!allowTunnel && a.struct === 'tunnel' && b.struct === 'tunnel') continue;
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const l2 = dx * dx + dz * dz;
    let t = l2 > 1e-6 ? ((x - a.x) * dx + (z - a.z) * dz) / l2 : 0;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    const d = Math.hypot(x - (a.x + dx * t), z - (a.z + dz * t));
    if (d < bestD) {
      bestD = d;
      bestI = i;
      bestT = t;
    }
  }
  return { bestD, bestI, bestT };
}

/**
 * Sample a 3D viaduct-hugging corridor ribbon centered on actual railway stakes.
 */
export function sampleTrackCorridor(
  stakes,
  isLoop,
  hitI,
  hitT,
  lenBwdM,
  lenFwdM,
  { fallbackY = 0, stubTailM = 0, shiftTerminalOntoTrack = false } = {}
) {
  const s0 = stakes[hitI];
  const s1 = stakes[Math.min(stakes.length - 1, hitI + 1)];
  if (!s0 || !s1) return null;

  const hx = s0.x + (s1.x - s0.x) * hitT;
  const hz = s0.z + (s1.z - s0.z) * hitT;
  const y0M = s0.designY ?? s0.terrainY ?? fallbackY;
  const y1M = s1.designY ?? s1.terrainY ?? fallbackY;
  const hy = y0M + (y1M - y0M) * hitT;

  const maxSearchM = lenBwdM + lenFwdM;
  const availBwd = isLoop ? lenBwdM : walkPolylineFromSeg(stakes, false, hitI, hitT, maxSearchM, -1).moved;
  const availFwd = isLoop ? lenFwdM : walkPolylineFromSeg(stakes, false, hitI, hitT, maxSearchM, +1).moved;

  let effBwd = isLoop ? lenBwdM : Math.min(lenBwdM, availBwd);
  let effFwd = isLoop ? lenFwdM : Math.min(lenFwdM, availFwd);

  // On urban/tram/coastal/branch terminal stops (where no stubStakes exist past the endpoint),
  // shift the full platform length onto the real laid incoming track so 100% of every arch carries tracks.
  if (!isLoop && shiftTerminalOntoTrack) {
    if (effFwd < lenFwdM) effBwd = Math.min(availBwd, effBwd + (lenFwdM - effFwd));
    if (effBwd < lenBwdM) effFwd = Math.min(availFwd, effFwd + (lenBwdM - effBwd));
  }

  const bwdPts = [];
  if (effBwd > 0.25) {
    for (const frac of [1.0, 0.85, 0.70, 0.55, 0.40, 0.25, 0.12]) {
      const step = effBwd * frac;
      if (frac < 1.0 && step < 2.5) continue;
      const p = walkPolylineFromSeg(stakes, isLoop, hitI, hitT, step, -1);
      if (p.moved >= 0.25) bwdPts.push({ x: p.x, z: p.z, yM: p.yM });
    }
  }

  const fwdPts = [];
  if (effFwd > 0.25) {
    for (const frac of [0.12, 0.25, 0.40, 0.55, 0.70, 0.85, 1.0]) {
      const step = effFwd * frac;
      if (frac < 1.0 && step < 2.5) continue;
      const p = walkPolylineFromSeg(stakes, isLoop, hitI, hitT, step, +1);
      if (p.moved >= 0.25) fwdPts.push({ x: p.x, z: p.z, yM: p.yM });
    }
  }

  // Extend straight over terminal dead-end platform stub ONLY when physical intercity `stubStakes` exist
  if (!isLoop && stubTailM > 8) {
    let dx = s1.x - s0.x;
    let dz = s1.z - s0.z;
    const dl = Math.hypot(dx, dz) || 1;
    dx /= dl;
    dz /= dl;
    if (availBwd < 8 && availFwd >= 12) {
      bwdPts.length = 0;
      for (const frac of [1.0, 0.5]) {
        bwdPts.push({ x: hx - dx * (stubTailM * frac), z: hz - dz * (stubTailM * frac), yM: hy });
      }
    } else if (availFwd < 8 && availBwd >= 12) {
      fwdPts.length = 0;
      for (const frac of [0.5, 1.0]) {
        fwdPts.push({ x: hx + dx * (stubTailM * frac), z: hz + dz * (stubTailM * frac), yM: hy });
      }
    }
  }

  const rawPts = [...bwdPts, { x: hx, z: hz, yM: hy }, ...fwdPts];
  const clean = [];
  for (const pt of rawPts) {
    if (clean.length === 0 || Math.hypot(pt.x - clean[clean.length - 1].x, pt.z - clean[clean.length - 1].z) > 1.4) {
      clean.push(pt);
    }
  }
  return clean.length >= 2 ? clean : null;
}

/**
 * (a) Collect all intercity & urban railway corridors and raw platform arms serving/crossing a station.
 * Pure function: accepts explicit railwayLines, urbanLines, and optional getPassingZones resolver.
 */
export function collectStationCorridorsAndArms({
  id,
  x,
  z,
  y,
  isMain = false,
  isHub = false,
  isMajor = false,
  isTransfer = false,
  tier = 'ward',
  fallbackAngle = 0,
  railwayLines = [],
  urbanLines = [],
  getPassingZones
}) {
  const rawArms = [];
  const trackCorridors = [];
  let matchedLineCount = 0;

  const resolvePassingZones =
    typeof getPassingZones === 'function'
      ? (line) => getPassingZones(line, railwayLines)
      : (line) => (Array.isArray(line._cachedPassingZones) ? line._cachedPassingZones : computeLinePassingZones(line, railwayLines));

  // Detect whether a primary intercity station builds a one-sided physical `stubStakes` dead-end track
  let mainStubDir = null;
  if (isMain) {
    let hasPos = false;
    let hasNeg = false;
    let stRef = null;
    for (const rl of railwayLines) {
      if (rl.fromStation?.id === id) {
        stRef = rl.fromStation;
        if ((rl.throatSignA ?? 1) >= 0) hasPos = true;
        else hasNeg = true;
      }
      if (rl.toStation?.id === id) {
        stRef = rl.toStation;
        if ((rl.throatSignB ?? -1) >= 0) hasPos = true;
        else hasNeg = true;
      }
    }
    if (stRef && hasPos !== hasNeg) {
      const stubSign = hasPos ? -1 : 1;
      mainStubDir = {
        dx: (stRef.axisDirX ?? 0) * stubSign,
        dz: (stRef.axisDirZ ?? 1) * stubSign
      };
    }
  }

  // 1. Scan all Intercity Railway corridors serving or crossing (x, z)
  for (const line of railwayLines) {
    const servesExplicitly =
      line.fromStation?.id === id ||
      line.toStation?.id === id ||
      Boolean(line.commuterStops?.some((cs) => cs.id === id));
    const hit = closestPointOnStakes(line.stakes, x, z, false);
    if (hit.bestI < 0 || (!servesExplicitly && hit.bestD > 22)) continue;
    if (hit.bestD > 34) continue;

    matchedLineCount++;
    const tc = line.trackSpec?.trackCount || 2;
    const hasFourTracksAtStation = tc === 4 || tc === 2;
    const baseLenM = isMain ? (isHub ? 94 : isMajor ? 78 : 64) : 44;
    const baseWidthM =
      (isMain ? (hasFourTracksAtStation ? 34 : 20) : hasFourTracksAtStation ? 30 : 18.5) +
      Math.min(7.0, Math.max(0, hit.bestD - 1.0) * 1.85);
    const sHit0 = line.stakes[hit.bestI];
    const sHit1 = line.stakes[Math.min(line.stakes.length - 1, hit.bestI + 1)];
    const hitDesignY = (sHit0?.designY ?? y + 1.6) * (1 - hit.bestT) + (sHit1?.designY ?? y + 1.6) * hit.bestT;
    const hitTerrY = (sHit0?.terrainY ?? y) * (1 - hit.bestT) + (sHit1?.terrainY ?? y) * hit.bestT;
    const railRelElevM = Math.max(1.2, hitDesignY - hitTerrY);
    const isElev = railRelElevM >= 3.6 || sHit0?.struct === 'bridge' || sHit1?.struct === 'bridge';

    let fwdArm = null;
    let bwdArm = null;
    const pFwd = walkPolylineFromSeg(line.stakes, false, hit.bestI, hit.bestT, baseLenM, +1);
    if (pFwd.moved >= 14) {
      fwdArm = {
        angle: Math.atan2(pFwd.x - x, pFwd.z - z),
        lenM: Math.max(22, Math.min(baseLenM, pFwd.moved)),
        widthM: baseWidthM,
        isElevated: isElev,
        railRelElevM,
        isIntercity: true
      };
      rawArms.push(fwdArm);
    }
    const pBwd = walkPolylineFromSeg(line.stakes, false, hit.bestI, hit.bestT, baseLenM, -1);
    if (pBwd.moved >= 14) {
      bwdArm = {
        angle: Math.atan2(pBwd.x - x, pBwd.z - z),
        lenM: Math.max(22, Math.min(baseLenM, pBwd.moved)),
        widthM: baseWidthM,
        isElevated: isElev,
        railRelElevM,
        isIntercity: true
      };
      rawArms.push(bwdArm);
    }
    // Cover dead-end terminal platform stub on opposite side of primary stations
    if (isMain && ((fwdArm && !bwdArm) || (!fwdArm && bwdArm))) {
      const only = fwdArm || bwdArm;
      rawArms.push({
        angle: only.angle + Math.PI,
        lenM: baseLenM * 0.86,
        widthM: baseWidthM,
        isElevated: isElev,
        railRelElevM,
        isIntercity: true
      });
    }

    // Exact viaduct-hugging corridor ribbon centered 1:1 on actual railway stakes
    if (servesExplicitly || hit.bestD <= 16) {
      const hitDistM = (sHit0?.distM ?? 0) * (1 - hit.bestT) + (sHit1?.distM ?? 0) * hit.bestT;
      const totalLineM = line.stakes[line.stakes.length - 1]?.distM ?? 0;
      let tightHalfWM = 8.1; // 2-track viaduct is 6.8m -> 8.1m hugs deck with +1.3m margin
      if (tc === 4) {
        tightHalfWM = 12.9; // 4-track viaduct is 11.8m -> 12.9m (+1.1m margin)
      } else if (tc === 2) {
        const pZones = resolvePassingZones(line);
        const inPassing = Array.isArray(pZones) && pZones.some((pz) => Math.abs(hitDistM - pz.distM) < 88);
        tightHalfWM = inPassing ? 15.8 : 8.1;
      } else {
        const inSingleLoop = totalLineM > 800 && (hitDistM < 135 || totalLineM - hitDistM < 135);
        tightHalfWM = inSingleLoop ? 8.0 : 5.6;
      }
      const cHalfLenM = isMain ? (isHub ? 74 : isMajor ? 64 : 54) : 36;
      const cPts = sampleTrackCorridor(line.stakes, false, hit.bestI, hit.bestT, cHalfLenM, cHalfLenM, {
        fallbackY: y,
        stubTailM: mainStubDir ? cHalfLenM * 0.80 : 0,
        shiftTerminalOntoTrack: false
      });
      if (cPts) {
        trackCorridors.push({
          lineId: line.id,
          pts: cPts,
          halfWM: tightHalfWM,
          designYM: hitDesignY,
          railRelElevM,
          isIntercity: true
        });
      }
    }
  }

  // Ensure primary station main axis is always covered (including dead-end stub tracks)
  if (isMain && rawArms.length === 0) {
    const baseLenM = isHub ? 94 : isMajor ? 78 : 64;
    const baseWM = isHub ? 34 : isMajor ? 28 : 22;
    rawArms.push(
      { angle: fallbackAngle, lenM: baseLenM, widthM: baseWM, isElevated: true, railRelElevM: 8.0, isIntercity: true },
      { angle: fallbackAngle + Math.PI, lenM: baseLenM, widthM: baseWM, isElevated: true, railRelElevM: 8.0, isIntercity: true }
    );
  }

  // 2. Scan all Urban / Coastal / Loop / Tram corridors serving or crossing (x, z)
  for (const uLine of urbanLines) {
    const servesExplicitly = Boolean(uLine.stops?.some((s) => s.id === id));
    const hit = closestPointOnStakes(uLine.stakes, x, z, false);
    if (hit.bestI < 0 || (!servesExplicitly && hit.bestD > 18)) continue;
    if (hit.bestD > (servesExplicitly ? 58 : 28)) continue;

    matchedLineCount++;
    const code = uLine.spec?.code || 'urban_metro';
    const sHit0 = uLine.stakes[hit.bestI];
    const sHit1 = uLine.stakes[Math.min(uLine.stakes.length - 1, hit.bestI + 1)];
    const hitDesignY = (sHit0?.designY ?? y + 1.2) * (1 - hit.bestT) + (sHit1?.designY ?? y + 1.2) * hit.bestT;
    const hitTerrY = (sHit0?.terrainY ?? y) * (1 - hit.bestT) + (sHit1?.terrainY ?? y) * hit.bestT;
    if (sHit0?.struct === 'tunnel' || sHit1?.struct === 'tunnel' || hitDesignY - hitTerrY < -2.0) continue;

    const railRelElevM = Math.max(0.8, hitDesignY - hitTerrY);
    const isElev = code === 'urban_loop' || railRelElevM >= 3.6 || sHit0?.struct === 'bridge';
    const baseLenM = isMain
      ? isHub
        ? 66
        : isMajor
          ? 56
          : 46
      : isTransfer || tier === 'subcenter'
        ? 35
        : tier === 'commuter_town'
          ? 36
          : tier === 'ward'
            ? 28
            : 18;
    const baseWidthM =
      (code === 'urban_tram' ? 11.4 : 13.8) + Math.min(6.5, Math.max(0, hit.bestD - 1.0) * 1.8);

    let fwdArm = null;
    let bwdArm = null;
    const pFwd = walkPolylineFromSeg(uLine.stakes, Boolean(uLine.isLoop), hit.bestI, hit.bestT, baseLenM, +1);
    if (pFwd.moved >= 12) {
      fwdArm = {
        angle: Math.atan2(pFwd.x - x, pFwd.z - z),
        lenM: Math.max(18, Math.min(baseLenM, pFwd.moved)),
        widthM: baseWidthM,
        isElevated: isElev,
        railRelElevM,
        isIntercity: false
      };
      rawArms.push(fwdArm);
    }
    const pBwd = walkPolylineFromSeg(uLine.stakes, Boolean(uLine.isLoop), hit.bestI, hit.bestT, baseLenM, -1);
    if (pBwd.moved >= 12) {
      bwdArm = {
        angle: Math.atan2(pBwd.x - x, pBwd.z - z),
        lenM: Math.max(18, Math.min(baseLenM, pBwd.moved)),
        widthM: baseWidthM,
        isElevated: isElev,
        railRelElevM,
        isIntercity: false
      };
      rawArms.push(bwdArm);
    }
    // Terminal stop on a trunk/branch line: keep OBB street footprint identical while sc.corridors hugs real tracks
    if (!isMain && ((fwdArm && !bwdArm) || (!fwdArm && bwdArm))) {
      const only = fwdArm || bwdArm;
      rawArms.push({
        angle: only.angle + Math.PI,
        lenM: Math.max(15, baseLenM * 0.52),
        widthM: baseWidthM,
        isElevated: isElev,
        railRelElevM,
        isIntercity: false
      });
    }

    if (servesExplicitly || hit.bestD <= 14) {
      const uTc = uLine.trackCount ?? 2;
      const tightHalfWM = uTc >= 2 ? 7.0 : 5.2; // urban viaduct is 5.8m or 4.0m -> +1.2m margin
      const cHalfLenM = isMain
        ? isHub
          ? 72
          : isMajor
            ? 62
            : 52
        : isTransfer || tier === 'subcenter'
          ? 34
          : tier === 'commuter_town'
            ? 34
            : tier === 'ward'
              ? 25
              : 17;
      const cPts = sampleTrackCorridor(uLine.stakes, Boolean(uLine.isLoop), hit.bestI, hit.bestT, cHalfLenM, cHalfLenM, {
        fallbackY: y,
        stubTailM: 0,
        shiftTerminalOntoTrack: true
      });
      if (cPts) {
        trackCorridors.push({
          lineId: uLine.id,
          pts: cPts,
          halfWM: tightHalfWM,
          designYM: hitDesignY,
          railRelElevM,
          isIntercity: false
        });
      }
    }
  }

  return {
    rawArms,
    trackCorridors,
    matchedLineCount,
    mainStubDir
  };
}

/**
 * (b) Merge near-parallel arms (< 0.33 rad) into unified wide multi-track platform wings.
 * Pure function: does not mutate input array or arm objects.
 */
export function mergeStationArms(rawArms) {
  const sorted = rawArms.map((a) => ({ ...a, angle: normTwoPi(a.angle) }));
  sorted.sort((a, b) => b.widthM - a.widthM);

  const mergedArms = [];
  for (const cand of sorted) {
    let hitCluster = null;
    let bestDiff = 0.33;
    for (const m of mergedArms) {
      const diff = Math.abs(Math.atan2(Math.sin(cand.angle - m.angle), Math.cos(cand.angle - m.angle)));
      if (diff < bestDiff) {
        bestDiff = diff;
        hitCluster = m;
      }
    }
    if (hitCluster) {
      const wSum = hitCluster.widthM + cand.widthM;
      const dSigned = Math.atan2(Math.sin(cand.angle - hitCluster.angle), Math.cos(cand.angle - hitCluster.angle));
      hitCluster.angle = normTwoPi(hitCluster.angle + dSigned * (cand.widthM / wSum));
      const spreadM = Math.abs(Math.sin(dSigned)) * Math.min(hitCluster.lenM, cand.lenM) * 1.15;
      hitCluster.widthM = Math.min(44, Math.max(hitCluster.widthM, cand.widthM) + spreadM + 4.8);
      hitCluster.lenM = Math.max(hitCluster.lenM, cand.lenM);
      hitCluster.isElevated = hitCluster.isElevated || cand.isElevated;
      hitCluster.railRelElevM = Math.max(hitCluster.railRelElevM ?? 1.2, cand.railRelElevM ?? 1.2);
      hitCluster.isIntercity = hitCluster.isIntercity || cand.isIntercity;
    } else {
      mergedArms.push({ ...cand });
    }
  }
  mergedArms.sort((a, b) => a.angle - b.angle);
  return mergedArms;
}

/**
 * Deterministic per-station architectural style and palette selector.
 */
export function computeStationComplexStyle({ x, z, armCount, isMain = false, isCoastal = false }) {
  const hSeed = Math.abs(Math.sin(x * 12.9898 + z * 78.233 + armCount * 41.7) * 43758.5453);
  const styleRoll = hSeed - Math.floor(hSeed);
  const hPlan = Math.abs(Math.sin(x * 39.346 + z * 11.135) * 29183.713);
  const planRoll = hPlan - Math.floor(hPlan);

  let stationStyle;
  if (isMain) {
    stationStyle = styleRoll < 0.36 ? 'flat_box' : styleRoll < 0.75 ? 'flat_stepped' : 'euro_classic';
  } else if (styleRoll < 0.58) {
    stationStyle = 'flat_box';
  } else if (styleRoll < 0.82) {
    stationStyle = 'flat_stepped';
  } else if (styleRoll < 0.93) {
    stationStyle = 'simple_pitched';
  } else {
    stationStyle = 'euro_classic';
  }

  const crossingPlan = planRoll < 0.52 ? 'x_box' : 'joined_fans';
  const isFlatStyle = stationStyle === 'flat_box' || stationStyle === 'flat_stepped';
  const palIdx = Math.floor(planRoll * FLAT_WALLS.length) % FLAT_WALLS.length;

  let wallColorHex;
  let roofColorHex;
  let crownColorHex;
  if (isFlatStyle) {
    wallColorHex = FLAT_WALLS[palIdx];
    roofColorHex = FLAT_ROOFS[palIdx];
    crownColorHex = FLAT_ROOFS[(palIdx + 1) % FLAT_ROOFS.length];
  } else if (stationStyle === 'simple_pitched') {
    wallColorHex = 0xf2ede4;
    roofColorHex = isCoastal || styleRoll > 0.88 ? 0xc78369 : 0x6c7782;
    crownColorHex = roofColorHex;
  } else {
    wallColorHex = 0xf3ece0;
    roofColorHex = 0x626f7c;
    crownColorHex = 0x31756c;
  }

  return {
    stationStyle,
    crossingPlan,
    wallColorHex,
    roofColorHex,
    crownColorHex
  };
}

/**
 * (c) Plan a station complex without side effects.
 * Returns `{ complex, stationBoxesToRegister, globalSegsToMark }` in exact original registration order
 * so callers (such as `urban.js`) can commit them deterministically.
 */
export function planStationComplex({
  id,
  x,
  z,
  y,
  sampleElevation,
  isMain = false,
  isHub = false,
  isMajor = false,
  isTransfer = false,
  tier = 'ward',
  isCoastal = false,
  fallbackAngle = 0,
  isSubwayEntrance = false,
  railwayLines = [],
  urbanLines = [],
  getPassingZones
}) {
  const resolvedY = Number.isFinite(y)
    ? y
    : typeof sampleElevation === 'function'
      ? sampleElevation(x, z)
      : 0;

  const { rawArms, trackCorridors, matchedLineCount } = collectStationCorridorsAndArms({
    id,
    x,
    z,
    y: resolvedY,
    isMain,
    isHub,
    isMajor,
    isTransfer,
    tier,
    fallbackAngle,
    railwayLines,
    urbanLines,
    getPassingZones
  });

  const stationBoxesToRegister = [];
  const globalSegsToMark = [];

  if (isSubwayEntrance) {
    stationBoxesToRegister.push({
      x,
      z,
      w: 11.0,
      d: 14.0,
      angle: fallbackAngle,
      padM: 1.4,
      stationId: id,
      partRole: 'subway_entrance'
    });
    const complex = {
      kind: 'station_complex',
      stationId: id,
      x,
      z,
      y: resolvedY,
      isMain: false,
      isTransfer,
      isMultiCorridor: false,
      isSubwayEntrance: true,
      hasElevated: false,
      maxRailRelElevM: 0,
      stationStyle: 'flat_box',
      crossingPlan: 'x_box',
      arms: [{ angle: fallbackAngle, lenM: 12.0, widthM: 10.0, isElevated: false, railRelElevM: 0, isIntercity: false }],
      wallColorHex: 0xeeeff2,
      roofColorHex: 0xd7dee5,
      crownColorHex: 0x3b82f6,
      isHighRise: false
    };
    return { complex, stationBoxesToRegister, globalSegsToMark };
  }

  const effectiveRawArms = rawArms.slice();
  if (effectiveRawArms.length === 0) {
    const defLen = tier === 'tram_stop' ? 19 : 29;
    const defW = tier === 'tram_stop' ? 12.5 : 16.0;
    effectiveRawArms.push(
      { angle: fallbackAngle, lenM: defLen, widthM: defW, isElevated: false, railRelElevM: 1.2, isIntercity: false },
      { angle: fallbackAngle + Math.PI, lenM: defLen, widthM: defW, isElevated: false, railRelElevM: 1.2, isIntercity: false }
    );
  }

  const mergedArms = mergeStationArms(effectiveRawArms);
  const hasElevated = mergedArms.some((a) => a.isElevated);
  const maxRailRelElevM = mergedArms.reduce((mx, a) => Math.max(mx, a.railRelElevM ?? 1.2), 1.2);
  const isMultiCorridor = Boolean(isTransfer || matchedLineCount >= 2 || mergedArms.length >= 3);

  const { stationStyle, crossingPlan, wallColorHex, roofColorHex, crownColorHex } = computeStationComplexStyle({
    x,
    z,
    armCount: mergedArms.length,
    isMain,
    isCoastal
  });

  // Register exact OBBs for every wing & fan-sector concourse in exact original order
  for (const arm of mergedArms) {
    const ux = Math.sin(arm.angle);
    const uz = Math.cos(arm.angle);
    // For ground-level stations (!arm.isElevated), protect the full physical passenger platform length
    // so no road or level crossing ever cuts across a ground station platform.
    const boxLenM = arm.isElevated
      ? arm.lenM
      : Math.max(arm.lenM, arm.isIntercity ? 92 : tier === 'tram_stop' ? 23 : 40);
    const cxArm = x + ux * (boxLenM * 0.5);
    const czArm = z + uz * (boxLenM * 0.5);
    stationBoxesToRegister.push({
      x: cxArm,
      z: czArm,
      w: arm.widthM,
      d: boxLenM,
      angle: arm.angle,
      padM: 1.4,
      stationId: id,
      partRole: 'arm'
    });
    if (isMain || tier === 'commuter_town') {
      globalSegsToMark.push({
        x0: x,
        z0: z,
        x1: x + ux * boxLenM,
        z1: z + uz * boxLenM,
        halfWidthM: arm.widthM * 0.5 + 8,
        val: 1
      });
    }
  }

  if (mergedArms.length >= 2) {
    for (let ai = 0; ai < mergedArms.length; ai++) {
      const a0 = mergedArms[ai];
      const a1 = mergedArms[(ai + 1) % mergedArms.length];
      let dTheta = a1.angle - a0.angle;
      while (dTheta <= 0) dTheta += Math.PI * 2;
      if (mergedArms.length === 2 && dTheta >= 3.03) continue;

      let fanRadM = 0;
      if (mergedArms.length >= 3 && dTheta <= 2.15) {
        if (crossingPlan === 'joined_fans') {
          const minL = Math.min(a0.lenM, a1.lenM);
          const maxSafeChordM = minL * Math.max(0.46, Math.cos(dTheta * 0.5)) * 0.78;
          fanRadM = Math.min(minL * 0.70, Math.max(Math.max(a0.widthM, a1.widthM) * 0.68, maxSafeChordM));
        } else {
          fanRadM = Math.max(a0.widthM, a1.widthM) * 0.54;
        }
      } else if (dTheta < 3.03) {
        fanRadM =
          mergedArms.length === 2
            ? Math.min(Math.min(a0.lenM, a1.lenM) * 0.72, Math.max(a0.widthM, a1.widthM) * 0.85)
            : Math.max(a0.widthM, a1.widthM) * 0.56;
      }
      if (fanRadM >= 6.0) {
        const midAng = a0.angle + dTheta * 0.5;
        const chordW = Math.min(fanRadM * 1.65, 2 * fanRadM * Math.sin(Math.min(Math.PI * 0.45, dTheta * 0.5)));
        stationBoxesToRegister.push({
          x: x + Math.sin(midAng) * (fanRadM * 0.52),
          z: z + Math.cos(midAng) * (fanRadM * 0.52),
          w: Math.max(10, chordW),
          d: fanRadM,
          angle: midAng,
          padM: 1.4,
          stationId: id,
          partRole: 'fan'
        });
      }
    }
  }

  const complex = {
    kind: 'station_complex',
    stationId: id,
    x,
    z,
    y: resolvedY,
    isMain,
    isTransfer,
    isMultiCorridor,
    hasElevated,
    maxRailRelElevM,
    stationStyle,
    crossingPlan,
    arms: mergedArms,
    corridors: trackCorridors,
    wallColorHex,
    roofColorHex,
    crownColorHex,
    isHighRise: false
  };

  return {
    complex,
    stationBoxesToRegister,
    globalSegsToMark
  };
}
