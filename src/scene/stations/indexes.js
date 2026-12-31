/**
 * Scene-layer station shed & station zone spatial indexes (E02).
 * Extracted from RailwayScene.js with explicit inputs and zero scene-instance coupling.
 */

import { computeLinePassingZones, PASSING_PLAT_HALF_M } from '../../core/trains.js';
import { WORLD_SCALE } from '../units.js';

const SINGLE_PLAT_END_M = 175;

function packGridCell(c, r) {
  return ((c + 32768) << 16) | ((r + 32768) & 0xffff);
}

export class StationSceneIndexes {
  constructor({ worldScale = WORLD_SCALE } = {}) {
    this.worldScale = worldScale;
    this._shedArmGrid = new Map();
    this._stationZoneGrid = new Map();
  }

  clear() {
    this._shedArmGrid.clear();
    this._stationZoneGrid.clear();
  }

  indexStationSheds(stationStructList) {
    this._shedArmGrid.clear();
    if (!Array.isArray(stationStructList) || stationStructList.length === 0) return;
    const CELL_M = 600;
    const putBox = (box) => {
      const reach = Math.max(Math.abs(box.minAlong), Math.abs(box.maxAlong)) + box.halfW + 35;
      const c0 = Math.floor((box.ox - reach) / CELL_M);
      const c1 = Math.floor((box.ox + reach) / CELL_M);
      const r0 = Math.floor((box.oz - reach) / CELL_M);
      const r1 = Math.floor((box.oz + reach) / CELL_M);
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          const key = packGridCell(c, r);
          let bkt = this._shedArmGrid.get(key);
          if (!bkt) {
            bkt = [];
            this._shedArmGrid.set(key, bkt);
          }
          bkt.push(box);
        }
      }
    };

    for (let i = 0; i < stationStructList.length; i++) {
      const s = stationStructList[i];
      if (s.kind === 'station_complex' && !s.isSubwayEntrance && Array.isArray(s.arms)) {
        for (let ai = 0; ai < s.arms.length; ai++) {
          const arm = s.arms[ai];
          putBox({
            ox: s.x,
            oz: s.z,
            ux: Math.sin(arm.angle),
            uz: Math.cos(arm.angle),
            rx: Math.cos(arm.angle),
            rz: -Math.sin(arm.angle),
            minAlong: -4,
            maxAlong: (arm.lenM || 85) + 4,
            halfW: (arm.widthM || 24) * 0.5
          });
        }
      } else if (s.kind === 'terminal') {
        const ang = s.angle || 0;
        putBox({
          ox: s.x,
          oz: s.z,
          ux: Math.sin(ang),
          uz: Math.cos(ang),
          rx: Math.cos(ang),
          rz: -Math.sin(ang),
          minAlong: -(s.d || 52) * 0.55,
          maxAlong: +(s.d || 52) * 0.55,
          halfW: (s.w || 64) * 0.55
        });
      }
    }
  }

  isInsideStationShed(wx, wz, padM = 7) {
    const CELL_M = 600;
    const bkt = this._shedArmGrid.get(packGridCell(Math.floor(wx / CELL_M), Math.floor(wz / CELL_M)));
    if (!bkt) return false;
    for (let i = 0; i < bkt.length; i++) {
      const b = bkt[i];
      const dx = wx - b.ox;
      const dz = wz - b.oz;
      const along = dx * b.ux + dz * b.uz;
      if (along < b.minAlong - padM || along > b.maxAlong + padM) continue;
      const lat = Math.abs(dx * b.rx + dz * b.rz);
      if (lat <= b.halfW + padM) return true;
    }
    return false;
  }

  buildStationZoneIndex({ stations = [], lines = [], urbanRailData = null, urbanData = null, sampleStakeFn }) {
    this._stationZoneGrid.clear();
    const CELL_M = 400;
    const insertBbox = (minX, maxX, minZ, maxZ, rec) => {
      const c0 = Math.floor((minX - 25) / CELL_M);
      const c1 = Math.floor((maxX + 25) / CELL_M);
      const r0 = Math.floor((minZ - 25) / CELL_M);
      const r1 = Math.floor((maxZ + 25) / CELL_M);
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          const key = packGridCell(c, r);
          let bkt = this._stationZoneGrid.get(key);
          if (!bkt) {
            bkt = [];
            this._stationZoneGrid.set(key, bkt);
          }
          bkt.push(rec);
        }
      }
    };
    const putObb = (ox, oz, ux, uz, minAlong, maxAlong, halfW) => {
      const reach = Math.max(Math.abs(minAlong), Math.abs(maxAlong)) + halfW + 10;
      insertBbox(ox - reach, ox + reach, oz - reach, oz + reach, {
        kind: 'obb', ox, oz, ux, uz, rx: uz, rz: -ux, minAlong, maxAlong, halfW
      });
    };
    const putSpanAlongStakes = (stakes, d0, d1, halfW) => {
      if (!stakes || stakes.length < 2 || typeof sampleStakeFn !== 'function') return;
      const totalM = stakes[stakes.length - 1].distM ?? 0;
      const lo = Math.max(0, Math.min(totalM, d0));
      const hi = Math.max(0, Math.min(totalM, d1));
      if (hi - lo < 4) return;
      const steps = Math.max(1, Math.ceil((hi - lo) / 36));
      let prev = sampleStakeFn(stakes, lo);
      for (let k = 1; k <= steps; k++) {
        const cur = sampleStakeFn(stakes, lo + ((hi - lo) * k) / steps);
        if (!(prev.struct === 'tunnel' && cur.struct === 'tunnel')) {
          const minX = Math.min(prev.x, cur.x) - halfW;
          const maxX = Math.max(prev.x, cur.x) + halfW;
          const minZ = Math.min(prev.z, cur.z) - halfW;
          const maxZ = Math.max(prev.z, cur.z) + halfW;
          insertBbox(minX, maxX, minZ, maxZ, {
            kind: 'seg', ax: prev.x, az: prev.z, bx: cur.x, bz: cur.z, halfW
          });
        }
        prev = cur;
      }
    };

    for (const s of urbanData?.stationStructures || []) {
      if (s.kind === 'station_complex' && !s.isSubwayEntrance && Array.isArray(s.arms)) {
        for (const arm of s.arms) {
          putObb(s.x, s.z, Math.sin(arm.angle), Math.cos(arm.angle), -6, (arm.lenM || 85) + 6, (arm.widthM || 24) * 0.5 + 3);
        }
      } else if (s.kind === 'terminal') {
        const ang = s.angle || 0;
        putObb(s.x, s.z, Math.sin(ang), Math.cos(ang), -(s.d || 52) * 0.55 - 4, +(s.d || 52) * 0.55 + 4, (s.w || 64) * 0.55 + 4);
      }
    }

    for (const st of stations || []) {
      const ax = st.axisDirX ?? 0;
      const az = st.axisDirZ ?? 1;
      const al = Math.hypot(ax, az) || 1;
      putObb(st.x, st.z, ax / al, az / al, -145, +145, 25);
    }

    for (const line of lines || []) {
      const stakes = line.stakes;
      if (!stakes || stakes.length < 2) continue;
      const totalM = stakes[stakes.length - 1].distM ?? 0;
      const tc = line.trackSpec?.trackCount || 2;
      const endPlatM = tc === 1 ? SINGLE_PLAT_END_M + 10 : PASSING_PLAT_HALF_M + 16;
      putSpanAlongStakes(stakes, 0, endPlatM, 23);
      putSpanAlongStakes(stakes, totalM - endPlatM, totalM, 23);

      if (tc === 2) {
        const zones = line._cachedPassingZones || (line._cachedPassingZones = computeLinePassingZones(line, lines));
        for (const z of zones) {
          const d0 = z.kind === 'start' ? 0 : Math.max(0, z.distM - PASSING_PLAT_HALF_M - 8);
          const d1 = z.kind === 'end' ? totalM : Math.min(totalM, z.distM + PASSING_PLAT_HALF_M + 8);
          putSpanAlongStakes(stakes, d0, d1, 24);
        }
      }
      for (const cs of line.commuterStops || []) {
        if (cs && Number.isFinite(cs.distM)) {
          putSpanAlongStakes(stakes, cs.distM - 95, cs.distM + 95, 24);
        }
      }
    }

    for (const uLine of urbanRailData?.urbanLines || []) {
      const stakes = uLine.stakes;
      if (!stakes || stakes.length < 2) continue;
      const isTram = uLine.spec?.code === 'urban_tram';
      const halfLen = isTram ? 24 : 40;
      const halfW = isTram ? 12 : 17;
      for (const st of uLine.stops || []) {
        if (st && Number.isFinite(st.distM)) {
          putSpanAlongStakes(stakes, st.distM - halfLen, st.distM + halfLen, halfW);
        }
      }
    }
  }

  isNearAnyStationZone(ux, uz, padM = 8) {
    if (this._stationZoneGrid.size === 0) return false;
    const wx = ux / this.worldScale;
    const wz = uz / this.worldScale;
    const CELL_M = 400;
    const bkt = this._stationZoneGrid.get(packGridCell(Math.floor(wx / CELL_M), Math.floor(wz / CELL_M)));
    if (!bkt) return false;
    for (let i = 0; i < bkt.length; i++) {
      const b = bkt[i];
      if (b.kind === 'obb') {
        const dx = wx - b.ox;
        const dz = wz - b.oz;
        const along = dx * b.ux + dz * b.uz;
        if (along < b.minAlong - padM || along > b.maxAlong + padM) continue;
        const lat = Math.abs(dx * b.rx + dz * b.rz);
        if (lat <= b.halfW + padM) return true;
      } else {
        const vx = b.bx - b.ax;
        const vz = b.bz - b.az;
        const lenSq = vx * vx + vz * vz;
        const t = lenSq > 1e-6 ? Math.max(0, Math.min(1, ((wx - b.ax) * vx + (wz - b.az) * vz) / lenSq)) : 0;
        const qx = b.ax + vx * t;
        const qz = b.az + vz * t;
        if (Math.hypot(wx - qx, wz - qz) <= b.halfW + padM) return true;
      }
    }
    return false;
  }
}
