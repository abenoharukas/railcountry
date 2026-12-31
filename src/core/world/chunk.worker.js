import { TerrainSystem } from '../terrain.js';
import { UrbanWorldGenerator } from '../urban.js';
import { encodeDetail } from './transfer.js';

let urban;
self.onmessage = ({ data }) => {
  const start = performance.now();
  if (data.type === 'world') {
    const terrain = Object.setPrototypeOf(data.terrain, TerrainSystem.prototype);
    urban = new UrbanWorldGenerator(terrain).generate(data.stations, data.lines, data.urbanRailData);
    return;
  }
  const { type, cx, cz, size, key } = data;
  const args = [cx, cz, size];
  let result,
    buffers = [];
  if (type === 'roads') {
    const roads = urban.ensureChunkRoads(...args);
    result = { haloLocalStreets: roads.haloLocalStreets ?? roads.localStreets };
  } else {
    result = encodeDetail(urban.ensureChunkBuildingsAndTrees(...args));
    buffers = [result.blocks.buffer, result.forest.buffer];
  }
  self.postMessage({ key, result, loadedStats: urban.loadedStats, ms: performance.now() - start }, buffers);
};
