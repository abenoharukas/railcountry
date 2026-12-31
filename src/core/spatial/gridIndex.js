/**
 * Pure 2D spatial hash grid indices in meters (zero Three.js / scene dependencies).
 * Preserves the exact 180m cell grid semantics used by urban.js station box queries.
 */

import { pointToOBBDist } from './distance.js';

export const DEFAULT_STATION_BOX_CELL_M = 180;

export function packGridKey(cx, cz) {
  return ((cx + 32768) << 16) | ((cz + 32768) & 0xffff);
}

/**
 * Generic 2D grid hash storing arbitrary items by their axis-aligned bounding box.
 * Supports negative coordinates via Math.floor and deduplicated range queries.
 */
export class SpatialGridIndex {
  constructor(cellSizeM = DEFAULT_STATION_BOX_CELL_M) {
    if (!Number.isFinite(cellSizeM) || cellSizeM <= 0) {
      throw new RangeError(`SpatialGridIndex cellSizeM must be > 0, got ${cellSizeM}`);
    }
    this.cellSizeM = cellSizeM;
    this._cells = new Map();
    this._items = [];
  }

  get size() {
    return this._items.length;
  }

  get items() {
    return this._items;
  }

  insert(item, minX, minZ, maxX, maxZ) {
    const idx = this._items.length;
    this._items.push(item);
    const c0 = Math.floor(minX / this.cellSizeM);
    const c1 = Math.floor(maxX / this.cellSizeM);
    const r0 = Math.floor(minZ / this.cellSizeM);
    const r1 = Math.floor(maxZ / this.cellSizeM);
    for (let cx = c0; cx <= c1; cx++) {
      for (let cz = r0; cz <= r1; cz++) {
        const k = packGridKey(cx, cz);
        let bkt = this._cells.get(k);
        if (!bkt) {
          bkt = [];
          this._cells.set(k, bkt);
        }
        bkt.push(idx);
      }
    }
    return idx;
  }

  queryBox(minX, minZ, maxX, maxZ) {
    if (this._items.length === 0) return [];
    const c0 = Math.floor(minX / this.cellSizeM);
    const c1 = Math.floor(maxX / this.cellSizeM);
    const r0 = Math.floor(minZ / this.cellSizeM);
    const r1 = Math.floor(maxZ / this.cellSizeM);
    const seen = new Set();
    const out = [];
    for (let cx = c0; cx <= c1; cx++) {
      for (let cz = r0; cz <= r1; cz++) {
        const bkt = this._cells.get(packGridKey(cx, cz));
        if (!bkt) continue;
        for (let i = 0; i < bkt.length; i++) {
          const idx = bkt[i];
          if (seen.has(idx)) continue;
          seen.add(idx);
          out.push(this._items[idx]);
        }
      }
    }
    return out;
  }

  queryCircle(px, pz, radM) {
    return this.queryBox(px - radM, pz - radM, px + radM, pz + radM);
  }

  clear() {
    this._cells.clear();
    this._items.length = 0;
  }
}

/**
 * Station OBB spatial index preserving exact 180m cell width and legacy query semantics
 * from urban.js (`registerStationBox` / `isPointClearOfStationBoxes`).
 */
export class StationBoxGridIndex {
  constructor(cellSizeM = DEFAULT_STATION_BOX_CELL_M) {
    this.grid = new SpatialGridIndex(cellSizeM);
    this.byStationId = new Map();
  }

  get boxes() {
    return this.grid.items;
  }

  registerBox(x, z, w, d, angle, padM = 3.0, stationId = null) {
    const ux = Math.sin(angle);
    const uz = Math.cos(angle);
    const rx = Math.cos(angle);
    const rz = -Math.sin(angle);
    const halfW = w * 0.5 + padM;
    const halfD = d * 0.5 + padM;
    const boundR = Math.hypot(halfW, halfD);
    const box = { x, z, ux, uz, rx, rz, halfW, halfD, boundR, stationId };

    this.grid.insert(box, x - boundR, z - boundR, x + boundR, z + boundR);

    if (stationId) {
      let list = this.byStationId.get(stationId);
      if (!list) {
        list = [];
        this.byStationId.set(stationId, list);
      }
      list.push(box);
    }
    return box;
  }

  getBoxesByStationId(stationId) {
    return this.byStationId.get(stationId) || [];
  }

  isPointClear(px, pz, radM) {
    const cellM = this.grid.cellSizeM;
    const c0 = Math.floor((px - radM) / cellM);
    const c1 = Math.floor((px + radM) / cellM);
    const r0 = Math.floor((pz - radM) / cellM);
    const r1 = Math.floor((pz + radM) / cellM);
    const items = this.grid.items;
    const cells = this.grid._cells;
    for (let cx = c0; cx <= c1; cx++) {
      for (let cz = r0; cz <= r1; cz++) {
        const bkt = cells.get(packGridKey(cx, cz));
        if (!bkt) continue;
        for (let i = 0; i < bkt.length; i++) {
          const box = items[bkt[i]];
          const lim = box.boundR + radM;
          const dx = px - box.x;
          const dz = pz - box.z;
          if (Math.abs(dx) > lim || Math.abs(dz) > lim || dx * dx + dz * dz > lim * lim) continue;
          if (pointToOBBDist(px, pz, box) < radM) return false;
        }
      }
    }
    return true;
  }

  queryNearPoint(px, pz, radM) {
    const candidates = this.grid.queryCircle(px, pz, radM);
    const hits = [];
    for (let i = 0; i < candidates.length; i++) {
      const box = candidates[i];
      const lim = box.boundR + radM;
      const dx = px - box.x;
      const dz = pz - box.z;
      if (Math.abs(dx) > lim || Math.abs(dz) > lim || dx * dx + dz * dz > lim * lim) continue;
      const dist = pointToOBBDist(px, pz, box);
      if (dist < radM) hits.push({ box, dist });
    }
    return hits;
  }

  clear() {
    this.grid.clear();
    this.byStationId.clear();
  }
}
