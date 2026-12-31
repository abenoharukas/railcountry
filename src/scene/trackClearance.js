/**
 * Scene-layer 3D track clearance spatial index (E01).
 * Uses centralized unit constants from `./units.js` and cleanly separates scene-unit
 * queries from physical-meter queries.
 */

import { WORLD_SCALE, ELEV_SCALE } from './units.js';

export const DEFAULT_TRACK_CELL_U = 0.5;
export const TRAIN_GAUGE_BOT_U = 0.0020;
export const TRAIN_GAUGE_TOP_U = 0.0455;

function packGridCell(c, r) {
  return ((c + 32768) << 16) | ((r + 32768) & 0xffff);
}

export class TrackClearanceIndex {
  constructor({ cellSizeU = DEFAULT_TRACK_CELL_U, worldScale = WORLD_SCALE, elevScale = ELEV_SCALE } = {}) {
    this.cellSizeU = cellSizeU;
    this.worldScale = worldScale;
    this.elevScale = elevScale;
    this._grid = new Map();
    this._segmentCount = 0;
  }

  get grid() {
    return this._grid;
  }

  get segmentCount() {
    return this._segmentCount;
  }

  clear() {
    this._grid.clear();
    this._segmentCount = 0;
  }

  addSegment(ax, az, bx, bz, yA, yB, halfClearU, lineId, isBridge = false, isTunnel = false, isTram = false) {
    const CELL = this.cellSizeU;
    const seg = { ax, az, bx, bz, yA, yB, halfClearU, lineId, isBridge, isTunnel, isTram };
    this._segmentCount++;
    const pad = halfClearU + 0.06;
    const c0 = Math.floor((Math.min(ax, bx) - pad) / CELL);
    const c1 = Math.floor((Math.max(ax, bx) + pad) / CELL);
    const r0 = Math.floor((Math.min(az, bz) - pad) / CELL);
    const r1 = Math.floor((Math.max(az, bz) + pad) / CELL);
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const key = packGridCell(c, r);
        let bkt = this._grid.get(key);
        if (!bkt) {
          bkt = [];
          this._grid.set(key, bkt);
        }
        bkt.push(seg);
      }
    }
  }

  registerStakes(stakes, i0, i1, lane, physSpacing, railYOffset, halfClearU, lineId, stake3DYFn, elevMode = 'auto', isTram = false) {
    if (!stakes || i1 <= i0) return;
    const laneOffU = lane * physSpacing;
    let prevX = 0;
    let prevZ = 0;
    let prevY = 0;
    let prevTunnel = false;
    let prevBridge = false;
    for (let i = i0; i <= i1; i++) {
      const s = stakes[i];
      const tl = Math.hypot(s.tx, s.tz) || 1;
      const nx = -s.tz / tl;
      const nz = s.tx / tl;
      const ux = s.x * this.worldScale + nx * laneOffU;
      const uz = s.z * this.worldScale + nz * laneOffU;
      const uy = stake3DYFn(s, railYOffset, elevMode);
      const isTun = elevMode === 'tunnel' || s.struct === 'tunnel';
      const isBr = elevMode === 'viaduct' || s.struct === 'bridge';
      if (i > i0) {
        const spanTun = prevTunnel && isTun;
        const spanBr = !spanTun && (prevBridge || isBr) && !(prevTunnel || isTun);
        this.addSegment(prevX, prevZ, ux, uz, prevY, uy, halfClearU, lineId, spanBr, spanTun, isTram);
      }
      prevX = ux;
      prevZ = uz;
      prevY = uy;
      prevTunnel = isTun;
      prevBridge = isBr;
    }
  }

  registerCurved(stakes, d0, d1, laneFn, physSpacing, railYOffset, halfClearU, lineId, sampleStakeFn, stake3DYFn, elevMode = 'auto', steps = 16, isTram = false) {
    const spanM = Math.abs(d1 - d0);
    if (!stakes || spanM < 3) return;
    let prevX = 0;
    let prevZ = 0;
    let prevY = 0;
    let prevTun = false;
    let prevBr = false;
    for (let k = 0; k <= steps; k++) {
      const u = k / steps;
      const d = d0 + (d1 - d0) * u;
      const lane = laneFn(u, d);
      const s = sampleStakeFn(stakes, d);
      const tl = Math.hypot(s.tx, s.tz) || 1;
      const nx = -s.tz / tl;
      const nz = s.tx / tl;
      const ux = s.x * this.worldScale + nx * (lane * physSpacing);
      const uz = s.z * this.worldScale + nz * (lane * physSpacing);
      const uy = stake3DYFn(s, railYOffset, elevMode);
      const isTun = elevMode === 'tunnel' || s.struct === 'tunnel';
      const isBr = elevMode === 'viaduct' || s.struct === 'bridge';
      if (k > 0) {
        const spanTun = prevTun && isTun;
        const spanBr = !spanTun && (prevBr || isBr) && !(prevTun || isTun);
        this.addSegment(prevX, prevZ, ux, uz, prevY, uy, halfClearU, lineId, spanBr, spanTun, isTram);
      }
      prevX = ux;
      prevZ = uz;
      prevY = uy;
      prevTun = isTun;
      prevBr = isBr;
    }
  }

  isBoxClear(ux, uz, radU, yBot, yTop, skipLineId = null) {
    const CELL = this.cellSizeU;
    const c0 = Math.floor((ux - radU - 0.04) / CELL);
    const c1 = Math.floor((ux + radU + 0.04) / CELL);
    const r0 = Math.floor((uz - radU - 0.04) / CELL);
    const r1 = Math.floor((uz + radU + 0.04) / CELL);
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const bkt = this._grid.get(packGridCell(c, r));
        if (!bkt) continue;
        for (let k = 0; k < bkt.length; k++) {
          const seg = bkt[k];
          if (skipLineId && seg.lineId === skipLineId) continue;
          const vx = seg.bx - seg.ax;
          const vz = seg.bz - seg.az;
          const lenSq = vx * vx + vz * vz;
          const t = lenSq > 1e-9 ? Math.max(0, Math.min(1, ((ux - seg.ax) * vx + (uz - seg.az) * vz) / lenSq)) : 0;
          const px = seg.ax + vx * t;
          const pz = seg.az + vz * t;
          if (Math.hypot(ux - px, uz - pz) < seg.halfClearU + radU) {
            const railY = seg.yA + (seg.yB - seg.yA) * t;
            if (yTop >= railY + TRAIN_GAUGE_BOT_U && yBot <= railY + TRAIN_GAUGE_TOP_U) {
              return false;
            }
          }
        }
      }
    }
    return true;
  }

  isBoxClearOfTunnel(ux, uz, radU, yBot, yTop, skipLineId = null) {
    const CELL = this.cellSizeU;
    const c0 = Math.floor((ux - radU - 0.04) / CELL);
    const c1 = Math.floor((ux + radU + 0.04) / CELL);
    const r0 = Math.floor((uz - radU - 0.04) / CELL);
    const r1 = Math.floor((uz + radU + 0.04) / CELL);
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const bkt = this._grid.get(packGridCell(c, r));
        if (!bkt) continue;
        for (let k = 0; k < bkt.length; k++) {
          const seg = bkt[k];
          if (!seg.isTunnel) continue;
          if (skipLineId && seg.lineId === skipLineId) continue;
          const vx = seg.bx - seg.ax;
          const vz = seg.bz - seg.az;
          const lenSq = vx * vx + vz * vz;
          const t = lenSq > 1e-9 ? Math.max(0, Math.min(1, ((ux - seg.ax) * vx + (uz - seg.az) * vz) / lenSq)) : 0;
          const px = seg.ax + vx * t;
          const pz = seg.az + vz * t;
          if (Math.hypot(ux - px, uz - pz) < seg.halfClearU + radU) {
            const railY = seg.yA + (seg.yB - seg.yA) * t;
            if (yTop >= railY + TRAIN_GAUGE_BOT_U && yBot <= railY + TRAIN_GAUGE_TOP_U) {
              return false;
            }
          }
        }
      }
    }
    return true;
  }

  isFootprintClearOfSurface(ux, uz, radU) {
    const CELL = this.cellSizeU;
    const c0 = Math.floor((ux - radU - 0.04) / CELL);
    const c1 = Math.floor((ux + radU + 0.04) / CELL);
    const r0 = Math.floor((uz - radU - 0.04) / CELL);
    const r1 = Math.floor((uz + radU + 0.04) / CELL);
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const bkt = this._grid.get(packGridCell(c, r));
        if (!bkt) continue;
        for (let k = 0; k < bkt.length; k++) {
          const seg = bkt[k];
          if (seg.isTunnel) continue;
          const vx = seg.bx - seg.ax;
          const vz = seg.bz - seg.az;
          const lenSq = vx * vx + vz * vz;
          const t = lenSq > 1e-9 ? Math.max(0, Math.min(1, ((ux - seg.ax) * vx + (uz - seg.az) * vz) / lenSq)) : 0;
          const px = seg.ax + vx * t;
          const pz = seg.az + vz * t;
          if (Math.hypot(ux - px, uz - pz) < seg.halfClearU + radU) {
            return false;
          }
        }
      }
    }
    return true;
  }

  maxRailYInRadius(ux, uz, radU) {
    const CELL = this.cellSizeU;
    const pad = radU + 0.08;
    const c0 = Math.floor((ux - pad) / CELL);
    const c1 = Math.floor((ux + pad) / CELL);
    const r0 = Math.floor((uz - pad) / CELL);
    const r1 = Math.floor((uz + pad) / CELL);
    let maxY = -Infinity;
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const bkt = this._grid.get(packGridCell(c, r));
        if (!bkt) continue;
        for (let k = 0; k < bkt.length; k++) {
          const seg = bkt[k];
          if (seg.isTunnel) continue;
          const vx = seg.bx - seg.ax;
          const vz = seg.bz - seg.az;
          const lenSq = vx * vx + vz * vz;
          const t = lenSq > 1e-9 ? Math.max(0, Math.min(1, ((ux - seg.ax) * vx + (uz - seg.az) * vz) / lenSq)) : 0;
          const px = seg.ax + vx * t;
          const pz = seg.az + vz * t;
          if (Math.hypot(ux - px, uz - pz) <= seg.halfClearU + radU) {
            const yHere = seg.yA + (seg.yB - seg.yA) * t;
            const hi = Math.max(yHere, Math.min(seg.yA, seg.yB));
            if (hi > maxY) maxY = hi;
          }
        }
      }
    }
    return maxY;
  }

  sampleCorridorRailY(lineId, ux, uz, fallbackY) {
    const CELL = this.cellSizeU;
    const pad = 0.20;
    const c0 = Math.floor((ux - pad) / CELL);
    const c1 = Math.floor((ux + pad) / CELL);
    const r0 = Math.floor((uz - pad) / CELL);
    const r1 = Math.floor((uz + pad) / CELL);
    let bestSameD = Infinity;
    let bestSameY = NaN;
    let bestNearD = Infinity;
    let bestNearY = NaN;
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const bkt = this._grid.get(packGridCell(c, r));
        if (!bkt) continue;
        for (let k = 0; k < bkt.length; k++) {
          const seg = bkt[k];
          if (seg.isTunnel) continue;
          const vx = seg.bx - seg.ax;
          const vz = seg.bz - seg.az;
          const lenSq = vx * vx + vz * vz;
          const t = lenSq > 1e-9 ? Math.max(0, Math.min(1, ((ux - seg.ax) * vx + (uz - seg.az) * vz) / lenSq)) : 0;
          const d = Math.hypot(ux - (seg.ax + vx * t), uz - (seg.az + vz * t));
          if (d > 0.18) continue;
          const yHere = seg.yA + (seg.yB - seg.yA) * t;
          if (lineId && seg.lineId === lineId) {
            if (d < bestSameD) {
              bestSameD = d;
              bestSameY = yHere;
            }
          } else if (Math.abs(yHere - fallbackY) < 0.048 && d < bestNearD) {
            bestNearD = d;
            bestNearY = yHere;
          }
        }
      }
    }
    if (Number.isFinite(bestSameY)) return bestSameY;
    if (Number.isFinite(bestNearY)) return bestNearY;
    return fallbackY;
  }

  minSurfaceTrackRailYNear(ux, uz, radU, refY) {
    const CELL = this.cellSizeU;
    const c0 = Math.floor((ux - radU) / CELL);
    const c1 = Math.floor((ux + radU) / CELL);
    const r0 = Math.floor((uz - radU) / CELL);
    const r1 = Math.floor((uz + radU) / CELL);
    let minRailY = Infinity;
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const bkt = this._grid.get(packGridCell(c, r));
        if (!bkt) continue;
        for (let k = 0; k < bkt.length; k++) {
          const seg = bkt[k];
          if (seg.isTunnel) continue;
          const vx = seg.bx - seg.ax;
          const vz = seg.bz - seg.az;
          const lenSq = vx * vx + vz * vz;
          const t = lenSq > 1e-9 ? Math.max(0, Math.min(1, ((ux - seg.ax) * vx + (uz - seg.az) * vz) / lenSq)) : 0;
          const px = seg.ax + vx * t;
          const pz = seg.az + vz * t;
          if (Math.hypot(ux - px, uz - pz) < seg.halfClearU + radU) {
            const railY = seg.yA + (seg.yB - seg.yA) * t;
            if (Math.abs(refY - railY) < 0.068 && railY < minRailY) {
              minRailY = railY;
            }
          }
        }
      }
    }
    return minRailY;
  }

  maxUnderpassRailYBelow(ux, uz, radU, deckTopY, skipLineId = null) {
    const CELL = this.cellSizeU;
    const c0 = Math.floor((ux - radU) / CELL);
    const c1 = Math.floor((ux + radU) / CELL);
    const r0 = Math.floor((uz - radU) / CELL);
    const r1 = Math.floor((uz + radU) / CELL);
    let maxLowerY = -Infinity;
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const bkt = this._grid.get(packGridCell(c, r));
        if (!bkt) continue;
        for (let k = 0; k < bkt.length; k++) {
          const seg = bkt[k];
          if (seg.isTunnel) continue;
          if (skipLineId && seg.lineId === skipLineId) continue;
          const vx = seg.bx - seg.ax;
          const vz = seg.bz - seg.az;
          const lenSq = vx * vx + vz * vz;
          const t = lenSq > 1e-9 ? Math.max(0, Math.min(1, ((ux - seg.ax) * vx + (uz - seg.az) * vz) / lenSq)) : 0;
          const px = seg.ax + vx * t;
          const pz = seg.az + vz * t;
          if (Math.hypot(ux - px, uz - pz) < seg.halfClearU + radU) {
            const railY = seg.yA + (seg.yB - seg.yA) * t;
            const diff = deckTopY - railY;
            if (diff > -0.006 && diff < 0.098 && railY > maxLowerY) {
              maxLowerY = railY;
            }
          }
        }
      }
    }
    return maxLowerY;
  }

  // Explicit physical-meter query adapters (clearly separated from scene-unit methods above)
  isFootprintClearOfSurfaceMeters(wxM, wzM, radM) {
    return this.isFootprintClearOfSurface(wxM * this.worldScale, wzM * this.worldScale, radM * this.worldScale);
  }

  isBoxClearMeters(wxM, wzM, radM, elevBotM, elevTopM, skipLineId = null) {
    return this.isBoxClear(
      wxM * this.worldScale,
      wzM * this.worldScale,
      radM * this.worldScale,
      elevBotM * this.elevScale,
      elevTopM * this.elevScale,
      skipLineId
    );
  }
}
