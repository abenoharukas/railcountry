import { performance } from 'node:perf_hooks';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CASES,
  WORLD_DEFAULTS,
  createAuditWorld,
  generateAuditUrbanData,
  getAuditCaseBySeed,
  parseChunkArg,
  collectChunkBuildings
} from './audit/world.mjs';
import { findFootprintOverlaps } from './audit/footprints.mjs';
import { assignStableKeys } from './audit/report.mjs';
import { WORLD_SCALE, ELEV_SCALE } from '../src/scene/units.js';
import { createArchitecturalGeometries } from '../src/scene/archGeometries.js';
import {
  auditChunkBuildingMeshes,
  auditStationComplexMeshes
} from '../src/scene/debug/meshAudit.js';

export function parseMeshAuditArgs(argv) {
  let rawSeed = '202618';
  let rawChunk = '2,-2';
  let allSeeds = false;
  let includeWardComplexes = false;
  let jsonPath = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--seed') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --seed.');
      rawSeed = argv[++i];
    } else if (arg.startsWith('--seed=')) {
      rawSeed = arg.slice('--seed='.length);
    } else if (arg === '--chunk') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --chunk.');
      rawChunk = argv[++i];
    } else if (arg.startsWith('--chunk=')) {
      rawChunk = arg.slice('--chunk='.length);
    } else if (arg === '--all-seeds') {
      allSeeds = true;
    } else if (arg === '--include-ward-complexes') {
      includeWardComplexes = true;
    } else if (arg === '--json') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --json.');
      jsonPath = argv[++i];
    } else if (arg.startsWith('--json=')) {
      jsonPath = arg.slice('--json='.length);
    } else {
      throw new Error(`Unknown CLI argument: "${arg}".`);
    }
  }

  return {
    auditCase: getAuditCaseBySeed(rawSeed),
    chunk: parseChunkArg(rawChunk),
    allSeeds,
    includeWardComplexes,
    jsonPath
  };
}

export function runChunkAndStationMeshAudit({
  auditCase,
  chunk,
  chunkSizeM = WORLD_DEFAULTS.chunkSizeM,
  includeWardComplexes = false
}) {
  const t0 = performance.now();
  const world = createAuditWorld(auditCase, { includeUrban: false });
  const urbanData = generateAuditUrbanData(world);
  const sampleTerrainY = (ux, uz) =>
    Math.max(0.003, world.terrain.sampleElevationWorld(ux / WORLD_SCALE, uz / WORLD_SCALE) * ELEV_SCALE);

  const sample = collectChunkBuildings(urbanData, chunk.cx, chunk.cz, chunkSizeM);
  const { keyed } = assignStableKeys(sample.buildings);
  const planOverlapResult = findFootprintOverlaps(keyed, {
    satDepthThresholdM: 1e-6,
    areaThresholdM2: 0.01
  });

  const archGeos = createArchitecturalGeometries();
  const chunkMeshAudit = auditChunkBuildingMeshes({
    buildingEntries: keyed,
    planOverlaps: planOverlapResult.overlaps,
    sampleTerrainY,
    archGeos
  });

  const stationMeshAudit = auditStationComplexMeshes({
    stationStructures: urbanData.stationStructures || [],
    stations: world.stations || [],
    sampleTerrainY,
    archGeos,
    includeWardComplexes
  });

  for (const g of Object.values(archGeos)) g.dispose();
  const durationMs = Math.round(performance.now() - t0);

  return {
    cfg: world.cfg,
    chunk,
    durationMs,
    planSummary: {
      scannedCount: planOverlapResult.scannedCount,
      satOverlapCount: planOverlapResult.satOverlapCount,
      areaExceedCount: planOverlapResult.areaExceedCount,
      maxAreaM2: planOverlapResult.maxAreaM2
    },
    chunkMeshAudit,
    stationMeshAudit
  };
}

export function runAllSeedsStationMeshAudit({ includeWardComplexes = false } = {}) {
  const archGeos = createArchitecturalGeometries();
  const results = [];
  for (const cfg of CASES) {
    const world = createAuditWorld(cfg, { includeUrban: false });
    const urbanData = generateAuditUrbanData(world);
    const sampleTerrainY = (ux, uz) =>
      Math.max(0.003, world.terrain.sampleElevationWorld(ux / WORLD_SCALE, uz / WORLD_SCALE) * ELEV_SCALE);
    const audit = auditStationComplexMeshes({
      stationStructures: urbanData.stationStructures || [],
      stations: world.stations || [],
      sampleTerrainY,
      archGeos,
      includeWardComplexes
    });
    results.push({ seed: cfg.seed, policy: cfg.policy, preset: cfg.preset, audit });
  }
  for (const g of Object.values(archGeos)) g.dispose();
  return results;
}

function main(argv = process.argv.slice(2)) {
  try {
    const parsed = parseMeshAuditArgs(argv);
    const res = runChunkAndStationMeshAudit(parsed);
    const { chunkMeshAudit: cm, stationMeshAudit: sm } = res;

    console.log(
      `[audit-mesh] seed=${res.cfg.seed} policy=${res.cfg.policy} preset=${res.cfg.preset} chunk=(${res.chunk.cx},${res.chunk.cz}) duration=${res.durationMs}ms`
    );
    console.log(
      `  buildings: scanned=${cm.scannedBuildings} 3dBroadphaseCandidates=${cm.broadphase3dCandidates} a02PlanPairs=${cm.planOverlapCount} extra3dOutsidePlan=${cm.extra3dConflictsOutsidePlan.length} modelPlanMismatches=${cm.modelPlanMismatches.length}`
    );
    console.log(
      `  a02PairBreakdown: solid3D=${cm.classificationCounts.solid_3d_interpenetration} overhang3D=${cm.classificationCounts.overhang_3d_interpenetration} planOnlyInset=${cm.classificationCounts.plan_only_inset_clearance} verticalSep=${cm.classificationCounts.vertical_separation} reviewReq=${cm.classificationCounts.review_required}`
    );
    for (const p of cm.explainedPlanPairs) {
      console.log(
        `    #${String(p.pairIndex).padStart(2, '0')} [${p.classification}] ${p.shapeA} <-> ${p.shapeB} (planArea=${p.planAreaM2.toFixed(4)}m2 sat=${p.planSatDepthM.toFixed(4)}m, tris=${p.mesh3D.intersectingTriPairs}) :: ${p.explanation}`
      );
    }

    console.log(
      `  stations(seed=${res.cfg.seed}): terminals=${sm.terminalCount} complexes=${sm.complexCount} parts=${sm.stationPartCount} conflicting=${sm.conflictingStations.length} cleanControls=${sm.cleanControlStations.length} reviewReqParts=${sm.reviewRequiredParts.length} modelPlanMismatches=${sm.modelPlanMismatches.length}`
    );
    for (const st of sm.conflictingStations) {
      const samplePt = st.hits[0]?.mesh3D?.samplePointMeters;
      const hitLoc = samplePt ? `hit@(${samplePt.wx.toFixed(1)},${samplePt.wz.toFixed(1)})` : '';
      console.log(
        `    [CONFLICT] ${st.stationId} ${st.stationName} term=${st.terminalDimsM.w.toFixed(1)}x${st.terminalDimsM.d.toFixed(1)}m focus=(${st.focusPointMeters.wx.toFixed(1)},${st.focusPointMeters.wz.toFixed(1)}) parts=[${st.hitPartTypes.join(',')}] triHits=${st.totalIntersectingTriPairs} ${hitLoc}`
      );
    }
    for (const st of sm.cleanControlStations) {
      const gapStr = st.minSameStationAabbGapM !== null ? `minGap=${st.minSameStationAabbGapM.toFixed(2)}m` : 'minGap=n/a';
      console.log(
        `    [CONTROL ] ${st.stationId} ${st.stationName} term=${st.terminalDimsM.w.toFixed(1)}x${st.terminalDimsM.d.toFixed(1)}m focus=(${st.focusPointMeters.wx.toFixed(1)},${st.focusPointMeters.wz.toFixed(1)}) 0 conflicts (${gapStr})`
      );
    }

    let allSeedsResults = null;
    if (parsed.allSeeds) {
      console.log('  --- All CASES Station 3D Audit ---');
      allSeedsResults = runAllSeedsStationMeshAudit({ includeWardComplexes: parsed.includeWardComplexes });
      for (const s of allSeedsResults) {
        const conf = s.audit.conflictingStations.map(x => `${x.stationId}[${x.hitPartTypes.join('+')}:${x.totalIntersectingTriPairs}]`).join(', ') || 'none';
        const ctrl = s.audit.cleanControlStations.map(x => x.stationId).join(', ') || 'none';
        console.log(
          `    seed=${s.seed} (${s.policy}/${s.preset}): terms=${s.audit.terminalCount} conflicting=${s.audit.conflictingStations.length} (${conf}) cleanControls=${s.audit.cleanControlStations.length} (${ctrl})`
        );
      }
    }

    if (parsed.jsonPath) {
      mkdirSync(dirname(parsed.jsonPath), { recursive: true });
      writeFileSync(
        parsed.jsonPath,
        JSON.stringify({ ...res, allSeedsResults }, null, 2) + '\n',
        'utf8'
      );
      console.log(`  json written: ${parsed.jsonPath}`);
    }
  } catch (err) {
    console.error(`[audit-mesh] ERROR: ${err.message}`);
    process.exit(1);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}
