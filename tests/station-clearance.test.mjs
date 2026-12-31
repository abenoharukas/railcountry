import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MetricRoadClearanceAdapter,
  auditStationClearance,
  extractStationClearanceSceneFromWorld
} from '../scripts/audit/stationClearance.mjs';
import { createAuditWorld, getAuditCaseBySeed } from '../scripts/audit/world.mjs';

// ---------------------------------------------------------------------------
// 3 Explicit Failure Cases
// ---------------------------------------------------------------------------

test('C05 failure 1: grounded pillar placed in road center is rejected', () => {
  const scene = {
    roads: [
      {
        partId: 'road:main-st',
        x0: 0,
        z0: -50,
        x1: 0,
        z1: 50,
        y0M: 0,
        y1M: 0,
        tier: 2 // carriagewayHalfWM = 4.4m, sidewalk = 1.2m, total = 5.6m
      }
    ],
    pillars: [
      {
        partId: 'pillar:road-center',
        x: 0,
        z: 0,
        w: 2.0,
        d: 2.0,
        angle: 0,
        yBotM: -0.5,
        yTopM: 6.5
      }
    ]
  };

  const report = auditStationClearance(scene);
  assert.equal(report.ok, false);
  assert.equal(report.checks.pillarClearance.ok, false);
  assert.ok(report.checks.pillarClearance.violationCount >= 1);
  assert.equal(report.checks.pillarClearance.worstPartId, 'pillar:road-center');
  assert.ok(report.checks.pillarClearance.worstClearanceM < 0, 'negative clearance indicates overlap');
  assert.ok(report.checks.pillarClearance.worstLocation, 'worstLocation must be populated');

  const v = report.checks.pillarClearance.violations[0];
  assert.equal(v.partId, 'pillar:road-center');
  assert.equal(v.surfaceType, 'carriageway');
  assert.equal(v.roadIndexClear, false, 'adapted RoadClearanceIndex must also detect center pillar');
});

test('C05 failure 2: low beam over sloped road midpoint (<4.5m headroom) is rejected', () => {
  // Road slopes smoothly up to a crest at midpoint z=0 (y=2.6m), while ends are low (y=0.0m).
  // Elevated beam spans x in [-20, 20], z in [-12, 12] with soffit at 6.2m.
  // At overlap boundary z=±12, headroom = 6.2 - 1.1 = 5.1m (>= 4.5m),
  // but at sloped midpoint z=0, headroom = 6.2 - 2.6 = 3.6m (< 4.5m)!
  const scene = {
    roads: [
      {
        partId: 'road:sloped-ramp',
        x0: 0,
        z0: -40,
        x1: 0,
        z1: 40,
        y0M: 0,
        y1M: 0,
        tier: 2,
        elevationAt: (_x, z) => Math.max(0, 2.6 - Math.abs(z) * 0.125)
      }
    ],
    beams: [
      {
        partId: 'beam:low-over-midpoint',
        x: 0,
        z: 0,
        x0: -20,
        z0: 0,
        x1: 20,
        z1: 0,
        w: 24,
        d: 40,
        angle: Math.PI / 2,
        soffitYM: 6.2
      }
    ]
  };

  const report = auditStationClearance(scene);
  assert.equal(report.ok, false);
  assert.equal(report.checks.beamHeadroom.ok, false);
  assert.equal(report.checks.beamHeadroom.violationCount, 1);
  assert.equal(report.checks.beamHeadroom.worstPartId, 'beam:low-over-midpoint');
  assert.ok(
    report.checks.beamHeadroom.worstClearanceM < 4.5 && report.checks.beamHeadroom.worstClearanceM > 3.4,
    `expected ~3.6m headroom at sloped midpoint, got ${report.checks.beamHeadroom.worstClearanceM}`
  );
  assert.ok(
    Math.abs(report.checks.beamHeadroom.worstLocation.z) < 1.5,
    `worst headroom should localize near midpoint z=0, got z=${report.checks.beamHeadroom.worstLocation.z}`
  );
});

test('C05 failure 3: isolated entrance blocked from sidewalk by solid wall is rejected', () => {
  const scene = {
    roads: [
      {
        partId: 'road:station-front',
        x0: 18,
        z0: -40,
        x1: 18,
        z1: 40,
        y0M: 0,
        y1M: 0,
        tier: 2 // sidewalk inner edge at x = 18 - 5.6 = 12.4m
      }
    ],
    entrances: [
      {
        partId: 'entrance:blocked-west',
        x: 0,
        z: 0,
        maxWalkDistM: 35
      }
    ],
    obstacles: [
      // Continuous sealed courtyard wall enclosing entrance on all 4 sides
      { partId: 'wall:east-blocker', kind: 'station', x: 6, z: 0, w: 2, d: 24, angle: 0 },
      { partId: 'wall:west-blocker', kind: 'station', x: -6, z: 0, w: 2, d: 24, angle: 0 },
      { partId: 'wall:north-blocker', kind: 'station', x: 0, z: 11, w: 14, d: 2, angle: 0 },
      { partId: 'wall:south-blocker', kind: 'station', x: 0, z: -11, w: 14, d: 2, angle: 0 }
    ]
  };

  const report = auditStationClearance(scene);
  assert.equal(report.ok, false);
  assert.equal(report.checks.entranceWalkability.ok, false);
  assert.equal(report.checks.entranceWalkability.violationCount, 1);
  assert.equal(report.checks.entranceWalkability.worstPartId, 'entrance:blocked-west');

  const v = report.checks.entranceWalkability.violations[0];
  assert.equal(v.reachable, false);
  assert.equal(v.blockingObstaclePartId, 'wall:east-blocker');
  assert.ok(v.worstLocation);
});

// ---------------------------------------------------------------------------
// 3 Compliant Controls Pass
// ---------------------------------------------------------------------------

test('C05 control 1: compliant elevated beam spanning sloped road with piers outside curb passes', () => {
  const scene = {
    roads: [
      {
        partId: 'road:avenue-a',
        x0: 0,
        z0: -50,
        x1: 0,
        z1: 50,
        y0M: 0.0,
        y1M: 2.0, // linear slope: y = 1.0m at z=0, max 1.2m inside z in [-10, 10]
        tier: 2 // totalHalfWM = 5.6m
      }
    ],
    beams: [
      {
        partId: 'beam:compliant-span',
        x: 0,
        z: 0,
        x0: -12,
        z0: 0,
        x1: 12,
        z1: 0,
        w: 10,
        d: 24,
        angle: Math.PI / 2,
        soffitYM: 6.5 // headroom >= 6.5 - 1.2 = 5.3m >= 4.5m
      }
    ],
    pillars: [
      { partId: 'pillar:west-curb-clear', x: -8.5, z: 0, w: 1.8, d: 1.8, yBotM: -0.5, yTopM: 6.5 },
      { partId: 'pillar:east-curb-clear', x: 8.5, z: 0, w: 1.8, d: 1.8, yBotM: -0.5, yTopM: 6.5 }
    ]
  };

  const report = auditStationClearance(scene);
  assert.equal(report.ok, true);
  assert.equal(report.checks.pillarClearance.ok, true);
  assert.equal(report.checks.beamHeadroom.ok, true);
  assert.ok(report.checks.pillarClearance.worstClearanceM > 1.5, 'piers stand outside 5.6m curb');
  assert.ok(report.checks.beamHeadroom.worstClearanceM >= 5.2, 'beam clears sloped road by >= 5.2m');
  assert.ok(
    report.checks.pillarClearance.results.every(r => r.roadIndexClear === true),
    'adapted RoadClearanceIndex agrees piers are clear'
  );
});

test('C05 control 2: pillar with declared allowed connection joint inside plaza zone passes', () => {
  const scene = {
    plazas: [
      {
        partId: 'plaza:station-forecourt',
        vertices: [
          [-15, -15],
          [15, -15],
          [15, 15],
          [-15, 15]
        ]
      }
    ],
    pillars: [
      {
        partId: 'pillar:canopy-plinth-1',
        x: 0,
        z: 0,
        w: 2.0,
        d: 2.0,
        yBotM: 0,
        yTopM: 6.0,
        connections: [
          {
            targetPartId: 'plaza:station-forecourt',
            type: 'plinth_joint',
            maxOverlapM: 2.5,
            zone: { x: 0, z: 0, w: 4.0, d: 4.0, angle: 0 }
          }
        ]
      }
    ]
  };

  const report = auditStationClearance(scene);
  assert.equal(report.ok, true);
  assert.equal(report.checks.pillarClearance.ok, true);
  const allowedEntry = report.checks.pillarClearance.results.find(
    r => r.conflictType === 'allowed_connection'
  );
  assert.ok(allowedEntry, 'declared plinth connection should be explicitly recorded as allowed_connection');
  assert.equal(allowedEntry.connectionException.type, 'plinth_joint');
});

test('C05 control 3: station entrance with clear walkable path to sidewalk passes', () => {
  const scene = {
    roads: [
      {
        partId: 'road:forecourt-st',
        x0: 18,
        z0: -40,
        x1: 18,
        z1: 40,
        y0M: 0,
        y1M: 0,
        tier: 2
      }
    ],
    entrances: [
      {
        partId: 'entrance:main-east',
        x: 0,
        z: 0,
        maxWalkDistM: 40
      }
    ],
    obstacles: [
      // Small kiosk offset to the north; leaves wide walkable passage to sidewalk
      { partId: 'kiosk:north', kind: 'building', x: 7, z: 8, w: 4, d: 4, angle: 0 }
    ]
  };

  const report = auditStationClearance(scene);
  assert.equal(report.ok, true);
  assert.equal(report.checks.entranceWalkability.ok, true);
  const entRes = report.checks.entranceWalkability.results[0];
  assert.equal(entRes.reachable, true);
  assert.ok(entRes.pathLengthM > 10 && entRes.pathLengthM < 20, `expected direct walk ~12m, got ${entRes.pathLengthM}`);
  assert.ok(entRes.clearanceM >= 0.75);
});

// ---------------------------------------------------------------------------
// Metric <-> Scene Unit Adapter Verification
// ---------------------------------------------------------------------------

test('C05 adapter: MetricRoadClearanceAdapter translates meters to RoadClearanceIndex scene units', () => {
  const adapter = new MetricRoadClearanceAdapter();
  adapter.addRoadSegmentM({
    partId: 'road:slope-test',
    x0: 100,
    z0: -50,
    x1: 100,
    z1: 50,
    y0M: 10,
    y1M: 20,
    carriagewayHalfWM: 4.4,
    sidewalkWidthM: 1.2
  });

  // Column on centerline at z=0 (road Y=15m) -> blocked
  assert.equal(adapter.isColumnClearOfRoadsM(100, 0, 1.0, 10, 22), false);
  // Column 8m off centerline -> clear
  assert.equal(adapter.isColumnClearOfRoadsM(108, 0, 1.0, 10, 22), true);
  // Beam crossing at z=0 should sample road elevation ~15m back in physical meters
  const sampledY = adapter.maxRoadYUnderSegmentM(90, 0, 110, 0);
  assert.ok(Math.abs(sampledY - 15.0) < 1e-4, `expected 15.0m, got ${sampledY}`);
});

// ---------------------------------------------------------------------------
// Lightweight Real-World Check: Harumi Central (ST-01 / 晴海中央) from seed 202618
// ---------------------------------------------------------------------------

test('C05 real-world: Harumi Central (ST-01, seed 202618) station-street clearance audit runs cleanly', () => {
  const world = createAuditWorld(getAuditCaseBySeed(202618), { includeUrban: true });
  const scene = extractStationClearanceSceneFromWorld(world, { stationId: 'ST-01', radiusM: 180 });

  assert.equal(scene.station.id, 'ST-01');
  assert.equal(scene.station.name, '晴海中央');
  assert.ok(scene.roads.length > 0, 'Harumi Central should have nearby streets/avenues');
  assert.ok(scene.beams.length > 0, 'Harumi Central should have elevated station complex arms');
  assert.ok(scene.entrances.length > 0, 'Harumi Central should have terminal entrance');

  const report = auditStationClearance(scene, { walkGridStepM: 1.5 });
  assert.equal(report.units.horizontal, 'meters');
  assert.equal(report.units.vertical, 'meters');
  assert.equal(report.checks.beamHeadroom.checkedCount, scene.beams.length);
  assert.equal(report.checks.entranceWalkability.checkedCount, scene.entrances.length);

  // Every reported violation (if any in current world) must carry complete diagnostics
  for (const v of report.violations) {
    assert.ok(typeof v.partId === 'string' && v.partId.length > 0);
    assert.ok(Number.isFinite(v.clearanceM));
    assert.ok(v.worstLocation && Number.isFinite(v.worstLocation.x) && Number.isFinite(v.worstLocation.z));
  }
});
