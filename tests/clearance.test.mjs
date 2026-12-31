import test from 'node:test';
import assert from 'node:assert/strict';
import { createBuildingFootprint, createStationFootprint } from '../src/core/spatial/index.js';
import { checkPartPairClearance } from '../src/core/clearance/index.js';
import { clipConvexPolygons, buildBuildingObb } from '../scripts/audit/footprints.mjs';

test('rotated overlapping buildings match A02 independent clipping oracle', () => {
  const rawA = { x: 100, z: -200, w: 30, d: 12, angle: 0.45 };
  const rawB = { x: 108, z: -194, w: 26, d: 14, angle: 1.25 };
  const oracle = clipConvexPolygons(buildBuildingObb(rawA).polygon, buildBuildingObb(rawB).polygon);
  assert.ok(oracle.areaM2 > 1, 'oracle confirms positive overlap area');

  const res = checkPartPairClearance(
    { id: 'a', partId: 'a', kind: 'building', footprint: createBuildingFootprint(rawA) },
    { id: 'b', partId: 'b', kind: 'building', footprint: createBuildingFootprint(rawB) }
  );
  assert.equal(res.status, 'reject');
  assert.equal(res.conflictType, 'solid_overlap');
  assert.ok(res.penetrationDepthM > 0);
  assert.equal(res.requiredGapM, 2.0);
});

test('full containment is rejected as solid_overlap', () => {
  const outer = { id: 'o', partId: 'o', kind: 'building', footprint: createBuildingFootprint({ x: 0, z: 0, w: 40, d: 30, angle: 0.2 }) };
  const inner = { id: 'i', partId: 'i', kind: 'building', footprint: createBuildingFootprint({ x: 2, z: -1, w: 8, d: 6, angle: 0.2 }) };
  const res = checkPartPairClearance(outer, inner);
  assert.equal(res.status, 'reject');
  assert.equal(res.conflictType, 'solid_overlap');
  assert.ok(res.penetrationDepthM > 10);
});

test('parallel narrow buildings separated by 2.5m pass exact clearance (no false circle rejection)', () => {
  // Two 8x60m narrow buildings side by side: centers 10.5m apart -> edge gap = 2.5m >= 2.0m
  // Old bounding-circle radius was hypot(4,30)*0.85 = 25.7m (sum 51.4m >> 10.5m -> false reject!)
  const a = { id: 'n1', partId: 'n1', kind: 'building', footprint: createBuildingFootprint({ x: 0, z: 0, w: 60, d: 8, angle: 0 }) };
  const b = { id: 'n2', partId: 'n2', kind: 'building', footprint: createBuildingFootprint({ x: 10.5, z: 0, w: 60, d: 8, angle: 0 }) };
  const res = checkPartPairClearance(a, b);
  assert.equal(res.status, 'allow');
  assert.equal(res.conflictType, 'clear');
  assert.ok(Math.abs(res.actualGapM - 2.5) < 1e-6);

  // Move to 1.5m edge gap -> setback_violation (not solid_overlap!)
  const c = { id: 'n3', partId: 'n3', kind: 'building', footprint: createBuildingFootprint({ x: 9.5, z: 0, w: 60, d: 8, angle: 0 }) };
  const resTight = checkPartPairClearance(a, c);
  assert.equal(resTight.status, 'reject');
  assert.equal(resTight.conflictType, 'setback_violation');
  assert.ok(Math.abs(resTight.actualGapM - 1.5) < 1e-6);
});

test('vertical layering distinguishes compliant elevated crossing from headroom violation', () => {
  const beam = {
    id: 'beam1',
    partId: 'beam1',
    kind: 'beam',
    footprint: createStationFootprint({ x: 0, z: 0, w: 12, d: 40, angle: 0 }),
    vertical: { bottomM: 6.0, topM: 8.0 }
  };
  const roadOk = {
    id: 'road1',
    partId: 'road1',
    kind: 'road',
    footprint: createStationFootprint({ x: 0, z: 0, w: 10, d: 50, angle: Math.PI / 2 }),
    vertical: { bottomM: 0.0, topM: 0.2 }
  };
  const ok = checkPartPairClearance(beam, roadOk);
  assert.equal(ok.status, 'allow');
  assert.equal(ok.conflictType, 'vertical_separated');
  assert.ok(Math.abs(ok.verticalGapM - 5.8) < 1e-6);

  // Lower beam bottom to 3.5m -> vertical clearance 3.3m < 4.5m -> rejected!
  const lowBeam = { ...beam, vertical: { bottomM: 3.5, topM: 5.5 } };
  const fail = checkPartPairClearance(lowBeam, roadOk);
  assert.equal(fail.status, 'reject');
  assert.equal(fail.conflictType, 'vertical_clearance_violation');
  assert.equal(fail.requiredVerticalClearanceM, 4.5);
});

test('same-station parts without explicit connection are rejected; declared part+zone connection is allowed', () => {
  const canopy = {
    id: 'st1_canopy',
    partId: 'st1:canopy:arm0',
    ownerId: 'st1',
    kind: 'canopy',
    footprint: createStationFootprint({ x: 0, z: 0, w: 20, d: 80, angle: 0 })
  };
  // Terminal collides with canopy far end with NO connection declared -> MUST reject even though ownerId matches!
  const badTerminal = {
    id: 'st1_term',
    partId: 'st1:terminal',
    ownerId: 'st1',
    kind: 'terminal',
    footprint: createStationFootprint({ x: 15, z: 0, w: 14, d: 40, angle: 0 })
  };
  const badRes = checkPartPairClearance(canopy, badTerminal);
  assert.equal(badRes.status, 'reject');
  assert.equal(badRes.conflictType, 'solid_overlap');

  // Now declare an explicit partId connection scoped to a small bridge joint zone at (9.5, 0)
  const jointZone = createStationFootprint({ x: 9.5, z: 0, w: 4, d: 12, angle: 0 });
  const goodBridge = {
    id: 'st1_bridge',
    partId: 'st1:concourse_link',
    ownerId: 'st1',
    kind: 'terminal',
    footprint: createStationFootprint({ x: 12, z: 0, w: 6, d: 8, angle: 0 }),
    connections: [{ targetPartId: 'st1:canopy:arm0', type: 'concourse_join', zone: jointZone }]
  };
  const goodRes = checkPartPairClearance(canopy, goodBridge);
  assert.equal(goodRes.status, 'allow');
  assert.equal(goodRes.conflictType, 'allowed_connection');
  assert.equal(goodRes.connectionException.zoneChecked, true);

  // If the bridge extends OUTSIDE the declared joint zone, it MUST still be rejected!
  const oversizedBridge = {
    ...goodBridge,
    footprint: createStationFootprint({ x: 12, z: 0, w: 6, d: 30, angle: 0 })
  };
  const outOfZoneRes = checkPartPairClearance(canopy, oversizedBridge);
  assert.equal(outOfZoneRes.status, 'reject');
  assert.equal(outOfZoneRes.conflictType, 'solid_overlap');
});

test('missing or unknown rule reports review_required (rule_undefined)', () => {
  const a = { id: 'a', partId: 'a', kind: 'mystery_widget', footprint: createBuildingFootprint({ x: 0, z: 0, w: 10, d: 10, angle: 0 }) };
  const b = { id: 'b', partId: 'b', kind: 'building', footprint: createBuildingFootprint({ x: 50, z: 50, w: 10, d: 10, angle: 0 }) };
  const res = checkPartPairClearance(a, b);
  assert.equal(res.status, 'review_required');
  assert.equal(res.conflictType, 'rule_undefined');
});
