import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ChunkWorldCache,
  resolveBoundaryCandidatesForChunk,
  buildBoundaryCandidateKey
} from '../src/core/world/chunks.js';
import { findFootprintOverlaps } from '../scripts/audit/footprints.mjs';

test('D04: repeated requests do not inflate stats; requesting buildings first generates roads only once', () => {
  let roadCalls = 0;
  let bldgCalls = 0;
  const cache = new ChunkWorldCache({
    worldVersion: 1,
    generateRoads: (cx, cz, sizeM) => {
      roadCalls++;
      return { cx, cz, sizeM, localStreets: cx === 99 ? [] : [{ x0: 0, z0: 0, x1: 10, z1: 0 }] };
    },
    generateBuildingsAndTrees: (cx, cz, sizeM) => {
      bldgCalls++;
      return {
        buildings: cx === 99 ? [] : [{ x: cx * sizeM + 10, z: cz * sizeM + 10, w: 10, d: 10 }],
        trees: [{ x: 1, z: 1 }]
      };
    }
  });

  // Request buildings BEFORE roads on negative chunk (-2, -3)
  const b1 = cache.ensureChunkBuildingsAndTrees(-2, -3, 5000);
  const b2 = cache.ensureChunkBuildingsAndTrees(-2, -3, 5000);
  const r1 = cache.ensureChunkRoads(-2, -3, 5000);
  assert.strictEqual(b1, b2);
  assert.equal(roadCalls, 1);
  assert.equal(bldgCalls, 1);
  assert.equal(cache.loadedStats.roadChunks, 1);
  assert.equal(cache.loadedStats.bldgChunks, 1);
  assert.equal(cache.loadedStats.buildings, 1);
  assert.equal(r1.localStreets.length, 1);

  // Empty chunk
  const empty = cache.generateChunkDetail(99, -1, 5000);
  assert.equal(empty.buildings.length, 0);
  assert.equal(empty.localStreets.length, 0);

  // Changing chunkSizeM uses a distinct cache entry
  cache.ensureChunkBuildingsAndTrees(-2, -3, 2500);
  assert.equal(roadCalls, 3);
  assert.equal(bldgCalls, 3);

  // Switching worldVersion / seed clears caches cleanly
  cache.setWorldVersion(2);
  assert.equal(cache.loadedStats.roadChunks, 0);
  assert.equal(cache.loadedStats.bldgChunks, 0);
  cache.ensureChunkBuildingsAndTrees(-2, -3, 5000);
  assert.equal(roadCalls, 4);
  assert.equal(bldgCalls, 4);
});

test('D05: A->B, B->A, 4-chunk corner, and unload+rebuild produce identical overlap-free results', () => {
  // Chunk size 100m. Place competing candidates across (0,0), (-1,0), (0,-1), (-1,-1) junction at (0,0)
  // Plus interior buildings far from borders that must never change regardless of load order.
  const rawByChunk = {
    '-1,-1': [
      { id: 'c_mm_corner', x: -3, z: -3, w: 14, d: 14, angle: 0, priority: 10 },
      { id: 'c_mm_interior', x: -50, z: -50, w: 12, d: 12, angle: 0.2, priority: 5 }
    ],
    '0,-1': [
      { id: 'c_pm_corner', x: 3, z: -3, w: 14, d: 14, angle: 0, priority: 10 }, // collides with c_mm_corner (same priority!)
      { id: 'c_pm_interior', x: 50, z: -50, w: 12, d: 12, angle: 0.1, priority: 5 }
    ],
    '-1,0': [
      { id: 'c_mp_corner', x: -3, z: 3, w: 14, d: 14, angle: 0, priority: 12 }, // highest priority at 4-chunk junction!
      { id: 'c_mp_interior', x: -50, z: 50, w: 12, d: 12, angle: 0.3, priority: 5 }
    ],
    '0,0': [
      { id: 'c_pp_corner', x: 3, z: 3, w: 14, d: 14, angle: 0, priority: 10 },
      { id: 'c_pp_safe', x: 25, z: 3, w: 10, d: 10, angle: 0, priority: 10 },
      { id: 'c_pp_interior', x: 50, z: 50, w: 12, d: 12, angle: 0, priority: 5 }
    ]
  };

  const makeWorldCache = () =>
    new ChunkWorldCache({
      worldVersion: 1,
      defaultChunkSizeM: 100,
      generateRoads: () => ({ localStreets: [] }),
      generateBuildingsAndTrees: (cx, cz, sizeM) => {
        const res = resolveBoundaryCandidatesForChunk({
          cx,
          cz,
          chunkSizeM: sizeM,
          borderBandM: 30,
          defaultPadGapM: 2.0,
          getRawCandidatesForChunk: (ncx, ncz) => rawByChunk[`${ncx},${ncz}`] || []
        });
        return { buildings: res.buildings, trees: [], arbitrations: res.arbitrations };
      }
    });

  const runOrder = (order) => {
    const cache = makeWorldCache();
    const all = [];
    for (const [cx, cz] of order) {
      const b = cache.ensureChunkBuildingsAndTrees(cx, cz, 100);
      all.push(...b.buildings);
    }
    return { cache, sorted: all.sort((a, b) => buildBoundaryCandidateKey(a).localeCompare(buildBoundaryCandidateKey(b))) };
  };

  const order1 = [[-1, -1], [0, -1], [-1, 0], [0, 0]];
  const order2 = [[0, 0], [-1, 0], [0, -1], [-1, -1]];
  const order3 = [[0, -1], [0, 0], [-1, -1], [-1, 0]];

  const r1 = runOrder(order1);
  const r2 = runOrder(order2);
  const r3 = runOrder(order3);

  assert.deepEqual(r1.sorted, r2.sorted);
  assert.deepEqual(r1.sorted, r3.sorted);

  // Unload & rebuild one chunk -> still identical!
  r1.cache.unloadChunk(0, 0, 100);
  const rebuilt = r1.cache.ensureChunkBuildingsAndTrees(0, 0, 100);
  const orig00 = r2.cache.ensureChunkBuildingsAndTrees(0, 0, 100);
  assert.deepEqual(rebuilt.buildings, orig00.buildings);

  // Highest-priority junction building (c_mp_corner) wins; all 3 conflicting corner neighbors are rejected
  const ids = r1.sorted.map(b => b.id);
  assert.ok(ids.includes('c_mp_corner'));
  assert.ok(!ids.includes('c_mm_corner'));
  assert.ok(!ids.includes('c_pm_corner'));
  assert.ok(!ids.includes('c_pp_corner'));
  // Non-conflicting border & all 4 interior buildings preserved
  assert.ok(ids.includes('c_pp_safe'));
  assert.ok(ids.includes('c_mm_interior'));
  assert.ok(ids.includes('c_pm_interior'));
  assert.ok(ids.includes('c_mp_interior'));
  assert.ok(ids.includes('c_pp_interior'));

  // Zero duplicates & zero cross-border overlaps!
  assert.equal(new Set(ids).size, ids.length);
  const ov = findFootprintOverlaps(r1.sorted);
  assert.equal(ov.satOverlapCount, 0);
});
