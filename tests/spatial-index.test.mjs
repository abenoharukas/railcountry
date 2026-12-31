import test from 'node:test';
import assert from 'node:assert/strict';
import {
  StationBoxGridIndex,
  SpatialGridIndex,
  obbToSegDist,
  pointToOBBDist,
  segToSegDist
} from '../src/core/spatial/index.js';

test('empty StationBoxGridIndex always returns clear', () => {
  const idx = new StationBoxGridIndex(180);
  assert.equal(idx.isPointClear(0, 0, 50), true);
  assert.equal(idx.isPointClear(-1000, -2000, 100), true);
  assert.deepEqual(idx.queryNearPoint(0, 0, 50), []);
});

test('long box spanning multiple grid cells and negative coordinates is detected everywhere', () => {
  const idx = new StationBoxGridIndex(180);
  // 420m long station canopy centered at (-180, -360) spanning cells [-3, 0] in Z
  idx.registerBox(-180, -360, 24, 420, 0, 2.0, 'st_neg');
  // Test near both far ends (-570 and -150) and exact grid line (-180, -360)
  assert.equal(idx.isPointClear(-180, -568, 5.0), false);
  assert.equal(idx.isPointClear(-180, -152, 5.0), false);
  assert.equal(idx.isPointClear(-180, -360, 1.0), false);
  assert.equal(idx.isPointClear(-180, -600, 5.0), true);
  assert.equal(idx.getBoxesByStationId('st_neg').length, 1);
});

test('points and boxes exactly on 180m cell lines have zero missed hits', () => {
  const idx = new StationBoxGridIndex(180);
  idx.registerBox(180, -180, 10, 10, 0, 0, 'st_line');
  assert.equal(idx.isPointClear(180, -180, 1), false);
  assert.equal(idx.isPointClear(185, -180, 0.5), false);
  assert.equal(idx.isPointClear(175, -180, 0.5), false);
  assert.equal(idx.isPointClear(180, -175, 0.5), false);
  assert.equal(idx.isPointClear(180, -185, 0.5), false);
  assert.equal(idx.isPointClear(190, -180, 4.9), true);
});

test('obbToSegDist handles zero-length segment and rotated boxes accurately', () => {
  const sa = Math.sin(0);
  const ca = Math.cos(0);
  // Zero-length segment at (0, 25) vs box centered at (0, 0) with halfW=10 along Z (sin0,cos0)
  const dZero = obbToSegDist(0, 0, 10, 5, sa, ca, 0, 25, 0, 25);
  assert.ok(Math.abs(dZero - 15) < 1e-9);
  // Segment intersecting box interior returns 0
  assert.equal(obbToSegDist(0, 0, 10, 5, sa, ca, -20, 0, 20, 0), 0);
  // segToSegDist re-export handles zero-length & intersecting segments
  assert.equal(segToSegDist(0, 0, 10, 0, 5, -5, 5, 5), 0);
  assert.ok(Math.abs(segToSegDist(0, 0, 0, 0, 3, 4, 3, 4) - 5) < 1e-9);
});

test('small sample brute-force verification confirms zero missed hits in StationBoxGridIndex', () => {
  const idx = new StationBoxGridIndex(180);
  const boxes = [
    { x: -355, z: -175, w: 30, d: 240, angle: 0.4, pad: 3, id: 's1' },
    { x: 0, z: 0, w: 20, d: 90, angle: 1.2, pad: 2, id: 's2' },
    { x: 180, z: 180, w: 34, d: 86, angle: 2.1, pad: 3.5, id: 's3' },
    { x: -10, z: 360, w: 18, d: 310, angle: -0.7, pad: 1.5, id: 's4' },
    { x: 540, z: -360, w: 40, d: 150, angle: 0.0, pad: 4, id: 's5' }
  ];
  const registered = boxes.map(b => idx.registerBox(b.x, b.z, b.w, b.d, b.angle, b.pad, b.id));

  for (let gx = -500; gx <= 650; gx += 25) {
    for (let gz = -500; gz <= 500; gz += 25) {
      for (const rad of [2, 12, 35]) {
        const expectedClear = registered.every(box => pointToOBBDist(gx, gz, box) >= rad);
        const actualClear = idx.isPointClear(gx, gz, rad);
        assert.equal(actualClear, expectedClear, `mismatch at (${gx},${gz}) r=${rad}`);
      }
    }
  }
});

test('SpatialGridIndex deduplicates multi-cell items in queryBox', () => {
  const g = new SpatialGridIndex(50);
  const big = { id: 'big' };
  g.insert(big, -120, -120, 120, 120);
  const res = g.queryBox(-150, -150, 150, 150);
  assert.deepEqual(res, [big]);
});
