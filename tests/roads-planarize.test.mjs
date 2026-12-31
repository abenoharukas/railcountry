import test from 'node:test';
import assert from 'node:assert/strict';
import { planarizeRoadSegments, tierHalfWidthsM } from '../src/core/roads/planarize.js';
import {
  planarizeRoadSegments as reexportedPlanarize,
  tierHalfWidthsM as reexportedTierHalfWidthsM
} from '../src/scene/roadNetworkMesh.js';

test('roadNetworkMesh re-exports the exact single-source core functions', () => {
  assert.strictEqual(reexportedPlanarize, planarizeRoadSegments);
  assert.strictEqual(reexportedTierHalfWidthsM, tierHalfWidthsM);
});

test('empty input and degenerate short segments return empty graph', () => {
  const r0 = planarizeRoadSegments([]);
  assert.deepEqual(r0.nodes, []);
  assert.deepEqual(r0.edges, []);
  assert.equal(r0.edgeEndArm.size, 0);

  const rTiny = planarizeRoadSegments([{ x0: 0, z0: 0, x1: 0.5, z1: 0, tier: 1 }]);
  assert.equal(rTiny.edges.length, 0);
});

test('proper cross intersection splits both roads at (0,0) into 4 active arms', () => {
  const res = planarizeRoadSegments([
    { x0: -100, z0: 0, x1: 100, z1: 0, tier: 2, keepEnd0: true, keepEnd1: true },
    { x0: 0, z0: -100, x1: 0, z1: 100, tier: 1, keepEnd0: true, keepEnd1: true }
  ]);
  const activeEdges = res.edges.filter(e => e.active);
  const centerNode = res.nodes.find(n => n.active && Math.hypot(n.x, n.z) < 0.5);
  assert.ok(centerNode, 'expected intersection node at (0,0)');
  assert.equal(centerNode.sortedArms.length, 4);
  assert.equal(activeEdges.length, 4);
  for (const arm of centerNode.sortedArms) {
    assert.ok(arm.idealTrim > 0, 'expected positive trim at 4-way junction');
    assert.ok(res.edgeEndArm.has(`${arm.edge.id}:${centerNode.id}`));
  }
});

test('T-junction splits main road at stem meeting point into 3 active arms', () => {
  const res = planarizeRoadSegments([
    { x0: -120, z0: 0, x1: 120, z1: 0, tier: 2, keepEnd0: true, keepEnd1: true },
    { x0: 0, z0: 0, x1: 0, z1: 100, tier: 1, keepEnd0: false, keepEnd1: true }
  ]);
  const activeEdges = res.edges.filter(e => e.active);
  const tNode = res.nodes.find(n => n.active && Math.hypot(n.x, n.z) < 0.5);
  assert.ok(tNode, 'expected T-junction node at (0,0)');
  assert.equal(tNode.sortedArms.length, 3);
  assert.equal(activeEdges.length, 3);
});

test('collinear overlapping segments deduplicate cleanly keeping highest tier', () => {
  const res = planarizeRoadSegments([
    { x0: 0, z0: 0, x1: 100, z1: 0, tier: 1, keepEnd0: true, keepEnd1: true },
    { x0: 0, z0: 0, x1: 100, z1: 0, tier: 3, keepEnd0: true, keepEnd1: true }
  ]);
  const activeEdges = res.edges.filter(e => e.active);
  assert.equal(activeEdges.length, 1);
  assert.equal(activeEdges[0].tier, 3);
});

test('clipBox preserves boundary-crossing roads and reports deterministic nodes/edges/edgeEndArm', () => {
  // Endpoints extend past clipBox ±115m border halo so boundary roads are retained
  const segs = [
    { x0: -200, z0: 50, x1: 400, z1: 50, tier: 2 },
    { x0: 100, z0: -200, x1: 100, z1: 400, tier: 2 }
  ];
  const clipBox = { minX: 0, maxX: 200, minZ: 0, maxZ: 200 };
  const r1 = planarizeRoadSegments(segs, clipBox);
  const r2 = planarizeRoadSegments(segs, clipBox);
  assert.equal(r1.nodes.length, r2.nodes.length);
  assert.equal(r1.edges.length, r2.edges.length);
  assert.equal(r1.edgeEndArm.size, r2.edgeEndArm.size);
  const hub = r1.nodes.find(n => n.active && Math.hypot(n.x - 100, n.z - 50) < 0.5);
  assert.ok(hub && hub.sortedArms.length === 4);
});
