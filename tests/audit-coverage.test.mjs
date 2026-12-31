import test from 'node:test';
import assert from 'node:assert/strict';
import { runAllStationsCoverage, computeChunksForObb } from '../scripts/audit/coverage.mjs';
import { buildStationObb } from '../scripts/audit/footprints.mjs';

test('oblique terminal spanning 4 chunks is counted once and catches diagonal corner conflict', () => {
  // Chunk size 100m, origin (0,0) is exact 4-chunk corner: (-1,-1), (-1,0), (0,-1), (0,0)
  const stations = [
    { id: 'st_corner', name: 'CornerHub', x: 0, z: 0, tier: '特等枢纽' },
    { id: 'st_missing_struct', name: 'EmptyStop', x: 300, z: 300, tier: '二等站' }
  ];
  const stationStructures = [
    // Oblique side terminal centered right at 4-chunk junction (0,0)
    { kind: 'terminal', stationId: 'st_corner', x: 0, z: 0, w: 30, d: 80, h: 24, angle: Math.PI / 4 },
    // Complex with missing arms (must be reported in missingDataParts)
    { kind: 'station_complex', stationId: 'st_corner', x: 0, z: 0, isMain: true, arms: [] }
  ];

  // Verify OBB touches all 4 chunks around origin
  const obb = buildStationObb(stationStructures[0]);
  const touched = computeChunksForObb(obb, 10, 100).map(c => c.key).sort();
  assert.deepEqual(touched, ['-1,-1', '-1,0', '0,-1', '0,0']);

  // Place two overlapping buildings across the diagonal chunks (-1,-1) and (0,0)
  const fakeChunks = {
    '-1,-1': [{ source: 'chunk', sourceIndex: 0, chunkKey: '-1,-1', building: { x: -4, z: -4, w: 20, d: 20, angle: 0, shape: 'diag_a' } }],
    '0,0': [{ source: 'chunk', sourceIndex: 0, chunkKey: '0,0', building: { x: 4, z: 4, w: 20, d: 20, angle: 0, shape: 'diag_b' } }],
    '-1,0': [],
    '0,-1': []
  };

  const cov = runAllStationsCoverage({
    stations,
    wardStations: [],
    stationStructures,
    urbanData: {},
    chunkCollector: (_ud, cx, cz) => ({
      buildings: fakeChunks[`${cx},${cz}`] || [],
      counts: { excludedPiers: 0 }
    }),
    haloM: 10,
    chunkSizeM: 100,
    includeStationPartsInOverlap: true
  });

  // Terminal part counted exactly once even though it spans 4 chunks
  assert.equal(cov.counts.terminals, 1);
  assert.equal(cov.counts.stationParts, 1);
  assert.deepEqual(cov.generatedChunks.sort(), ['-1,-1', '-1,0', '0,-1', '0,0']);

  // Missing complex arms reported as missingData, and st_missing_struct recorded in stationsWithoutStructures
  assert.equal(cov.missingDataParts.length, 1);
  assert.equal(cov.missingDataParts[0].reason, 'MISSING_COMPLEX_ARMS');
  assert.equal(cov.stationsWithoutStructures.length, 1);
  assert.equal(cov.stationsWithoutStructures[0].id, 'st_missing_struct');

  // Diagonal chunk conflict (diag_a in -1,-1 vs diag_b in 0,0) MUST be caught and counted once
  const diagHit = cov.overlapResult.overlaps.find(o => {
    const sa = (o.a.building || o.a).shape;
    const sb = (o.b.building || o.b).shape;
    return (sa === 'diag_a' && sb === 'diag_b') || (sa === 'diag_b' && sb === 'diag_a');
  });
  assert.ok(diagHit, 'expected diagonal cross-chunk overlap between (-1,-1) and (0,0)');
  assert.ok(Math.abs(diagHit.areaM2 - 144) < 1e-6, `expected 12x12=144m2 overlap, got ${diagHit.areaM2}`);

  // Coverage by station type includes both main_hub, main_station, and side_terminal
  assert.equal(cov.coverageByStationType.main_hub.logicalStations, 1);
  assert.equal(cov.coverageByStationType.main_station.withoutStructures, 1);
  assert.equal(cov.coverageByStationType.side_terminal.parts, 1);
});

test('separates generated, missingData, outOfBounds, and unscanned chunks', () => {
  const stations = [{ id: 'st_edge', name: 'Edge', x: 95, z: 0, tier: '一等干线站' }];
  const stationStructures = [
    { kind: 'terminal', stationId: 'st_edge', x: 95, z: 0, w: 20, d: 20, angle: 0 }
  ];
  const cov = runAllStationsCoverage({
    stations,
    wardStations: [],
    stationStructures,
    urbanData: {},
    chunkCollector: (_ud, cx, cz) => {
      if (cx === 0 && cz === -1) return null; // missing data
      return { buildings: [], counts: { excludedPiers: 0 } };
    },
    haloM: 20,
    chunkSizeM: 100,
    worldBounds: { minX: -100, maxX: 100, minZ: -100, maxZ: 100 },
    skipChunkKeys: new Set(['0,0'])
  });

  assert.ok(cov.outOfBoundsChunks.includes('1,0'));
  assert.ok(cov.unscannedChunks.includes('0,0'));
  assert.ok(cov.missingDataChunks.includes('0,-1'));
  assert.ok(cov.totals.outOfBounds >= 1);
  assert.equal(cov.totals.unscanned, 1);
  assert.equal(cov.totals.missingData, 1);
});
