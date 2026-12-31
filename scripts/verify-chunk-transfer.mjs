// Exercise the browser worker's actual onmessage implementation with structured
// cloning, then compare the same block against the synchronous planning API.
import assert from 'node:assert/strict';
import { CASES, createAuditWorld, generateAuditUrbanData } from './audit/world.mjs';
import { decodeDetail } from '../src/core/world/transfer.js';

const world = createAuditWorld(CASES[0]);
const sync = generateAuditUrbanData(world);
const { terrain, stations, lines, urbanRailData } = world;
let reply;
globalThis.self = {
  postMessage(message, transfer) {
    reply = structuredClone(message, { transfer });
  }
};
await import('../src/core/world/chunk.worker.js');
self.onmessage({ data: structuredClone({ type: 'world', terrain, stations, lines, urbanRailData }) });
const fields = [
  'x',
  'z',
  'w',
  'd',
  'angle',
  'h',
  'shape',
  'category',
  'isLandmarkPeak',
  'colorHex',
  'roofColorHex',
  'towerColorHex'
];
const treeFields = ['x', 'z', 'kind', 'scale', 'tone'];
const compare = (fields, a, b) => {
  assert.equal(a.length, b.length);
  for (let i = 0; i < a.length; i++)
    for (const field of fields) {
      assert.equal(a[i][field], b[i][field], 'row ' + i + ' field ' + field);
    }
};

for (const [cx, cz] of [
  [2, -2],
  [2, -3]
]) {
  const request = { cx, cz, size: 5000 };
  self.onmessage({ data: { type: 'roads', ...request } });
  const road = sync.ensureChunkRoads(cx, cz);
  assert.deepEqual(reply.result.haloLocalStreets, road.haloLocalStreets);
  self.onmessage({ data: { type: 'buildings', ...request } });
  const actual = decodeDetail(reply.result);
  const expected = sync.ensureChunkBuildingsAndTrees(cx, cz);
  compare(fields, actual.buildings, expected.buildings);
  compare(treeFields, actual.trees, expected.trees);
  assert.deepEqual(reply.loadedStats, sync.loadedStats);
  console.log({
    cx,
    cz,
    roads: road.haloLocalStreets.length,
    buildings: actual.buildings.length,
    trees: actual.trees.length
  });
}
