/**
 * Centralized rendering unit conversion constants for RailCountry's Three.js scene layer.
 * Core planning modules strictly operate in physical meters; conversion happens here at the scene boundary.
 */

export const HORIZONTAL_SCALE = 0.01;          // 100 m = 1 scene XZ unit
export const WORLD_SCALE = HORIZONTAL_SCALE;   // legacy export alias

export const TERRAIN_ELEV_SCALE = 0.0128;      // terrain elevation meters -> scene Y
export const ELEV_SCALE = TERRAIN_ELEV_SCALE;  // legacy export alias

export const BUILDING_HEIGHT_SCALE = 0.0100;   // normal building height meters -> scene Y
export const STATION_SHED_HEIGHT_SCALE = 0.0115; // station shed height meters -> scene Y

export const CHUNK_SIZE_U = 50;
export const CHUNK_SIZE_M = CHUNK_SIZE_U / WORLD_SCALE; // 5000 m

export function metersToSceneXZ(meters) {
  return meters * HORIZONTAL_SCALE;
}

export function sceneXZToMeters(units) {
  return units / HORIZONTAL_SCALE;
}

export function terrainElevMetersToSceneY(elevM) {
  return elevM * TERRAIN_ELEV_SCALE;
}

export function sceneYToTerrainElevMeters(sceneY) {
  return sceneY / TERRAIN_ELEV_SCALE;
}

export function buildingHeightMetersToSceneY(heightM) {
  return heightM * BUILDING_HEIGHT_SCALE;
}

export function stationShedHeightMetersToSceneY(heightM) {
  return heightM * STATION_SHED_HEIGHT_SCALE;
}
