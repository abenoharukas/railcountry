import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CASES,
  getAuditCaseBySeed,
  parseChunkArg,
  isPointInHalfOpenChunk,
  getChunkBounds
} from '../scripts/audit/world.mjs';
import { parseAuditCliArgs } from '../scripts/audit-scene.mjs';

test('CASES exposes all 6 audit configurations without side effects', () => {
  assert.equal(CASES.length, 6);
  assert.deepEqual(
    CASES.map(c => c.seed),
    [202618, 100001, 333333, 555555, 777777, 888888]
  );
});

test('getAuditCaseBySeed accepts valid seeds and rejects unknown/invalid ones', () => {
  const c = getAuditCaseBySeed('202618');
  assert.equal(c.seed, 202618);
  assert.equal(c.preset, 'bay_mountain');
  assert.throws(() => getAuditCaseBySeed('999999'), /Unknown seed/);
  assert.throws(() => getAuditCaseBySeed('abc'), /Invalid --seed/);
});

test('parseChunkArg validates integer coordinate pairs', () => {
  assert.deepEqual(parseChunkArg('2,-2'), { cx: 2, cz: -2 });
  assert.deepEqual(parseChunkArg('0,0'), { cx: 0, cz: 0 });
  assert.throws(() => parseChunkArg('2.5,-2'), /Invalid --chunk/);
  assert.throws(() => parseChunkArg('2'), /Invalid --chunk/);
  assert.throws(() => parseChunkArg('2,-2,0'), /Invalid --chunk/);
});

test('half-open chunk inclusion excludes maxX and maxZ boundaries', () => {
  const bounds = getChunkBounds(2, -2, 5000);
  assert.equal(isPointInHalfOpenChunk(10000, -10000, bounds), true);
  assert.equal(isPointInHalfOpenChunk(14999.999, -5000.001, bounds), true);
  assert.equal(isPointInHalfOpenChunk(15000, -10000, bounds), false);
  assert.equal(isPointInHalfOpenChunk(10000, -5000, bounds), false);
});

test('parseAuditCliArgs validates required arguments', () => {
  const parsed = parseAuditCliArgs(['--seed', '202618', '--chunk', '2,-2']);
  assert.equal(parsed.auditCase.seed, 202618);
  assert.deepEqual(parsed.chunk, { cx: 2, cz: -2 });
  assert.throws(() => parseAuditCliArgs(['--seed', '202618']), /Missing required argument --chunk/);
  assert.throws(() => parseAuditCliArgs(['--chunk', '2,-2']), /Missing required argument --seed/);
});
