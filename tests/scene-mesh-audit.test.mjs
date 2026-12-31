import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  CONFLICT_COLORS,
  intersectTriangleTriangle3D,
  extractWorldMeshObject,
  testMeshPair3D,
  auditMeshObjects,
  checkModelAgainstPlan,
  auditChunkBuildingMeshes,
  auditStationComplexMeshes
} from '../src/scene/debug/meshAudit.js';
import {
  DEBUG_CONFLICT_COLORS,
  SceneDebugOverlayController
} from '../src/scene/debug/debugView.js';
import { SceneSourceMapRegistry } from '../src/scene/debug/sourceMap.js';
import { createBuildingFootprint } from '../src/core/spatial/footprint.js';
import { WORLD_SCALE, ELEV_SCALE } from '../src/scene/units.js';
import { findFootprintOverlaps } from '../scripts/audit/footprints.mjs';
import { runChunkAndStationMeshAudit } from '../scripts/audit-mesh.mjs';
import { createAuditWorld, generateAuditUrbanData, getAuditCaseBySeed } from '../scripts/audit/world.mjs';

test('3D triangle-triangle intersection detects piercing, coplanar overlap, and separated triangles', () => {
  // Piercing perpendicular triangles
  const hit = intersectTriangleTriangle3D(
    [0, 0, 0], [2, 0, 0], [0, 2, 0],
    [0.5, 0.5, -1], [0.5, 0.5, 1], [1.5, 0.5, 0]
  );
  assert.ok(hit && hit.intersects, 'expected piercing triangles to intersect');
  assert.equal(hit.coplanar, false);
  assert.ok(hit.segLength > 0.1);

  // Separated parallel triangles
  const miss = intersectTriangleTriangle3D(
    [0, 0, 0], [2, 0, 0], [0, 2, 0],
    [0, 0, 0.5], [2, 0, 0.5], [0, 2, 0.5]
  );
  assert.equal(miss, null, 'expected parallel separated triangles not to intersect');

  // Coplanar overlapping triangles
  const cop = intersectTriangleTriangle3D(
    [0, 0, 0], [2, 0, 0], [0, 0, 2],
    [0.2, 0, 0.2], [2.2, 0, 0.2], [0.2, 0, 2.2]
  );
  assert.ok(cop && cop.intersects && cop.coplanar, 'expected coplanar overlapping triangles to be detected');
});

test('closed-mesh raycast point-in-solid detects full containment with zero surface tri-tri hits', () => {
  const outerGeo = new THREE.BoxGeometry(2, 2, 2);
  const innerGeo = new THREE.BoxGeometry(0.5, 0.5, 0.5);
  const outerMesh = new THREE.Mesh(outerGeo, new THREE.MeshBasicMaterial());
  const innerMesh = new THREE.Mesh(innerGeo, new THREE.MeshBasicMaterial());
  outerMesh.position.set(10, 1, -5);
  innerMesh.position.set(10.1, 1.0, -4.9);

  const objOuter = extractWorldMeshObject({ key: 'outer', mesh: outerMesh });
  const objInner = extractWorldMeshObject({ key: 'inner', mesh: innerMesh });

  assert.equal(objOuter.isClosed, true);
  assert.equal(objInner.isClosed, true);

  const res = testMeshPair3D(objInner, objOuter);
  assert.equal(res.intersects, true);
  assert.equal(res.intersectingTriPairs, 0);
  assert.equal(res.contained, true);
  assert.equal(res.containment, 'A_in_B');
  assert.equal(res.status, 'solid_interpenetration');
  assert.equal(res.colorHex, CONFLICT_COLORS.SOLID_INTERPENETRATION);

  // Symmetric check (outer first, inner second)
  const resRev = testMeshPair3D(objOuter, objInner);
  assert.equal(resRev.contained, true);
  assert.equal(resRev.containment, 'B_in_A');

  outerGeo.dispose();
  innerGeo.dispose();
  outerMesh.material.dispose();
  innerMesh.material.dispose();
});

test('3D AABB re-broadphase catches overhang beyond planned footprint and flags model_plan_mismatch (purple)', () => {
  // Planned footprints: two 10x10m buildings at x=0 and x=12 (2m planned gap, zero 2D plan overlap!)
  const fpA = createBuildingFootprint({ x: 0, z: 0, w: 10, d: 10, angle: 0 });
  const fpB = createBuildingFootprint({ x: 12, z: 0, w: 10, d: 10, angle: 0 });

  // Building A's actual 3D mesh has a 3m roof overhang extending past its planned 10m box (actual width 16m -> +/-8m!)
  const geoA = new THREE.BoxGeometry(1.0, 1.0, 1.0);
  const instA = new THREE.InstancedMesh(geoA, new THREE.MeshBasicMaterial(), 1);
  const matA = new THREE.Matrix4().compose(
    new THREE.Vector3(0 * WORLD_SCALE, 0.05, 0),
    new THREE.Quaternion(),
    new THREE.Vector3(16 * WORLD_SCALE, 0.10, 10 * WORLD_SCALE)
  );
  instA.setMatrixAt(0, matA);

  const geoB = new THREE.BoxGeometry(1.0, 1.0, 1.0);
  const instB = new THREE.InstancedMesh(geoB, new THREE.MeshBasicMaterial(), 1);
  const matB = new THREE.Matrix4().compose(
    new THREE.Vector3(12 * WORLD_SCALE, 0.05, 0),
    new THREE.Quaternion(),
    new THREE.Vector3(10 * WORLD_SCALE, 0.10, 10 * WORLD_SCALE)
  );
  instB.setMatrixAt(0, matB);

  const objA = extractWorldMeshObject({ key: 'bldgA', mesh: instA, instanceId: 0, plannedFootprint: fpA });
  const objB = extractWorldMeshObject({ key: 'bldgB', mesh: instB, instanceId: 0, plannedFootprint: fpB });

  // Model-vs-plan check must flag purple mismatch on A (3m overhang), while B is within plan
  const planCheckA = checkModelAgainstPlan(objA, fpA);
  assert.equal(planCheckA.status, 'model_plan_mismatch');
  assert.equal(planCheckA.colorHex, CONFLICT_COLORS.MODEL_PLAN_MISMATCH);
  assert.equal(planCheckA.colorHex, 0x8e24aa);
  assert.ok(Math.abs(planCheckA.maxOverhangM - 3.0) < 1e-4);

  const planCheckB = checkModelAgainstPlan(objB, fpB);
  assert.equal(planCheckB.status, 'within_plan');

  // 3D AABB re-broadphase catches the overhang collision even though planned footprints had a 2m gap!
  const audit = auditMeshObjects([objA, objB]);
  assert.equal(audit.broadphaseCandidates, 1);
  assert.equal(audit.solidInterpenetrations.length, 1);
  assert.equal(audit.modelPlanMismatches.length, 1);
  assert.equal(audit.modelPlanMismatches[0].key, 'bldgA');

  geoA.dispose();
  geoB.dispose();
  instA.material.dispose();
  instB.material.dispose();
});

test('open surfaces and shader-deformed meshes are explicitly flagged review_required rather than silently passing', () => {
  // Open surface: single PlaneGeometry hovering near a box without intersecting triangles
  const planeGeo = new THREE.PlaneGeometry(2, 2);
  const planeMesh = new THREE.Mesh(planeGeo, new THREE.MeshBasicMaterial());
  planeMesh.position.set(0, 0.5, 0);

  const boxGeo = new THREE.BoxGeometry(0.4, 0.4, 0.4);
  const boxMesh = new THREE.Mesh(boxGeo, new THREE.MeshBasicMaterial());
  boxMesh.position.set(0.3, 0.5, 0.5); // overlaps AABB if rotated/shifted? Let's overlap AABBs without tri hit

  // Make plane horizontal at y=0.5, spanning x=[-1,1], z=[-1,1], box centered at (0, 0.8, 0) size 0.4 -> disjoint Y;
  // Instead put plane angled/large AABB enclosing box without touching it:
  planeMesh.rotation.set(0.4, 0, 0);
  boxMesh.position.set(0, 0.85, 0.5);

  const openObj = extractWorldMeshObject({ key: 'open_sheet', mesh: planeMesh });
  const closedObj = extractWorldMeshObject({ key: 'closed_box', mesh: boxMesh });

  assert.equal(openObj.surfaceStatus, 'open_surface');
  assert.equal(openObj.reviewRequired, true);
  assert.ok(openObj.reviewReasons.includes('OPEN_SURFACE'));

  const pairRes = testMeshPair3D(openObj, closedObj);
  assert.equal(pairRes.aabbOverlap, true);
  assert.equal(pairRes.intersects, false);
  assert.equal(pairRes.status, 'review_required');
  assert.equal(pairRes.reviewRequired, true);
  assert.ok(pairRes.reviewReasons.includes('OPEN_SURFACE'));

  // Shader-deformed mesh (custom ShaderMaterial or shaderDeformed flag)
  const shaderGeo = new THREE.BoxGeometry(1, 1, 1);
  const shaderMat = new THREE.ShaderMaterial();
  const shaderMesh = new THREE.Mesh(shaderGeo, shaderMat);
  const shaderObj = extractWorldMeshObject({ key: 'sway_mesh', mesh: shaderMesh });
  assert.equal(shaderObj.shaderDeformed, true);
  assert.equal(shaderObj.reviewRequired, true);

  const audit = auditMeshObjects([openObj, closedObj, shaderObj]);
  assert.ok(audit.reviewRequiredObjects.some(r => r.key === 'open_sheet'));
  assert.ok(audit.reviewRequiredObjects.some(r => r.key === 'sway_mesh'));
  assert.ok(audit.reviewRequiredPairs.length >= 1);

  planeGeo.dispose();
  boxGeo.dispose();
  shaderGeo.dispose();
  planeMesh.material.dispose();
  boxMesh.material.dispose();
  shaderMat.dispose();
});

test('SceneDebugOverlayController supports color coding, jumpToObjectKey, isolatePair, clearOverlays, and dispose', () => {
  assert.equal(DEBUG_CONFLICT_COLORS.SOLID_INTERPENETRATION, 0xe53935);
  assert.equal(DEBUG_CONFLICT_COLORS.CLEARANCE_VIOLATION, 0xfb8c00);
  assert.equal(DEBUG_CONFLICT_COLORS.MODEL_PLAN_MISMATCH, 0x8e24aa);

  const scene = new THREE.Scene();
  const sourceMap = new SceneSourceMapRegistry({ enabled: true });
  const geo = new THREE.BoxGeometry(1, 1, 1);
  const inst = new THREE.InstancedMesh(geo, new THREE.MeshBasicMaterial(), 2);

  const m0 = new THREE.Matrix4().compose(
    new THREE.Vector3(142.5, 0.1, -89.4),
    new THREE.Quaternion(),
    new THREE.Vector3(0.3, 0.2, 0.25)
  );
  const m1 = new THREE.Matrix4().compose(
    new THREE.Vector3(142.7, 0.1, -89.3),
    new THREE.Quaternion(),
    new THREE.Vector3(0.3, 0.2, 0.25)
  );
  inst.setMatrixAt(0, m0);
  inst.setMatrixAt(1, m1);
  scene.add(inst);

  sourceMap.recordInstanceBatch(inst, [
    { key: 'bldg:A', source: 'chunk', x: 14250, z: -8940, w: 30, d: 25, h: 20 },
    { key: 'bldg:B', source: 'chunk', x: 14270, z: -8930, w: 30, d: 25, h: 20 }
  ]);

  const focused = [];
  const ctrl = new SceneDebugOverlayController({
    scene,
    sourceMap,
    focusPointFn: (wx, wz, span) => focused.push({ wx, wz, span })
  });

  // jumpToObjectKey
  const jump = ctrl.jumpToObjectKey('bldg:A');
  assert.equal(jump.found, true);
  assert.equal(focused.length, 1);
  assert.ok(Math.abs(focused[0].wx - 14250) < 1e-3);
  assert.ok(Math.abs(focused[0].wz - (-8940)) < 1e-3);

  const missingJump = ctrl.jumpToObjectKey('nonexistent:key');
  assert.equal(missingJump.found, false);

  // isolatePair RED (solid interpenetration)
  const isoRed = ctrl.isolatePair('bldg:A', 'bldg:B', { type: 'solid_interpenetration' });
  assert.equal(isoRed.colorHex, 0xe53935);
  assert.ok(isoRed.overlayCount >= 2);
  assert.ok(ctrl.overlayGroup.children.length >= 2);

  // isolatePair ORANGE (clearance violation)
  const isoOrange = ctrl.isolatePair('bldg:A', 'bldg:B', { type: 'clearance_violation' });
  assert.equal(isoOrange.colorHex, 0xfb8c00);
  assert.equal(ctrl.isolatedPair.colorHex, 0xfb8c00);

  // isolatePair PURPLE (model-vs-plan mismatch)
  const isoPurple = ctrl.isolatePair('bldg:A', 'bldg:B', { type: 'model_plan_mismatch' });
  assert.equal(isoPurple.colorHex, 0x8e24aa);

  // clearOverlays
  ctrl.clearOverlays();
  assert.equal(ctrl.isolatedPair, null);
  assert.equal(ctrl.overlayGroup.children.length, 0);
  assert.equal(ctrl._disposables.length, 0);

  // dispose
  ctrl.isolatePair('bldg:A', 'bldg:B', { type: 'solid_interpenetration' });
  ctrl.dispose();
  assert.equal(ctrl._disposed, true);
  assert.equal(ctrl.overlayGroup.children.length, 0);
  assert.equal(ctrl.overlayGroup.parent, null);

  geo.dispose();
  inst.material.dispose();
});

test('architectural building 3D audit classifies plan-only inset, eave overhang, and solid wall interpenetration', () => {
  // 1. Pre-fix Harumi max overlap fixture (4.5994 m^2 plan overlap, inset 3D meshes -> plan_only_inset_clearance)
  const fixturePath = resolve(process.cwd(), 'tests/fixtures/scene/harumi-max-overlap-pair.json');
  const fixture = JSON.parse(readFileSync(fixturePath, 'utf8'));
  const planOv = findFootprintOverlaps(fixture.buildings);
  assert.equal(planOv.satOverlapCount, 1);

  const fixAudit = auditChunkBuildingMeshes({
    buildingEntries: fixture.buildings,
    planOverlaps: planOv.overlaps,
    sampleTerrainY: () => 0.1
  });
  assert.equal(fixAudit.explainedPlanPairs.length, 1);
  assert.equal(fixAudit.explainedPlanPairs[0].classification, 'plan_only_inset_clearance');
  assert.equal(fixAudit.modelPlanMismatches.length, 0);

  // 2. Eave-only overhang collision: two ikkodate_gable houses (walls 0.84, eaves 0.97) spaced 9.0m apart on 10m footprint
  const eavePair = [
    { source: 'test', building: { x: 0, z: 0, w: 10, d: 10, h: 8, angle: 0, shape: 'ikkodate_gable' } },
    { source: 'test', building: { x: 9.0, z: 0, w: 10, d: 10, h: 8, angle: 0, shape: 'ikkodate_gable' } }
  ];
  const eavePlan = findFootprintOverlaps(eavePair);
  const eaveAudit = auditChunkBuildingMeshes({
    buildingEntries: eavePair,
    planOverlaps: eavePlan.overlaps,
    sampleTerrainY: () => 0.1
  });
  assert.equal(eaveAudit.explainedPlanPairs.length, 1);
  assert.equal(eaveAudit.explainedPlanPairs[0].classification, 'overhang_3d_interpenetration');
  assert.equal(eaveAudit.explainedPlanPairs[0].mesh3D.roofOnlyContact, true);

  // 3. Solid 3D wall/body interpenetration: same houses pushed to 7.0m center spacing
  const solidPair = [
    { source: 'test', building: { x: 0, z: 0, w: 10, d: 10, h: 8, angle: 0, shape: 'ikkodate_gable' } },
    { source: 'test', building: { x: 7.0, z: 0, w: 10, d: 10, h: 8, angle: 0, shape: 'ikkodate_gable' } }
  ];
  const solidPlan = findFootprintOverlaps(solidPair);
  const solidAudit = auditChunkBuildingMeshes({
    buildingEntries: solidPair,
    planOverlaps: solidPlan.overlaps,
    sampleTerrainY: () => 0.1
  });
  assert.equal(solidAudit.explainedPlanPairs.length, 1);
  assert.equal(solidAudit.explainedPlanPairs[0].classification, 'solid_3d_interpenetration');
  assert.ok(solidAudit.explainedPlanPairs[0].mesh3D.intersectingTriPairs > 0);
});

test('Harumi Central chunk (2,-2) seed 202618 + station complex 3D audit verifies chunk buildings, clean control, and real terminal collision detection', () => {
  const res = runChunkAndStationMeshAudit({
    auditCase: getAuditCaseBySeed(202618),
    chunk: { cx: 2, cz: -2 }
  });

  // Chunk audit explains every A02 planned overlap pair present in current generator state
  assert.ok(res.planSummary.scannedCount >= 6765);
  assert.equal(res.chunkMeshAudit.explainedPlanPairs.length, res.planSummary.satOverlapCount);
  assert.equal(res.chunkMeshAudit.extra3dConflictsOutsidePlan.length, 0);
  assert.equal(res.chunkMeshAudit.modelPlanMismatches.length, 0);

  for (const p of res.chunkMeshAudit.explainedPlanPairs) {
    assert.ok(p.classification, `pair #${p.pairIndex} must have classification`);
    assert.ok(p.explanation && p.explanation.length > 10, `pair #${p.pairIndex} must have explanation`);
  }

  // Station complex audit verifies real C01 partRanges + clean compliant control station(s)
  const sm = res.stationMeshAudit;
  assert.ok(sm.terminalCount >= 2, 'expected multiple terminals in seed 202618');
  assert.ok(sm.stationPartCount > 0, 'expected station complex parts from C01 partRanges');
  assert.ok(sm.cleanControlStations.length >= 1, 'expected at least 1 clean compliant control station in seed 202618');
  assert.equal(sm.modelPlanMismatches.length, 0, 'euro_chateau terminals fit within planned station footprints');

  // Verify real 3D terminal-vs-station-complex collision detection using actual seed 202618 station complex geometry
  // (Inject a terminal shifted onto the ST-01 complex deck/canopy if current generator already resolved ST-04 via C04)
  if (sm.conflictingStations.length >= 1) {
    const firstConflict = sm.conflictingStations[0];
    assert.ok(firstConflict.totalIntersectingTriPairs > 0);
    assert.ok(firstConflict.hitPartTypes.length >= 1);
  } else {
    const world = createAuditWorld(getAuditCaseBySeed(202618), { includeUrban: false });
    const urbanData = generateAuditUrbanData(world);
    const sampleTerrainY = (ux, uz) =>
      Math.max(0.003, world.terrain.sampleElevationWorld(ux / WORLD_SCALE, uz / WORLD_SCALE) * ELEV_SCALE);
    const st01Complex = urbanData.stationStructures.find(s => s.kind === 'station_complex' && s.isMain);
    const collidingTerminal = {
      kind: 'terminal',
      stationId: st01Complex.stationId,
      x: st01Complex.x,
      z: st01Complex.z,
      w: 34,
      d: 86,
      h: 22,
      angle: st01Complex.arms?.[0]?.angle || 0
    };
    const injectedAudit = auditStationComplexMeshes({
      stationStructures: [st01Complex, collidingTerminal],
      stations: world.stations,
      sampleTerrainY
    });
    assert.equal(injectedAudit.conflictingStations.length, 1);
    assert.ok(injectedAudit.conflictingStations[0].totalIntersectingTriPairs > 0);
    assert.ok(injectedAudit.conflictingStations[0].hitPartTypes.length >= 1);
  }
});
