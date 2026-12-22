// Realistic Multi-Corridor Through-Running Train Operations,
// Per-Car Spatial Turnout/Crossover Rail Following, Block Signaling & Single-Track Siding Meets

export const TRAIN_CLASSES = {
  express_emu: {
    code: 'express_emu',
    prefix: '特急',
    typeName: '特急观光电车',
    shortName: '特急电车',
    carCount: 8,
    maxSpeedKmh: 205,
    accelKmhPerSec: 2.6,
    brakeKmhPerSec: 3.6,
    bodyColor: 0xf4f2ec,
    stripeColor: 0xc93829,
    roofColor: 0x69757d,
    isFreight: false,
    expressSkipMinor: true
  },
  intercity: {
    code: 'intercity',
    prefix: '急行',
    typeName: '本线急行电车',
    shortName: '急行电车',
    carCount: 6,
    maxSpeedKmh: 150,
    accelKmhPerSec: 2.5,
    brakeKmhPerSec: 3.5,
    bodyColor: 0x24567e,
    stripeColor: 0xf0eadc,
    roofColor: 0x4b5a66,
    isFreight: false,
    expressSkipMinor: false
  },
  freight: {
    code: 'freight',
    prefix: '貨物',
    typeName: '电气货物列车',
    shortName: '货物列车',
    carCount: 10,
    maxSpeedKmh: 96,
    accelKmhPerSec: 1.1,
    brakeKmhPerSec: 2.0,
    bodyColor: 0xd46524,
    stripeColor: 0x222c33,
    roofColor: 0x37424a,
    wagonColors: [0x8c3b2b, 0x2e5b70, 0x4f6b46, 0xb58126, 0x5c6670],
    isFreight: true,
    expressSkipMinor: true
  },
  regional_dmu: {
    code: 'regional_dmu',
    prefix: '普通',
    typeName: '各停普通电车',
    shortName: '普通电车',
    carCount: 4,
    maxSpeedKmh: 110,
    accelKmhPerSec: 2.4,
    brakeKmhPerSec: 3.4,
    bodyColor: 0x296b5f,
    stripeColor: 0xe8b954,
    roofColor: 0x4d5b59,
    isFreight: false,
    expressSkipMinor: false
  },
  metro_loop: {
    code: 'metro_loop',
    prefix: '環状',
    typeName: '环状线电车',
    shortName: '环状电车',
    carCount: 6,
    maxSpeedKmh: 85,
    accelKmhPerSec: 3.3,
    brakeKmhPerSec: 4.2,
    bodyColor: 0xf1f5f0,
    stripeColor: 0x6cb33f,
    roofColor: 0x6b776e,
    isFreight: false,
    isUrban: true,
    expressSkipMinor: false
  },
  metro_subway: {
    code: 'metro_subway',
    prefix: '電鉄',
    typeName: '都市私铁电车',
    shortName: '都市电铁',
    carCount: 5,
    maxSpeedKmh: 90,
    accelKmhPerSec: 3.4,
    brakeKmhPerSec: 4.3,
    bodyColor: 0xe8eef2,
    stripeColor: 0x009bbf,
    roofColor: 0x5c6b75,
    isFreight: false,
    isUrban: true,
    expressSkipMinor: false
  },
  urban_tram: {
    code: 'urban_tram',
    prefix: '都電',
    typeName: '路面观光电车',
    shortName: '路面电车',
    carCount: 2,
    maxSpeedKmh: 55,
    accelKmhPerSec: 3.2,
    brakeKmhPerSec: 4.5,
    bodyColor: 0xf6f0dc,
    stripeColor: 0x8b5cf6,
    roofColor: 0x675b78,
    isFreight: false,
    isUrban: true,
    expressSkipMinor: false
  },
  coastal_scenic: {
    code: 'coastal_scenic',
    prefix: '海電',
    typeName: '海岸观光电车',
    shortName: '海岸电车',
    carCount: 4,
    maxSpeedKmh: 78,
    accelKmhPerSec: 2.8,
    brakeKmhPerSec: 3.8,
    bodyColor: 0xfdfaf0,
    stripeColor: 0x0b6bcb,
    roofColor: 0x4d687d,
    isFreight: false,
    isUrban: true,
    isCoastal: true,
    expressSkipMinor: false
  }
};

// Exact throat & 4-track passing-station geometry constants shared 1-to-1 with RailwayScene 3D renderer
export const THROAT_XOVER_START_M = 175;
export const THROAT_XOVER_END_M = 365;
export const SINGLE_PLAT_END_M = 150;
export const SINGLE_TURNOUT_END_M = 290;
export const SIDING_HALF_LEN_M = 300; // Matches +-4 stakes * 75m = 300m in RailwayScene
export const PASSING_PLAT_HALF_M = 130;    // 260m 4-track station platform zone (outer +-1.5 stopping, inner +-0.5 express)
export const PASSING_TURNOUT_HALF_M = 275; // 145m smooth turnout flare from +-0.5 to +-1.5 on each approach

function smooth01(t) {
  const c = t < 0 ? 0 : t > 1 ? 1 : t;
  return c * c * (3 - 2 * c);
}

/**
 * Compute all 4-track passing-loop station zones (2台4线越行站) along a double-track (tc===2) corridor.
 * Shared 1-to-1 between TrainSimulator (kinematics/routing) and RailwayScene (3D track & platform geometry).
 * @param {object} line
 * @param {Array} allLines
 * @returns {Array<{distM: number, kind: 'start'|'end'|'mid', stationId: string, stationName: string}>}
 */
export function computeLinePassingZones(line, allLines = []) {
  if (!line || !line.stakes || line.stakes.length < 5) return [];
  if (line.trackSpec?.trackCount !== 2) return [];
  const totalM = line.stakes[line.stakes.length - 1].distM;
  if (totalM < 800) return [];

  const zones = [];

  const hasOppositeMultiTrackThroat = (stationId, ownThroatSign) => {
    for (let i = 0; i < allLines.length; i++) {
      const other = allLines[i];
      if (!other || other === line || !other.stakes || other.stakes.length < 5) continue;
      // Opposite throat MUST be double-track (tc===2) or quad-track (tc===4) to form a 4-track station;
      // single-track (tc===1) only flares to 2 tracks (+-0.5), so never flare a tc===2 line to +-1.5 against tc===1!
      if ((other.trackSpec?.trackCount || 1) < 2) continue;
      if (other.fromStation?.id === stationId && other.throatSignA !== ownThroatSign) {
        const oMid = other.stakes[Math.min(other.stakes.length - 1, 2)];
        if (other.trackSpec.trackCount === 4 || !oMid || oMid.struct !== 'tunnel') return true;
      }
      if (other.toStation?.id === stationId && other.throatSignB !== ownThroatSign) {
        const oMid = other.stakes[Math.max(0, other.stakes.length - 3)];
        if (other.trackSpec.trackCount === 4 || !oMid || oMid.struct !== 'tunnel') return true;
      }
    }
    return false;
  };

  if (line.fromStation && hasOppositeMultiTrackThroat(line.fromStation.id, line.throatSignA)) {
    const midS = line.stakes[Math.min(line.stakes.length - 1, 2)];
    if (!midS || midS.struct !== 'tunnel') {
      zones.push({
        distM: 0,
        kind: 'start',
        stationId: line.fromStation.id,
        stationName: line.fromStation.name
      });
    }
  }

  if (line.toStation && hasOppositeMultiTrackThroat(line.toStation.id, line.throatSignB)) {
    const midE = line.stakes[Math.max(0, line.stakes.length - 3)];
    if (!midE || midE.struct !== 'tunnel') {
      zones.push({
        distM: totalM,
        kind: 'end',
        stationId: line.toStation.id,
        stationName: line.toStation.name
      });
    }
  }

  if (line.commuterStops && line.commuterStops.length > 0) {
    for (const cs of line.commuterStops) {
      if (cs.distM <= 320 || cs.distM >= totalM - 320) continue;
      const approxIdx = Math.min(
        line.stakes.length - 1,
        Math.max(0, Math.round((cs.distM / totalM) * (line.stakes.length - 1)))
      );
      if (line.stakes[approxIdx]?.struct === 'tunnel') continue;
      zones.push({
        distM: cs.distM,
        kind: 'mid',
        stationId: cs.id,
        stationName: cs.name
      });
    }
  }

  zones.sort((a, b) => a.distM - b.distM);
  return zones;
}

export class TrainSimulator {
  constructor() {
    this.routes = [];
    this.trains = [];
    this.simTimeMultiplier = 1.0;
  }

  /**
   * Build multi-corridor C1 through-running railway routes (贯通交路) so trains run continuously
   * across intermediate stations instead of reversing at every station, and only turn back at
   * true route terminals via physical station-throat crossovers.
   * @param {Array} lines
   */
  _buildThroughRoutes(lines) {
    const validIndices = [];
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].stakes && lines[i].stakes.length >= 5) {
        validIndices.push(i);
      }
    }
    if (validIndices.length === 0) return [];

    // Build station incidence lookup with throat signs (+1 / -1)
    const byStation = new Map();
    const addInc = (st, li, dir, throatSign) => {
      if (!byStation.has(st.id)) byStation.set(st.id, []);
      byStation.get(st.id).push({
        lineIndex: li,
        line: lines[li],
        dir, // +1 means leaving st toward other end; -1 means leaving toStation toward fromStation
        throatSign,
        flow: lines[li].flow || 10,
        tc: lines[li].trackSpec.trackCount
      });
    };

    for (const li of validIndices) {
      const l = lines[li];
      addInc(l.fromStation, li, +1, l.throatSignA);
      addInc(l.toStation, li, -1, l.throatSignB);
    }

    // Sort valid corridors by traffic flow descending so trunk corridors form long main-line routes first
    const sortedSeeds = [...validIndices].sort((a, b) => (lines[b].flow || 0) - (lines[a].flow || 0));
    const covered = new Set();
    const routes = [];

    const makeLegObj = (li, dir) => {
      const l = lines[li];
      const lenM = l.stakes[l.stakes.length - 1].distM;
      return {
        lineIndex: li,
        line: l,
        dir,
        lengthM: lenM,
        trackCount: l.trackSpec.trackCount,
        startStation: dir === 1 ? l.fromStation : l.toStation,
        endStation: dir === 1 ? l.toStation : l.fromStation,
        leaveThroat: dir === 1 ? l.throatSignA : l.throatSignB,
        arriveThroat: dir === 1 ? l.throatSignB : l.throatSignA
      };
    };

    const pickContinuation = (station, requiredLeaveThroat, refTc, usedStations, usedLines, preferUncovered) => {
      const cands = byStation.get(station.id) || [];
      let best = null;
      let bestScore = -Infinity;
      for (const c of cands) {
        if (c.throatSign !== requiredLeaveThroat) continue; // Must exit OPPOSITE throat for 0-deg C1 through-running!
        if (usedLines.has(c.lineIndex)) continue;
        const nextSt = c.dir === 1 ? c.line.toStation : c.line.fromStation;
        if (usedStations.has(nextSt.id)) continue;

        const isNew = !covered.has(c.lineIndex);
        // Prefer matching track hierarchy & high traffic flow
        const tcDiff = Math.abs(c.tc - refTc);
        let score = c.flow * 1.2 - tcDiff * 18;
        if (preferUncovered && isNew) score += 220;
        if (!isNew) score -= 45;

        if (score > bestScore) {
          bestScore = score;
          best = c;
        }
      }
      return best;
    };

    for (const seedLi of sortedSeeds) {
      if (covered.has(seedLi)) continue;

      const seedLeg = makeLegObj(seedLi, +1);
      const chain = [seedLeg];
      const usedLines = new Set([seedLi]);
      const usedStations = new Set([seedLeg.startStation.id, seedLeg.endStation.id]);
      const isBranchSeed = routes.length > 0;
      let sharedBorrowed = 0;
      const maxBorrowed = isBranchSeed ? 2 : 0; // Let branch lines run 1-2 hops through hubs into major cities!

      // Extend forward from chain tail
      while (chain.length < 7) {
        const tail = chain[chain.length - 1];
        const reqLeave = -tail.arriveThroat;
        const next = pickContinuation(tail.endStation, reqLeave, tail.trackCount, usedStations, usedLines, true);
        if (!next) break;
        if (covered.has(next.lineIndex)) {
          if (sharedBorrowed >= maxBorrowed) break;
          sharedBorrowed++;
        }
        const nextLeg = makeLegObj(next.lineIndex, next.dir);
        chain.push(nextLeg);
        usedLines.add(next.lineIndex);
        usedStations.add(nextLeg.endStation.id);
      }

      // Extend backward from chain head
      while (chain.length < 7) {
        const head = chain[0];
        // Coming into head.startStation from backward leg means backward leg arrives on -head.leaveThroat!
        // Equivalently, leaving head.startStation backward uses throat -head.leaveThroat.
        const reqBackwardLeave = -head.leaveThroat;
        const prev = pickContinuation(head.startStation, reqBackwardLeave, head.trackCount, usedStations, usedLines, true);
        if (!prev) break;
        if (covered.has(prev.lineIndex)) {
          if (sharedBorrowed >= maxBorrowed) break;
          sharedBorrowed++;
        }
        // Reverse prev so it travels INTO head.startStation!
        const prevLeg = makeLegObj(prev.lineIndex, -prev.dir);
        chain.unshift(prevLeg);
        usedLines.add(prev.lineIndex);
        usedStations.add(prevLeg.startStation.id);
      }

      // Finalize cumulative distances along this continuous C1 route (including 2.4km suburban commuter towns!)
      let cumS = 0;
      const stations = [chain[0].startStation];
      const stationS = [0];
      let majorStopCount = 1;
      let maxTc = 1;
      let minTc = 4;

      chain.forEach((leg, idx) => {
        leg.legIndex = idx;
        leg.startS = cumS;

        // Include intermediate 2.4km suburban railway towns on double & quad corridors
        if (leg.trackCount >= 2 && leg.line.commuterStops && leg.line.commuterStops.length > 0) {
          const orderedTowns =
            leg.dir === 1 ? leg.line.commuterStops : [...leg.line.commuterStops].reverse();
          for (const cs of orderedTowns) {
            const sInLeg = leg.dir === 1 ? cs.distM : leg.lengthM - cs.distM;
            if (sInLeg > 450 && sInLeg < leg.lengthM - 450) {
              stations.push(cs);
              stationS.push(cumS + sInLeg);
            }
          }
        }

        cumS += leg.lengthM;
        leg.endS = cumS;
        stations.push(leg.endStation);
        stationS.push(cumS);
        majorStopCount++;
        if (leg.trackCount > maxTc) maxTc = leg.trackCount;
        if (leg.trackCount < minTc) minTc = leg.trackCount;
        covered.add(leg.lineIndex);
      });

      const originSt = stations[0];
      const destSt = stations[stations.length - 1];
      const townStopCount = stations.length - majorStopCount;
      const stopCountLabel =
        townStopCount > 0
          ? ` (${majorStopCount}城+${townStopCount}町站)`
          : majorStopCount > 2
            ? ` (${majorStopCount}站贯通)`
            : '';

      routes.push({
        id: `RT-${String(routes.length + 1).padStart(2, '0')}`,
        legs: chain,
        stations,
        stationS,
        totalM: cumS,
        maxTrackCount: maxTc,
        minTrackCount: minTc,
        originStation: originSt,
        destStation: destSt,
        routeTitle: `${originSt.name} ⇄ ${destSt.name}${stopCountLabel}`
      });
    }

    return routes;
  }

  /**
   * Spawn realistic scheduled train fleet operating on through-running multi-corridor routes
   * @param {Array} lines
   */
  buildFleet(lines, urbanLines = []) {
    this.trains = [];
    for (const l of lines) {
      l._passingZones = computeLinePassingZones(l, lines);
    }
    this.routes = this._buildThroughRoutes(lines);
    let ltdSeq = 1;
    let expSeq = 101;
    let locSeq = 201;
    let frtSeq = 81;

    for (let ri = 0; ri < this.routes.length; ri++) {
      const route = this.routes[ri];
      const totalM = route.totalM;
      if (totalM < 1500) continue;

      const maxTc = route.maxTrackCount;
      const minTc = route.minTrackCount;
      const nLegs = route.legs.length;

      const addRouteTrain = (clsCode, preferredAbsLane, routeDir, phase, roleNote = '') => {
        const cls = TRAIN_CLASSES[clsCode];
        const trainNo =
          clsCode === 'express_emu' ? `${cls.prefix}${String(ltdSeq++).padStart(2, '0')}` :
          clsCode === 'intercity' ? `${cls.prefix}${expSeq++}M` :
          clsCode === 'regional_dmu' ? `${cls.prefix}${locSeq++}M` :
          `${cls.prefix}${frtSeq++}`;
        const centerS = Math.max(420, Math.min(totalM - 420, phase * totalM));

        const stopIndices = this._buildStopSchedule(route, cls);
        const stopStationIds = new Set(stopIndices.map(si => route.stations[si].id));
        const nextStopIdx = this._findNextStopIndex(route, stopIndices, centerS, routeDir);
        const legInfo = this._locateLeg(route, centerS);

        const tr = {
          id: `TR-${trainNo}`,
          trainNo,
          route,
          routeTitle: route.routeTitle,
          cls,
          roleNote: roleNote || cls.typeName,
          preferredAbsLane, // 0.5 (main/inner express) | 1.5 (quad outer slow/freight)
          routeDir,         // +1 (origin -> dest) | -1 (dest -> origin)
          centerS,
          visualHalfSpanM: 60,
          stopIndices,
          stopStationIds,
          nextStopIdx,
          turnback: null,   // Active physical throat crossover state right after terminal cab reversal
          // Corridor-level synced properties for UI & block signaling
          lineIndex: legInfo.leg.lineIndex,
          lineId: legInfo.leg.line.id,
          line: legInfo.leg.line,
          posM: legInfo.lineDistM,
          totalM: legInfo.leg.lengthM,
          dir: legInfo.leg.dir * routeDir,
          trackSlot: 'main',
          speedKmh: cls.maxSpeedKmh * 0.68,
          targetSpeedKmh: cls.maxSpeedKmh,
          state: 'cruising',
          dwellTimer: 0,
          dwellIsTerminal: false,
          dwellStationName: '',
          nextStationName: route.stations[nextStopIdx]?.name || '',
          nextStationDistM: Math.max(0, (route.stationS[nextStopIdx] - centerS) * routeDir),
          inTunnel: false,
          onBridge: false,
          statusText: '区间巡航',
          headWorld: { x: 0, y: 0, z: 0, tx: 1, ty: 0, tz: 0, carW: 0.036 }
        };
        this._syncCorridorState(tr);
        this.trains.push(tr);
      };

      const hasPort = route.stations.some(
        st => st.archetype === 'port' || st.archetype === 'estuary_metro'
      );

      if (maxTc === 4) {
        // Quadruple-track trunk route: Inner express tracks (0.5) for Limited Express & Freight;
        // Outer local tracks (1.5) for Express/Local stopping Densha
        addRouteTrain('express_emu', 0.5, +1, 0.16, '快线直通特急');
        addRouteTrain('express_emu', 0.5, -1, 0.74, '快线直通特急');
        addRouteTrain('intercity', 1.5, +1, 0.46, '缓行各站停车');
        addRouteTrain('freight', 0.5, -1, 0.34, '干线货物列车');

        if (totalM >= 34000) {
          addRouteTrain('express_emu', 0.5, +1, 0.66, '快线直通特急');
          addRouteTrain('intercity', 1.5, -1, 0.84, '缓行急行电车');
        }
        if (totalM >= 58000) {
          addRouteTrain('express_emu', 0.5, -1, 0.24, '快线直通特急');
          addRouteTrain('freight', 0.5, +1, 0.88, '干线货物列车');
        }
      } else if (maxTc === 2 && minTc >= 2) {
        // Pure Double-track regional route
        addRouteTrain('intercity', 0.5, +1, 0.20, '复线直通急行');
        addRouteTrain(hasPort ? 'freight' : 'intercity', 0.5, -1, 0.76, hasPort ? '临港货物列车' : '复线直通急行');

        if (totalM >= 28000 || nLegs >= 2) {
          addRouteTrain('express_emu', 0.5, +1, 0.68, '直通浪漫特急');
          addRouteTrain('intercity', 0.5, -1, 0.30, '复线直通急行');
        }
      } else {
        // Single-track or Mixed Double+Single branch through-route
        const isMountain = route.stations.some(st => st.elevation > 155);
        const primaryCls = isMountain ? 'regional_dmu' : 'intercity';
        addRouteTrain(primaryCls, 0.5, +1, 0.24, '地方各停电车');

        // Spawn opposing train if route has passing sidings or >=2 stations (since stations have 2-track passing loops!)
        const hasPassing =
          nLegs >= 2 ||
          route.legs.some(l => l.trackCount >= 2 || (l.line.passingSidings && l.line.passingSidings.length > 0));
        if (hasPassing) {
          addRouteTrain(isMountain ? 'freight' : 'regional_dmu', 0.5, -1, 0.76, '单线交换电车');
        }
      }
    }

    if (urbanLines && urbanLines.length > 0) {
      this._appendUrbanFleet(urbanLines);
    }
    return this.trains;
  }

  _appendUrbanFleet(urbanLines) {
    let loopSeq = 1;
    let metroSeq = 301;
    let tramSeq = 1;
    let coastSeq = 51;

    for (const uLine of urbanLines) {
      if (!uLine.stakes || uLine.stakes.length < 4 || uLine.totalM < 350) continue;
      const isLoop = uLine.isLoop;
      const isBranch = Boolean(uLine.isBranch);
      const code =
        isLoop ? 'metro_loop' :
        uLine.spec.code === 'coastal_rail' ? 'coastal_scenic' :
        uLine.spec.code === 'urban_tram' ? 'urban_tram' :
        'metro_subway';
      const baseCls = TRAIN_CLASSES[code];
      const lineStripeHex = parseInt(uLine.colorHex.replace('#', ''), 16);
      const branchCarCount = isBranch
        ? (uLine.trackCount === 1 ? 2 : Math.min(3, baseCls.carCount))
        : baseCls.carCount;
      const cls = {
        ...baseCls,
        carCount: branchCarCount,
        typeName: isBranch ? `${baseCls.typeName}(支线)` : baseCls.typeName,
        stripeColor: lineStripeHex
      };

      const pairsPerDir = isBranch
        ? 1
        : isLoop
          ? (uLine.totalM >= 11500 ? 4 : 3)
          : code === 'coastal_scenic'
            ? (uLine.totalM >= 10000 ? 3 : 2)
            : code === 'urban_tram'
              ? 2
              : (uLine.totalM >= 9500 ? 3 : 2);
      const spawnSpecs = [];
      for (let p = 0; p < pairsPerDir; p++) {
        const phPos = ((p + 0.16) / pairsPerDir) % 1;
        const phNeg = ((p + 0.63) / pairsPerDir) % 1;
        spawnSpecs.push({ dir: +1, phase: phPos });
        if (uLine.trackCount >= 2 || isLoop) {
          spawnSpecs.push({ dir: -1, phase: phNeg });
        }
      }

      for (const sp of spawnSpecs) {
        const trainNo =
          code === 'metro_loop' ? `${cls.prefix}${String(loopSeq++).padStart(2, '0')}E` :
          code === 'coastal_scenic' ? `${cls.prefix}${String(coastSeq++).padStart(2, '0')}` :
          code === 'metro_subway' ? `${cls.prefix}${metroSeq++}` :
          `${cls.prefix}${String(tramSeq++).padStart(2, '0')}`;
        const centerS = isLoop
          ? sp.phase * uLine.totalM
          : Math.max(80, Math.min(uLine.totalM - 80, sp.phase * uLine.totalM));

        const stops = uLine.stops || [];
        let nextStopIdx = 0;
        if (stops.length > 0) {
          if (sp.dir === 1) {
            const idx = stops.findIndex(s => s.distM > centerS + 20);
            nextStopIdx = idx >= 0 ? idx : isLoop ? 0 : stops.length - 1;
          } else {
            let idx = -1;
            for (let k = stops.length - 1; k >= 0; k--) {
              if (stops[k].distM < centerS - 20) { idx = k; break; }
            }
            nextStopIdx = idx >= 0 ? idx : isLoop ? stops.length - 1 : 0;
          }
        }

        const dirTag = isLoop ? (sp.dir === 1 ? ' (外回)' : ' (内回)') : '';
        this.trains.push({
          id: `TR-${trainNo}`,
          trainNo,
          isUrban: true,
          isLoop,
          urbanLine: uLine,
          stops,
          nextStopIdx,
          route: null,
          routeTitle: `${uLine.cityName} · ${uLine.name}${dirTag}`,
          cls,
          roleNote: cls.typeName,
          routeDir: sp.dir,
          centerS,
          visualHalfSpanM: 28,
          lineIndex: -1,
          lineId: uLine.id,
          line: { id: uLine.id, name: uLine.name, fullTitle: `${uLine.cityName} · ${uLine.name}` },
          posM: centerS,
          totalM: uLine.totalM,
          dir: sp.dir,
          trackSlot: 'urban',
          speedKmh: cls.maxSpeedKmh * 0.65,
          targetSpeedKmh: cls.maxSpeedKmh,
          state: 'cruising',
          dwellTimer: 0,
          dwellIsTerminal: false,
          dwellStationName: '',
          nextStationName: stops[nextStopIdx]?.name || '',
          nextStationDistM: stops[nextStopIdx]
            ? (isLoop
                ? (sp.dir === 1
                    ? ((stops[nextStopIdx].distM - centerS) % uLine.totalM + uLine.totalM) % uLine.totalM
                    : ((centerS - stops[nextStopIdx].distM) % uLine.totalM + uLine.totalM) % uLine.totalM)
                : Math.max(0, (stops[nextStopIdx].distM - centerS) * sp.dir))
            : 0,
          inTunnel: false,
          onBridge: true,
          statusText: `${uLine.name} 观光运行`,
          headWorld: { x: 0, y: 0, z: 0, tx: 1, ty: 0, tz: 0, carW: 0.031 }
        });
      }
    }
  }

  _stationHasFourTrackPassing(route, stationIdx) {
    const sVal = route.stationS[stationIdx];
    const st = route.stations[stationIdx];
    const { legIdx, leg, sInLeg } = this._locateLeg(route, sVal);
    // Intermediate commuter town inside a leg
    if (sInLeg > 100 && sInLeg < leg.lengthM - 100) {
      if (leg.trackCount === 4) return true;
      if (leg.trackCount === 2 && leg.line._passingZones) {
        return leg.line._passingZones.some(z => z.stationId === st.id);
      }
      return false;
    }
    // Boundary station between two legs: must have 4 tracks (tc===4 or tc===2 passing zone) on BOTH sides
    const prevLeg = sInLeg <= 100 ? route.legs[legIdx - 1] : leg;
    const nextLeg = sInLeg <= 100 ? leg : route.legs[legIdx + 1];
    const legSupports4 = l => {
      if (!l) return true;
      if (l.trackCount === 4) return true;
      if (l.trackCount === 2 && l.line._passingZones) {
        return l.line._passingZones.some(z => z.stationId === st.id);
      }
      return false;
    };
    return legSupports4(prevLeg) && legSupports4(nextLeg);
  }

  _buildStopSchedule(route, cls) {
    const lastIdx = route.stations.length - 1;
    if (cls.isFreight) {
      // Heavy freight skips ONLY intermediate stations that have 4-track passing lines (越行线)
      const stops = [0];
      for (let i = 1; i < lastIdx; i++) {
        if (!this._stationHasFourTrackPassing(route, i)) {
          stops.push(i);
        }
      }
      stops.push(lastIdx);
      return stops;
    }
    if (cls.expressSkipMinor && route.stations.length >= 3) {
      // Express G-trains stop at terminals, prime hubs, and any station lacking 4-track passing lines
      const stops = [0];
      for (let i = 1; i < lastIdx; i++) {
        const st = route.stations[i];
        if (st.tier === '特等枢纽' || st.tier === '一等干线站' || !this._stationHasFourTrackPassing(route, i)) {
          stops.push(i);
        }
      }
      stops.push(lastIdx);
      return stops;
    }
    return route.stations.map((_, idx) => idx);
  }

  _findNextStopIndex(route, stopIndices, centerS, routeDir) {
    if (routeDir === 1) {
      for (let i = 0; i < stopIndices.length; i++) {
        const si = stopIndices[i];
        if (route.stationS[si] > centerS + 15) return si;
      }
      return route.stations.length - 1;
    } else {
      for (let i = stopIndices.length - 1; i >= 0; i--) {
        const si = stopIndices[i];
        if (route.stationS[si] < centerS - 15) return si;
      }
      return 0;
    }
  }

  _locateLeg(route, sVal) {
    const legs = route.legs;
    if (sVal <= 0) {
      const l0 = legs[0];
      return {
        legIdx: 0,
        leg: l0,
        sInLeg: sVal, // negative on origin terminal stub track!
        lineDistM: l0.dir === 1 ? sVal : l0.lengthM - sVal
      };
    }
    if (sVal >= route.totalM) {
      const lastIdx = legs.length - 1;
      const lEnd = legs[lastIdx];
      const over = sVal - route.totalM;
      return {
        legIdx: lastIdx,
        leg: lEnd,
        sInLeg: lEnd.lengthM + over, // > lengthM on destination terminal stub track!
        lineDistM: lEnd.dir === 1 ? lEnd.lengthM + over : -over
      };
    }

    for (let i = 0; i < legs.length; i++) {
      const leg = legs[i];
      if (sVal <= leg.endS || i === legs.length - 1) {
        const sInLeg = sVal - leg.startS;
        const lineDistM = leg.dir === 1 ? sInLeg : leg.lengthM - sInLeg;
        return { legIdx: i, leg, sInLeg, lineDistM };
      }
    }
    const l0 = legs[0];
    return { legIdx: 0, leg: l0, sInLeg: 0, lineDistM: 0 };
  }

  _computeCruisingLaneAtS(tr, sRoute, effectiveRouteDir) {
    const route = tr.route;
    const { legIdx, leg, sInLeg, lineDistM } = this._locateLeg(route, sRoute);
    const tc = leg.trackCount;
    const baseSign = effectiveRouteDir === 1 ? -1 : 1;

    if (tc === 1) {
      const dStart = Math.max(0, sInLeg);
      const dEnd = Math.max(0, leg.lengthM - sInLeg);
      const dNearStation = Math.min(dStart, dEnd);

      if (dNearStation <= SINGLE_PLAT_END_M) {
        return baseSign * 0.5;
      } else if (dNearStation < SINGLE_TURNOUT_END_M) {
        const u = (dNearStation - SINGLE_PLAT_END_M) / (SINGLE_TURNOUT_END_M - SINGLE_PLAT_END_M);
        return baseSign * 0.5 * (1 - smooth01(u));
      } else {
        const lineTravelDir = leg.dir * effectiveRouteDir;
        const sidings = leg.line.passingSidings;
        if (lineTravelDir === -1 && sidings && sidings.length > 0) {
          for (let i = 0; i < sidings.length; i++) {
            const sM = Number.isFinite(sidings[i].distM) ? sidings[i].distM : sidings[i].distKm * 1000;
            const diff = lineDistM - (sM - SIDING_HALF_LEN_M);
            if (diff >= 0 && diff <= SIDING_HALF_LEN_M * 2) {
              const t = diff / (SIDING_HALF_LEN_M * 2);
              const env = Math.sin(t * Math.PI);
              return 1.15 * Math.min(1, env * 1.65) * leg.dir;
            }
          }
        }
        return 0.0;
      }
    } else if (tc === 2) {
      // At 4-track passing stations (2台4线越行站): stopping trains diverge onto outer platform tracks (+-1.5),
      // while non-stop express/freight trains stay straight on inner express through-tracks (+-0.5)!
      // At leg-boundary stations, enforce exact 1-to-1 lane agreement with the adjacent leg so cars NEVER jump.
      let absLane = 0.5;
      const zones = leg.line._passingZones;
      if (zones && zones.length > 0 && tr.stopStationIds) {
        for (let zi = 0; zi < zones.length; zi++) {
          const z = zones[zi];
          const dZone = Math.abs(lineDistM - z.distM);
          if (dZone >= PASSING_TURNOUT_HALF_M) continue;

          let shouldUseOuter = false;
          if (z.kind === 'mid') {
            shouldUseOuter = tr.stopStationIds.has(z.stationId);
          } else {
            const isAtLegStart = z.stationId === leg.startStation.id;
            const adjLeg = isAtLegStart
              ? (legIdx > 0 ? route.legs[legIdx - 1] : null)
              : (legIdx < route.legs.length - 1 ? route.legs[legIdx + 1] : null);
            if (!adjLeg) {
              shouldUseOuter = tr.stopStationIds.has(z.stationId);
            } else if (adjLeg.trackCount === 1) {
              shouldUseOuter = false;
            } else if (adjLeg.trackCount === 4) {
              // Match the quad leg's exact lane at this station: inner 0.5 for express/freight, outer 1.5 for slow/D
              shouldUseOuter = tr.preferredAbsLane > 0.5;
            } else {
              // Double-track <-> Double-track boundary: flare only if BOTH sides have a passing zone here
              const adjHasZone = Boolean(adjLeg.line._passingZones?.some(az => az.stationId === z.stationId));
              shouldUseOuter = adjHasZone && tr.stopStationIds.has(z.stationId);
            }
          }

          if (!shouldUseOuter) continue;
          if (dZone <= PASSING_PLAT_HALF_M) {
            absLane = 1.5;
            break;
          }
          const u = (dZone - PASSING_PLAT_HALF_M) / (PASSING_TURNOUT_HALF_M - PASSING_PLAT_HALF_M);
          const flareLane = 1.5 - 1.0 * smooth01(u);
          if (flareLane > absLane) absLane = flareLane;
        }
      }
      return baseSign * absLane;
    } else {
      if (tr.preferredAbsLane <= 0.5) {
        return baseSign * 0.5;
      }
      let absLane = 1.5;
      const dStart = Math.max(0, sInLeg);
      const dEnd = Math.max(0, leg.lengthM - sInLeg);
      const prevLeg = legIdx > 0 ? route.legs[legIdx - 1] : null;
      const nextLeg = legIdx < route.legs.length - 1 ? route.legs[legIdx + 1] : null;
      const adjSupportsFour = (adj, stationId) => {
        if (!adj) return true;
        if (adj.trackCount === 4) return true;
        if (adj.trackCount === 2) {
          return Boolean(adj.line._passingZones?.some(z => z.stationId === stationId));
        }
        return false;
      };
      const taperAtStart = prevLeg && !adjSupportsFour(prevLeg, leg.startStation.id);
      const taperAtEnd = nextLeg && !adjSupportsFour(nextLeg, leg.endStation.id);

      if (taperAtStart && dStart < THROAT_XOVER_END_M) {
        const u = (dStart - THROAT_XOVER_START_M) / (THROAT_XOVER_END_M - THROAT_XOVER_START_M);
        absLane = Math.min(absLane, 0.5 + 1.0 * smooth01(u));
      }
      if (taperAtEnd && dEnd < THROAT_XOVER_END_M) {
        const u = (dEnd - THROAT_XOVER_START_M) / (THROAT_XOVER_END_M - THROAT_XOVER_START_M);
        absLane = Math.min(absLane, 0.5 + 1.0 * smooth01(u));
      }
      return baseSign * absLane;
    }
  }

  /**
   * Deterministic spatial track lane function `routeLane(s)` matching all rendered 2D rails,
   * station 2-track passing loops, 4-to-2 turnouts, mid-line passing sidings & terminal crossovers!
   */
  computeRouteLaneAtS(tr, sRoute) {
    const cruisingLane = this._computeCruisingLaneAtS(tr, sRoute, tr.routeDir);

    if (tr.turnback) {
      const route = tr.route;
      const dFromTerm = tr.turnback.end === 'start' ? sRoute : route.totalM - sRoute;
      const termTc =
        tr.turnback.end === 'start'
          ? route.legs[0].trackCount
          : route.legs[route.legs.length - 1].trackCount;

      const baseStart = termTc === 1 ? SINGLE_PLAT_END_M : THROAT_XOVER_START_M;
      const spanLen = termTc === 1
        ? SINGLE_TURNOUT_END_M - SINGLE_PLAT_END_M
        : THROAT_XOVER_END_M - THROAT_XOVER_START_M;

      const x0 = Math.max(baseStart, tr.turnback.minStartD);
      const x1 = x0 + spanLen;

      if (dFromTerm < x1) {
        const inboundLane = this._computeCruisingLaneAtS(tr, sRoute, -tr.routeDir);
        if (dFromTerm <= x0) return inboundLane;
        const sm = smooth01((dFromTerm - x0) / (x1 - x0));
        return inboundLane + (cruisingLane - inboundLane) * sm;
      }
    }

    return cruisingLane;
  }

  /**
   * Sample exact 2D world position on the rail for any longitudinal car coordinate `sRoute`
   * (including negative / >totalM terminal platform stub extensions!)
   */
  sampleRouteRailPoint(tr, sRoute, trackSpacingUnits, worldScale) {
    if (tr.isUrban) {
      const uLine = tr.urbanLine;
      const totalM = uLine.totalM;
      let s = tr.isLoop ? ((sRoute % totalM) + totalM) % totalM : Math.max(0, Math.min(totalM, sRoute));
      const st = this.sampleStake(uLine.stakes, s);
      const tLen = Math.hypot(st.tx, st.tz) || 1;
      const rtx = st.tx / tLen;
      const rtz = st.tz / tLen;
      const rnx = -rtz;
      const rnz = rtx;
      const routeLane = uLine.trackCount === 1 ? 0.0 : tr.routeDir === 1 ? -0.5 : 0.5;
      const latUnits = routeLane * trackSpacingUnits;
      return {
        wx: st.x * worldScale + rnx * latUnits,
        wz: st.z * worldScale + rnz * latUnits,
        designY: st.designY ?? 3.0,
        renderY: st.renderY,
        rtx,
        rtz,
        routeLane,
        struct: st.struct
      };
    }

    const route = tr.route;
    const { leg, lineDistM } = this._locateLeg(route, sRoute);
    const stakes = leg.line.stakes;
    const lineLen = stakes[stakes.length - 1].distM;

    let x, z, tx, tz, struct, designY, renderY;
    if (lineDistM < 0) {
      const s0 = stakes[0];
      const tLen = Math.hypot(s0.tx, s0.tz) || 1;
      tx = s0.tx / tLen;
      tz = s0.tz / tLen;
      x = s0.x + tx * lineDistM;
      z = s0.z + tz * lineDistM;
      designY = s0.designY ?? 4.0;
      renderY = s0.renderY;
      struct = 'ground';
    } else if (lineDistM > lineLen) {
      const sEnd = stakes[stakes.length - 1];
      const tLen = Math.hypot(sEnd.tx, sEnd.tz) || 1;
      tx = sEnd.tx / tLen;
      tz = sEnd.tz / tLen;
      const over = lineDistM - lineLen;
      x = sEnd.x + tx * over;
      z = sEnd.z + tz * over;
      designY = sEnd.designY ?? 4.0;
      renderY = sEnd.renderY;
      struct = 'ground';
    } else {
      const st = this.sampleStake(stakes, lineDistM);
      const tLen = Math.hypot(st.tx, st.tz) || 1;
      tx = st.tx / tLen;
      tz = st.tz / tLen;
      x = st.x;
      z = st.z;
      designY = st.designY ?? 4.0;
      renderY = st.renderY;
      struct = st.struct;
    }

    // Route-oriented forward tangent & right-hand normal (100% C1 continuous across all through-stations!)
    const rtx = tx * leg.dir;
    const rtz = tz * leg.dir;
    const rnx = -rtz;
    const rnz = rtx;

    const routeLane = this.computeRouteLaneAtS(tr, sRoute);
    const latUnits = routeLane * trackSpacingUnits;

    return {
      wx: x * worldScale + rnx * latUnits,
      wz: z * worldScale + rnz * latUnits,
      designY,
      renderY,
      rtx,
      rtz,
      routeLane,
      struct
    };
  }

  _syncCorridorState(tr) {
    const info = this._locateLeg(tr.route, tr.centerS);
    tr.lineIndex = info.leg.lineIndex;
    tr.lineId = info.leg.line.id;
    tr.line = info.leg.line;
    tr.posM = Math.max(0, Math.min(info.leg.lengthM, info.lineDistM));
    tr.totalM = info.leg.lengthM;
    tr.dir = info.leg.dir * tr.routeDir;

    const rLane = this.computeRouteLaneAtS(tr, tr.centerS);
    const lineLane = rLane * info.leg.dir;
    if (info.leg.trackCount === 1) {
      tr.trackSlot = 'single';
    } else {
      const absSlot = Math.abs(lineLane) > 1.0 ? 'outer' : 'inner';
      tr.trackSlot = `${absSlot}_${tr.dir === 1 ? 'up' : 'dn'}`;
    }
  }

  /**
   * Step train kinematics, through-station stops, terminal crossover turnbacks, grade limits & block signaling
   * @param {number} dt
   * @param {function} isLineBuiltFn
   */
  update(dt, isLineBuiltFn) {
    const simDt = dt * this.simTimeMultiplier;
    // Sync active corridor occupancy map for block headway & single-track meet protection
    const byLine = new Map();
    for (const tr of this.trains) {
      if (tr.isUrban) continue;
      this._syncCorridorState(tr);
      if (isLineBuiltFn && !isLineBuiltFn(tr.lineIndex)) continue;
      if (!byLine.has(tr.lineIndex)) byLine.set(tr.lineIndex, []);
      byLine.get(tr.lineIndex).push(tr);
    }

    for (const tr of this.trains) {
      if (tr.isUrban) {
        this._updateUrbanTrain(tr, dt);
        continue;
      }
      if (isLineBuiltFn && !isLineBuiltFn(tr.lineIndex)) continue;

      const route = tr.route;

      // Clear turnback state once the trailing car has completely exited the throat crossover zone
      if (tr.turnback) {
        const tailDistFromTerm =
          tr.turnback.end === 'start'
            ? tr.centerS - tr.visualHalfSpanM
            : route.totalM - (tr.centerS + tr.visualHalfSpanM);
        const clearDist = Math.max(THROAT_XOVER_END_M, tr.turnback.minStartD + 210) + 30;
        if (tailDistFromTerm > clearDist) {
          tr.turnback = null;
        }
      }

      // 1. Station platform dwell (either intermediate through-stop OR terminal cab-reversal!)
      if (tr.state === 'dwelling') {
        tr.speedKmh = 0;
        tr.dwellTimer -= simDt;
        tr.statusText = tr.dwellIsTerminal
          ? `${tr.dwellStationName} 终着折返待发`
          : `${tr.dwellStationName} 停站乘降中`;
        const upcomingDir = tr.dwellIsTerminal ? -tr.routeDir : tr.routeDir;
        const upcomingIdx = this._findNextStopIndex(route, tr.stopIndices, tr.centerS, upcomingDir);
        tr.nextStationName = route.stations[upcomingIdx]?.name || '';
        tr.nextStationDistM = Math.max(0, (route.stationS[upcomingIdx] - tr.centerS) * upcomingDir);

        if (tr.dwellTimer <= 0) {
          if (tr.dwellIsTerminal) {
            // TERMINAL TURNBACK (终到换端折返):
            // Keep centerS & arriving platform track unchanged (0.000mm car jump!),
            // flip routeDir (driver changes cab), and glide out via the station-throat crossover!
            const arrivingLane = this.computeRouteLaneAtS(tr, tr.centerS);
            const atStart = tr.centerS <= 50;
            tr.turnback = {
              end: atStart ? 'start' : 'end',
              fromLane: arrivingLane,
              // Guarantees zero lateral twitch while capping crossover distance at macro zoom
              minStartD: Math.max(0, Math.min(260, tr.visualHalfSpanM + 12))
            };
            tr.routeDir = -tr.routeDir;
          }
          // Advance target stop along routeDir (continuing straight through if intermediate station!)
          tr.nextStopIdx = this._findNextStopIndex(route, tr.stopIndices, tr.centerS, tr.routeDir);
          tr.nextStationName = route.stations[tr.nextStopIdx]?.name || '';
          tr.nextStationDistM = Math.max(0, (route.stationS[tr.nextStopIdx] - tr.centerS) * tr.routeDir);
          tr.state = 'cruising';
          this._syncCorridorState(tr);
        }
        continue;
      }

      // 2. Sample current corridor geometry (grade, curvature, tunnel/bridge)
      const legInfo = this._locateLeg(route, tr.centerS);
      const clampedLineDist = Math.max(0, Math.min(legInfo.leg.lengthM, legInfo.lineDistM));
      const stake = this.sampleStake(legInfo.leg.line.stakes, clampedLineDist);
      tr.inTunnel = stake.struct === 'tunnel';
      tr.onBridge = stake.struct === 'bridge';

      let localMaxKmh = Math.min(tr.cls.maxSpeedKmh, legInfo.leg.line.trackSpec.designSpeedKmh * 1.08);
      const signedGrade = stake.signedGradePermille * tr.dir;
      if (signedGrade > 5) {
        const gradeFactor = tr.cls.isFreight ? 1.85 : 0.95;
        localMaxKmh = Math.max(48, localMaxKmh - (signedGrade - 5) * gradeFactor);
      }
      if (stake.curvatureRadiusM < 850) {
        const curveCap = Math.max(65, Math.sqrt(stake.curvatureRadiusM) * 5.2);
        localMaxKmh = Math.min(localMaxKmh, curveCap);
      }
      // Realistic turnout speed limit (65-80 km/h) while traversing a terminal throat crossover!
      if (tr.turnback) {
        localMaxKmh = Math.min(localMaxKmh, 78);
      }

      // 3. Check block headway & single-track passing meets on the active corridor
      let signalTargetKmh = localMaxKmh;
      let statusOverride = '';
      const peers = byLine.get(tr.lineIndex) || [];

      if (legInfo.leg.trackCount === 1) {
        const sidingInfo = this._evaluateSingleTrackMeet(tr, legInfo, peers);
        if (sidingInfo.mustWait) {
          signalTargetKmh = 0;
          statusOverride = `${sidingInfo.label} 会让待避`;
        } else if (sidingInfo.inTurnout) {
          signalTargetKmh = Math.min(signalTargetKmh, 68);
          if (sidingInfo.label) statusOverride = `${sidingInfo.label} 侧线交会`;
        }
      } else {
        for (const other of peers) {
          if (other === tr || other.dir !== tr.dir || other.trackSlot !== tr.trackSlot) continue;
          const aheadM = (other.posM - tr.posM) * tr.dir;
          const minClearM = Math.max(900, (tr.visualHalfSpanM || 60) + (other.visualHalfSpanM || 60) + 420);
          const cautionM = minClearM + 1700;
          if (aheadM > 0 && aheadM < cautionM) {
            const safeSpeed = aheadM < minClearM ? 0 : other.speedKmh * ((aheadM - minClearM) / 1700);
            if (safeSpeed < signalTargetKmh) {
              signalTargetKmh = safeSpeed;
              statusOverride = '闭塞信号减速';
            }
          }
        }
      }

      // If next corridor ahead is still under progressive construction, hold cleanly at junction station
      if (isLineBuiltFn) {
        const nextLegIdx = legInfo.legIdx + tr.routeDir;
        if (nextLegIdx >= 0 && nextLegIdx < route.legs.length) {
          const nextLeg = route.legs[nextLegIdx];
          if (!isLineBuiltFn(nextLeg.lineIndex)) {
            const distToBoundary =
              tr.routeDir === 1 ? legInfo.leg.endS - tr.centerS : tr.centerS - legInfo.leg.startS;
            if (distToBoundary < 900) {
              signalTargetKmh = Math.min(signalTargetKmh, Math.max(0, ((distToBoundary - 80) / 820) * 60));
              statusOverride = '前方区间铺轨待命';
            }
          }
        }
      }

      // 4. Braking curve toward upcoming scheduled station stop (centered right at station platform!)
      const stopIdx = tr.nextStopIdx;
      const stopS = route.stationS[stopIdx];
      const stopSt = route.stations[stopIdx];
      const isTerminalStop = stopIdx === 0 || stopIdx === route.stations.length - 1;
      const remDistM = (stopS - tr.centerS) * tr.routeDir;

      const brakeMps2 = tr.cls.brakeKmhPerSec / 3.6;
      const curMps = tr.speedKmh / 3.6;
      const neededBrakeDistM = (curMps * curMps) / (2 * brakeMps2) + 45;

      if (remDistM <= neededBrakeDistM) {
        tr.state = 'braking';
        const allowedMps = Math.sqrt(Math.max(0, 2 * brakeMps2 * Math.max(0, remDistM)));
        const allowedKmh = allowedMps * 3.6;
        const creepFloorKmh = remDistM < 22 ? (1.3 + (6.0 - 1.3) * Math.max(0, remDistM / 22)) : 6.0;
        signalTargetKmh = Math.min(signalTargetKmh, Math.max(creepFloorKmh, allowedKmh));
        statusOverride = `${stopSt.name} ${isTerminalStop ? '终到进站' : '进站制动'}`;
      } else {
        tr.state = signalTargetKmh < 5 ? 'siding_wait' : 'cruising';
      }

      tr.targetSpeedKmh = signalTargetKmh;

      if (tr.speedKmh < tr.targetSpeedKmh) {
        tr.speedKmh = Math.min(tr.targetSpeedKmh, tr.speedKmh + tr.cls.accelKmhPerSec * simDt);
      } else if (tr.speedKmh > tr.targetSpeedKmh) {
        tr.speedKmh = Math.max(tr.targetSpeedKmh, tr.speedKmh - tr.cls.brakeKmhPerSec * simDt);
      }

      const stepM = (tr.speedKmh / 3.6) * simDt;
      tr.centerS += tr.routeDir * stepM;
      tr.nextStationName = stopSt.name;
      tr.nextStationDistM = Math.max(0, (stopS - tr.centerS) * tr.routeDir);

      // Check exact arrival at scheduled stop platform center
      if ((stopS - tr.centerS) * tr.routeDir <= Math.max(4, stepM * 1.05)) {
        tr.centerS = stopS;
        tr.speedKmh = 0;
        tr.state = 'dwelling';
        tr.dwellIsTerminal = isTerminalStop;
        tr.dwellStationName = stopSt.name;
        tr.dwellTimer = isTerminalStop
          ? (tr.cls.isFreight ? 55 : 42)
          : (tr.cls.isFreight ? 30 : 22);
        const upcomingDir = isTerminalStop ? -tr.routeDir : tr.routeDir;
        const upcomingIdx = this._findNextStopIndex(route, tr.stopIndices, tr.centerS, upcomingDir);
        tr.nextStationName = route.stations[upcomingIdx]?.name || '';
        tr.nextStationDistM = Math.max(0, (route.stationS[upcomingIdx] - tr.centerS) * upcomingDir);
        this._syncCorridorState(tr);
        continue;
      }

      this._syncCorridorState(tr);

      // 5. Live operational telemetry text
      let bypassName = '';
      if (legInfo.leg.line._passingZones && tr.stopStationIds) {
        for (const z of legInfo.leg.line._passingZones) {
          if (!tr.stopStationIds.has(z.stationId) && Math.abs(legInfo.lineDistM - z.distM) < PASSING_TURNOUT_HALF_M) {
            bypassName = z.stationName;
            break;
          }
        }
      }
      if (statusOverride) {
        tr.statusText = statusOverride;
      } else if (bypassName) {
        tr.statusText = `越行通过 ${bypassName}`;
      } else if (tr.turnback) {
        tr.statusText = '咽喉渡线转轨中';
      } else if (tr.inTunnel) {
        tr.statusText = '穿山隧道运行';
      } else if (tr.onBridge) {
        tr.statusText = '高架观光运行';
      } else if (signedGrade > 10) {
        tr.statusText = `爬坡运行 (${signedGrade.toFixed(0)}‰)`;
      } else {
        const finalDest = tr.routeDir === 1 ? route.destStation : route.originStation;
        if (!isTerminalStop && stopSt.id !== finalDest.id) {
          tr.statusText = `开往 ${finalDest.name} (前方 ${stopSt.name})`;
        } else {
          tr.statusText = `直达 ${finalDest.name}`;
        }
      }
    }
  }

  _evaluateSingleTrackMeet(tr, legInfo, peers) {
    const line = legInfo.leg.line;
    const dStart = legInfo.sInLeg;
    const dEnd = legInfo.leg.lengthM - legInfo.sInLeg;

    // Check if an opposing train is on this single-track corridor ahead
    let opposingNear = false;
    for (const other of peers) {
      if (other === tr || other.dir === tr.dir) continue;
      const oncomingDist = (other.posM - tr.posM) * tr.dir;
      if (oncomingDist > -260 && oncomingDist < 6000) {
        opposingNear = true;
        break;
      }
    }

    // 1. Single-track station 2-track platform passing loop protection (hold at station exit signal if oncoming!)
    if (dStart < SINGLE_PLAT_END_M && tr.routeDir === 1 && opposingNear) {
      if (dStart > 25) {
        return { mustWait: true, inTurnout: true, label: legInfo.leg.startStation.name };
      }
    }
    if (dEnd < SINGLE_PLAT_END_M && tr.routeDir === -1 && opposingNear) {
      if (dEnd > 25) {
        return { mustWait: true, inTurnout: true, label: legInfo.leg.endStation.name };
      }
    }

    // 2. Mid-corridor passing sidings (会让站)
    const sidings = line.passingSidings;
    if (!sidings || sidings.length === 0) {
      return { mustWait: false, inTurnout: false, label: '' };
    }

    let nearest = null;
    let bestDist = Infinity;
    for (const s of sidings) {
      const sM = Number.isFinite(s.distM) ? s.distM : s.distKm * 1000;
      const d = Math.abs(tr.posM - sM);
      if (d < bestDist) {
        bestDist = d;
        nearest = { ...s, sM };
      }
    }
    if (!nearest || bestDist > SIDING_HALF_LEN_M) {
      return { mustWait: false, inTurnout: false, label: '' };
    }

    const distPastCenter = (tr.posM - nearest.sM) * tr.dir;
    const atExitSignal = distPastCenter > -50 && distPastCenter < 190;
    return {
      mustWait: atExitSignal && opposingNear,
      inTurnout: tr.dir === -1,
      label: nearest.label
    };
  }

  _updateUrbanTrain(tr, dt) {
    const simDt = dt * this.simTimeMultiplier;
    const uLine = tr.urbanLine;
    const totalM = uLine.totalM;
    const stops = tr.stops;
    if (!stops || stops.length < 2) return;

    const calcUrbanStopDist = (fromS, stopObj, dirSign) => {
      if (!stopObj) return 0;
      if (tr.isLoop) {
        return dirSign === 1
          ? ((stopObj.distM - fromS) % totalM + totalM) % totalM
          : ((fromS - stopObj.distM) % totalM + totalM) % totalM;
      }
      return Math.max(0, (stopObj.distM - fromS) * dirSign);
    };

    if (tr.state === 'dwelling') {
      tr.speedKmh = 0;
      tr.dwellTimer -= simDt;
      tr.statusText = tr.dwellIsTerminal ? `${tr.dwellStationName} 终着折返待发` : `${tr.dwellStationName} 停站乘降中`;
      const upcomingDir = (!tr.isLoop && tr.dwellIsTerminal) ? -tr.routeDir : tr.routeDir;
      const upcomingIdx = tr.isLoop
        ? (tr.nextStopIdx + upcomingDir + stops.length) % stops.length
        : Math.max(0, Math.min(stops.length - 1, tr.nextStopIdx + upcomingDir));
      const upcomingStop = stops[upcomingIdx];
      tr.nextStationName = upcomingStop?.name || '';
      tr.nextStationDistM = calcUrbanStopDist(tr.centerS, upcomingStop, upcomingDir);
      if (tr.dwellTimer <= 0) {
        if (!tr.isLoop && tr.dwellIsTerminal) {
          tr.routeDir = -tr.routeDir;
          tr.dir = tr.routeDir;
        }
        if (tr.isLoop) {
          tr.nextStopIdx = (tr.nextStopIdx + tr.routeDir + stops.length) % stops.length;
        } else {
          tr.nextStopIdx = Math.max(0, Math.min(stops.length - 1, tr.nextStopIdx + tr.routeDir));
        }
        tr.nextStationName = stops[tr.nextStopIdx]?.name || '';
        tr.nextStationDistM = calcUrbanStopDist(tr.centerS, stops[tr.nextStopIdx], tr.routeDir);
        tr.state = 'cruising';
      }
      return;
    }

    const targetStop = stops[tr.nextStopIdx];
    let remDistM;
    if (tr.isLoop) {
      remDistM = tr.routeDir === 1
        ? ((targetStop.distM - tr.centerS) % totalM + totalM) % totalM
        : ((tr.centerS - targetStop.distM) % totalM + totalM) % totalM;
    } else {
      remDistM = (targetStop.distM - tr.centerS) * tr.routeDir;
    }

    const brakeMps2 = tr.cls.brakeKmhPerSec / 3.6;
    const curMps = tr.speedKmh / 3.6;
    const neededBrakeDistM = (curMps * curMps) / (2 * brakeMps2) + 18;

    let targetKmh = tr.cls.maxSpeedKmh;
    let headwayWait = false;
    for (let i = 0; i < this.trains.length; i++) {
      const other = this.trains[i];
      if (other === tr || !other.isUrban || other.urbanLine !== uLine || other.routeDir !== tr.routeDir) continue;
      const aheadM = tr.isLoop
        ? (tr.routeDir === 1
            ? ((other.centerS - tr.centerS) % totalM + totalM) % totalM
            : ((tr.centerS - other.centerS) % totalM + totalM) % totalM)
        : (other.centerS - tr.centerS) * tr.routeDir;
      const minGapM = (tr.visualHalfSpanM || 30) + (other.visualHalfSpanM || 30) + 60;
      const slowGapM = minGapM + 260;
      if (aheadM > 0 && aheadM < slowGapM) {
        const safeKmh = aheadM < minGapM ? 0 : other.speedKmh * ((aheadM - minGapM) / 260);
        if (safeKmh < targetKmh) {
          targetKmh = safeKmh;
          headwayWait = safeKmh < 5;
        }
      }
    }
    if (remDistM <= neededBrakeDistM) {
      tr.state = 'braking';
      const allowedMps = Math.sqrt(Math.max(0, 2 * brakeMps2 * Math.max(0, remDistM)));
      const creepFloorKmh = remDistM < 18 ? (1.2 + (5.0 - 1.2) * Math.max(0, remDistM / 18)) : 5.0;
      targetKmh = Math.min(targetKmh, Math.max(creepFloorKmh, allowedMps * 3.6));
      tr.statusText = `进站 ${targetStop.name}`;
    } else if (headwayWait) {
      tr.state = 'siding_wait';
      tr.statusText = '前方列车占线待避';
    } else {
      tr.state = 'cruising';
      tr.statusText = `开往 ${targetStop.name}`;
    }

    tr.targetSpeedKmh = targetKmh;
    if (tr.speedKmh < targetKmh) {
      tr.speedKmh = Math.min(targetKmh, tr.speedKmh + tr.cls.accelKmhPerSec * simDt);
    } else if (tr.speedKmh > targetKmh) {
      tr.speedKmh = Math.max(targetKmh, tr.speedKmh - tr.cls.brakeKmhPerSec * simDt);
    }

    const stepM = (tr.speedKmh / 3.6) * simDt;
    if (remDistM <= Math.max(4, stepM * 1.15)) {
      tr.centerS = targetStop.distM;
      tr.posM = tr.centerS;
      tr.speedKmh = 0;
      tr.targetSpeedKmh = 0;
      tr.state = 'dwelling';
      const stSample = this.sampleStake(uLine.stakes, tr.centerS);
      tr.inTunnel = stSample.struct === 'tunnel';
      tr.onBridge = Boolean(tr.isLoop || stSample.struct === 'bridge');
      tr.dwellStationName = targetStop.name;
      tr.dwellIsTerminal = !tr.isLoop && (tr.nextStopIdx === 0 || tr.nextStopIdx === stops.length - 1);
      tr.dwellTimer = tr.dwellIsTerminal ? 32 : 18;
      const upcomingDir = (!tr.isLoop && tr.dwellIsTerminal) ? -tr.routeDir : tr.routeDir;
      const upcomingIdx = tr.isLoop
        ? (tr.nextStopIdx + upcomingDir + stops.length) % stops.length
        : Math.max(0, Math.min(stops.length - 1, tr.nextStopIdx + upcomingDir));
      tr.nextStationName = stops[upcomingIdx]?.name || '';
      tr.nextStationDistM = calcUrbanStopDist(tr.centerS, stops[upcomingIdx], upcomingDir);
      return;
    }

    tr.centerS += tr.routeDir * stepM;
    if (tr.isLoop) {
      tr.centerS = ((tr.centerS % totalM) + totalM) % totalM;
    } else {
      tr.centerS = Math.max(0, Math.min(totalM, tr.centerS));
    }
    tr.posM = tr.centerS;
    const uStake = this.sampleStake(uLine.stakes, tr.centerS);
    tr.inTunnel = uStake.struct === 'tunnel';
    tr.onBridge = Boolean(tr.isLoop || uStake.struct === 'bridge');
    tr.nextStationName = targetStop.name;
    tr.nextStationDistM = calcUrbanStopDist(tr.centerS, targetStop, tr.routeDir);
  }

  sampleStake(stakes, distM) {
    if (distM <= 0) {
      const s0 = stakes[0];
      return { ...s0, signedGradePermille: 0 };
    }
    const last = stakes[stakes.length - 1];
    if (distM >= last.distM) {
      return { ...last, signedGradePermille: 0 };
    }

    let idx = Math.min(stakes.length - 2, Math.max(0, Math.floor((distM / last.distM) * (stakes.length - 1))));
    while (idx < stakes.length - 2 && stakes[idx + 1].distM < distM) idx++;
    while (idx > 0 && stakes[idx].distM > distM) idx--;

    const a = stakes[idx];
    const b = stakes[idx + 1];
    const span = Math.max(1e-3, b.distM - a.distM);
    const t = Math.max(0, Math.min(1, (distM - a.distM) / span));

    return {
      x: a.x + (b.x - a.x) * t,
      z: a.z + (b.z - a.z) * t,
      designY: a.designY + (b.designY - a.designY) * t,
      renderY: Number.isFinite(a.renderY) && Number.isFinite(b.renderY) ? a.renderY + (b.renderY - a.renderY) * t : undefined,
      tx: a.tx + (b.tx - a.tx) * t,
      tz: a.tz + (b.tz - a.tz) * t,
      struct: t < 0.5 ? a.struct : b.struct,
      curvatureRadiusM: a.curvatureRadiusM,
      signedGradePermille: ((b.designY - a.designY) / span) * 1000
    };
  }
}
