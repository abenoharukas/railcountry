import test from 'node:test';
import assert from 'node:assert/strict';
import {
  StationBoxGridIndex,
  createStationFootprint,
  obbSatDepthM,
  obbToObbMinDistM
} from '../src/core/spatial/index.js';
import {
  planSideTerminalPlacement,
  stationBoxToFootprint,
  stationFootprintToSegDist
} from '../src/core/stations/index.js';

function flatTerrain() {
  return {
    sampleElevation: () => 6.0,
    sampleRiver: () => 0.0
  };
}

function makeHubBaseParams(overrides = {}) {
  // Hub station at (0,0) oriented along +Z (dirX=0, dirZ=1, angle=0 -> nx=-1, nz=0).
  // Nominal +1 side terminal (34x86m) sits at x = -47, z = 0:
  //   X span = [-64, -30] (width 34m perpendicular to platform)
  //   Z span = [-43, +43] (depth 86m along platform)
  // Nominal -1 side terminal sits at x = +47, z = 0:
  //   X span = [+30, +64], Z span = [-43, +43]
  return {
    stationId: 'hub_1',
    x: 0,
    z: 0,
    dirX: 0,
    dirZ: 1,
    nx: -1,
    nz: 0,
    angle: 0,
    isHub: true,
    isMajor: false,
    platWidthM: 36,
    platLenM: 188,
    termW: 34,
    termD: 86,
    ridershipWan: 45,
    ...flatTerrain(),
    ...overrides
  };
}

test('C04 bug repro: 34x86m terminal far end intersects oblique canopy arm (legacy circle accepts, full-OBB rejects & switches side)', () => {
  const boxIndex = new StationBoxGridIndex(180);
  // Register main parallel canopy arms (centered along X=0, width 34 + pad 1.4 => halfW=18.4 -> X in [-18.4, +18.4])
  boxIndex.registerBox(0, 47, 34, 94, 0, 1.4, 'hub_1');
  boxIndex.registerBox(0, -47, 34, 94, Math.PI, 1.4, 'hub_1');

  // Register an oblique canopy arm shooting northwest across the FAR +Z end of the +1 side terminal!
  // Arm center at (-30, +42), angle = -0.95 rad, width = 14m, length = 60m -> slices right through (-48, +38)
  // Notice distance from terminal center (-47, 0) to (-48, +38) is ~38m >> legacy radius termW * 0.52 = 17.68m!
  const obliqueBox = boxIndex.registerBox(-42, 42, 14, 34, -0.85, 1.4, 'hub_1');

  // Confirm the legacy circle check WRONGLY accepted this colliding placement!
  assert.equal(
    boxIndex.isPointClear(-47, 0, 34 * 0.52),
    true,
    'Legacy termW * 0.52 circle check misses far-end oblique canopy intersection'
  );

  // Confirm exact OBB SAT genuinely detects solid penetration at (-47, 0)
  const badTermFp = createStationFootprint({ x: -47, z: 0, w: 34, d: 86, angle: 0, padM: 0 });
  assert.ok(
    obbSatDepthM(badTermFp, stationBoxToFootprint(obliqueBox)) > 1.0,
    'Expected solid OBB overlap between terminal far end and oblique canopy arm'
  );

  // Now run the fixed full-OBB planner
  const res = planSideTerminalPlacement(makeHubBaseParams({ stationBoxIndex: boxIndex }));

  assert.equal(res.placed, true);
  assert.equal(res.degraded, false);
  assert.equal(res.failureReasons.length, 0);

  // Attempt 0 (+1 nominal) MUST be rejected with station_box_conflict
  assert.equal(res.attempts[0].stage, 'nominal_primary');
  assert.equal(res.attempts[0].side, 1);
  assert.equal(res.attempts[0].accepted, false);
  assert.ok(
    res.attempts[0].rejectionReasons.some((r) => r.code === 'station_box_conflict' && r.conflictType === 'solid_overlap'),
    `Expected station_box_conflict solid_overlap, got: ${JSON.stringify(res.attempts[0].rejectionReasons)}`
  );

  // Attempt 1 (-1 nominal) MUST succeed cleanly on the opposite side
  assert.equal(res.attempts[1].stage, 'nominal_opposite');
  assert.equal(res.attempts[1].side, -1);
  assert.equal(res.attempts[1].accepted, true);
  assert.equal(res.terminal.x, 47);
  assert.equal(res.terminal.z, 0);
  assert.equal(res.terminal.w, 34);
  assert.equal(res.terminal.d, 86);
  assert.equal(res.stationBoxToRegister.x, 47);
  assert.equal(res.globalSegToMark.x0, 47);
  assert.equal(res.frontClearOff, 36 * 0.5 + 18);
  assert.equal(res.backClearOff, 47 + 17 + 14);

  // Verify placed terminal is genuinely clear of every registered box
  const placedFp = createStationFootprint({ x: res.terminal.x, z: res.terminal.z, w: res.terminal.w, d: res.terminal.d, angle: 0 });
  for (const b of boxIndex.boxes) {
    assert.ok(obbToObbMinDistM(placedFp, stationBoxToFootprint(b)) >= 1.5);
  }
});

test('C04 full-OBB rail check: rejects rail segment clipping far corner of 34x86m terminal and switches side', () => {
  // Rail segment crosses far corner (-60, +41) -> distance from center (-47, 0) is ~43m >> legacy termRad (28.66m)
  const railSegs = [
    { x0: -100, z0: 42, x1: -50, z1: 42, halfW: 9.5, lineId: 'urban_branch_1' }
  ];

  const badFp = createStationFootprint({ x: -47, z: 0, w: 34, d: 86, angle: 0 });
  assert.equal(stationFootprintToSegDist(badFp, -100, 42, -50, 42), 0);

  const res = planSideTerminalPlacement(makeHubBaseParams({ railSegs }));
  assert.equal(res.placed, true);
  assert.equal(res.attempts[0].accepted, false);
  assert.ok(res.attempts[0].rejectionReasons.some((r) => r.code === 'rail_corridor_conflict'));
  assert.equal(res.terminal.side, -1);
  assert.equal(res.terminal.x, 47);
});

test('C04 terrain corner check: rejects candidate when center is dry/high but one OBB corner drops into water/river', () => {
  // Center (-47, 0) is dry (elev=6m, river=0), but far corner (-64, +43) is underwater (elev=0.8m, river=0.45)
  const res = planSideTerminalPlacement(
    makeHubBaseParams({
      sampleElevation: (px, pz) => (px < -55 && pz > 35 ? 0.8 : 6.0),
      sampleRiver: (px, pz) => (px < -55 && pz > 35 ? 0.45 : 0.0)
    })
  );

  assert.equal(res.placed, true);
  assert.equal(res.attempts[0].accepted, false);
  const codes = res.attempts[0].rejectionReasons.map((r) => r.code);
  assert.ok(codes.includes('terrain_elevation'));
  assert.ok(codes.includes('river_encroachment'));
  assert.equal(res.terminal.side, -1);
});

test('C04 fallback stage 3: shifts along platform (±12m/±24m) when both nominal +1 and -1 are blocked', () => {
  const boxIndex = new StationBoxGridIndex(180);
  // Block +1 nominal at +Z far end (Z around +40 -> shifting -12m moves Z span to [-55, +31], clearing Z=+40!)
  boxIndex.registerBox(-47, 46, 20, 12, 0, 1.4, 'oblique_a');
  // Block -1 across the entire platform length so -1 nominal and shifts fail
  boxIndex.registerBox(47, 0, 20, 160, 0, 1.4, 'oblique_b');

  const res = planSideTerminalPlacement(makeHubBaseParams({ stationBoxIndex: boxIndex }));

  assert.equal(res.placed, true);
  assert.equal(res.degraded, false);
  assert.equal(res.attempts[0].stage, 'nominal_primary');
  assert.equal(res.attempts[0].accepted, false);
  assert.equal(res.attempts[1].stage, 'nominal_opposite');
  assert.equal(res.attempts[1].accepted, false);

  assert.equal(res.terminal.placementStage, 'shifted');
  assert.equal(res.terminal.side, 1);
  assert.equal(res.terminal.alongShiftM, -12);
  assert.equal(res.terminal.w, 34);
  assert.equal(res.terminal.d, 86);
  assert.equal(res.terminal.x, -47);
  assert.equal(res.terminal.z, -12);
});

test('C04 fallback stage 4: selects compact 0.75x terminal variant when all nominal-size positions are blocked', () => {
  const boxIndex = new StationBoxGridIndex(180);
  // Nominal 34m wide terminal has outer edge at |x| = 47 + 17 = 64m.
  // Compact 0.75x terminal (w=25.5, d=64.5) has hallOff = 18 + 12.75 + 12 = 42.75, outer edge at |x| = 55.5m.
  // Place walls at x = -70 (inner edge -60) and x = +70 (inner edge +60):
  //   - Nominal (outer edge 64m) overlaps walls at ±60m across ALL shifts!
  //   - Compact (outer edge 55.5m) has 4.5m clearance >= 1.5m and succeeds cleanly!
  boxIndex.registerBox(-70, 0, 17.2, 240, 0, 1.4, 'outer_corridor_pos');
  boxIndex.registerBox(70, 0, 17.2, 240, 0, 1.4, 'outer_corridor_neg');

  const res = planSideTerminalPlacement(makeHubBaseParams({ stationBoxIndex: boxIndex }));

  assert.equal(res.placed, true);
  assert.equal(res.degraded, false);
  assert.equal(res.terminal.placementStage, 'compact');
  assert.equal(res.terminal.isCompact, true);
  assert.equal(res.terminal.w, 25.5);
  assert.equal(res.terminal.d, 64.5);
  assert.equal(res.terminal.side, 1);
  assert.equal(res.terminal.alongShiftM, 0);
  assert.equal(res.stationBoxToRegister.w, 25.5);
  assert.equal(res.stationBoxToRegister.d, 64.5);
});

test('C04 fallback stage 5: full-blocked station degrades gracefully with boarding access and ZERO orphan boxes/segments', () => {
  const boxIndex = new StationBoxGridIndex(180);
  // Completely block both +1 and -1 corridors across all shifts & compact sizes
  boxIndex.registerBox(-45, 0, 40, 260, 0, 1.4, 'blocker_pos');
  boxIndex.registerBox(45, 0, 40, 260, 0, 1.4, 'blocker_neg');
  const boxCountBefore = boxIndex.boxes.length;

  const res = planSideTerminalPlacement(makeHubBaseParams({ stationBoxIndex: boxIndex }));

  assert.equal(res.placed, false);
  assert.equal(res.degraded, true);
  assert.equal(res.terminal, null);
  assert.equal(res.stationBoxToRegister, null, 'Degraded placement must NOT emit any orphan stationBoxToRegister');
  assert.equal(res.globalSegToMark, null, 'Degraded placement must NOT emit any orphan globalSegToMark');

  // Explicit degraded boarding access must always be returned
  assert.ok(res.boardingAccess, 'Degraded placement must provide explicit boardingAccess');
  assert.equal(res.boardingAccess.degraded, true);
  assert.equal(res.boardingAccess.kind, 'degraded_boarding_access');
  assert.ok(res.boardingAccess.side === 1 || res.boardingAccess.side === -1);
  assert.ok(res.boardingAccess.widthM > 0 && res.boardingAccess.depthM > 0);
  assert.ok(Number.isFinite(res.boardingAccess.x) && Number.isFinite(res.boardingAccess.z));

  // Clear offsets fall back cleanly to platform-only defaults
  assert.equal(res.frontClearOff, 36 * 0.5 + 18);
  assert.equal(res.backClearOff, 36 * 0.5 + 18);

  // Every bounded attempt recorded explicit rejection reasons
  assert.ok(res.attempts.length >= 12);
  assert.equal(res.failureReasons.length, res.attempts.length);
  for (const f of res.failureReasons) {
    assert.ok(f.reasons.length > 0, `Attempt ${f.stage} must record rejection reasons`);
  }

  // Pure function guarantee: stationBoxIndex was never mutated
  assert.equal(boxIndex.boxes.length, boxCountBefore);
});

test('C04 rotated station (35 deg) with railSegHash spatial hash rejects far-end rail encroachment and switches side', () => {
  const angle = 0.61; // ~35 deg
  const dirX = Math.sin(angle);
  const dirZ = Math.cos(angle);
  const nx = -dirZ;
  const nz = dirX;
  const hallOff = 36 * 0.5 + 34 * 0.5 + 12; // 47m

  // Far +depth end of +1 terminal
  const cx1 = nx * hallOff;
  const cz1 = nz * hallOff;
  const farX = cx1 + dirX * 40;
  const farZ = cz1 + dirZ * 40;

  // Build railSegHash matching urban.js layout (140m cell)
  const railHashCellM = 140;
  const railSegs = [
    {
      x0: farX - nx * 25,
      z0: farZ - nz * 25,
      x1: farX + nx * 25,
      z1: farZ + nz * 25,
      minX: Math.min(farX - nx * 25, farX + nx * 25),
      maxX: Math.max(farX - nx * 25, farX + nx * 25),
      minZ: Math.min(farZ - nz * 25, farZ + nz * 25),
      maxZ: Math.max(farZ - nz * 25, farZ + nz * 25),
      halfW: 10.5,
      lineId: 'rotated_branch'
    }
  ];
  const railSegHash = new Map();
  const packGridKey = (cx, cz) => ((cx + 32768) << 16) | ((cz + 32768) & 0xffff);
  const rs = railSegs[0];
  const pad = rs.halfW + 24;
  for (let cx = Math.floor((rs.minX - pad) / railHashCellM); cx <= Math.floor((rs.maxX + pad) / railHashCellM); cx++) {
    for (let cz = Math.floor((rs.minZ - pad) / railHashCellM); cz <= Math.floor((rs.maxZ + pad) / railHashCellM); cz++) {
      const k = packGridKey(cx, cz);
      if (!railSegHash.has(k)) railSegHash.set(k, []);
      railSegHash.get(k).push(0);
    }
  }

  const res = planSideTerminalPlacement(
    makeHubBaseParams({
      dirX,
      dirZ,
      nx,
      nz,
      angle,
      railSegs,
      railSegHash,
      railHashCellM
    })
  );

  assert.equal(res.placed, true);
  assert.equal(res.attempts[0].accepted, false);
  assert.ok(res.attempts[0].rejectionReasons.some((r) => r.code === 'rail_corridor_conflict' && r.lineId === 'rotated_branch'));
  assert.equal(res.terminal.side, -1);
  assert.ok(Math.abs(res.terminal.x - (-nx * hallOff)) < 1e-6);
  assert.ok(Math.abs(res.terminal.z - (-nz * hallOff)) < 1e-6);
});
