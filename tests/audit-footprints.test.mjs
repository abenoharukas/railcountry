import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildBuildingObb,
  computeObbSatDepthM,
  clipConvexPolygons,
  findFootprintOverlaps
} from '../scripts/audit/footprints.mjs';

test('edge-touching squares have zero SAT depth and zero area overlap', () => {
  const a = buildBuildingObb({ x: 0, z: 0, w: 20, d: 20, angle: 0 });
  const b = buildBuildingObb({ x: 20, z: 0, w: 20, d: 20, angle: 0 });
  const depth = computeObbSatDepthM(a, b);
  assert.ok(Math.abs(depth) < 1e-9, `expected ~0 depth, got ${depth}`);
  const res = findFootprintOverlaps([
    { x: 0, z: 0, w: 20, d: 20, angle: 0 },
    { x: 20, z: 0, w: 20, d: 20, angle: 0 }
  ]);
  assert.equal(res.satOverlapCount, 0);
  assert.equal(res.areaExceedCount, 0);
});

test('20m squares offset by 19m on both axes overlap by exactly 1 m^2', () => {
  const a = { x: 0, z: 0, w: 20, d: 20, angle: 0 };
  const b = { x: 19, z: 19, w: 20, d: 20, angle: 0 };
  const res = findFootprintOverlaps([a, b]);
  assert.equal(res.satOverlapCount, 1);
  assert.equal(res.areaExceedCount, 1);
  assert.ok(Math.abs(res.overlaps[0].satDepthM - 1.0) < 1e-9);
  assert.ok(Math.abs(res.overlaps[0].areaM2 - 1.0) < 1e-9);
});

test('full containment returns inner building area and positive SAT depth', () => {
  const outer = { x: -500, z: -800, w: 40, d: 30, angle: 0.4 };
  const inner = { x: -500, z: -800, w: 10, d: 8, angle: 0.4 };
  const res = findFootprintOverlaps([outer, inner]);
  assert.equal(res.satOverlapCount, 1);
  assert.ok(Math.abs(res.overlaps[0].areaM2 - 80) < 1e-6);
  assert.ok(res.overlaps[0].satDepthM > 10);
});

test('oblique intersection in negative coordinates is invariant to input order', () => {
  const b1 = { x: -1200.5, z: -3400.25, w: 30, d: 10, angle: 0.3 };
  const b2 = { x: -1195.0, z: -3398.0, w: 24, d: 12, angle: 1.1 };
  const r1 = findFootprintOverlaps([b1, b2]);
  const r2 = findFootprintOverlaps([b2, b1]);
  assert.equal(r1.satOverlapCount, 1);
  assert.equal(r2.satOverlapCount, 1);
  assert.ok(Math.abs(r1.overlaps[0].satDepthM - r2.overlaps[0].satDepthM) < 1e-9);
  assert.ok(Math.abs(r1.overlaps[0].areaM2 - r2.overlaps[0].areaM2) < 1e-9);
  assert.ok(r1.overlaps[0].areaM2 > 10);

  // Direct polygon symmetry check
  const obb1 = buildBuildingObb(b1);
  const obb2 = buildBuildingObb(b2);
  const c12 = clipConvexPolygons(obb1.polygon, obb2.polygon);
  const c21 = clipConvexPolygons(obb2.polygon, obb1.polygon);
  assert.ok(Math.abs(c12.areaM2 - c21.areaM2) < 1e-9);
});
