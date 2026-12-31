import test from 'node:test';
import assert from 'node:assert/strict';
import { portalMask, spatialBatches } from '../src/scene/spatialBatches.js';

test('portal broad phase keeps every exact cutout, including borders and negative coordinates', () => {
  const portals = [
    { ox: -400, oz: 250, maxReachU: 4 },
    { ox: 0, oz: 0, maxReachU: 0.001 },
    { ox: 251.25, oz: -71, maxReachU: 8.8 }
  ];
  const mask = portalMask(portals, 800, 500, 256);
  const texel = (x, span) => Math.min(255, Math.floor((x / span + 0.5) * 256));
  for (const { ox, oz, maxReachU: r } of portals) {
    for (const x of [ox-r, ox, ox+r]) for (const z of [oz-r, oz, oz+r]) {
      if (Math.abs(x) <= 400 && Math.abs(z) <= 250)
        assert.equal(mask[texel(x, 800) + 256 * texel(z, 500)], 255);
    }
  }
  assert.equal(mask[0], 0);
  assert.ok(portalMask([], 800, 500, 256).every(v => v === 0));
});

test('dense instance sets retain every item exactly once in its own cell', () => {
  const items = Array.from({length: 1024}, (_, i) => ({ux: i % 32 - 16, uz: (i >> 5) - 16}));
  const batches = [...spatialBatches(items, 10)];
  assert.equal(batches.length, 16);
  assert.equal(batches.flat().length, items.length);
  assert.deepEqual(new Set(batches.flat()), new Set(items));
  for (const batch of batches) {
    for (const axis of ['ux', 'uz']) {
      assert.equal(new Set(batch.map(p => Math.floor(p[axis] / 10))).size, 1);
    }
  }
  assert.deepEqual(spatialBatches([], 10), []);
  assert.equal(spatialBatches(items.slice(0, 50), 10).length, 1);
});
