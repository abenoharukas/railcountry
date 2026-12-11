// Realistic Railway Train Physics, Multi-Car Consists, Block Signaling,
// Station Platform Dwell & Single-Track Passing Siding Meet Operations

export const TRAIN_CLASSES = {
  express_emu: {
    code: 'express_emu',
    prefix: 'G',
    typeName: '特快动车组',
    carCount: 8,
    maxSpeedKmh: 205,
    accelKmhPerSec: 42,   // simulation-scaled acceleration
    brakeKmhPerSec: 58,
    bodyColor: 0xf4f2ec,
    stripeColor: 0xc93829,
    roofColor: 0x69757d,
    isFreight: false
  },
  intercity: {
    code: 'intercity',
    prefix: 'D',
    typeName: '城际快速列',
    carCount: 6,
    maxSpeedKmh: 150,
    accelKmhPerSec: 34,
    brakeKmhPerSec: 48,
    bodyColor: 0x24567e,
    stripeColor: 0xf0eadc,
    roofColor: 0x4b5a66,
    isFreight: false
  },
  freight: {
    code: 'freight',
    prefix: 'H',
    typeName: '重载货运列',
    carCount: 10,
    maxSpeedKmh: 96,
    accelKmhPerSec: 19,
    brakeKmhPerSec: 32,
    bodyColor: 0xd46524, // Locomotive high-vis orange
    stripeColor: 0x222c33,
    roofColor: 0x37424a,
    wagonColors: [0x8c3b2b, 0x2e5b70, 0x4f6b46, 0xb58126, 0x5c6670],
    isFreight: true
  },
  regional_dmu: {
    code: 'regional_dmu',
    prefix: 'S',
    typeName: '地方通勤列',
    carCount: 4,
    maxSpeedKmh: 110,
    accelKmhPerSec: 32,
    brakeKmhPerSec: 46,
    bodyColor: 0x296b5f,
    stripeColor: 0xe8b954,
    roofColor: 0x4d5b59,
    isFreight: false
  }
};

export class TrainSimulator {
  constructor() {
    this.trains = [];
    this.simTimeMultiplier = 10.5; // Converts real km/h into crisp regional sandbox motion
  }

  /**
   * Spawn realistic scheduled train fleet across all built corridors
   * @param {Array} lines
   */
  buildFleet(lines) {
    this.trains = [];
    let serialNum = 101;

    for (let li = 0; li < lines.length; li++) {
      const line = lines[li];
      if (!line.stakes || line.stakes.length < 5) continue;

      const totalM = line.stakes[line.stakes.length - 1].distM;
      const tc = line.trackSpec.trackCount;
      const isLongLine = totalM >= 18000;

      const addTrain = (clsCode, trackSlot, lateralBase, dir, phase, roleNote = '') => {
        const cls = TRAIN_CLASSES[clsCode];
        const codeNum = serialNum++;
        const trainNo = `${cls.prefix}${codeNum}`;
        this.trains.push({
          id: `TR-${trainNo}`,
          trainNo,
          lineIndex: li,
          lineId: line.id,
          line,
          cls,
          roleNote: roleNote || cls.typeName,
          trackSlot,          // logical track lane index
          lateralBase,        // lateral offset in Three.js units
          currentLateral: lateralBase,
          dir,                // +1 (fromStation -> toStation) | -1 (toStation -> fromStation)
          posM: Math.max(120, Math.min(totalM - 120, phase * totalM)),
          totalM,
          speedKmh: cls.maxSpeedKmh * 0.65,
          targetSpeedKmh: cls.maxSpeedKmh,
          state: 'cruising',  // 'cruising' | 'braking' | 'dwelling' | 'siding_wait'
          dwellTimer: 0,
          inTunnel: false,
          onBridge: false,
          statusText: '区间巡航',
          headWorld: { x: 0, y: 0, z: 0, tx: 1, tz: 0 }
        });
      };

      if (tc === 4) {
        // QUADRUPLE TRACK (复复线 4轨):
        // Inner Express Pair (-0.40 Up, +0.40 Down) + Outer Local/Freight Pair (-1.18 Up, +1.18 Down)
        addTrain('express_emu', 'inner_up', -0.40, +1, 0.14, '快线特快');
        addTrain('express_emu', 'inner_dn', +0.40, -1, 0.72, '快线特快');
        addTrain('intercity', 'outer_up', -1.18, +1, 0.48, '慢线城际');
        addTrain('freight', 'outer_dn', +1.18, -1, 0.32, '慢线货列');

        if (isLongLine) {
          addTrain('express_emu', 'inner_up', -0.40, +1, 0.64, '快线特快');
          addTrain('freight', 'outer_up', -1.18, +1, 0.86, '慢线货列');
        }
      } else if (tc === 2) {
        // DOUBLE TRACK (复线 2轨): Left/Right directional operation (-0.46 Up, +0.46 Down)
        const hasPort =
          line.fromStation.archetype === 'port' ||
          line.toStation.archetype === 'port' ||
          line.fromStation.archetype === 'estuary_metro' ||
          line.toStation.archetype === 'estuary_metro';

        addTrain('intercity', 'up', -0.46, +1, 0.18);
        addTrain(hasPort ? 'freight' : 'intercity', 'dn', +0.46, -1, 0.76);

        if (isLongLine) {
          addTrain('express_emu', 'up', -0.46, +1, 0.68);
          addTrain('intercity', 'dn', +0.46, -1, 0.26);
        }
      } else {
        // SINGLE TRACK (单线 1轨):
        // If passing sidings exist, operate BOTH Upbound & Downbound trains meeting at passing sidings!
        const isMountain = line.fromStation.elevation > 150 || line.toStation.elevation > 150;
        const primaryType = isMountain ? 'regional_dmu' : 'intercity';
        if (line.passingSidings && line.passingSidings.length > 0) {
          const firstSidingRatio = (line.passingSidings[0].distKm * 1000) / totalM;
          addTrain(primaryType, 'single', 0.0, +1, Math.max(0.08, firstSidingRatio - 0.18));
          addTrain(isMountain ? 'freight' : 'regional_dmu', 'single', 0.0, -1, Math.min(0.92, firstSidingRatio + 0.22));
        } else {
          addTrain(primaryType, 'single', 0.0, +1, (li * 0.29) % 0.8 + 0.1);
        }
      }
    }

    return this.trains;
  }

  /**
   * Step train kinematics, station stops, grade resistance, block headway & single-track siding meets
   * @param {number} dt - frame delta seconds
   * @param {function} isLineBuiltFn - (lineIndex) => boolean
   */
  update(dt, isLineBuiltFn) {
    // Group active trains by lineIndex for fast headway & single-track passing checks
    const byLine = new Map();
    for (const tr of this.trains) {
      if (isLineBuiltFn && !isLineBuiltFn(tr.lineIndex)) continue;
      if (!byLine.has(tr.lineIndex)) byLine.set(tr.lineIndex, []);
      byLine.get(tr.lineIndex).push(tr);
    }

    for (const tr of this.trains) {
      if (isLineBuiltFn && !isLineBuiltFn(tr.lineIndex)) continue;

      // 1. Station platform dwell timer
      if (tr.state === 'dwelling') {
        tr.speedKmh = 0;
        tr.dwellTimer -= dt;
        const atStation = tr.dir === 1 ? tr.line.toStation : tr.line.fromStation;
        tr.statusText = `${atStation.name} 停站办客`;

        if (tr.dwellTimer <= 0) {
          // Reverse direction at terminal & switch directional track on Double/Quadruple lines!
          tr.dir = -tr.dir;
          if (tr.line.trackSpec.trackCount >= 2) {
            tr.lateralBase = -tr.lateralBase;
            tr.currentLateral = tr.lateralBase;
            if (tr.trackSlot.endsWith('_up')) tr.trackSlot = tr.trackSlot.replace('_up', '_dn');
            else if (tr.trackSlot.endsWith('_dn')) tr.trackSlot = tr.trackSlot.replace('_dn', '_up');
            else tr.trackSlot = tr.dir === 1 ? 'up' : 'dn';
          }
          tr.state = 'cruising';
        }
        continue;
      }

      // 2. Sample local stake geometry (grade, curvature, tunnel/bridge)
      const stake = this.sampleStake(tr.line.stakes, tr.posM);
      tr.inTunnel = stake.struct === 'tunnel';
      tr.onBridge = stake.struct === 'bridge';

      // Calculate physical max speed allowed by local mountain grade & horizontal curve radius
      let localMaxKmh = tr.cls.maxSpeedKmh;
      const signedGrade = stake.signedGradePermille * tr.dir; // >0 means climbing uphill!
      if (signedGrade > 5) {
        const gradeFactor = tr.cls.isFreight ? 1.85 : 0.95;
        localMaxKmh = Math.max(48, localMaxKmh - (signedGrade - 5) * gradeFactor);
      }
      if (stake.curvatureRadiusM < 850) {
        const curveCap = Math.max(65, Math.sqrt(stake.curvatureRadiusM) * 5.2);
        localMaxKmh = Math.min(localMaxKmh, curveCap);
      }

      // 3. Distance remaining to terminal station platform
      const remDistM = tr.dir === 1 ? tr.totalM - tr.posM : tr.posM;

      // 4. Check same-track headway & single-track passing siding meets!
      let signalTargetKmh = localMaxKmh;
      let targetLateral = tr.lateralBase;
      let statusOverride = '';

      const peers = byLine.get(tr.lineIndex) || [];
      if (tr.line.trackSpec.trackCount === 1) {
        // Single-track passing siding logic!
        const sidingInfo = this._evaluateSingleTrackSiding(tr, peers);
        targetLateral = sidingInfo.lateral;
        if (sidingInfo.mustWait) {
          signalTargetKmh = 0;
          statusOverride = `${sidingInfo.sidingLabel} 会让待避`;
        } else if (sidingInfo.inSiding) {
          signalTargetKmh = Math.min(signalTargetKmh, 65);
          statusOverride = `${sidingInfo.sidingLabel} 侧线交会`;
        }
      } else {
        // Multi-track same-lane block headway protection
        for (const other of peers) {
          if (other === tr || other.dir !== tr.dir || other.trackSlot !== tr.trackSlot) continue;
          const aheadM = (other.posM - tr.posM) * tr.dir;
          if (aheadM > 0 && aheadM < 2600) {
            const safeSpeed = aheadM < 900 ? 0 : other.speedKmh * ((aheadM - 900) / 1700);
            if (safeSpeed < signalTargetKmh) {
              signalTargetKmh = safeSpeed;
              statusOverride = '闭塞信号减速';
            }
          }
        }
      }

      // Smoothly transition turnout lateral offset (for single-track passing loops)
      tr.currentLateral += (targetLateral - tr.currentLateral) * Math.min(1, dt * 4.5);

      // 5. Terminal station braking curve: v^2 = 2 * a * d
      // Convert simulation velocity: worldMps = (speedKmh / 3.6) * simTimeMultiplier
      const brakeWorldMps2 = (tr.cls.brakeKmhPerSec / 3.6) * this.simTimeMultiplier;
      const curWorldMps = (tr.speedKmh / 3.6) * this.simTimeMultiplier;
      const neededBrakeDistM = (curWorldMps * curWorldMps) / (2 * brakeWorldMps2) + 85;

      if (remDistM <= neededBrakeDistM) {
        tr.state = 'braking';
        const allowedWorldMps = Math.sqrt(Math.max(0, 2 * brakeWorldMps2 * Math.max(0, remDistM - 35)));
        const allowedKmh = (allowedWorldMps / this.simTimeMultiplier) * 3.6;
        signalTargetKmh = Math.min(signalTargetKmh, Math.max(12, allowedKmh));
        const destSt = tr.dir === 1 ? tr.line.toStation : tr.line.fromStation;
        statusOverride = `${destSt.name} 进站制动`;
      } else {
        tr.state = signalTargetKmh < 5 ? 'siding_wait' : 'cruising';
      }

      tr.targetSpeedKmh = signalTargetKmh;

      // Integrate speed smoothly
      if (tr.speedKmh < tr.targetSpeedKmh) {
        tr.speedKmh = Math.min(tr.targetSpeedKmh, tr.speedKmh + tr.cls.accelKmhPerSec * dt);
      } else if (tr.speedKmh > tr.targetSpeedKmh) {
        tr.speedKmh = Math.max(tr.targetSpeedKmh, tr.speedKmh - tr.cls.brakeKmhPerSec * dt);
      }

      // Advance train along track alignment
      const stepM = (tr.speedKmh / 3.6) * this.simTimeMultiplier * dt;
      tr.posM += tr.dir * stepM;

      // Check station arrival!
      if ((tr.dir === 1 && tr.posM >= tr.totalM - 38) || (tr.dir === -1 && tr.posM <= 38)) {
        tr.posM = tr.dir === 1 ? tr.totalM - 35 : 35;
        tr.speedKmh = 0;
        tr.state = 'dwelling';
        tr.dwellTimer = 2.6 + (tr.cls.isFreight ? 1.4 : 0.6);
        continue;
      }

      // Compose live operational telemetry label
      if (statusOverride) {
        tr.statusText = statusOverride;
      } else if (tr.inTunnel) {
        tr.statusText = '穿山隧道运行';
      } else if (tr.onBridge) {
        tr.statusText = '跨桥高架运行';
      } else if (signedGrade > 10) {
        tr.statusText = `爬坡运行 (${signedGrade.toFixed(0)}‰)`;
      } else {
        const destSt = tr.dir === 1 ? tr.line.toStation : tr.line.fromStation;
        tr.statusText = `开往 ${destSt.name}`;
      }
    }
  }

  _evaluateSingleTrackSiding(tr, peers) {
    const sidings = tr.line.passingSidings;
    if (!sidings || sidings.length === 0) {
      return { lateral: 0, inSiding: false, mustWait: false, sidingLabel: '' };
    }

    // Find nearest passing siding
    let nearest = null;
    let bestDist = Infinity;
    for (const s of sidings) {
      const sM = s.distKm * 1000;
      const d = Math.abs(tr.posM - sM);
      if (d < bestDist) {
        bestDist = d;
        nearest = { ...s, sM };
      }
    }

    if (!nearest) return { lateral: 0, inSiding: false, mustWait: false, sidingLabel: '' };

    // Convention on single-track passing loop: Downbound (dir === -1) takes the lateral turnout (+0.78),
    // Upbound (dir === +1) holds the straight main track (0.0)!
    const loopHalfLenM = 380;
    const insideLoop = bestDist <= loopHalfLenM;
    const lateral = insideLoop && tr.dir === -1
      ? 0.78 * Math.sin(((loopHalfLenM - bestDist) / loopHalfLenM) * (Math.PI * 0.5))
      : 0.0;

    // Check if an opposing train is approaching this siding within 5.5 km ahead!
    let opposingNear = false;
    for (const other of peers) {
      if (other === tr || other.dir === tr.dir) continue;
      const oncomingDist = (other.posM - tr.posM) * tr.dir;
      // Opposing train is ahead of us and hasn't passed our siding yet
      if (oncomingDist > -250 && oncomingDist < 6200) {
        opposingNear = true;
        break;
      }
    }

    // Wait inside the siding near its exit signal if opposing train is approaching!
    const distPastCenter = (tr.posM - nearest.sM) * tr.dir;
    const atExitSignal = distPastCenter > -60 && distPastCenter < 220;
    const mustWait = insideLoop && atExitSignal && opposingNear;

    return {
      lateral: tr.dir === -1 && insideLoop ? Math.max(lateral, 0.72) : 0.0,
      inSiding: insideLoop && tr.dir === -1,
      mustWait,
      sidingLabel: nearest.label
    };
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
      tx: a.tx + (b.tx - a.tx) * t,
      tz: a.tz + (b.tz - a.tz) * t,
      struct: t < 0.5 ? a.struct : b.struct,
      curvatureRadiusM: a.curvatureRadiusM,
      signedGradePermille: ((b.designY - a.designY) / span) * 1000
    };
  }
}
