import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TrainSimulator,
  TRAIN_CLASSES,
  auditTrainDynamicClearance,
  computeVisualScaleFactor,
  reconstructCarBodyPose,
  resolveCarDimensionsM
} from '../scripts/audit/trainClearance.mjs';
import { createAuditWorld, getAuditCaseBySeed } from '../scripts/audit/world.mjs';

function makeStraightRailSampler(yM = 0) {
  return (sM) => ({ x: 0, y: yM, z: sM });
}

function makeCircularArcRailSampler(radiusM, yM = 0) {
  // Arc centered at (radiusM, 0), starting at (0, 0) heading +Z and curving toward +X
  return (sM) => {
    const theta = sM / radiusM;
    return {
      x: radiusM * (1 - Math.cos(theta)),
      y: yM,
      z: radiusM * Math.sin(theta)
    };
  };
}

// ---------------------------------------------------------------------------
// 1. Straight station stop passes with compliant platform gap
// ---------------------------------------------------------------------------

test('C06 case 1: straight station stop passes with compliant platform gap', () => {
  const train = {
    trainNo: '急行101',
    cls: TRAIN_CLASSES.intercity, // width 2.80m -> half-width 1.40m
    carCount: 4,
    routeDir: 1,
    sRangeM: [100, 100], // stopped at platform center s=100m
    sampleRailPointM: makeStraightRailSampler(0)
  };

  // Platform edge at x = +1.55m -> 0.15m physical gap (>= 0.02m)
  const obstacles = [
    {
      partId: 'station:st1:platform-east',
      category: 'platform',
      x: 4.55, // width 6.0m => x in [1.55, 7.55]
      z: 100,
      w: 6.0,
      d: 160,
      angle: 0,
      yMinM: 0.0,
      yMaxM: 1.15
    }
  ];

  const report = auditTrainDynamicClearance({ trains: [train], obstacles });
  assert.equal(report.ok, true);
  assert.equal(report.physicalOk, true);
  assert.equal(report.physicalViolations.length, 0);
  assert.equal(report.coverageGaps.length, 0);
  assert.equal(report.checkedCars, 4);

  assert.ok(report.worstClearances.length > 0);
  const rec = report.worstClearances[0];
  assert.equal(rec.trainNo, '急行101');
  assert.equal(rec.obstaclePartId, 'station:st1:platform-east');
  assert.equal(rec.category, 'platform');
  assert.ok(Math.abs(rec.minClearanceM - 0.15) < 1e-3, `expected ~0.15m platform gap, got ${rec.minClearanceM}`);
});

// ---------------------------------------------------------------------------
// 2. Tight-radius curve end-swing detects encroachment against close obstacle
// ---------------------------------------------------------------------------

test('C06 case 2: tight-radius curve end-swing detects encroachment against close outer obstacle', () => {
  const R = 80; // tight 80m radius curve
  const sampler = makeCircularArcRailSampler(R, 0);
  const dims = resolveCarDimensionsM(TRAIN_CLASSES.express_emu, 0);
  assert.equal(dims.complete, true);

  // Verify bogie pose reconstruction captures mid-chord inward throw
  const pose = reconstructCarBodyPose({ sampleRailPointM: sampler, sCarM: 40, dir: 1, dims });
  assert.ok(
    pose.midChordThrowM > 0.45,
    `expected mid-chord throw ~0.49m on R=80m curve, got ${pose.midChordThrowM}`
  );

  // Place a close wall on the OUTER side of the curve at radial distance R + 1.65m from center (R, 0).
  // A naive tangent rectangle (half-width 1.40m) would appear 0.25m clear,
  // but bogie overhang end-swing (~0.45m) sweeps out to R + 1.85m and strikes the obstacle!
  const thetaObs = 40 / R;
  const rObsCenter = R + 1.65 + 0.5; // 1.0m thick wall => inner face at R + 1.65m
  const obsX = R - rObsCenter * Math.cos(thetaObs);
  const obsZ = rObsCenter * Math.sin(thetaObs);

  const train = {
    trainNo: '特急201',
    cls: TRAIN_CLASSES.express_emu,
    carCount: 2,
    routeDir: 1,
    sRangeM: [15, 65],
    sampleRailPointM: sampler
  };

  const obstacles = [
    {
      partId: 'curve:outer-retaining-post',
      category: 'viaduct_pier',
      x: obsX,
      z: obsZ,
      w: 1.0,
      d: 4.0,
      angle: thetaObs,
      yMinM: 0.0,
      yMaxM: 5.0
    }
  ];

  const report = auditTrainDynamicClearance({ trains: [train], obstacles, denseStepM: 0.5 });
  assert.equal(report.ok, false);
  assert.equal(report.physicalOk, false);
  assert.ok(report.physicalViolations.length >= 1, 'end-swing encroachment must be detected');

  const v = report.physicalViolations[0];
  assert.equal(v.trainNo, '特急201');
  assert.equal(v.obstaclePartId, 'curve:outer-retaining-post');
  assert.equal(v.category, 'viaduct_pier');
  assert.ok(Number.isFinite(v.carIndex));
  assert.ok(Number.isFinite(v.distM));
  assert.ok(v.minClearanceM < 0, `expected negative penetration from end-swing, got ${v.minClearanceM}`);
});

// ---------------------------------------------------------------------------
// 3. Platform-end post intrusion detected
// ---------------------------------------------------------------------------

test('C06 case 3: platform-end post intruding into swept envelope is detected', () => {
  const train = {
    trainNo: '環状301',
    cls: TRAIN_CLASSES.metro_loop,
    carCount: 2,
    routeDir: 1,
    sRangeM: [50, 140],
    sampleRailPointM: makeStraightRailSampler(0)
  };

  // Narrow 0.4m x 0.4m post at platform end s=110m, x=1.35m -> inner face at x=1.15m (< 1.40m car half-width!)
  const obstacles = [
    {
      partId: 'station:st2:platform-end-post',
      category: 'platform_post',
      x: 1.35,
      z: 110,
      w: 0.4,
      d: 0.4,
      angle: 0,
      yMinM: 0.0,
      yMaxM: 4.0
    }
  ];

  const report = auditTrainDynamicClearance({ trains: [train], obstacles });
  assert.equal(report.ok, false);
  assert.ok(report.physicalViolations.length >= 1);

  const v = report.physicalViolations[0];
  assert.equal(v.trainNo, '環状301');
  assert.equal(v.obstaclePartId, 'station:st2:platform-end-post');
  assert.equal(v.category, 'platform_post');
  assert.ok(v.minClearanceM < -0.2, `expected ~-0.25m intrusion into platform-end post, got ${v.minClearanceM}`);
});

// ---------------------------------------------------------------------------
// 4. Grade-separated crossing passes with vertical clearance
// ---------------------------------------------------------------------------

test('C06 case 4: grade-separated crossing passes with vertical clearance (and rejects insufficient headroom)', () => {
  const train = {
    trainNo: '急行401',
    cls: TRAIN_CLASSES.intercity, // roofM = 3.35m
    carCount: 2,
    routeDir: 1,
    sRangeM: [20, 80],
    sampleRailPointM: makeStraightRailSampler(0)
  };

  // Compliant overhead flyover beam spanning directly across track at y in [5.5, 7.2]m -> vertical gap 2.15m
  const compliantBeam = {
    partId: 'flyover:crossing-beam-ok',
    category: 'grade_separated_structure',
    x: 0,
    z: 50,
    w: 20,
    d: 8,
    angle: 0,
    yMinM: 5.5,
    yMaxM: 7.2
  };

  const passReport = auditTrainDynamicClearance({ trains: [train], obstacles: [compliantBeam] });
  assert.equal(passReport.ok, true);
  assert.equal(passReport.physicalViolations.length, 0);
  assert.ok(passReport.worstClearances.length > 0);
  assert.ok(
    Math.abs(passReport.worstClearances[0].verticalGapM - 2.15) < 1e-3,
    `expected 2.15m vertical gap, got ${passReport.worstClearances[0].verticalGapM}`
  );

  // Too-low overhead beam at y=3.50m -> vertical gap 0.15m < 0.35m -> must fail
  const lowBeam = { ...compliantBeam, partId: 'flyover:crossing-beam-low', yMinM: 3.5, yMaxM: 5.2 };
  const failReport = auditTrainDynamicClearance({ trains: [train], obstacles: [lowBeam] });
  assert.equal(failReport.ok, false);
  assert.equal(failReport.physicalViolations[0].violationType, 'vertical_clearance_violation');
  assert.equal(failReport.physicalViolations[0].obstaclePartId, 'flyover:crossing-beam-low');
});

// ---------------------------------------------------------------------------
// 5. Missing vehicle dimension reports explicit coverage gap
// ---------------------------------------------------------------------------

test('C06 case 5: train class missing explicit dimensions reports explicit coverage gap', () => {
  const unknownClassTrain = {
    trainNo: '試作999',
    cls: {
      code: 'prototype_maglev',
      carCount: 3,
      isUrban: false
    },
    routeDir: 1,
    sRangeM: [0, 50],
    sampleRailPointM: makeStraightRailSampler(0)
  };

  const report = auditTrainDynamicClearance({ trains: [unknownClassTrain], obstacles: [] });
  assert.equal(report.ok, false, 'coverage gap must prevent silent pass');
  assert.equal(report.physicalViolations.length, 0);
  assert.equal(report.coverageGaps.length, 3, 'all 3 cars missing dimensions should be reported');
  assert.equal(report.coverageGaps[0].trainNo, '試作999');
  assert.equal(report.coverageGaps[0].classCode, 'prototype_maglev');
  assert.equal(report.coverageGaps[0].reason, 'MISSING_VEHICLE_DIMENSIONS');
  assert.ok(report.coverageGaps[0].missingFields.includes('widthM'));
  assert.ok(report.coverageGaps[0].missingFields.includes('bogieHalfM'));
});

// ---------------------------------------------------------------------------
// 6. Far-view visual scale reported separately from physical collision
// ---------------------------------------------------------------------------

test('C06 case 6: far-view visual scale enlargement is reported separately as visualScaleOcclusion', () => {
  const train = {
    trainNo: '急行601',
    cls: TRAIN_CLASSES.intercity,
    carCount: 3,
    routeDir: 1,
    sRangeM: [100, 100],
    sampleRailPointM: makeStraightRailSampler(0)
  };

  // Compliant physical platform gap = 0.20m (x in [1.60, 7.60])
  const obstacles = [
    {
      partId: 'station:st6:platform',
      category: 'platform',
      x: 4.60,
      z: 100,
      w: 6.0,
      d: 160,
      angle: 0,
      yMinM: 0.0,
      yMaxM: 1.15
    }
  ];

  const scaleAt5km = computeVisualScaleFactor(TRAIN_CLASSES.intercity, { cameraDistanceM: 5000 });
  assert.ok(scaleAt5km > 2.0, `expected >2x visual enlargement at 5km, got ${scaleAt5km}`);

  const report = auditTrainDynamicClearance({
    trains: [train],
    obstacles,
    cameraDistanceM: 5000
  });

  // Physical clearance is 100% compliant
  assert.equal(report.ok, true);
  assert.equal(report.physicalOk, true);
  assert.equal(report.physicalViolations.length, 0);

  // Far-view visual occlusion is reported strictly in visualScaleOcclusion
  assert.ok(report.visualScaleOcclusion.length >= 1, 'far-view visual enlargement should appear in visualScaleOcclusion');
  const occ = report.visualScaleOcclusion[0];
  assert.equal(occ.trainNo, '急行601');
  assert.equal(occ.obstaclePartId, 'station:st6:platform');
  assert.equal(occ.category, 'visual_scale_occlusion');
  assert.equal(occ.visualOnly, true);
  assert.ok(occ.visualScaleFactor > 2.0);
  assert.ok(occ.minClearanceM < 0);
});

// ---------------------------------------------------------------------------
// 7. Live TrainSimulator consist & rail sampling integration
// ---------------------------------------------------------------------------

test('C06 integration: reuses TrainSimulator consists and sampleRouteRailPoint on seed 202618', () => {
  const world = createAuditWorld(getAuditCaseBySeed(202618), { includeUrban: false });
  const sim = new TrainSimulator();
  sim.buildFleet(world.lines, world.urbanRailData.urbanLines);
  assert.ok(sim.trains.length > 0, 'TrainSimulator should spawn trains');

  // Audit first intercity train along a 120m window near its initial station
  const sampleTrain = sim.trains.find(t => !t.isUrban && t.route) || sim.trains[0];
  const s0 = sampleTrain.centerS;
  const report = auditTrainDynamicClearance({
    trainSim: sim,
    trains: [sampleTrain],
    sRangeM: [s0, s0 + 120],
    obstacles: []
  });

  assert.equal(report.ok, true);
  assert.equal(report.coverageGaps.length, 0, 'all built-in TRAIN_CLASSES must have explicit dimensions');
  assert.equal(report.checkedTrains, 1);
  assert.equal(report.checkedCars, sampleTrain.cls.carCount);
  assert.ok(report.checkedSweptSteps > sampleTrain.cls.carCount);
});
