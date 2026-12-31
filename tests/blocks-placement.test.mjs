import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  populateStrictTwoTierBuildings,
  placeTodCoreFunctionalAnchors,
  createBuildingPlacementEngine,
  resolveCandidatePlacement,
  normalizeBuildingHeight,
  PLACEMENT_RULE_PROFILES,
  DEFAULT_BLDG_CELL_M
} from '../src/core/blocks/index.js';
import { createRNG } from '../src/core/noise.js';
import { createBuildingFootprint, obbSatDepthM, obbToObbMinDistM, packGridKey } from '../src/core/spatial/index.js';
import { UrbanWorldGenerator } from '../src/core/urban.js';

const HARUMI_FIXTURE = JSON.parse(
  readFileSync(resolve('tests/fixtures/scene/harumi-max-overlap-pair.json'), 'utf8')
);

function makeCountingRng(seed) {
  const base = createRNG(seed);
  const values = [];
  const fn = () => {
    const v = base();
    values.push(v);
    return v;
  };
  fn.values = values;
  return fn;
}

function stripPlotMeta(b) {
  const copy = { ...b };
  delete copy.plotId;
  delete copy.segIndex;
  delete copy.slotIndex;
  delete copy.side;
  delete copy.rowIndex;
  delete copy.stationId;
  return copy;
}

// =============================================================================
// D02: Legacy-mode equivalence & strict check/register separation
// =============================================================================

test('D02: legacy-mode macro & chunk engines match urban.js reference and have zero side effects on rejection', () => {
  // Reference legacy macro checker + registrar matching urban.js lines 3242-3297
  const makeLegacyMacroRef = ({ isInsideAnyPlaza, isPointClearOfRails, isPointClearOfStationBoxes, isObbClearOfMacroRoads }) => {
    const buildings = [];
    const macroBldgHash = new Map();
    const bldgCellM = DEFAULT_BLDG_CELL_M;

    const canPlace = (bx, bz, w, d, padGapM = 2.0, angle = 0) => {
      const footRad = Math.hypot(w * 0.5, d * 0.5);
      if (isInsideAnyPlaza(bx, bz, -(6.0 + footRad))) return false;
      if (!isPointClearOfRails(bx, bz, footRad + 3.5)) return false;
      if (!isPointClearOfStationBoxes(bx, bz, footRad + 2.0)) return false;
      if (!isObbClearOfMacroRoads(bx, bz, w, d, angle)) return false;
      const checkR = footRad + padGapM + 0.5;
      const c0 = Math.floor((bx - checkR) / bldgCellM);
      const c1 = Math.floor((bx + checkR) / bldgCellM);
      const r0 = Math.floor((bz - checkR) / bldgCellM);
      const r1 = Math.floor((bz + checkR) / bldgCellM);
      for (let cx = c0; cx <= c1; cx++) {
        for (let cz = r0; cz <= r1; cz++) {
          const bkt = macroBldgHash.get(packGridKey(cx, cz));
          if (!bkt) continue;
          for (let i = 0; i < bkt.length; i++) {
            const o = buildings[bkt[i]];
            const minSep = footRad * 0.85 + o._footRad * 0.85 + padGapM;
            const dx = bx - o.x;
            const dz = bz - o.z;
            if (dx * dx + dz * dz < minSep * minSep) return false;
          }
        }
      }
      return true;
    };

    const register = (b) => {
      if (b.category !== 'pier') {
        const minSide = Math.max(4.5, Math.min(b.w, b.d));
        const maxRatio = b.isLandmarkPeak ? 3.10 : 2.50;
        if (b.h > minSide * maxRatio) b.h = +(minSide * maxRatio).toFixed(2);
        b.isHighRise = b.h >= 26;
      }
      const footRad = Math.hypot(b.w * 0.5, b.d * 0.5);
      b._footRad = footRad;
      const idx = buildings.length;
      buildings.push(b);
      if (b.category === 'pier') return;
      const c0 = Math.floor((b.x - footRad) / bldgCellM);
      const c1 = Math.floor((b.x + footRad) / bldgCellM);
      const r0 = Math.floor((b.z - footRad) / bldgCellM);
      const r1 = Math.floor((b.z + footRad) / bldgCellM);
      for (let cx = c0; cx <= c1; cx++) {
        for (let cz = r0; cz <= r1; cz++) {
          const k = packGridKey(cx, cz);
          let bkt = macroBldgHash.get(k);
          if (!bkt) {
            bkt = [];
            macroBldgHash.set(k, bkt);
          }
          bkt.push(idx);
        }
      }
    };

    return { buildings, canPlace, register };
  };

  const env = {
    isInsideAnyPlaza: (x, z, signedMargin) => Math.hypot(x - 500, z - 500) < 30 - signedMargin,
    isPointClearOfRails: (x, z, r) => Math.abs(x - 200) >= r,
    isPointClearOfStationBoxes: (x, z, r) => Math.hypot(x - 300, z - 300) >= 25 + r,
    isPointClearOfHighways: (x, z, r) => Math.abs(z - 400) >= r,
    isObbClearOfMacroRoads: (x, z) => Math.abs(x + 100) >= 12
  };

  const refMacro = makeLegacyMacroRef(env);
  const macroOut = [];
  const engineMacro = createBuildingPlacementEngine({
    source: 'macro',
    mode: 'legacy',
    isInsideAnyPlaza: env.isInsideAnyPlaza,
    isPointClearOfRails: env.isPointClearOfRails,
    isPointClearOfStationBoxes: env.isPointClearOfStationBoxes,
    isObbClearOfRoads: env.isObbClearOfMacroRoads,
    outputList: macroOut
  });

  // Verify macro profile differences vs chunk
  assert.equal(PLACEMENT_RULE_PROFILES.macro.plazaSetbackM, 6.0);
  assert.equal(PLACEMENT_RULE_PROFILES.chunk.plazaSetbackM, 5.8);
  assert.equal(PLACEMENT_RULE_PROFILES.macro.highwayPadM, null);
  assert.equal(PLACEMENT_RULE_PROFILES.chunk.highwayPadM, 11.5);

  const macroInputs = [
    { x: 0, z: 0, w: 30, d: 24, h: 120, angle: 0.2, padGapM: 2.5, isLandmarkPeak: true, category: 'office' },
    { x: 10, z: 5, w: 28, d: 22, h: 60, angle: 0.2, padGapM: 2.5, category: 'commercial' }, // overlaps first
    { x: 205, z: 0, w: 20, d: 20, h: 40, angle: 0, padGapM: 2.0, category: 'commercial' }, // rail violation
    { x: 310, z: 300, w: 20, d: 20, h: 40, angle: 0, padGapM: 2.0, category: 'commercial' }, // station box violation
    { x: 500, z: 530, w: 20, d: 20, h: 40, angle: 0, padGapM: 2.0, category: 'commercial' }, // plaza violation
    { x: -102, z: 0, w: 20, d: 20, h: 40, angle: 0, padGapM: 2.0, category: 'commercial' }, // macro road violation
    { x: 0, z: 400, w: 20, d: 20, h: 90, angle: 0, padGapM: 2.0, category: 'civic' }, // on z=400 highway line: macro ignores highwayPadM!
    { x: -400, z: -400, w: 36, d: 210, h: 4.5, angle: 0.5, padGapM: 0, category: 'pier' } // pier bypasses spatial index
  ];

  for (const inp of macroInputs) {
    const beforeIdxCount = engineMacro.getIndexedCount();
    const beforeRegCount = engineMacro.getRegisteredBuildings().length;

    if (inp.category === 'pier') {
      refMacro.register({ ...inp });
      engineMacro.registerBuilding({ ...inp });
      assert.equal(engineMacro.getIndexedCount(), beforeIdxCount, 'pier must not enter building spatial index');
      assert.equal(engineMacro.getRegisteredBuildings().length, beforeRegCount + 1);
      continue;
    }

    const refOk = refMacro.canPlace(inp.x, inp.z, inp.w, inp.d, inp.padGapM, inp.angle);
    const engCheck = engineMacro.checkPlacement(inp);
    const engOk = engineMacro.canPlaceBuilding(inp.x, inp.z, inp.w, inp.d, inp.padGapM, inp.angle);

    assert.equal(engCheck.ok, refOk, `macro decision mismatch at (${inp.x}, ${inp.z})`);
    assert.equal(engOk, refOk);
    // Strict purity: checkPlacement/canPlaceBuilding must NEVER mutate spatial index or lists
    assert.equal(engineMacro.getIndexedCount(), beforeIdxCount, 'checkPlacement must have zero side effects');
    assert.equal(engineMacro.getRegisteredBuildings().length, beforeRegCount, 'checkPlacement must not register');

    if (refOk) {
      refMacro.register({ ...inp });
      engineMacro.registerBuilding({ ...inp });
    }
  }

  assert.equal(macroOut.length, refMacro.buildings.length);
  for (let i = 0; i < refMacro.buildings.length; i++) {
    assert.equal(macroOut[i].x, refMacro.buildings[i].x);
    assert.equal(macroOut[i].z, refMacro.buildings[i].z);
    assert.equal(macroOut[i].h, refMacro.buildings[i].h, 'height clamp must match');
    assert.equal(macroOut[i].isHighRise, refMacro.buildings[i].isHighRise);
    assert.equal(macroOut[i]._footRad, refMacro.buildings[i]._footRad);
  }

  // Chunk legacy engine: enforces bounds, highwayPadM=11.5, plazaSetbackM=5.8, and seedBuildings
  const chunkOut = [];
  const engineChunk = createBuildingPlacementEngine({
    source: 'chunk',
    mode: 'legacy',
    bounds: { minX: -200, maxX: 200, minZ: -200, maxZ: 500 },
    isInsideAnyPlaza: env.isInsideAnyPlaza,
    isPointClearOfRails: env.isPointClearOfRails,
    isPointClearOfStationBoxes: env.isPointClearOfStationBoxes,
    isPointClearOfHighways: env.isPointClearOfHighways,
    isObbClearOfRoads: env.isObbClearOfMacroRoads,
    seedBuildings: macroOut.filter((b) => b.category !== 'pier'),
    outputList: chunkOut
  });

  // Seeded macro buildings occupy index but are NOT in chunkOut
  assert.equal(chunkOut.length, 0);
  assert.equal(engineChunk.getIndexedCount(), macroOut.filter((b) => b.category !== 'pier').length);

  // Out-of-bounds rejected with explicit reason and 0 side effects
  const oob = engineChunk.checkPlacement({ x: 200, z: 0, w: 10, d: 10, angle: 0, padGapM: 1.0 });
  assert.equal(oob.ok, false);
  assert.equal(oob.reason, 'out_of_bounds');

  // Highway rejected in chunk mode (was allowed in macro mode)
  const hwy = engineChunk.checkPlacement({ x: 0, z: 400, w: 20, d: 20, angle: 0, padGapM: 1.3 });
  assert.equal(hwy.ok, false);
  assert.equal(hwy.reason, 'highway_clearance');

  // Conflicting with seeded macro building at (0, 0) rejected
  const vsSeed = engineChunk.checkPlacement({ x: 5, z: 5, w: 16, d: 16, angle: 0, padGapM: 1.3 });
  assert.equal(vsSeed.ok, false);
  assert.equal(vsSeed.reason, 'building_overlap');
  assert.equal(chunkOut.length, 0);

  // Clear point in chunk accepted, and sidewalk tree OBB check works
  const clearCand = { x: 80, z: 80, w: 12, d: 10, h: 12, angle: 0, padGapM: 1.3 };
  assert.equal(engineChunk.checkPlacement(clearCand).ok, true);
  engineChunk.registerBuilding({ ...clearCand });
  assert.equal(engineChunk.isPointClearOfBuildings(80, 80, 0.55), false);
  assert.equal(engineChunk.isPointClearOfBuildings(80, 95, 0.55), true);
});

// =============================================================================
// D03: Exact-mode replays & geometric guarantees
// =============================================================================

test('D03: exact mode rejects Harumi max-overlap pair (4.5994m2) that legacy 0.85 circle missed', () => {
  const [entryA, entryB] = HARUMI_FIXTURE.buildings;
  const bA = { ...entryA.building };
  const bB = { ...entryB.building };

  // Confirm pre-fix baseline bug in legacy mode (padGapM = 1.3 as used by TOD core)
  const legacyEngine = createBuildingPlacementEngine({ source: 'chunk', mode: 'legacy' });
  assert.equal(legacyEngine.checkPlacement({ ...bA, padGapM: 1.3 }).ok, true);
  legacyEngine.registerBuilding({ ...bA });
  assert.equal(
    legacyEngine.checkPlacement({ ...bB, padGapM: 1.3 }).ok,
    true,
    'legacy 0.85 circle reproduces the known false-negative on Harumi max-overlap pair'
  );

  // Confirm exact mode (D03 default) REJECTS second building with 0 overlap and 0 extra index entries
  const exactEngine = createBuildingPlacementEngine({ source: 'chunk' }); // default mode is 'exact'
  assert.equal(exactEngine.getConfig().mode, 'exact');

  const checkA = exactEngine.checkPlacement({ ...bA, padGapM: 1.3 });
  assert.equal(checkA.ok, true);
  exactEngine.registerBuilding({ ...bA });
  assert.equal(exactEngine.getIndexedCount(), 1);

  const checkB = exactEngine.checkPlacement({ ...bB, padGapM: 1.3 });
  assert.equal(checkB.ok, false, 'exact mode must reject second building of Harumi max-overlap pair');
  assert.equal(checkB.reason, 'building_overlap');
  assert.equal(checkB.conflict.conflictType, 'solid_overlap');
  assert.ok(
    Math.abs(checkB.conflict.penetrationDepthM - HARUMI_FIXTURE.expectedBaseline.satDepthM) < 1e-4,
    `expected SAT depth ~${HARUMI_FIXTURE.expectedBaseline.satDepthM}, got ${checkB.conflict.penetrationDepthM}`
  );
  // Zero side effects on rejection: spatial index still has only 1 entry
  assert.equal(exactEngine.getIndexedCount(), 1);
  assert.equal(exactEngine.getRegisteredBuildings().length, 1);
});

test('D03: exact mode rejects 20m squares offset by 19m on both axes (1m2 corner overlap)', () => {
  const sqA = { x: 0, z: 0, w: 20, d: 20, h: 20, angle: 0 };
  const sqB = { x: 19, z: 19, w: 20, d: 20, h: 20, angle: 0 };

  // Legacy 0.85 circle misses this 1m^2 corner overlap when padGapM = 1.3
  const legacyEngine = createBuildingPlacementEngine({ source: 'chunk', mode: 'legacy' });
  legacyEngine.registerBuilding({ ...sqA });
  assert.equal(legacyEngine.checkPlacement({ ...sqB, padGapM: 1.3 }).ok, true);

  // Exact mode catches it cleanly
  const exactEngine = createBuildingPlacementEngine({ source: 'chunk', mode: 'exact' });
  exactEngine.registerBuilding({ ...sqA });
  const res = exactEngine.checkPlacement({ ...sqB, padGapM: 1.3 });
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'building_overlap');
  assert.equal(res.conflict.conflictType, 'solid_overlap');
  assert.ok(Math.abs(res.conflict.penetrationDepthM - 1.0) < 1e-6);
  assert.equal(exactEngine.getIndexedCount(), 1);
});

test('D03: exact mode allows parallel narrow 8x60m buildings 2.5m apart (and rejects when < padGapM)', () => {
  // Case 1: w=8 (along Z at angle=0), d=60 (along X at angle=0) -> parallel side-by-side along Z, offset 8 + 2.5 = 10.5m
  const narrowA = { x: 0, z: 0, w: 8, d: 60, h: 18, angle: 0 };
  const narrowB = { x: 0, z: 10.5, w: 8, d: 60, h: 18, angle: 0 };
  const narrowTooClose = { x: 0, z: 9.5, w: 8, d: 60, h: 18, angle: 0 }; // 1.5m gap < 2.0m padGapM

  // Verify actual geometric distance is 2.5m
  const fpA = createBuildingFootprint(narrowA);
  const fpB = createBuildingFootprint(narrowB);
  assert.ok(Math.abs(obbToObbMinDistM(fpA, fpB) - 2.5) < 1e-6);
  assert.ok(obbSatDepthM(fpA, fpB) < 0);

  // Legacy 0.85 circle falsely rejects parallel narrow buildings because boundR = hypot(4, 30) = 30.265m
  const legacyEngine = createBuildingPlacementEngine({ source: 'chunk', mode: 'legacy' });
  legacyEngine.registerBuilding({ ...narrowA });
  assert.equal(legacyEngine.checkPlacement({ ...narrowB, padGapM: 2.0 }).ok, false);

  // Exact mode ACCEPTS parallel narrow buildings 2.5m apart when padGapM = 2.0
  const exactEngine = createBuildingPlacementEngine({ source: 'chunk', mode: 'exact' });
  exactEngine.registerBuilding({ ...narrowA });
  const okRes = exactEngine.checkPlacement({ ...narrowB, padGapM: 2.0 });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.reason, 'ok');

  // And REJECTS when edge-to-edge gap (1.5m) < padGapM (2.0m) as setback violation
  const closeRes = exactEngine.checkPlacement({ ...narrowTooClose, padGapM: 2.0 });
  assert.equal(closeRes.ok, false);
  assert.equal(closeRes.reason, 'building_setback');
  assert.equal(closeRes.conflict.conflictType, 'setback_violation');
  assert.ok(Math.abs(closeRes.conflict.actualGapM - 1.5) < 1e-6);

  // Registering narrowB succeeds and leaves 2 entries
  exactEngine.registerBuilding({ ...narrowB });
  assert.equal(exactEngine.getIndexedCount(), 2);

  // Case 2: Rotated parallel narrow 60x8m buildings at angle = 30 deg, 2.5m apart along depth axis
  const rotAngle = Math.PI / 6;
  const depthX = -Math.cos(rotAngle);
  const depthZ = Math.sin(rotAngle);
  const rotEngine = createBuildingPlacementEngine({ source: 'chunk', mode: 'exact' });
  rotEngine.registerBuilding({ x: 100, z: -200, w: 60, d: 8, h: 18, angle: rotAngle });
  const rotPeer = {
    x: 100 + depthX * 10.5,
    z: -200 + depthZ * 10.5,
    w: 60,
    d: 8,
    h: 18,
    angle: rotAngle,
    padGapM: 2.0
  };
  assert.equal(rotEngine.checkPlacement(rotPeer).ok, true);
});

test('D03: rejected candidate leaves 0 entries in empty spatial index', () => {
  const engine = createBuildingPlacementEngine({
    source: 'chunk',
    mode: 'exact',
    bounds: { minX: 0, maxX: 100, minZ: 0, maxZ: 100 },
    isPointClearOfRails: () => false
  });

  const r1 = engine.checkPlacement({ x: 50, z: 50, w: 20, d: 20, angle: 0, padGapM: 1.3 });
  assert.equal(r1.ok, false);
  assert.equal(r1.reason, 'rail_clearance');
  assert.equal(engine.getIndexedCount(), 0);
  assert.equal(engine.getRegisteredBuildings().length, 0);

  const r2 = engine.canPlaceBuilding(50, 50, 20, 20, 1.3, 0);
  assert.equal(r2, false);
  assert.equal(engine.getIndexedCount(), 0);
});

test('D03: resolveCandidatePlacement deterministically handles keep, shift, downgrade, and reject', () => {
  const engine = createBuildingPlacementEngine({ source: 'chunk', mode: 'exact' });
  engine.registerBuilding({ x: 0, z: 0, w: 20, d: 20, h: 24, angle: 0 });
  const log = [];

  // 1. Keep valid candidate
  const keepRes = engine.resolveCandidatePlacement(
    { x: 0, z: 30, w: 16, d: 16, h: 20, angle: 0, padGapM: 2.0 },
    { allowShift: true, allowDowngrade: true, log }
  );
  assert.equal(keepRes.ok, true);
  assert.equal(keepRes.action, 'keep');
  assert.equal(engine.getIndexedCount(), 1, 'resolver must not mutate index');

  // 2. Shift conflicting candidate laterally along width axis (Z at angle=0)
  // At z=20, w=20, gap to (0,0,w=20) is 0m (< 2m). Shifting +2.5m along Z gives gap 2.5m >= 2.0m!
  const shiftRes = resolveCandidatePlacement(
    engine,
    { x: 0, z: 20, w: 20, d: 20, h: 20, angle: 0, padGapM: 2.0 },
    { shiftStepsM: [1.0, 2.5, -2.5], log }
  );
  assert.equal(shiftRes.ok, true);
  assert.equal(shiftRes.action, 'shift');
  assert.equal(shiftRes.reason, 'building_setback');
  assert.equal(shiftRes.shift.stepM, 2.5);
  assert.equal(shiftRes.candidate.z, 22.5);
  assert.equal(engine.checkPlacement(shiftRes.candidate).ok, true);

  // 3. Downgrade conflicting candidate when shifts are disabled
  // At (0, 20.5), w=20 -> gap 0.5m (< 2.0m). Scale 0.78 -> w=15.6, halfW=7.8 -> gap = 20.5 - 10 - 7.8 = 2.7m >= 2.0m!
  const downRes = engine.resolveCandidatePlacement(
    { x: 0, z: 20.5, w: 20, d: 20, h: 30, angle: 0, padGapM: 2.0 },
    { downgradeScales: [0.95, 0.78], log }
  );
  assert.equal(downRes.ok, true);
  assert.equal(downRes.action, 'downgrade');
  assert.equal(downRes.scale, 0.78);
  assert.ok(Math.abs(downRes.candidate.w - 15.6) < 1e-6);
  assert.ok(Math.abs(downRes.candidate.h - 23.4) < 1e-6);

  // 4. Reject unresolvable candidate
  const rejRes = engine.resolveCandidatePlacement(
    { x: 0, z: 0, w: 20, d: 20, h: 20, angle: 0, padGapM: 2.0 },
    { shiftStepsM: [1.0, -1.0], downgradeScales: [0.85], log }
  );
  assert.equal(rejRes.ok, false);
  assert.equal(rejRes.action, 'reject');
  assert.equal(rejRes.reason, 'building_overlap');
  assert.equal(rejRes.candidate, null);
  assert.equal(rejRes.initialConflict.conflictType, 'solid_overlap');
  assert.equal(log.length, 4);
  assert.equal(engine.getIndexedCount(), 1, 'all resolver operations remain strictly pure');
});

// =============================================================================
// D01: Candidate generation exact RNG sequence & output equivalence
// =============================================================================

test('D01: populateStrictTwoTierBuildings preserves exact RNG sequence and outputs vs UrbanWorldGenerator', () => {
  const terrain = {
    sampleElevationWorld: (x, z) => 12 + Math.sin(x * 0.005) * 4 + Math.cos(z * 0.005) * 3,
    sampleRiverWorld: (x, z) => (Math.abs(x - 600) < 15 ? 0.5 : 0.02)
  };

  // Fixture spanning all 3 regimes:
  // - seg 0: TOD Core (zone 2)
  // - seg 1: Residential + inner courtyard (zone 1)
  // - seg 2: Village front (zone 1, coreR === 0, distToSt < 82)
  // - seg 3: Countryside (!tod)
  const segments = [
    { x0: 0, z0: 0, x1: 240, z1: 0, isArterial: true },
    { x0: 320, z0: 0, x1: 520, z1: 60, isArterial: false },
    { x0: 800, z0: 0, x1: 860, z1: 0, isArterial: false },
    { x0: 1400, z0: 0, x1: 1850, z1: 120, isArterial: false }
  ];

  const todNodeCore = { x: 100, z: 0, maxTowerH: 68, ridershipWan: 48, coreR: 250 };
  const todNodeRes = { x: 350, z: 0, maxTowerH: 40, ridershipWan: 20, coreR: 120 };
  const todNodeVillage = { x: 820, z: 0, maxTowerH: 20, ridershipWan: 5, coreR: 0 };

  const evaluateTodAtPoint = (x, z) => {
    if (x < 280) {
      const dist = Math.hypot(x - todNodeCore.x, z - todNodeCore.z);
      return { zone: 2, prox: Math.max(0, 1 - dist / 300), houseProgress: 0, node: todNodeCore };
    }
    if (x < 700) {
      const dist = Math.hypot(x - todNodeRes.x, z - todNodeRes.z);
      return { zone: 1, prox: 0.3, houseProgress: Math.min(0.95, dist / 280), node: todNodeRes };
    }
    if (x < 1000) {
      return { zone: 1, prox: 0.4, houseProgress: 0.25, node: todNodeVillage };
    }
    return null;
  };

  // Run original method on UrbanWorldGenerator.prototype with legacy engine
  const rngOrig = makeCountingRng(20261801);
  const origBuildings = [];
  const origRejects = [];
  const origEngine = createBuildingPlacementEngine({ source: 'chunk', mode: 'legacy', outputList: origBuildings });
  const origCanPlace = (bx, bz, w, d, padGapM, angle) => {
    // Reject every 5th wide TOD candidate on first try to also exercise [1.0, 0.78] scale downgrade branch!
    const ok = origEngine.canPlaceBuilding(bx, bz, w, d, padGapM, angle) && !(w > 24 && Math.abs(bx - 60) < 25);
    if (!ok) origRejects.push([bx, bz, w, d, padGapM, angle]);
    return ok;
  };

  UrbanWorldGenerator.prototype._populateStrictTwoTierBuildings.call(
    { terrain },
    segments,
    evaluateTodAtPoint,
    origCanPlace,
    origEngine.registerBuilding,
    rngOrig
  );

  // Run extracted pure function with identical seed, plus plot metadata & onCandidate observer
  const rngNew = makeCountingRng(20261801);
  const newBuildings = [];
  const newRejects = [];
  const observedCandidates = [];
  const newEngine = createBuildingPlacementEngine({ source: 'chunk', mode: 'legacy', outputList: newBuildings });
  const newCanPlace = (bx, bz, w, d, padGapM, angle) => {
    const ok = newEngine.canPlaceBuilding(bx, bz, w, d, padGapM, angle) && !(w > 24 && Math.abs(bx - 60) < 25);
    if (!ok) newRejects.push([bx, bz, w, d, padGapM, angle]);
    return ok;
  };

  const summary = populateStrictTwoTierBuildings({
    segments,
    terrain,
    evaluateTodAtPoint,
    canPlaceBuilding: newCanPlace,
    registerBuilding: newEngine.registerBuilding,
    rng: rngNew,
    sourceKey: 'chunk_2_-2',
    onCandidate: (rec) => observedCandidates.push(rec)
  });

  // Exact RNG call count & exact value sequence (0 extra RNG calls from plotId/metadata/observer!)
  assert.ok(rngOrig.values.length > 50, 'fixture should exercise substantial RNG calls');
  assert.equal(rngNew.values.length, rngOrig.values.length, 'RNG call count must match bit-for-bit');
  assert.deepEqual(rngNew.values, rngOrig.values, 'RNG sequence must match bit-for-bit');

  // Exact building count, order, geometry, shapes, and colors
  assert.equal(newBuildings.length, origBuildings.length);
  assert.ok(newBuildings.length >= 15, 'fixture should place buildings across zones');
  assert.deepEqual(newRejects, origRejects, 'rejection order and coordinates must match bit-for-bit');
  assert.equal(summary.placed, newBuildings.length);
  assert.equal(summary.rejected, newRejects.length);
  assert.equal(observedCandidates.length, summary.attempted);

  const plotIds = new Set();
  for (let i = 0; i < origBuildings.length; i++) {
    assert.deepEqual(stripPlotMeta(newBuildings[i]), stripPlotMeta(origBuildings[i]));
    assert.ok(typeof newBuildings[i].plotId === 'string' && newBuildings[i].plotId.startsWith('chunk_2_-2_seg'));
    assert.ok(Number.isInteger(newBuildings[i].segIndex));
    assert.ok(Number.isInteger(newBuildings[i].slotIndex));
    assert.ok(newBuildings[i].side === 1 || newBuildings[i].side === -1);
    assert.ok(newBuildings[i].rowIndex === 0 || newBuildings[i].rowIndex === 1);
    plotIds.add(newBuildings[i].plotId);
  }
  assert.equal(plotIds.size, newBuildings.length, 'every placed building must have a unique deterministic plotId');
});

test('D01: placeTodCoreFunctionalAnchors preserves exact RNG sequence, POIs, and outputs vs UrbanWorldGenerator', () => {
  const terrain = {
    sampleElevationWorld: () => 18,
    sampleRiverWorld: () => 0.01
  };
  const station = { id: 'harumi', x: 0, z: 0, populationWan: 62 };
  const citySegments = [
    { x0: -120, z0: 90, x1: 120, z1: 90, isArterial: true },
    { x0: -140, z0: -110, x1: 140, z1: -110, isArterial: true },
    { x0: 150, z0: -160, x1: 150, z1: 160, isArterial: false },
    { x0: -190, z0: -180, x1: -190, z1: 180, isArterial: false }
  ];

  const rngOrig = makeCountingRng(9001);
  const origBldgs = [];
  const origPois = [];
  const origEng = createBuildingPlacementEngine({ source: 'macro', mode: 'legacy', outputList: origBldgs });
  UrbanWorldGenerator.prototype._placeTodCoreFunctionalAnchors.call(
    { terrain },
    station,
    citySegments,
    origPois,
    origEng.canPlaceBuilding,
    origEng.registerBuilding,
    rngOrig
  );

  const rngNew = makeCountingRng(9001);
  const newBldgs = [];
  const newPois = [];
  const newEng = createBuildingPlacementEngine({ source: 'macro', mode: 'legacy', outputList: newBldgs });
  const result = placeTodCoreFunctionalAnchors({
    station,
    citySegments,
    todPois: newPois,
    terrain,
    canPlaceBuilding: newEng.canPlaceBuilding,
    registerBuilding: newEng.registerBuilding,
    rng: rngNew,
    sourceKey: 'macro'
  });

  assert.equal(rngNew.values.length, rngOrig.values.length);
  assert.deepEqual(rngNew.values, rngOrig.values);
  assert.equal(newBldgs.length, origBldgs.length);
  assert.equal(newBldgs.length, 5, 'high-pop station places commercial, office, hospital, fire, civic');
  assert.deepEqual(newPois, origPois);
  assert.deepEqual(result.pois, origPois);
  for (let i = 0; i < origBldgs.length; i++) {
    assert.deepEqual(stripPlotMeta(newBldgs[i]), stripPlotMeta(origBldgs[i]));
    assert.ok(newBldgs[i].plotId.startsWith('macro_anchor_harumi_'));
  }
});

test('normalizeBuildingHeight clamps non-pier heights by aspect ratio and leaves piers untouched', () => {
  const tower = normalizeBuildingHeight({ w: 20, d: 20, h: 90, isLandmarkPeak: false, category: 'tod_tower' });
  assert.equal(tower.h, 50);
  assert.equal(tower.isHighRise, true);

  const peak = normalizeBuildingHeight({ w: 20, d: 20, h: 90, isLandmarkPeak: true, category: 'office' });
  assert.equal(peak.h, 62);
  assert.equal(peak.isHighRise, true);

  const pier = normalizeBuildingHeight({ w: 36, d: 210, h: 4.5, category: 'pier', isHighRise: false });
  assert.equal(pier.h, 4.5);
  assert.equal(pier.isHighRise, false);
});
