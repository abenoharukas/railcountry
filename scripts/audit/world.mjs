import { TerrainSystem } from '../../src/core/terrain.js';
import { RailwayAutoPlanner } from '../../src/core/planner.js';
import { UrbanRailPlanner } from '../../src/core/metro.js';
import { applyUrbanViaductsAndGradeSeparation } from '../../src/core/gradeSeparation.js';
import { UrbanWorldGenerator } from '../../src/core/urban.js';

export const WORLD_DEFAULTS = Object.freeze({
  widthKm: 80,
  heightKm: 50,
  mountainScale: 1.0,
  stationCount: 12,
  tunnelPreference: 1.0,
  networkDensity: 'balanced',
  chunkSizeM: 5000
});

export const CASES = Object.freeze([
  Object.freeze({ seed: 202618, policy: 'auto', preset: 'bay_mountain' }),
  Object.freeze({ seed: 100001, policy: 'auto', preset: 'bay_mountain' }),
  Object.freeze({ seed: 333333, policy: 'quad_focus', preset: 'strait_basin' }),
  Object.freeze({ seed: 555555, policy: 'double_focus', preset: 'peninsula_range' }),
  Object.freeze({ seed: 777777, policy: 'single_focus', preset: 'bay_mountain' }),
  Object.freeze({ seed: 888888, policy: 'auto', preset: 'peninsula_range' })
]);

export function getAuditCaseBySeed(rawSeed) {
  const seedStr = String(rawSeed ?? '').trim();
  if (!/^-?\d+$/.test(seedStr)) {
    throw new Error(`Invalid --seed value "${rawSeed}". Expected one of: ${CASES.map(c => c.seed).join(', ')}`);
  }
  const seed = Number(seedStr);
  const found = CASES.find(c => c.seed === seed);
  if (!found) {
    throw new Error(`Unknown seed ${seed}. Known audit seeds: ${CASES.map(c => c.seed).join(', ')}`);
  }
  return found;
}

export function parseChunkArg(rawChunk) {
  const text = String(rawChunk ?? '').trim();
  const m = /^(-?\d+),(-?\d+)$/.exec(text);
  if (!m) {
    throw new Error(`Invalid --chunk value "${rawChunk}". Expected integer pair "<cx>,<cz>" such as "2,-2".`);
  }
  const cx = Number(m[1]);
  const cz = Number(m[2]);
  if (!Number.isSafeInteger(cx) || !Number.isSafeInteger(cz)) {
    throw new Error(`Chunk coordinates out of safe integer range: "${rawChunk}".`);
  }
  return { cx, cz };
}

export function createAuditWorld(cfg, options = {}) {
  const { includeUrban = false } = options;
  const terrain = new TerrainSystem({
    widthKm: WORLD_DEFAULTS.widthKm,
    heightKm: WORLD_DEFAULTS.heightKm,
    seed: cfg.seed,
    preset: cfg.preset,
    mountainScale: WORLD_DEFAULTS.mountainScale
  });
  const planner = new RailwayAutoPlanner(terrain);
  const urbanRailPlanner = new UrbanRailPlanner(terrain);
  const stations = terrain.generateStations(WORLD_DEFAULTS.stationCount);
  const planResult = planner.planNetwork(stations, {
    trackPolicy: cfg.policy,
    tunnelPreference: WORLD_DEFAULTS.tunnelPreference,
    networkDensity: WORLD_DEFAULTS.networkDensity
  });
  const lines = planResult.lines;
  const urbanRailData = urbanRailPlanner.planAllCities(stations, lines);
  applyUrbanViaductsAndGradeSeparation(terrain, stations, lines, urbanRailData);

  const world = {
    cfg: { ...cfg },
    defaults: WORLD_DEFAULTS,
    terrain,
    planner,
    urbanRailPlanner,
    stations,
    planResult,
    lines,
    urbanRailData,
    urbanGen: null,
    urbanData: null
  };

  if (includeUrban) {
    generateAuditUrbanData(world);
  }
  return world;
}

export function generateAuditUrbanData(world) {
  if (world.urbanData) return world.urbanData;
  const urbanGen = new UrbanWorldGenerator(world.terrain);
  const urbanData = urbanGen.generate(world.stations, world.lines, world.urbanRailData);
  world.urbanGen = urbanGen;
  world.urbanData = urbanData;
  return urbanData;
}

export function isPointInHalfOpenChunk(x, z, bounds) {
  return x >= bounds.minX && x < bounds.maxX && z >= bounds.minZ && z < bounds.maxZ;
}

export function getChunkBounds(cx, cz, chunkSizeM = WORLD_DEFAULTS.chunkSizeM) {
  const minX = cx * chunkSizeM;
  const minZ = cz * chunkSizeM;
  return {
    cx,
    cz,
    chunkSizeM,
    minX,
    maxX: minX + chunkSizeM,
    minZ,
    maxZ: minZ + chunkSizeM
  };
}

export function collectChunkBuildings(urbanData, cx, cz, chunkSizeM = WORLD_DEFAULTS.chunkSizeM) {
  const bounds = getChunkBounds(cx, cz, chunkSizeM);
  const chunkKey = `${cx},${cz}`;
  const roadState = urbanData.ensureChunkRoads(cx, cz, chunkSizeM);
  const bldgState = urbanData.ensureChunkBuildingsAndTrees(cx, cz, chunkSizeM);

  const buildings = [];
  let globalCount = 0;
  let localCount = 0;
  let excludedPierCount = 0;
  let outOfBoundsCount = 0;

  const pushFiltered = (list, source) => {
    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      if (!b) continue;
      if (b.category === 'pier') {
        excludedPierCount++;
        continue;
      }
      if (!isPointInHalfOpenChunk(b.x, b.z, bounds)) {
        outOfBoundsCount++;
        continue;
      }
      buildings.push({
        building: b,
        source,
        sourceIndex: i,
        chunkKey: source === 'chunk' ? chunkKey : null
      });
      if (source === 'global') globalCount++;
      else localCount++;
    }
  };

  pushFiltered(urbanData.buildings || [], 'global');
  pushFiltered(bldgState.buildings || [], 'chunk');

  const terminals = [];
  const complexes = [];
  for (let i = 0; i < (urbanData.stationStructures || []).length; i++) {
    const s = urbanData.stationStructures[i];
    if (!s || !isPointInHalfOpenChunk(s.x, s.z, bounds)) continue;
    if (s.kind === 'terminal') {
      terminals.push({ structure: s, sourceIndex: i });
    } else if (s.kind === 'station_complex') {
      complexes.push({ structure: s, sourceIndex: i });
    }
  }

  return {
    cx,
    cz,
    chunkKey,
    chunkSizeM,
    bounds,
    roadState,
    bldgState,
    buildings,
    counts: {
      totalBuildings: buildings.length,
      globalBuildings: globalCount,
      localBuildings: localCount,
      excludedPiers: excludedPierCount,
      outOfBounds: outOfBoundsCount,
      terminals: terminals.length,
      stationComplexes: complexes.length
    },
    stationStructures: {
      terminals,
      complexes
    }
  };
}
