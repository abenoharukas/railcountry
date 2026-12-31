import { WORLD_DEFAULTS, collectChunkBuildings, getChunkBounds } from './world.mjs';
import { buildStationObb, buildBuildingObb, findFootprintOverlaps } from './footprints.mjs';
import { assignStableKeys } from './report.mjs';

export const DEFAULT_STATION_HALO_M = 60;

export function classifyStationStructureType(structure, stationLookup) {
  if (!structure) return 'unknown';
  if (structure.kind === 'terminal') return 'side_terminal';
  if (structure.kind === 'station_complex') {
    if (structure.isSubwayEntrance) return 'subway_entrance';
    const st = stationLookup?.get(structure.stationId);
    if (structure.isMain) {
      if (st?.tier === '特等枢纽') return 'main_hub';
      if (st?.tier === '一等干线站') return 'main_major';
      return 'main_station';
    }
    const wardTier = structure.tier || st?.tier;
    if (wardTier) return `ward_${wardTier}`;
    return 'ward_station';
  }
  return structure.kind || 'unknown';
}

export function extractStationParts(stations = [], wardStations = [], stationStructures = []) {
  const allLogicalStations = [
    ...stations.map(s => ({
      id: s.id,
      name: s.name,
      x: s.x,
      z: s.z,
      stationType: s.tier === '特等枢纽' ? 'main_hub' : s.tier === '一等干线站' ? 'main_major' : 'main_station',
      isMain: true
    })),
    ...wardStations.map(s => ({
      id: s.id,
      name: s.name,
      x: s.x,
      z: s.z,
      stationType: s.tier ? `ward_${s.tier}` : 'ward_station',
      isMain: false
    }))
  ];

  const stationLookup = new Map();
  for (const st of stations) stationLookup.set(st.id, st);
  for (const ws of wardStations) {
    if (!stationLookup.has(ws.id)) stationLookup.set(ws.id, ws);
  }

  const seenStationIds = new Set();
  const parts = [];
  const missingDataParts = [];
  const countsByType = {};

  const bumpType = (type, field) => {
    if (!countsByType[type]) {
      countsByType[type] = { structures: 0, parts: 0, missingData: 0 };
    }
    countsByType[type][field]++;
  };

  for (let i = 0; i < stationStructures.length; i++) {
    const s = stationStructures[i];
    if (!s) continue;
    const stationId = s.stationId ?? `anon_${i}`;
    seenStationIds.add(stationId);
    const type = classifyStationStructureType(s, stationLookup);
    bumpType(type, 'structures');

    if (s.kind === 'terminal') {
      if (!Number.isFinite(s.x) || !Number.isFinite(s.z) || !Number.isFinite(s.w) || !Number.isFinite(s.d)) {
        missingDataParts.push({ stationId, sourceIndex: i, kind: 'terminal', reason: 'INVALID_TERMINAL_GEOMETRY' });
        bumpType(type, 'missingData');
        continue;
      }
      const obb = buildStationObb(s);
      parts.push({
        partId: `station:${stationId}:terminal:${i}`,
        stableKey: `station:${stationId}:terminal:${i}`,
        stationId,
        stationType: type,
        partKind: 'terminal',
        source: 'station_structure',
        sourceIndex: i,
        building: { x: s.x, z: s.z, w: s.w, d: s.d, h: s.h ?? null, angle: s.angle || 0, kind: 'terminal', stationId },
        obb
      });
      bumpType(type, 'parts');
      continue;
    }

    if (s.kind === 'station_complex') {
      const arms = Array.isArray(s.arms) ? s.arms : [];
      if (arms.length === 0) {
        missingDataParts.push({
          stationId,
          sourceIndex: i,
          kind: 'station_complex',
          stationType: type,
          reason: 'MISSING_COMPLEX_ARMS'
        });
        bumpType(type, 'missingData');
        continue;
      }
      for (let ai = 0; ai < arms.length; ai++) {
        const arm = arms[ai];
        if (!arm || !Number.isFinite(arm.angle) || !Number.isFinite(arm.widthM) || !Number.isFinite(arm.lenM)) {
          missingDataParts.push({
            stationId,
            sourceIndex: i,
            armIndex: ai,
            kind: 'station_complex_arm',
            stationType: type,
            reason: 'INVALID_ARM_GEOMETRY'
          });
          bumpType(type, 'missingData');
          continue;
        }
        const ux = Math.sin(arm.angle);
        const uz = Math.cos(arm.angle);
        const boxLenM = arm.isElevated
          ? arm.lenM
          : Math.max(arm.lenM, arm.isIntercity ? 92 : s.tier === 'tram_stop' ? 23 : 40);
        const cxArm = s.x + ux * (boxLenM * 0.5);
        const czArm = s.z + uz * (boxLenM * 0.5);
        const rawArm = {
          x: cxArm,
          z: czArm,
          w: arm.widthM,
          d: boxLenM,
          h: null,
          angle: arm.angle,
          kind: 'station_complex_arm',
          stationId
        };
        const obb = buildStationObb(rawArm);
        parts.push({
          partId: `station:${stationId}:complex:${i}:arm:${ai}`,
          stableKey: `station:${stationId}:complex:${i}:arm:${ai}`,
          stationId,
          stationType: type,
          partKind: 'station_complex_arm',
          armIndex: ai,
          source: 'station_structure',
          sourceIndex: i,
          building: rawArm,
          obb
        });
        bumpType(type, 'parts');
      }
    }
  }

  const stationsWithoutStructures = allLogicalStations.filter(st => !seenStationIds.has(st.id));

  return {
    allLogicalStations,
    parts,
    missingDataParts,
    stationsWithoutStructures,
    countsByType
  };
}

/**
 * Computes all chunks touched by an OBB expanded by haloM.
 */
export function computeChunksForObb(obb, haloM = DEFAULT_STATION_HALO_M, chunkSizeM = WORLD_DEFAULTS.chunkSizeM) {
  const minX = obb.minX - haloM;
  const maxX = obb.maxX + haloM;
  const minZ = obb.minZ - haloM;
  const maxZ = obb.maxZ + haloM;
  const cx0 = Math.floor(minX / chunkSizeM);
  const cx1 = Math.floor(maxX / chunkSizeM);
  const cz0 = Math.floor(minZ / chunkSizeM);
  const cz1 = Math.floor(maxZ / chunkSizeM);
  const chunks = [];
  for (let cx = cx0; cx <= cx1; cx++) {
    for (let cz = cz0; cz <= cz1; cz++) {
      chunks.push({ cx, cz, key: `${cx},${cz}` });
    }
  }
  return chunks;
}

export function isChunkInWorldBounds(cx, cz, chunkSizeM, worldBounds) {
  if (!worldBounds) return true;
  const b = getChunkBounds(cx, cz, chunkSizeM);
  return !(b.maxX <= worldBounds.minX || b.minX >= worldBounds.maxX || b.maxZ <= worldBounds.minZ || b.minZ >= worldBounds.maxZ);
}

/**
 * Runs multi-chunk station coverage audit:
 * - Collects all station structures & arms (keeping stationsWithoutStructures)
 * - Expands each part OBB by haloM to collect neighbor chunks
 * - Deduplicates chunks, station parts, and buildings across chunk boundaries
 * - Tracks generated, missingData, outOfBounds, unscanned explicitly
 */
export function runAllStationsCoverage({
  stations = [],
  wardStations = [],
  stationStructures = [],
  urbanData = null,
  chunkCollector = collectChunkBuildings,
  haloM = DEFAULT_STATION_HALO_M,
  chunkSizeM = WORLD_DEFAULTS.chunkSizeM,
  worldBounds = null,
  skipChunkKeys = null,
  includeStationPartsInOverlap = false
}) {
  const extracted = extractStationParts(stations, wardStations, stationStructures);
  const touchedChunkMap = new Map();

  for (const part of extracted.parts) {
    const chunks = computeChunksForObb(part.obb, haloM, chunkSizeM);
    part.touchedChunks = chunks.map(c => c.key);
    for (const c of chunks) {
      if (!touchedChunkMap.has(c.key)) {
        touchedChunkMap.set(c.key, { ...c, stationIds: new Set(), partIds: new Set() });
      }
      const entry = touchedChunkMap.get(c.key);
      entry.stationIds.add(part.stationId);
      entry.partIds.add(part.partId);
    }
  }

  const sortedChunks = [...touchedChunkMap.values()].sort((a, b) => (a.cx - b.cx) || (a.cz - b.cz));
  const generatedChunks = [];
  const missingDataChunks = [];
  const outOfBoundsChunks = [];
  const unscannedChunks = [];

  const dedupedBuildings = [];
  const seenGlobalIndices = new Set();
  const seenChunkBuildingKeys = new Set();

  let globalBuildings = 0;
  let localBuildings = 0;
  let excludedPiers = 0;

  for (const ch of sortedChunks) {
    if (!isChunkInWorldBounds(ch.cx, ch.cz, chunkSizeM, worldBounds)) {
      outOfBoundsChunks.push(ch.key);
      continue;
    }
    if (skipChunkKeys && skipChunkKeys.has(ch.key)) {
      unscannedChunks.push(ch.key);
      continue;
    }
    if (!urbanData) {
      missingDataChunks.push(ch.key);
      continue;
    }
    const sample = chunkCollector(urbanData, ch.cx, ch.cz, chunkSizeM);
    if (!sample || !Array.isArray(sample.buildings)) {
      missingDataChunks.push(ch.key);
      continue;
    }
    generatedChunks.push(ch.key);
    excludedPiers += sample.counts?.excludedPiers || 0;

    for (const entry of sample.buildings) {
      if (entry.source === 'global') {
        const gid = entry.sourceIndex;
        if (seenGlobalIndices.has(gid)) continue;
        seenGlobalIndices.add(gid);
        dedupedBuildings.push(entry);
        globalBuildings++;
      } else {
        const ck = `${entry.chunkKey}:${entry.sourceIndex}`;
        if (seenChunkBuildingKeys.has(ck)) continue;
        seenChunkBuildingKeys.add(ck);
        dedupedBuildings.push(entry);
        localBuildings++;
      }
    }
  }

  const { keyed: keyedBuildings, duplicateKeys } = assignStableKeys(dedupedBuildings);
  const scanEntries = includeStationPartsInOverlap
    ? [...keyedBuildings, ...extracted.parts]
    : keyedBuildings;

  const overlapResult = findFootprintOverlaps(scanEntries, {
    satDepthThresholdM: 1e-6,
    areaThresholdM2: 0.01,
    buildObb: (raw) => (raw.kind === 'terminal' || raw.kind === 'station_complex_arm')
      ? buildStationObb(raw)
      : buildBuildingObb(raw)
  });

  // Coverage stats per station type
  const coverageByStationType = {};
  for (const st of extracted.allLogicalStations) {
    if (!coverageByStationType[st.stationType]) {
      coverageByStationType[st.stationType] = { logicalStations: 0, withStructures: 0, withoutStructures: 0, structures: 0, parts: 0, missingData: 0 };
    }
    coverageByStationType[st.stationType].logicalStations++;
  }
  const missingIdSet = new Set(extracted.stationsWithoutStructures.map(s => s.id));
  for (const st of extracted.allLogicalStations) {
    if (missingIdSet.has(st.id)) {
      coverageByStationType[st.stationType].withoutStructures++;
    } else {
      coverageByStationType[st.stationType].withStructures++;
    }
  }
  for (const [type, stats] of Object.entries(extracted.countsByType)) {
    if (!coverageByStationType[type]) {
      coverageByStationType[type] = { logicalStations: 0, withStructures: 0, withoutStructures: 0, structures: 0, parts: 0, missingData: 0 };
    }
    coverageByStationType[type].structures += stats.structures;
    coverageByStationType[type].parts += stats.parts;
    coverageByStationType[type].missingData += stats.missingData;
  }

  return {
    haloM,
    chunkSizeM,
    touchedChunks: sortedChunks.map(c => c.key),
    generatedChunks,
    missingDataChunks,
    outOfBoundsChunks,
    unscannedChunks,
    totals: {
      generated: generatedChunks.length,
      missingData: missingDataChunks.length + extracted.missingDataParts.length,
      outOfBounds: outOfBoundsChunks.length,
      unscanned: unscannedChunks.length
    },
    counts: {
      totalBuildings: keyedBuildings.length,
      globalBuildings,
      localBuildings,
      excludedPiers,
      terminals: extracted.parts.filter(p => p.partKind === 'terminal').length,
      stationComplexes: stationStructures.filter(s => s?.kind === 'station_complex').length,
      stationParts: extracted.parts.length,
      stationsWithoutStructures: extracted.stationsWithoutStructures.length
    },
    coverageByStationType,
    stationsWithoutStructures: extracted.stationsWithoutStructures,
    missingDataParts: extracted.missingDataParts,
    parts: extracted.parts,
    duplicateKeys,
    overlapResult
  };
}
