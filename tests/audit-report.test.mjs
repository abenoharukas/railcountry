import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { findFootprintOverlaps } from '../scripts/audit/footprints.mjs';
import {
  assignStableKeys,
  buildAuditReport,
  stripReportTiming,
  resolveExitCode
} from '../scripts/audit/report.mjs';

test('report marks zero-scan and aborted runs as incomplete and returns non-zero exit code', () => {
  const zeroScan = buildAuditReport({
    version: 'test',
    counts: { totalBuildings: 0 },
    overlapResult: findFootprintOverlaps([]),
    uncoveredItems: []
  });
  assert.equal(zeroScan.complete, false);
  assert.ok(zeroScan.incompleteReasons.includes('ZERO_SCANNED_OBJECTS'));
  assert.equal(resolveExitCode(zeroScan, { strict: false }), 2);
  assert.equal(resolveExitCode(zeroScan, { strict: true }), 2);

  const errored = buildAuditReport({
    version: 'test',
    aborted: true,
    error: new Error('boom')
  });
  assert.equal(errored.complete, false);
  assert.ok(errored.incompleteReasons.includes('ABORTED'));
  assert.ok(errored.incompleteReasons.includes('EXECUTION_ERROR'));
  assert.equal(resolveExitCode(errored, { strict: false }), 2);
});

test('20m squares offset by 19m produce exact 1 m^2 overlap and distinct report-only vs strict exit codes', () => {
  const entries = [
    { source: 'chunk', chunkKey: '0,0', building: { x: 0, z: 0, w: 20, d: 20, h: 12, angle: 0, shape: 'box_a' } },
    { source: 'chunk', chunkKey: '0,0', building: { x: 19, z: 19, w: 20, d: 20, h: 12, angle: 0, shape: 'box_b' } }
  ];
  const { keyed, duplicateKeys } = assignStableKeys(entries);
  const ov = findFootprintOverlaps(keyed);
  const report = buildAuditReport({
    version: 'test',
    counts: { totalBuildings: keyed.length, localBuildings: keyed.length },
    overlapResult: ov,
    duplicateKeys
  });

  assert.equal(report.complete, true);
  assert.equal(report.summary.satOverlapCount, 1);
  assert.equal(report.summary.areaExceedCount, 1);
  assert.ok(Math.abs(report.overlaps[0].areaM2 - 1.0) < 1e-6);
  assert.equal(report.overlaps[0].intersectionPolygon.length, 4);
  assert.equal(resolveExitCode(report, { strict: false }), 0);
  assert.equal(resolveExitCode(report, { strict: true }), 1);
});

test('duplicate keys are explicitly detected and flagged in strict mode', () => {
  const dup = { source: 'chunk', chunkKey: '0,0', building: { x: 10, z: 20, w: 10, d: 10, angle: 0, shape: 'dup_box' } };
  const { keyed, duplicateKeys } = assignStableKeys([dup, dup]);
  assert.equal(duplicateKeys.length, 1);
  assert.equal(duplicateKeys[0].count, 2);
  assert.notEqual(keyed[0].stableKey, keyed[1].stableKey);
});

test('stripReportTiming produces identical output across different timestamps/durations', () => {
  const entries = [
    { source: 'chunk', chunkKey: '0,0', building: { x: 0, z: 0, w: 10, d: 10, angle: 0, shape: 'a' } }
  ];
  const { keyed } = assignStableKeys(entries);
  const ov = findFootprintOverlaps(keyed);
  const r1 = buildAuditReport({ version: 'abc', overlapResult: ov, generatedAt: '2026-01-01T00:00:00Z', durationMs: 100 });
  const r2 = buildAuditReport({ version: 'abc', overlapResult: ov, generatedAt: '2026-12-31T23:59:59Z', durationMs: 999 });
  assert.deepEqual(stripReportTiming(r1), stripReportTiming(r2));
});

test('compact Harumi max-overlap fixture reproduces ~4.5994 m^2 overlap', () => {
  const fixturePath = resolve(process.cwd(), 'tests/fixtures/scene/harumi-max-overlap-pair.json');
  const fixture = JSON.parse(readFileSync(fixturePath, 'utf8'));
  const { keyed } = assignStableKeys(fixture.buildings);
  const ov = findFootprintOverlaps(keyed);
  assert.equal(ov.satOverlapCount, 1);
  assert.equal(ov.areaExceedCount, 1);
  assert.ok(Math.abs(ov.maxAreaM2 - fixture.expectedBaseline.areaM2) < 1e-3);
});
