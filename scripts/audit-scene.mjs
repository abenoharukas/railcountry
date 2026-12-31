import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import {
  WORLD_DEFAULTS,
  createAuditWorld,
  generateAuditUrbanData,
  getAuditCaseBySeed,
  parseChunkArg,
  collectChunkBuildings
} from './audit/world.mjs';
import { findFootprintOverlaps } from './audit/footprints.mjs';
import {
  assignStableKeys,
  buildAuditReport,
  getGitVersionShort,
  resolveExitCode,
  writeAuditReport
} from './audit/report.mjs';
import { DEFAULT_STATION_HALO_M, runAllStationsCoverage } from './audit/coverage.mjs';

export function parseAuditCliArgs(argv) {
  let rawSeed = null;
  let rawChunk = null;
  let allStations = false;
  let jsonPath = null;
  let strict = false;
  let includeStationParts = false;
  let chunkSizeM = WORLD_DEFAULTS.chunkSizeM;
  let haloM = DEFAULT_STATION_HALO_M;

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
    } else if (arg === '--all-stations') {
      allStations = true;
    } else if (arg === '--json') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --json.');
      jsonPath = argv[++i];
    } else if (arg.startsWith('--json=')) {
      jsonPath = arg.slice('--json='.length);
    } else if (arg === '--strict') {
      strict = true;
    } else if (arg === '--include-station-parts') {
      includeStationParts = true;
    } else if (arg === '--chunk-size') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --chunk-size.');
      chunkSizeM = Number(argv[++i]);
      if (!Number.isFinite(chunkSizeM) || chunkSizeM <= 0) {
        throw new Error(`Invalid --chunk-size value "${argv[i]}".`);
      }
    } else if (arg === '--halo') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --halo.');
      haloM = Number(argv[++i]);
      if (!Number.isFinite(haloM) || haloM < 0) {
        throw new Error(`Invalid --halo value "${argv[i]}".`);
      }
    } else {
      throw new Error(`Unknown CLI argument: "${arg}".`);
    }
  }

  if (rawSeed === null) {
    throw new Error('Missing required argument --seed <seed>.');
  }
  if (!allStations && rawChunk === null) {
    throw new Error('Missing required argument --chunk <cx>,<cz> (or pass --all-stations).');
  }
  if (allStations && rawChunk !== null) {
    throw new Error('Cannot combine --chunk with --all-stations.');
  }

  const auditCase = getAuditCaseBySeed(rawSeed);
  const chunk = rawChunk !== null ? parseChunkArg(rawChunk) : null;
  return {
    auditCase,
    chunk,
    allStations,
    jsonPath,
    strict,
    includeStationParts,
    chunkSizeM,
    haloM
  };
}

export function runChunkAudit({ auditCase, chunk, chunkSizeM = WORLD_DEFAULTS.chunkSizeM, strict = false }) {
  const t0 = performance.now();
  const world = createAuditWorld(auditCase, { includeUrban: false });
  const urbanData = generateAuditUrbanData(world);
  const sample = collectChunkBuildings(urbanData, chunk.cx, chunk.cz, chunkSizeM);
  const { keyed, duplicateKeys } = assignStableKeys(sample.buildings);
  const overlapResult = findFootprintOverlaps(keyed, {
    satDepthThresholdM: 1e-6,
    areaThresholdM2: 0.01
  });
  const stationsInChunk = world.stations.filter(
    s => s.x >= sample.bounds.minX && s.x < sample.bounds.maxX && s.z >= sample.bounds.minZ && s.z < sample.bounds.maxZ
  );
  const durationMs = Math.round(performance.now() - t0);

  const report = buildAuditReport({
    version: getGitVersionShort(),
    params: {
      mode: 'chunk',
      seed: world.cfg.seed,
      policy: world.cfg.policy,
      preset: world.cfg.preset,
      chunk: { cx: chunk.cx, cz: chunk.cz },
      chunkSizeM,
      strict
    },
    scanScope: {
      mode: 'single_chunk',
      chunks: [sample.chunkKey],
      bounds: sample.bounds,
      stationsInChunk: stationsInChunk.map(s => ({ id: s.id, name: s.name, x: s.x, z: s.z, tier: s.tier }))
    },
    counts: sample.counts,
    overlapResult,
    duplicateKeys,
    uncoveredItems: [
      'neighbor_chunks_not_scanned_in_single_chunk_mode',
      'station_structures_excluded_from_building_building_overlap',
      '3d_mesh_overhangs_and_vertical_clearance_not_checked'
    ],
    durationMs
  });

  return {
    cfg: world.cfg,
    defaults: world.defaults,
    chunk: sample.bounds,
    stationsInChunk: stationsInChunk.map(s => ({ id: s.id, name: s.name, x: s.x, z: s.z, tier: s.tier })),
    sample,
    overlapResult,
    report
  };
}

export function runAllStationsAudit({
  auditCase,
  chunkSizeM = WORLD_DEFAULTS.chunkSizeM,
  haloM = DEFAULT_STATION_HALO_M,
  strict = false,
  includeStationParts = false
}) {
  const t0 = performance.now();
  const world = createAuditWorld(auditCase, { includeUrban: false });
  const urbanData = generateAuditUrbanData(world);
  const halfW = (WORLD_DEFAULTS.widthKm * 1000) * 0.5;
  const halfH = (WORLD_DEFAULTS.heightKm * 1000) * 0.5;
  const worldBounds = { minX: -halfW, maxX: halfW, minZ: -halfH, maxZ: halfH };

  const cov = runAllStationsCoverage({
    stations: world.stations,
    wardStations: world.urbanRailData.wardStations || [],
    stationStructures: urbanData.stationStructures || [],
    urbanData,
    haloM,
    chunkSizeM,
    worldBounds,
    includeStationPartsInOverlap: includeStationParts
  });

  const durationMs = Math.round(performance.now() - t0);
  const uncoveredItems = [
    'non_station_world_chunks_not_scanned',
    '3d_mesh_overhangs_and_vertical_clearance_not_checked'
  ];
  if (!includeStationParts) {
    uncoveredItems.push('station_structure_parts_excluded_from_building_overlap_scan');
  }

  const report = buildAuditReport({
    version: getGitVersionShort(),
    params: {
      mode: 'all_stations',
      seed: world.cfg.seed,
      policy: world.cfg.policy,
      preset: world.cfg.preset,
      chunkSizeM,
      haloM,
      strict,
      includeStationParts
    },
    scanScope: {
      mode: 'all_stations_and_neighbors',
      chunks: cov.generatedChunks,
      touchedChunks: cov.touchedChunks,
      worldBounds
    },
    counts: cov.counts,
    overlapResult: cov.overlapResult,
    duplicateKeys: cov.duplicateKeys,
    uncoveredItems,
    coverage: {
      haloM: cov.haloM,
      chunkSizeM: cov.chunkSizeM,
      totals: cov.totals,
      generatedChunks: cov.generatedChunks,
      missingDataChunks: cov.missingDataChunks,
      outOfBoundsChunks: cov.outOfBoundsChunks,
      unscannedChunks: cov.unscannedChunks,
      coverageByStationType: cov.coverageByStationType,
      stationsWithoutStructures: cov.stationsWithoutStructures,
      missingDataParts: cov.missingDataParts
    },
    durationMs
  });

  return {
    cfg: world.cfg,
    defaults: world.defaults,
    coverage: cov,
    overlapResult: cov.overlapResult,
    report
  };
}

function main(argv = process.argv.slice(2)) {
  let jsonPath = null;
  let strict = false;
  try {
    const parsed = parseAuditCliArgs(argv);
    jsonPath = parsed.jsonPath;
    strict = parsed.strict;

    if (parsed.allStations) {
      const res = runAllStationsAudit(parsed);
      const { report, coverage } = res;
      if (jsonPath) writeAuditReport(jsonPath, report);
      console.log(
        `[audit-scene] mode=all-stations seed=${res.cfg.seed} policy=${res.cfg.policy} preset=${res.cfg.preset} halo=${parsed.haloM}m`
      );
      console.log(
        `  chunks: touched=${coverage.touchedChunks.length} generated=${coverage.totals.generated} missingData=${coverage.totals.missingData} outOfBounds=${coverage.totals.outOfBounds} unscanned=${coverage.totals.unscanned}`
      );
      console.log(
        `  buildings=${coverage.counts.totalBuildings} (global=${coverage.counts.globalBuildings}, local=${coverage.counts.localBuildings}) stationParts=${coverage.counts.stationParts} withoutStructures=${coverage.counts.stationsWithoutStructures}`
      );
      console.log(
        `  overlaps: candidates=${report.summary.candidatePairs}, satDepth>1e-6m=${report.summary.satOverlapCount}, area>0.01m2=${report.summary.areaExceedCount}, maxArea=${report.summary.maxAreaM2.toFixed(4)}m2`
      );
      for (const [type, stats] of Object.entries(coverage.coverageByStationType)) {
        console.log(
          `  stationType[${type}]: logical=${stats.logicalStations} withStruct=${stats.withStructures} withoutStruct=${stats.withoutStructures} structs=${stats.structures} parts=${stats.parts} missingData=${stats.missingData}`
        );
      }
      if (jsonPath) console.log(`  report written: ${jsonPath}`);
      process.exit(resolveExitCode(report, { strict }));
    } else {
      const res = runChunkAudit(parsed);
      const { counts } = res.sample;
      const { report } = res;
      if (jsonPath) writeAuditReport(jsonPath, report);
      console.log(
        `[audit-scene] seed=${res.cfg.seed} policy=${res.cfg.policy} preset=${res.cfg.preset} chunk=(${res.chunk.cx},${res.chunk.cz}) bounds=[${res.chunk.minX},${res.chunk.maxX})x[${res.chunk.minZ},${res.chunk.maxZ})`
      );
      if (res.stationsInChunk.length > 0) {
        console.log(
          `  stations: ${res.stationsInChunk.map(s => `${s.name}(${s.x.toFixed(1)},${s.z.toFixed(1)})`).join(', ')}`
        );
      }
      console.log(
        `  buildings=${counts.totalBuildings} (global=${counts.globalBuildings}, local=${counts.localBuildings}, excludedPiers=${counts.excludedPiers})`
      );
      console.log(
        `  stationStructures(separate): terminals=${counts.terminals}, complexes=${counts.stationComplexes}`
      );
      console.log(
        `  overlaps: candidates=${report.summary.candidatePairs}, satDepth>1e-6m=${report.summary.satOverlapCount}, area>0.01m2=${report.summary.areaExceedCount}, maxArea=${report.summary.maxAreaM2.toFixed(4)}m2`
      );
      if (report.overlaps.length > 0) {
        const top = report.overlaps[0];
        console.log(
          `  maxPair: ${top.a.shape}(${top.a.x.toFixed(3)},${top.a.z.toFixed(3)}) <-> ${top.b.shape}(${top.b.x.toFixed(3)},${top.b.z.toFixed(3)}) area=${top.areaM2.toFixed(4)}m2 satDepth=${top.satDepthM.toFixed(4)}m`
        );
      }
      if (jsonPath) console.log(`  report written: ${jsonPath}`);
      process.exit(resolveExitCode(report, { strict }));
    }
  } catch (err) {
    if (jsonPath) {
      const failReport = buildAuditReport({
        params: { argv },
        aborted: true,
        error: err
      });
      writeAuditReport(jsonPath, failReport);
    }
    console.error(`[audit-scene] ERROR: ${err.message}`);
    process.exit(1);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}
