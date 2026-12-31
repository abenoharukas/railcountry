import test from 'node:test';
import assert from 'node:assert/strict';
import {
  walkPolylineFromSeg,
  closestPointOnStakes,
  collectStationCorridorsAndArms,
  mergeStationArms,
  planStationComplex
} from '../src/core/stations/index.js';
import { CASES, createAuditWorld } from '../scripts/audit/world.mjs';

function makeStraightStakes(x0, z0, x1, z1, count = 20, { designY = 8, terrainY = 2, struct = 'bridge' } = {}) {
  const stakes = [];
  const totalLen = Math.hypot(x1 - x0, z1 - z0);
  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    stakes.push({
      x: x0 + (x1 - x0) * t,
      z: z0 + (z1 - z0) * t,
      designY,
      terrainY,
      struct,
      distM: totalLen * t
    });
  }
  return stakes;
}

// Generate one real audit world once for parity assertions against urban.js
const world = createAuditWorld(CASES[0], { includeUrban: true });
const { stations, lines, urbanRailData, urbanData } = world;
const urbanLines = urbanRailData?.urbanLines || [];
const wardStations = urbanRailData?.wardStations || [];
const complexByStationId = new Map(
  (urbanData.stationStructures || [])
    .filter((s) => s.kind === 'station_complex')
    .map((s) => [s.stationId, s])
);

function planForMainStation(st) {
  const dirX = st.axisDirX ?? 1;
  const dirZ = st.axisDirZ ?? 0;
  const angle = Math.atan2(dirX, dirZ);
  return planStationComplex({
    id: st.id,
    x: st.x,
    z: st.z,
    y: st.elevation,
    isMain: true,
    isHub: st.tier === '特等枢纽',
    isMajor: st.tier === '一等干线站',
    isTransfer: true,
    tier: 'main_city',
    fallbackAngle: angle,
    railwayLines: lines,
    urbanLines
  });
}

function planForWardStation(w) {
  const angle = Number.isFinite(w.trackAngle) ? w.trackAngle : 0;
  return planStationComplex({
    id: w.id,
    x: w.x,
    z: w.z,
    y: w.elevation,
    isMain: false,
    isTransfer: Boolean(w.isTransfer || (w.lineIds && w.lineIds.length >= 2)),
    tier: w.tier,
    isCoastal: Boolean(w.isCoastal),
    fallbackAngle: angle,
    railwayLines: lines,
    urbanLines
  });
}

test('C03 parity: main hub station matches urban.js complex, arms, corridors, boxes, and globalSegs', () => {
  const hub = stations.find((s) => s.tier === '特等枢纽') || stations[0];
  assert.ok(hub, 'Expected at least one main hub station in seed 202618');

  const expected = complexByStationId.get(hub.id);
  assert.ok(expected, `Expected urban.js station_complex for hub ${hub.id}`);

  const result = planForMainStation(hub);
  assert.deepEqual(result.complex, expected);

  // Verify exact box registration and global segment count & ordering
  assert.ok(result.complex.arms.length >= 2, 'Hub should have >= 2 merged arms');
  assert.ok(result.complex.corridors.length >= 1, 'Hub should have >= 1 track corridor');
  assert.ok(result.stationBoxesToRegister.length >= result.complex.arms.length);
  assert.equal(result.globalSegsToMark.length, result.complex.arms.length);

  // First N boxes correspond 1:1 to mergedArms in order
  for (let i = 0; i < result.complex.arms.length; i++) {
    const arm = result.complex.arms[i];
    const box = result.stationBoxesToRegister[i];
    const seg = result.globalSegsToMark[i];
    const ux = Math.sin(arm.angle);
    const uz = Math.cos(arm.angle);
    const expectedLen = arm.isElevated ? arm.lenM : Math.max(arm.lenM, arm.isIntercity ? 92 : 40);

    assert.equal(box.stationId, hub.id);
    assert.equal(box.partRole, 'arm');
    assert.equal(box.padM, 1.4);
    assert.equal(box.w, arm.widthM);
    assert.equal(box.d, expectedLen);
    assert.equal(box.angle, arm.angle);
    assert.equal(box.x, hub.x + ux * (expectedLen * 0.5));
    assert.equal(box.z, hub.z + uz * (expectedLen * 0.5));

    assert.equal(seg.x0, hub.x);
    assert.equal(seg.z0, hub.z);
    assert.equal(seg.x1, hub.x + ux * expectedLen);
    assert.equal(seg.z1, hub.z + uz * expectedLen);
    assert.equal(seg.halfWidthM, arm.widthM * 0.5 + 8);
    assert.equal(seg.val, 1);
  }
});

test('C03 parity: ward station matches urban.js complex, arms, corridors, boxes, and zero globalSegs', () => {
  const ward = wardStations.find((w) => w.tier === 'ward') || wardStations[0];
  assert.ok(ward, 'Expected at least one ward station in seed 202618');

  const expected = complexByStationId.get(ward.id);
  assert.ok(expected, `Expected urban.js station_complex for ward ${ward.id}`);

  const result = planForWardStation(ward);
  assert.deepEqual(result.complex, expected);
  assert.ok(result.stationBoxesToRegister.length >= result.complex.arms.length);
  // Plain ward stations (not main and not commuter_town) do not emit globalSegsToMark
  assert.equal(result.globalSegsToMark.length, 0);
});

test('C03 parity: terminus station (single-sided intercity stub + real world terminus) matches urban.js', () => {
  // Check any single-sided primary terminus in the real world if present
  const singleSidedMain = stations.find((st) => {
    let hasPos = false;
    let hasNeg = false;
    for (const rl of lines) {
      if (rl.fromStation?.id === st.id) {
        if ((rl.throatSignA ?? 1) >= 0) hasPos = true;
        else hasNeg = true;
      }
      if (rl.toStation?.id === st.id) {
        if ((rl.throatSignB ?? -1) >= 0) hasPos = true;
        else hasNeg = true;
      }
    }
    return hasPos !== hasNeg;
  });

  if (singleSidedMain) {
    const expected = complexByStationId.get(singleSidedMain.id);
    const result = planForMainStation(singleSidedMain);
    assert.deepEqual(result.complex, expected);
    assert.ok(result.complex.arms.length >= 2, 'Terminus station should cover opposite dead-end stub arm');
  }

  // Deterministic synthetic single-sided intercity terminus verifying dead-end stub extension
  const termSt = { id: 'st_terminus', x: 0, z: 0, elevation: 2, axisDirX: 0, axisDirZ: 1 };
  const icLine = {
    id: 'ic_term_line',
    fromStation: termSt,
    toStation: { id: 'st_other', x: 0, z: 1000 },
    throatSignA: 1,
    throatSignB: -1,
    trackSpec: { trackCount: 2 },
    stakes: makeStraightStakes(0, 0, 0, 400, 41, { designY: 8, terrainY: 2, struct: 'bridge' })
  };

  const collected = collectStationCorridorsAndArms({
    id: termSt.id,
    x: termSt.x,
    z: termSt.z,
    y: termSt.elevation,
    isMain: true,
    isHub: false,
    isMajor: true,
    isTransfer: true,
    tier: 'main_city',
    fallbackAngle: 0,
    railwayLines: [icLine],
    urbanLines: [],
    getPassingZones: () => []
  });

  assert.ok(collected.mainStubDir, 'Single-sided main station must detect mainStubDir');
  assert.equal(collected.rawArms.length, 2, 'Single-sided main station must add opposite dead-end stub arm');
  assert.equal(collected.trackCorridors.length, 1);

  // Corridor must extend into negative Z (dead-end stub tail) even though track only runs into +Z
  const minCorridorZ = Math.min(...collected.trackCorridors[0].pts.map((p) => p.z));
  assert.ok(minCorridorZ < -40, `Expected stub corridor tail < -40m, got ${minCorridorZ}`);

  const planned = planStationComplex({
    id: termSt.id,
    x: termSt.x,
    z: termSt.z,
    y: termSt.elevation,
    isMain: true,
    isMajor: true,
    isTransfer: true,
    tier: 'main_city',
    fallbackAngle: 0,
    railwayLines: [icLine],
    urbanLines: [],
    getPassingZones: () => []
  });
  assert.equal(planned.complex.arms.length, 2);
  assert.equal(planned.stationBoxesToRegister.length, 2);
  assert.equal(planned.globalSegsToMark.length, 2);
});

test('C03 parity: subway/underground station (tunnel-only line fallback + explicit isSubwayEntrance pavilion)', () => {
  // Case A: urban line runs entirely in tunnel through station -> matches urban.js fallback arms + empty corridors
  const tunnelLine = {
    id: 'u_subway_1',
    spec: { code: 'urban_metro' },
    isLoop: false,
    trackCount: 2,
    stops: [{ id: 'st_underground', x: 100, z: 200 }],
    stakes: makeStraightStakes(100, 0, 100, 400, 21, { designY: -8, terrainY: 4, struct: 'tunnel' })
  };

  const undergroundFallback = planStationComplex({
    id: 'st_underground',
    x: 100,
    z: 200,
    y: 4,
    isMain: false,
    isTransfer: false,
    tier: 'ward',
    fallbackAngle: 0.25,
    railwayLines: [],
    urbanLines: [tunnelLine]
  });

  assert.equal(undergroundFallback.complex.corridors.length, 0);
  assert.equal(undergroundFallback.complex.arms.length, 2);
  assert.equal(undergroundFallback.complex.arms[0].lenM, 29);
  assert.equal(undergroundFallback.complex.arms[0].widthM, 16);
  assert.equal(undergroundFallback.complex.hasElevated, false);
  // Ground-level fallback ward arm boxes protect full 40m platform length
  assert.equal(undergroundFallback.stationBoxesToRegister.length, 2);
  assert.equal(undergroundFallback.stationBoxesToRegister[0].d, 40);
  assert.equal(undergroundFallback.globalSegsToMark.length, 0);

  // Case B: explicit isSubwayEntrance pavilion branch
  const pavilion = planStationComplex({
    id: 'st_subway_pavilion',
    x: 100,
    z: 200,
    sampleElevation: () => 4.5,
    isMain: false,
    isTransfer: true,
    tier: 'ward',
    fallbackAngle: 0.5,
    isSubwayEntrance: true,
    railwayLines: [],
    urbanLines: [tunnelLine]
  });

  assert.equal(pavilion.complex.isSubwayEntrance, true);
  assert.equal(pavilion.complex.y, 4.5);
  assert.equal(pavilion.complex.arms.length, 1);
  assert.deepEqual(pavilion.stationBoxesToRegister, [
    {
      x: 100,
      z: 200,
      w: 11.0,
      d: 14.0,
      angle: 0.5,
      padM: 1.4,
      stationId: 'st_subway_pavilion',
      partRole: 'subway_entrance'
    }
  ]);
  assert.deepEqual(pavilion.globalSegsToMark, []);
});

test('C03 full-world parity: 100% of main & ward station complexes in seed 202618 match urban.js identically', () => {
  let checkedMain = 0;
  for (const st of stations) {
    const expected = complexByStationId.get(st.id);
    assert.ok(expected, `Missing urban.js complex for main station ${st.id}`);
    const actual = planForMainStation(st).complex;
    assert.deepEqual(actual, expected, `Mismatch on main station ${st.id}`);
    checkedMain++;
  }

  let checkedWard = 0;
  for (const w of wardStations) {
    const expected = complexByStationId.get(w.id);
    assert.ok(expected, `Missing urban.js complex for ward station ${w.id}`);
    const actual = planForWardStation(w).complex;
    assert.deepEqual(actual, expected, `Mismatch on ward station ${w.id}`);
    checkedWard++;
  }

  assert.equal(checkedMain, stations.length);
  assert.equal(checkedWard, wardStations.length);
});

test('C03 helpers: mergeStationArms is pure and merges near-parallel arms without mutating inputs', () => {
  const raw = [
    { angle: 0.02, lenM: 80, widthM: 34, isElevated: true, railRelElevM: 7.0, isIntercity: true },
    { angle: 0.14, lenM: 60, widthM: 14, isElevated: false, railRelElevM: 1.2, isIntercity: false },
    { angle: Math.PI, lenM: 80, widthM: 34, isElevated: true, railRelElevM: 7.0, isIntercity: true }
  ];
  const snapshot = structuredClone(raw);

  const merged = mergeStationArms(raw);
  assert.deepEqual(raw, snapshot, 'mergeStationArms must not mutate rawArms');
  assert.equal(merged.length, 2, 'Near-parallel arms (0.12 rad apart < 0.33 rad) should merge');
  assert.ok(merged[0].widthM > 34, 'Merged arm width must expand to cover both corridors');
  assert.equal(merged[0].isElevated, true);
  assert.equal(merged[0].isIntercity, true);
});

test('C03 helpers: walkPolylineFromSeg & closestPointOnStakes handle open and looped polylines', () => {
  const loopStakes = [
    { x: 0, z: 0, designY: 6 },
    { x: 100, z: 0, designY: 6 },
    { x: 100, z: 100, designY: 8 },
    { x: 0, z: 100, designY: 8 },
    { x: 0, z: 0, designY: 6 }
  ];
  const hit = closestPointOnStakes(loopStakes, 50, 2, false);
  assert.equal(hit.bestI, 0);
  assert.ok(Math.abs(hit.bestT - 0.5) < 1e-6);

  const fwd = walkPolylineFromSeg(loopStakes, true, 0, 0.5, 100, +1);
  assert.ok(Math.abs(fwd.x - 100) < 1e-6);
  assert.ok(Math.abs(fwd.z - 50) < 1e-6);
  assert.equal(fwd.moved, 100);
});
