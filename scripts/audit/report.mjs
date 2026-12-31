import { execSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const REPORT_SCHEMA_VERSION = 1;

export function getGitVersionShort() {
  try {
    return execSync('git rev-parse --short HEAD', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return 'unknown';
  }
}

function fmtNum(v, digits = 3) {
  return Number.isFinite(v) ? Number(v).toFixed(digits) : 'NaN';
}

/**
 * Deterministic key for legacy building/structure records before stable IDs exist.
 * Combines source, plot/chunk/station, prototype/shape, and rounded geometry.
 */
export function buildStableObjectKey(entry) {
  if (!entry) return 'unknown:null';
  if (entry.stableKey) return entry.stableKey;
  if (entry.partId) return entry.partId;
  const b = entry.building || entry;
  const source = entry.source || 'unknown';
  const scope = entry.chunkKey || (b.stationId ? `station:${b.stationId}` : 'world');
  const plot = b.plotId ?? b.blockId ?? b.districtId ?? 'none';
  const proto = b.shape || b.kind || b.category || 'unknown';
  return `${source}|${scope}|plot:${plot}|${proto}|x:${fmtNum(b.x, 3)},z:${fmtNum(b.z, 3)}|w:${fmtNum(b.w, 3)},d:${fmtNum(b.d, 3)},a:${fmtNum(b.angle || 0, 4)}`;
}

/**
 * Assigns stable keys and explicitly records any duplicate keys found.
 */
export function assignStableKeys(entries) {
  const seen = new Map();
  const duplicateKeys = [];
  const keyed = entries.map((entry, idx) => {
    const baseKey = buildStableObjectKey(entry);
    const count = (seen.get(baseKey) || 0) + 1;
    seen.set(baseKey, count);
    if (count === 2) {
      duplicateKeys.push({ key: baseKey, count: 2 });
    } else if (count > 2) {
      const rec = duplicateKeys.find(d => d.key === baseKey);
      if (rec) rec.count = count;
    }
    const key = count === 1 ? baseKey : `${baseKey}#dup${count}`;
    return {
      ...entry,
      stableKey: key,
      baseStableKey: baseKey,
      _inputOrder: idx
    };
  });
  return { keyed, duplicateKeys };
}

function summarizeParticipant(entry) {
  const raw = entry.building || entry;
  return {
    key: entry.stableKey || buildStableObjectKey(entry),
    source: entry.source || 'unknown',
    chunkKey: entry.chunkKey ?? null,
    stationId: entry.stationId ?? raw.stationId ?? null,
    partKind: entry.partKind ?? raw.kind ?? 'building',
    shape: raw.shape ?? raw.kind ?? null,
    category: raw.category ?? null,
    x: raw.x,
    z: raw.z,
    w: raw.w,
    d: raw.d,
    h: raw.h ?? null,
    angle: raw.angle || 0
  };
}

export function buildAuditReport({
  version = getGitVersionShort(),
  params = {},
  scanScope = {},
  counts = {},
  overlapResult = null,
  duplicateKeys = [],
  uncoveredItems = [],
  coverage = null,
  generatedAt = new Date().toISOString(),
  durationMs = 0,
  aborted = false,
  error = null
}) {
  const scannedCount = overlapResult ? overlapResult.scannedCount : (counts.totalBuildings ?? 0);
  const incompleteReasons = [];

  if (aborted) incompleteReasons.push('ABORTED');
  if (error) incompleteReasons.push('EXECUTION_ERROR');
  if (scannedCount === 0) incompleteReasons.push('ZERO_SCANNED_OBJECTS');
  if (coverage && coverage.totals && coverage.totals.unscanned > 0) {
    incompleteReasons.push('UNSCANNED_CHUNKS_PRESENT');
  }

  const complete = incompleteReasons.length === 0;

  const overlaps = (overlapResult?.overlaps || []).map(ov => {
    const pA = summarizeParticipant(ov.a);
    const pB = summarizeParticipant(ov.b);
    const [first, second] = pA.key <= pB.key ? [pA, pB] : [pB, pA];
    return {
      pairKey: `${first.key} <> ${second.key}`,
      a: first,
      b: second,
      satDepthM: Number(ov.satDepthM.toFixed(6)),
      areaM2: Number(ov.areaM2.toFixed(6)),
      exceedsAreaThreshold: Boolean(ov.exceedsAreaThreshold),
      intersectionPolygon: (ov.intersectionPolygon || []).map(pt => [
        Number(pt[0].toFixed(4)),
        Number(pt[1].toFixed(4))
      ])
    };
  });

  overlaps.sort((p, q) => (q.areaM2 - p.areaM2) || (q.satDepthM - p.satDepthM) || p.pairKey.localeCompare(q.pairKey));

  return {
    schemaVersion: REPORT_SCHEMA_VERSION,
    version,
    generatedAt,
    durationMs,
    complete,
    incompleteReasons,
    error: error ? { message: String(error.message || error) } : null,
    params,
    scanScope,
    summary: {
      scannedCount,
      globalBuildings: counts.globalBuildings ?? 0,
      localBuildings: counts.localBuildings ?? 0,
      excludedPiers: counts.excludedPiers ?? 0,
      terminals: counts.terminals ?? 0,
      stationComplexes: counts.stationComplexes ?? 0,
      candidatePairs: overlapResult?.candidatePairs ?? 0,
      satDepthThresholdM: overlapResult?.satDepthThresholdM ?? 1e-6,
      areaThresholdM2: overlapResult?.areaThresholdM2 ?? 0.01,
      satOverlapCount: overlapResult?.satOverlapCount ?? 0,
      areaExceedCount: overlapResult?.areaExceedCount ?? 0,
      maxAreaM2: overlapResult ? Number(overlapResult.maxAreaM2.toFixed(6)) : 0,
      duplicateKeyCount: duplicateKeys.length
    },
    duplicateKeys,
    overlaps,
    uncoveredItems,
    coverage
  };
}

export function stripReportTiming(report) {
  const clone = structuredClone(report);
  delete clone.generatedAt;
  delete clone.durationMs;
  return clone;
}

/**
 * Exit code convention:
 * - Incomplete report (zero scan, error, abort): exit 2 (even in report-only mode).
 * - Strict mode (--strict): exit 1 if any SAT overlap or duplicate key found, else 0.
 * - Report-only mode (default): exit 0 when report is complete.
 */
export function resolveExitCode(report, { strict = false } = {}) {
  if (!report || !report.complete) return 2;
  if (strict) {
    if ((report.summary?.satOverlapCount || 0) > 0) return 1;
    if ((report.duplicateKeys?.length || 0) > 0) return 1;
  }
  return 0;
}

export function writeAuditReport(filePath, report) {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, JSON.stringify(report, null, 2) + '\n', 'utf8');
}
