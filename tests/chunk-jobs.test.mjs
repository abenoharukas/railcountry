import { buildRoadGeometrySteps, buildUnifiedPlanarRoadGeometries } from '../src/scene/roadNetworkMesh.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { ChunkJobs } from '../src/scene/chunks/jobs.js';
import { encodeDetail, decodeDetail } from '../src/core/world/transfer.js';
import { distantTree, InteractionResolution } from '../src/scene/detailPolicy.js';

function setup() {
  const messages = [];
  const worker = {
    postMessage: (m) => messages.push(m),
    terminate() {
      this.terminated = true;
    }
  };
  const jobs = new ChunkJobs({ version: 1 }, () => worker);
  const stats = { roadChunks: 0, localStreets: 0, bldgChunks: 0, buildings: 0, trees: 0 };
  return { messages, worker, jobs, stats };
}

test('a stale road never reaches the scene and only one request is pending', () => {
  const { messages, worker, jobs, stats } = setup();
  const request = (cx) => jobs.take('roads', { cx, cz: -1 }, 5000, stats);
  request(1);
  request(1);
  request(2);
  assert.equal(messages.length, 2);
  const send = () =>
    worker.onmessage({
      data: {
        key: messages.at(-1).key,
        ms: 1,
        loadedStats: { localStreets: 5, roadChunks: 1 },
        result: { owned: 5 }
      }
    });
  send();
  assert.equal(request(2), null);
  assert.equal(stats.roadChunks, 0);
  send();
  assert.equal(request(2).owned, 5);
  assert.equal(stats.localStreets, 5);
  request(3);
  jobs.dispose();
  send();
  assert.equal(jobs.ready, null);
  assert.ok(worker.terminated);
});

test('worker failure releases the queue for the synchronous path', () => {
  const { worker, jobs, stats } = setup();
  jobs.take('buildings', { cx: 0, cz: 1 }, 5000, stats);
  worker.onerror();
  assert.equal(jobs.worker, null);
  assert.equal(jobs.pending, null);
  assert.equal(stats.bldgChunks, 0);
});

test('transfers preserve every render field and omit planning-only data', () => {
  const b = {
    x: 1.333,
    z: -20,
    w: 4,
    d: 5,
    h: 15,
    angle: 0.3,
    colorHex: 0,
    shape: 'jp',
    category: 'house',
    isLandmarkPeak: false
  };
  const t = { x: 0, z: -1, kind: 'conifer', scale: 0.8, tone: 0 };
  const encoded = encodeDetail({ buildings: [{ ...b, _footprint: {} }], trees: [t] });
  const data = structuredClone(encoded, { transfer: [encoded.forest.buffer, encoded.blocks.buffer] });
  assert.equal(encoded.blocks.byteLength, 0);
  assert.deepEqual(decodeDetail(data), { buildings: [b], trees: [t] });
});

test('tree hysteresis and adaptive resolution avoid rapid switching', () => {
  assert.equal(distantTree(9, true), true);
  assert.equal(distantTree(9, false), false);
  const policy = new InteractionResolution(2);
  for (let i = 0; i < 4; i++) assert.equal(policy.update(i * 40, 40, true), 2);
  assert.equal(policy.update(160, 40, true), 1.25);
  assert.equal(policy.update(400, 20, false), 1.25);
  assert.equal(policy.update(600, 20, false), 2);
});

test('deferred road mesh construction yields and preserves vertices and indices', () => {
  const options = {
    segments: [
      { x0: -150, z0: 0, x1: 150, z1: 0, tier: 2 },
      { x0: 0, z0: -150, x1: 0, z1: 150, tier: 1 }
    ],
    evalRoadYFn: () => 0
  };
  const task = buildRoadGeometrySteps(options);
  let next = task.next();
  assert.equal(next.done, false);
  while (!next.done) next = task.next();
  const eager = buildUnifiedPlanarRoadGeometries(options);
  assert.ok(next.value.sidewalkGeo);
  for (const name of ['sidewalkGeo', 'localAsphaltGeo', 'arterialAsphaltGeo']) {
    assert.deepEqual(next.value[name]?.attributes.position.array, eager[name]?.attributes.position.array);
    assert.deepEqual(next.value[name]?.index.array, eager[name]?.index.array);
  }
});

test('prefetch leaves a single result for the next visibility pass', () => {
  const { messages, worker, jobs, stats } = setup();
  const ch = { cx: 2, cz: -2 };
  jobs.prefetch('roads', ch, 5000);
  jobs.prefetch('roads', ch, 5000);
  worker.onmessage({ data: { key: messages[1].key, ms: 1, loadedStats: { roadChunks: 1 }, result: {} } });
  jobs.prefetch('roads', { cx: 3, cz: -2 }, 5000);
  assert.equal(messages.length, 2);
  assert.equal(stats.roadChunks, 0);
  assert.deepEqual(jobs.take('roads', ch, 5000, stats), {});
  assert.equal(stats.roadChunks, 1);
});
