// Procedural rolling-stock models (EMUs, bullet trains, trams, metros, DMUs, freight).
//
// Design language, proportions and part layouts (extruded body cross-section with a
// rounded roof shoulder, raked cab face with a black windscreen mask, bogie side frames,
// roof HVAC pods, scissor pantographs, gangways, corner light clusters) are adapted from
// the MIT-licensed ownerofglory/transport-simulator (src/vehicles/procedural.ts and
// src/vehicles/parts.ts), Copyright (c) 2026 ownerofglory. See THIRD_PARTY_NOTICES.md.
//
// Unlike the original (one fully detailed train with interiors), RAILCOUNTRY runs hundreds
// of trains at once, so each car variant is baked into ONE merged BufferGeometry with
// per-vertex livery colours and drawn with ONE shared material (1 draw call per car).
//
// Model space: metres, +Z = direction of travel (cab nose), Y = 0 at rail head.
// The geometry is pre-scaled by MODEL_UNITS_PER_M so that a ~2.8m wide car is ~0.87
// local units wide; RailwayScene then scales each car by its zoom-adaptive `carW`.

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export const MODEL_UNITS_PER_M = 0.31;
const M = MODEL_UNITS_PER_M;
const GAP_UNITS = 0.1; // visual gap between coupled cars (local units)

// Real-world car pitch (body length + coupling) in metres per train class.
// Prototypes: Shinkansen/CRH 25m, ICE/EMU 24.5m, regional DMU 20m, Tokyo-style metro 20m,
// DT8 Tango tram 19.9m (transport-simulator carCenters ±9.95), freight wagons 15m, electric loco 20m.
const CAR_PITCH_M = {
  express_emu: 25.0,
  intercity: 24.5,
  regional_dmu: 20.0,
  freight: 15.0,
  metro_loop: 20.0,
  metro_subway: 19.5,
  urban_tram: 19.9,
  coastal_scenic: 20.5
};

const FREIGHT_LOCO_PITCH_M = 20.0;

// Car pitch in local units (car length + coupling gap) per train class.
export function carSpacingUnits(cls, ci = 1) {
  if (cls.isFreight && ci === 0) return FREIGHT_LOCO_PITCH_M * M;
  return (CAR_PITCH_M[cls.code] ?? (cls.isUrban ? 20 : 22)) * M;
}

// Consist layout in local units: center offset of each car from train center (+forward, -rear)
// and half-span from train center to outer car center (used for visualHalfSpanM).
export function getConsistLayoutUnits(cls, carCount) {
  if (!cls.isFreight || carCount <= 1) {
    const sp = carSpacingUnits(cls, 1);
    const half = 0.5 * (carCount - 1) * sp;
    const offsets = new Float32Array(carCount);
    for (let ci = 0; ci < carCount; ci++) offsets[ci] = half - ci * sp;
    return { offsets, halfSpanUnits: half };
  }
  const locoSp = carSpacingUnits(cls, 0);
  const wagonSp = carSpacingUnits(cls, 1);
  const totalLen = locoSp + (carCount - 1) * wagonSp;
  const frontEdge = totalLen * 0.5;
  const offsets = new Float32Array(carCount);
  offsets[0] = frontEdge - locoSp * 0.5;
  for (let ci = 1; ci < carCount; ci++) {
    offsets[ci] = frontEdge - locoSp - (ci - 0.5) * wagonSp;
  }
  const halfSpanUnits = 0.5 * (offsets[0] - offsets[carCount - 1]);
  return { offsets, halfSpanUnits };
}

export function carLengthM(cls, ci = 1) {
  return (carSpacingUnits(cls, ci) - GAP_UNITS) / M;
}

// Half-distance between front & rear bogie centers in metres (~36% of car body length).
export function carBogieHalfM(cls, ci = 1) {
  return Math.max(3.5, carLengthM(cls, ci) * 0.36);
}

const C = {
  glass: 0x2b404e,
  glassSky: 0x3d5b6b,
  mask: 0x161b20,
  rubber: 0x24292e,
  under: 0x2e3439,
  wheel: 0x3b4045,
  metal: 0x9aa1a5,
  roofEquip: 0xb3b9bc,
  head: 0xfff6dc,
  tail: 0xd8322a,
  led: 0xffb433,
  amber: 0xf59e0b,
  coal: 0x2a2a2c
};

function shade(hex, f) {
  const c = new THREE.Color(hex);
  c.multiplyScalar(f);
  return c.getHex();
}

const smooth01 = (e0, e1, x) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

// ---------------------------------------------------------------------------
// Part accumulator: every part is converted to non-indexed position/normal/color/aGlow
// and merged into one geometry at the end.
// ---------------------------------------------------------------------------
const _col = new THREE.Color();
const _m4 = new THREE.Matrix4();
const _eu = new THREE.Euler();

class Parts {
  constructor() {
    this.list = [];
  }

  add(geo, hex, glow = 0) {
    let g = geo.index ? geo.toNonIndexed() : geo;
    if (g !== geo) geo.dispose();
    for (const name of Object.keys(g.attributes)) {
      if (name !== 'position' && name !== 'normal' && name !== 'color' && name !== 'aGlow') {
        g.deleteAttribute(name);
      }
    }
    g.clearGroups();
    if (!g.attributes.normal) g.computeVertexNormals();
    const n = g.attributes.position.count;
    if (!g.attributes.color) {
      _col.set(hex);
      const arr = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) {
        arr[i * 3] = _col.r;
        arr[i * 3 + 1] = _col.g;
        arr[i * 3 + 2] = _col.b;
      }
      g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    }
    if (!g.attributes.aGlow) {
      const glowArr = new Float32Array(n);
      if (glow > 0) glowArr.fill(glow);
      g.setAttribute('aGlow', new THREE.BufferAttribute(glowArr, 1));
    }
    this.list.push(g);
    return g;
  }

  box(w, h, d, x, y, z, hex, rx = 0, ry = 0, rz = 0, glow = 0) {
    const g = new THREE.BoxGeometry(w, h, d);
    if (rx || ry || rz) g.applyMatrix4(_m4.makeRotationFromEuler(_eu.set(rx, ry, rz)));
    g.translate(x, y, z);
    return this.add(g, hex, glow);
  }

  cylX(r, len, seg, x, y, z, hex, glow = 0) {
    const g = new THREE.CylinderGeometry(r, r, len, seg);
    g.rotateZ(Math.PI / 2);
    g.translate(x, y, z);
    return this.add(g, hex, glow);
  }

  cylZ(r, len, seg, x, y, z, hex, glow = 0) {
    const g = new THREE.CylinderGeometry(r, r, len, seg);
    g.rotateX(Math.PI / 2);
    g.translate(x, y, z);
    return this.add(g, hex, glow);
  }

  cylY(rTop, rBot, h, seg, x, y, z, hex, glow = 0) {
    const g = new THREE.CylinderGeometry(rTop, rBot, h, seg);
    g.translate(x, y, z);
    return this.add(g, hex, glow);
  }

  build() {
    const merged = mergeGeometries(this.list, false);
    for (const g of this.list) g.dispose();
    this.list = [];
    merged.scale(M, M, M);
    merged.computeBoundingSphere();
    merged.computeBoundingBox();
    return merged;
  }
}

// ---------------------------------------------------------------------------
// Car-body cross-section (right half, bottom-centre -> top-centre), Tango-style:
// near-vertical side wall with slight tumblehome and a rounded roof shoulder.
// Extra break heights are inserted so livery bands get crisp edges.
// ---------------------------------------------------------------------------
function makeProfile(st) {
  const { hw, floor, roof } = st;
  const sY = st.sY;
  const xAt = y => {
    if (y <= floor + 0.2) return hw - 0.12 + 0.12 * ((y - floor) / 0.2);
    return hw - 0.04 * smooth01(1.6, sY, y);
  };
  const breaks = [floor + 0.2, st.stripe[0], st.stripe[1], st.wLo, st.wHi, sY];
  if (st.wsLo) breaks.push(st.wsLo, st.wsLo - 0.12);
  if (st.wsHi) breaks.push(st.wsHi, st.wsHi + 0.14);
  const ys = [...new Set(breaks.filter(y => y >= floor + 0.2 - 1e-6 && y <= sY + 1e-6).map(y => +y.toFixed(4)))].sort((a, b) => a - b);
  const pts = [[0, floor], [hw - 0.12, floor]];
  for (const y of ys) pts.push([xAt(y), y]);
  const a = xAt(sY);
  const b = roof - sY;
  for (const f of [0.3, 0.56, 0.76, 0.89, 0.97, 1]) {
    const x = f >= 1 ? 0 : a * Math.pow(1 - Math.pow(f, 2.4), 1 / 2.4);
    pts.push([x, sY + b * f]);
  }
  return { pts, xAt };
}

function bandOf(st, y) {
  if (y < st.floor + 0.22) return 'skirt';
  if (y >= st.stripe[0] && y <= st.stripe[1]) return 'stripe';
  if (y >= st.wLo && y <= st.wHi) return 'window';
  if (y > st.sY + 0.18) return 'roof';
  return 'body';
}

function capBand(st, y) {
  if (st.wsLo && y >= st.wsLo && y <= st.wsHi) return 'glass';
  if (st.wsLo && ((y >= st.wsLo - 0.12 && y < st.wsLo) || (y > st.wsHi && y <= st.wsHi + 0.14))) {
    return st.cab === 'intercity' && y > st.wsHi ? 'stripe' : 'mask';
  }
  return bandOf(st, y);
}

// ---------------------------------------------------------------------------
// Loft a half-profile through a list of ring transforms.
// ---------------------------------------------------------------------------
function loft(parts, half, rings, colorOf, frontCap, rearCap) {
  const loop = half.map(p => p);
  for (let i = half.length - 2; i >= 1; i--) loop.push([-half[i][0], half[i][1]]);
  const n = loop.length;
  const R = rings.length;
  const pos = new Float32Array(R * n * 3);
  for (let k = 0; k < R; k++) {
    for (let i = 0; i < n; i++) {
      const p = rings[k].fn(loop[i][0], loop[i][1]);
      pos[(k * n + i) * 3] = p[0];
      pos[(k * n + i) * 3 + 1] = p[1];
      pos[(k * n + i) * 3 + 2] = p[2];
    }
  }
  const idx = [];
  for (let k = 0; k < R - 1; k++) {
    for (let i = 0; i < n; i++) {
      const a = k * n + i;
      const b = k * n + ((i + 1) % n);
      const c = (k + 1) * n + ((i + 1) % n);
      const d = (k + 1) * n + i;
      idx.push(a, b, c, a, c, d);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  const ng = g.toNonIndexed();
  g.dispose();
  const vCount = ng.attributes.position.count;
  const col = new Float32Array(vCount * 3);
  let v = 0;
  const mid = { x: 0, y: 0 };
  for (let k = 0; k < R - 1; k++) {
    for (let i = 0; i < n; i++) {
      const p0 = loop[i];
      const p1 = loop[(i + 1) % n];
      mid.x = (p0[0] + p1[0]) * 0.5;
      mid.y = (p0[1] + p1[1]) * 0.5;
      _col.set(colorOf(mid, rings[k].meta, rings[k + 1].meta));
      for (let j = 0; j < 6; j++, v++) {
        col[v * 3] = _col.r;
        col[v * 3 + 1] = _col.g;
        col[v * 3 + 2] = _col.b;
      }
    }
  }
  ng.setAttribute('color', new THREE.BufferAttribute(col, 3));
  ng.setAttribute('aGlow', new THREE.BufferAttribute(new Float32Array(vCount), 1));
  parts.add(ng);
  if (frontCap) stripCap(parts, half, rings[R - 1].fn, 1, frontCap);
  if (rearCap) stripCap(parts, half, rings[0].fn, -1, rearCap);
}

function stripCap(parts, half, fn, dir, colorOf) {
  const pos = [];
  const col = [];
  const pushTri = (a, b, c, hex) => {
    if (dir > 0) pos.push(...a, ...b, ...c);
    else pos.push(...a, ...c, ...b);
    _col.set(hex);
    for (let j = 0; j < 3; j++) col.push(_col.r, _col.g, _col.b);
  };
  for (let i = 0; i < half.length - 1; i++) {
    const [x0, y0] = half[i];
    const [x1, y1] = half[i + 1];
    const R0 = fn(x0, y0);
    const R1 = fn(x1, y1);
    const L0 = fn(-x0, y0);
    const L1 = fn(-x1, y1);
    const hex = colorOf((y0 + y1) * 0.5);
    if (x0 > 1e-6) pushTri(L0, R0, R1, hex);
    if (x1 > 1e-6) pushTri(L0, R1, L1, hex);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('aGlow', new THREE.Float32BufferAttribute(new Float32Array(pos.length / 3), 1));
  g.computeVertexNormals();
  parts.add(g);
}

// ---------------------------------------------------------------------------
// Nose shapes
// ---------------------------------------------------------------------------
// Raked cab face (DT8 "Tango" / EMU style): lower apron reaches furthest forward,
// the windscreen leans back, the plan view pinches slightly at the corners.
function rakedNoseFn(st, zS, t) {
  const { floor, roof, noseLen, rake, pinch, drop } = st;
  return (x, y) => {
    const h = (y - floor) / (roof - floor);
    const sx = 1 - pinch * t * t * (0.45 + 0.55 * h);
    const sy = 1 - drop * t * t;
    return [x * sx, floor + (y - floor) * sy, zS + noseLen * t * (1 - rake * Math.pow(h, 1.3))];
  };
}

// Long duck-bill bullet nose (Shinkansen / CRH style): roof sweeps down to a low tip.
function bulletNoseFn(st, zS, t) {
  const { floor, noseLen } = st;
  const sy = Math.pow(1 - Math.pow(t, 1.65), 0.78);
  const sx = Math.pow(1 - Math.pow(t, 2.7), 0.5);
  const lift = 0.16 * t * t;
  return (x, y) => [x * sx, floor + lift + (y - floor) * sy, zS + noseLen * t];
}

const identityRing = z => (x, y) => [x, y, z];

// ---------------------------------------------------------------------------
// Train styles (all dimensions in metres)
// ---------------------------------------------------------------------------
const BASE = {
  hw: 1.4,
  floor: 0.55,
  roof: 3.25,
  wLo: 1.55,
  wHi: 2.45,
  stripe: [1.05, 1.3],
  noseLen: 1.2,
  nose: 'raked',
  cab: 'default',
  rake: 0.32,
  pinch: 0.1,
  drop: 0.1,
  wsLo: 1.4,
  wsHi: 2.65,
  doorFracs: [0.25, 0.75],
  doorW: 1.3,
  pitch: 1.7,
  hvac: true,
  electric: true,
  doorStripe: false
};

const STYLES = {
  express_emu: {
    roof: 3.05, wLo: 1.6, wHi: 2.22, stripe: [1.12, 1.3], noseLen: 9.5, nose: 'bullet',
    cab: 'bullet', wsLo: 0, wsHi: 0, doorFracs: [0.04], doorW: 0.95, pitch: 1.05, hvac: false
  },
  intercity: {
    roof: 3.35, wLo: 1.5, wHi: 2.38, stripe: [1.08, 1.3], noseLen: 3.4, cab: 'intercity',
    rake: 0.55, pinch: 0.2, drop: 0.2, wsLo: 1.42, wsHi: 2.78, doorFracs: [0.09, 0.91], doorW: 1.1, pitch: 1.5
  },
  regional_dmu: {
    electric: false, noseLen: 1.15, cab: 'dmu_gangway', rake: 0.28, wsHi: 2.62
  },
  metro_loop: {
    noseLen: 0.75, cab: 'metro_loop', rake: 0.2, pinch: 0.07, drop: 0.05, wsLo: 1.32, wsHi: 2.6,
    doorFracs: [0.12, 0.37, 0.63, 0.88], doorW: 1.3, doorStripe: true, stripe: [2.5, 2.62], pitch: 1.4
  },
  metro_subway: {
    noseLen: 0.65, cab: 'metro_subway', rake: 0.16, pinch: 0.06, drop: 0.04, wsLo: 1.32, wsHi: 2.6,
    doorFracs: [0.12, 0.37, 0.63, 0.88], doorW: 1.3, doorStripe: true, stripe: [1.1, 1.38], pitch: 1.4
  },
  urban_tram: {
    floor: 0.35, roof: 3.3, wLo: 1.25, wHi: 2.45, stripe: [0.82, 1.02], noseLen: 1.25, cab: 'tram_tango',
    rake: 0.32, pinch: 0.16, drop: 0.08, wsLo: 1.05, wsHi: 2.7, doorFracs: [0.2, 0.48, 0.76],
    doorW: 1.3, doorStripe: true, pitch: 1.9
  },
  coastal_scenic: {
    electric: false, roof: 3.4, wLo: 1.3, wHi: 2.78, stripe: [0.92, 1.12], noseLen: 1.6, cab: 'scenic_visor',
    rake: 0.42, pinch: 0.15, drop: 0.12, wsLo: 1.16, wsHi: 2.88, skylight: true,
    doorFracs: [0.08, 0.92], doorW: 1.0, pitch: 2.4
  },
  freight_loco: {
    hw: 1.42, floor: 0.95, roof: 3.85, wLo: 2.15, wHi: 2.95, stripe: [1.35, 1.62], noseLen: 1.35,
    cab: 'freight_loco', rake: 0.34, pinch: 0.08, drop: 0.06, wsLo: 2.1, wsHi: 3.05, doorFracs: [], hvac: false
  }
};

function styleFor(key) {
  const st = { ...BASE, ...(STYLES[key] || {}) };
  st.sY = st.sY ?? Math.max(st.wHi, st.wsHi || 0) + 0.3;
  return st;
}

// ---------------------------------------------------------------------------
// Shared sub-assemblies
// ---------------------------------------------------------------------------
function addBogie(p, z, frameY = 0.5, gauge = 0.76) {
  for (const s of [-1, 1]) {
    p.box(0.16, 0.32, 2.6, s * 1.0, frameY, z, C.under);
    p.box(0.22, 0.16, 0.36, s * 1.04, frameY - 0.04, z - 0.95, C.wheel);
    p.box(0.22, 0.16, 0.36, s * 1.04, frameY - 0.04, z + 0.95, C.wheel);
  }
  p.box(1.84, 0.18, 0.5, 0, frameY + 0.06, z, C.under);
  for (const s of [-1, 1]) {
    for (const dz of [-0.95, 0.95]) p.cylX(0.42, 0.14, 10, s * gauge, 0.42, z + dz, C.wheel);
  }
}

// Scissor pantograph (after transport-simulator parts.ts addPantograph):
// 4 insulators seated flush into roof crown, 1.45m base, 4-arm diamond frame, 1.85m contact shoe.
function addPantograph(p, z, roofCrownY) {
  const insBotY = roofCrownY - 0.04;
  const baseY = roofCrownY + 0.08;
  for (const ix of [-0.55, 0.55]) {
    for (const iz of [-0.22, 0.22]) {
      p.cylY(0.065, 0.085, 0.12, 6, ix, insBotY + 0.05, z + iz, C.mask);
    }
  }
  p.box(1.45, 0.12, 0.72, 0, baseY, z, C.metal);
  // Lower and upper scissor arms
  const knee = 0.44;
  for (const sx of [-0.36, 0.36]) {
    p.box(0.055, 0.055, 0.96, sx, baseY + knee * 0.5, z - 0.24, C.metal, -0.78, 0, 0);
    p.box(0.05, 0.05, 0.92, sx * 0.65, baseY + knee * 1.35, z - 0.22, C.metal, 0.85, 0, 0);
  }
  // Crossbar & 1.85m collector shoe with upturned horns
  p.box(0.92, 0.045, 0.06, 0, baseY + knee * 1.82, z, C.metal);
  p.box(1.85, 0.055, 0.15, 0, baseY + knee * 1.88, z, C.metal);
  for (const sx of [-0.95, 0.95]) {
    p.box(0.12, 0.045, 0.14, sx, baseY + knee * 1.86, z, C.mask, 0, 0, sx > 0 ? 0.35 : -0.35);
  }
}

function addHvac(p, z, roofY, len = 2.1) {
  p.box(1.55, 0.26, len, 0, roofY + 0.09, z, C.roofEquip);
  for (let i = -2; i <= 2; i++) p.box(1.25, 0.03, 0.07, 0, roofY + 0.235, z + i * len * 0.16, C.mask);
}

function addSideWindowsAndDoors(p, st, livery, zA, zB, xAt) {
  const L = zB - zA;
  const doorZ = st.doorFracs.map(f => zA + f * L);
  const doorCol = st.doorStripe ? livery.stripe : shade(livery.body, 0.86);
  const winMidY = (st.wLo + st.wHi) * 0.5;
  const xWin = xAt(winMidY);
  for (const s of [-1, 1]) {
    for (let z = zA + 0.55; z <= zB - 0.45; z += st.pitch) {
      if (doorZ.some(dz => Math.abs(z - dz) < st.doorW * 0.5 + 0.22)) continue;
      p.box(0.05, st.wHi - st.wLo + 0.02, 0.16, s * (xWin + 0.012), winMidY, z, livery.body);
    }
    for (const dz of doorZ) {
      const top = Math.min(st.sY - 0.05, st.wHi + 0.2);
      const bot = st.floor + 0.1;
      const xDoor = xAt((top + bot) * 0.5) + 0.02;
      p.box(0.045, top - bot, st.doorW, s * xDoor, (top + bot) * 0.5, dz, doorCol);
      p.box(0.06, Math.min(0.85, st.wHi - st.wLo), st.doorW - 0.32, s * (xDoor + 0.01), winMidY + 0.02, dz, C.glass);
      p.box(0.07, top - bot, 0.04, s * (xDoor + 0.012), (top + bot) * 0.5, dz, C.mask);
    }
  }
}

// ---------------------------------------------------------------------------
// Differentiated Cab Fronts per Train Class (with emissive aGlow lights)
// ---------------------------------------------------------------------------
function addCabFrontDetails(p, st, livery, fn) {
  const cab = st.cab;
  const yBot = st.floor;
  const zBottom = fn(0, yBot)[2];
  const edgeBot = Math.abs(fn(st.hw, yBot)[0]);

  // Helper to place a flush panel on the raked face at height y
  const facePt = (xFrac, y) => {
    const c = fn(0, y);
    const e = Math.abs(fn(st.hw, y)[0]);
    return [xFrac * e, y, c[2]];
  };

  // Pilot / anti-climber skirt
  p.box(edgeBot * 1.56, Math.max(0.24, yBot - 0.08), 0.28, 0, (yBot + 0.08) * 0.5 + 0.04, zBottom - 0.16, C.under);

  if (cab === 'tram_tango') {
    // DT8 Tango style: curved apron bow, central windscreen divider + wipers, round corner light clusters
    const apronY = yBot + 0.22;
    const ap = fn(0, apronY);
    p.box(edgeBot * 1.62, 0.24, 0.26, 0, apronY, ap[2] - 0.04, livery.stripe);
    p.box(0.46, 0.22, 0.2, 0, yBot + 0.08, zBottom + 0.02, C.mask); // coupler recess

    // Central windscreen divider + twin wipers
    const wsMidY = (st.wsLo + st.wsHi) * 0.5;
    const wsPt = fn(0, wsMidY);
    const dz = fn(0, st.wsHi)[2] - fn(0, st.wsLo)[2];
    const dy = st.wsHi - st.wsLo;
    const rakeAngle = -Math.atan2(dz, dy);
    p.box(0.07, dy * 1.04, 0.08, 0, wsMidY, wsPt[2] + 0.02, C.mask, rakeAngle, 0, 0);
    for (const sx of [-0.36, 0.36]) {
      p.box(0.03, 0.52, 0.04, sx, st.wsLo + 0.28, fn(0, st.wsLo + 0.28)[2] + 0.03, C.mask, rakeAngle, 0, 0.18);
    }

    // Round corner light clusters (headlight + amber indicator + red tail lamp)
    const yL = yBot + 0.44;
    const ptL = fn(0, yL);
    const eL = Math.abs(fn(st.hw, yL)[0]);
    for (const s of [-1, 1]) {
      p.box(0.46, 0.2, 0.08, s * eL * 0.66, yL, ptL[2] + 0.02, C.mask);
      p.cylZ(0.075, 0.08, 10, s * eL * 0.56, yL, ptL[2] + 0.055, C.head, 1.0);
      p.cylZ(0.045, 0.08, 8, s * eL * 0.72, yL + 0.03, ptL[2] + 0.055, C.amber, 0.7);
      p.cylZ(0.045, 0.08, 8, s * eL * 0.79, yL - 0.03, ptL[2] + 0.055, C.tail, 1.0);
    }
  } else if (cab === 'dmu_gangway') {
    // Regional DMU: central gangway door (贯通门) + twin upper marker lights + lower lamp clusters
    const gBot = yBot + 0.18;
    const gTop = st.wsHi + 0.06;
    const gMid = (gBot + gTop) * 0.5;
    const gPt = fn(0, gMid);
    const rakeAngle = -Math.atan2(fn(0, gTop)[2] - fn(0, gBot)[2], gTop - gBot);
    p.box(0.76, gTop - gBot, 0.09, 0, gMid, gPt[2] + 0.02, shade(livery.body, 0.85), rakeAngle, 0, 0);
    p.box(0.84, gTop - gBot + 0.04, 0.06, 0, gMid, gPt[2] + 0.005, C.rubber, rakeAngle, 0, 0);
    p.box(0.5, 0.66, 0.1, 0, (st.wsLo + st.wsHi) * 0.5, fn(0, (st.wsLo + st.wsHi) * 0.5)[2] + 0.03, C.glass, rakeAngle, 0, 0);

    const yL = yBot + 0.48;
    const ptL = fn(0, yL);
    const eL = Math.abs(fn(st.hw, yL)[0]);
    for (const s of [-1, 1]) {
      p.box(0.4, 0.16, 0.08, s * eL * 0.66, yL, ptL[2] + 0.02, C.mask);
      p.box(0.18, 0.11, 0.06, s * eL * 0.58, yL, ptL[2] + 0.055, C.head, 0, 0, 0, 1.0);
      p.box(0.1, 0.1, 0.06, s * eL * 0.78, yL, ptL[2] + 0.055, C.tail, 0, 0, 0, 1.0);
    }
    p.box(0.38, 0.2, 0.35, 0, yBot + 0.04, zBottom + 0.04, C.mask); // front coupler
  } else if (cab === 'metro_loop') {
    // Yamanote / E235 style: crisp painted stripe frame around dark front + offset emergency door
    const fBot = st.wsLo - 0.16;
    const fTop = st.wsHi + 0.18;
    const fMid = (fBot + fTop) * 0.5;
    const fPt = fn(0, fMid);
    const eF = Math.abs(fn(st.hw, fMid)[0]);
    const rakeAngle = -Math.atan2(fn(0, fTop)[2] - fn(0, fBot)[2], fTop - fBot);
    for (const s of [-1, 1]) {
      p.box(0.12, fTop - fBot, 0.08, s * (eF * 0.88), fMid, fPt[2] + 0.02, livery.stripe, rakeAngle, 0, 0);
    }
    p.box(eF * 1.82, 0.12, 0.08, 0, fTop, fn(0, fTop)[2] + 0.02, livery.stripe, rakeAngle, 0, 0);
    p.box(eF * 1.82, 0.12, 0.08, 0, fBot, fn(0, fBot)[2] + 0.02, livery.stripe, rakeAngle, 0, 0);
    // Offset emergency door pillar
    p.box(0.06, st.wsHi - st.wsLo + 0.04, 0.08, 0.34, (st.wsLo + st.wsHi) * 0.5, fn(0, (st.wsLo + st.wsHi) * 0.5)[2] + 0.025, C.mask, rakeAngle, 0, 0);

    const yL = yBot + 0.44;
    const ptL = fn(0, yL);
    const eL = Math.abs(fn(st.hw, yL)[0]);
    for (const s of [-1, 1]) {
      p.box(0.42, 0.15, 0.08, s * eL * 0.64, yL, ptL[2] + 0.02, C.mask);
      p.box(0.22, 0.1, 0.06, s * eL * 0.58, yL, ptL[2] + 0.055, C.head, 0, 0, 0, 1.0);
      p.box(0.1, 0.09, 0.06, s * eL * 0.78, yL, ptL[2] + 0.055, C.tail, 0, 0, 0, 1.0);
    }
  } else if (cab === 'metro_subway') {
    // Subway cab: central emergency gangway door + wide wraparound windscreen + colored brow band
    const gBot = yBot + 0.14;
    const gTop = st.wsHi + 0.02;
    const gMid = (gBot + gTop) * 0.5;
    const gPt = fn(0, gMid);
    const rakeAngle = -Math.atan2(fn(0, gTop)[2] - fn(0, gBot)[2], gTop - gBot);
    p.box(0.66, gTop - gBot, 0.08, 0, gMid, gPt[2] + 0.02, livery.stripe, rakeAngle, 0, 0);
    p.box(0.48, 0.68, 0.1, 0, (st.wsLo + st.wsHi) * 0.5, fn(0, (st.wsLo + st.wsHi) * 0.5)[2] + 0.03, C.glass, rakeAngle, 0, 0);

    const yL = yBot + 0.44;
    const ptL = fn(0, yL);
    const eL = Math.abs(fn(st.hw, yL)[0]);
    for (const s of [-1, 1]) {
      p.box(0.4, 0.16, 0.08, s * eL * 0.66, yL, ptL[2] + 0.02, C.mask);
      p.box(0.2, 0.11, 0.06, s * eL * 0.58, yL, ptL[2] + 0.055, C.head, 0, 0, 0, 1.0);
      p.box(0.1, 0.1, 0.06, s * eL * 0.78, yL, ptL[2] + 0.055, C.tail, 0, 0, 0, 1.0);
    }
  } else if (cab === 'scenic_visor') {
    // Coastal scenic: overhanging observation roof visor + tall panoramic glass + retro-modern round lamps
    const visorY = st.wsHi + 0.14;
    const vp = fn(0, visorY);
    const eV = Math.abs(fn(st.hw, visorY)[0]);
    p.box(eV * 1.92, 0.16, 0.42, 0, visorY, vp[2] + 0.16, livery.roof);

    const yL = yBot + 0.46;
    const ptL = fn(0, yL);
    const eL = Math.abs(fn(st.hw, yL)[0]);
    p.box(eL * 1.75, 0.12, 0.1, 0, yL - 0.16, ptL[2] + 0.02, livery.stripe);
    for (const s of [-1, 1]) {
      p.box(0.42, 0.18, 0.08, s * eL * 0.65, yL, ptL[2] + 0.02, C.mask);
      p.cylZ(0.08, 0.08, 10, s * eL * 0.56, yL, ptL[2] + 0.055, C.head, 1.0);
      p.cylZ(0.048, 0.08, 8, s * eL * 0.76, yL, ptL[2] + 0.055, C.tail, 1.0);
    }
  } else if (cab === 'intercity') {
    // Bwegt / Euro-intercity: streamlined tapered nose, painted brow, recessed mask, horizontal lamp bar
    const yL = yBot + 0.44;
    const ptL = fn(0, yL);
    const eL = Math.abs(fn(st.hw, yL)[0]);
    p.box(0.55, 0.22, 0.34, 0, yBot + 0.1, zBottom + 0.05, C.mask); // coupler shroud
    for (const s of [-1, 1]) {
      p.box(0.46, 0.16, 0.09, s * eL * 0.62, yL, ptL[2] + 0.02, C.mask);
      p.box(0.24, 0.1, 0.07, s * eL * 0.56, yL, ptL[2] + 0.055, C.head, 0, 0, 0, 1.0);
      p.box(0.11, 0.09, 0.07, s * eL * 0.78, yL, ptL[2] + 0.055, C.tail, 0, 0, 0, 1.0);
    }
  } else if (cab === 'freight_loco') {
    // Heavy electric locomotive: split windscreen pillar, heavy buffer beam, cowcatcher, twin couplers
    const wsMidY = (st.wsLo + st.wsHi) * 0.5;
    const rakeAngle = -Math.atan2(fn(0, st.wsHi)[2] - fn(0, st.wsLo)[2], st.wsHi - st.wsLo);
    p.box(0.1, st.wsHi - st.wsLo + 0.04, 0.08, 0, wsMidY, fn(0, wsMidY)[2] + 0.02, livery.body, rakeAngle, 0, 0);

    // Heavy buffer beam & hazard bumper
    const beamY = yBot + 0.18;
    const bp = fn(0, beamY);
    p.box(edgeBot * 1.9, 0.28, 0.22, 0, beamY, bp[2] + 0.05, livery.stripe);
    p.box(0.4, 0.26, 0.52, 0, 0.92, bp[2] + 0.22, C.mask); // front coupler at unified 0.92m
    for (const s of [-1, 1]) {
      p.cylZ(0.1, 0.22, 8, s * 0.88, beamY, bp[2] + 0.16, C.mask); // buffers
    }

    const yL = yBot + 0.56;
    const ptL = fn(0, yL);
    const eL = Math.abs(fn(st.hw, yL)[0]);
    for (const s of [-1, 1]) {
      p.box(0.46, 0.2, 0.08, s * eL * 0.66, yL, ptL[2] + 0.02, C.mask);
      p.cylZ(0.08, 0.08, 10, s * eL * 0.58, yL, ptL[2] + 0.055, C.head, 1.0);
      p.cylZ(0.05, 0.08, 8, s * eL * 0.78, yL, ptL[2] + 0.055, C.tail, 1.0);
    }
  } else {
    const y = yBot + 0.48;
    const pt = fn(0, y);
    const edge = Math.abs(fn(st.hw, y)[0]);
    for (const s of [-1, 1]) {
      p.box(0.42, 0.17, 0.08, s * edge * 0.66, y, pt[2] + 0.02, C.mask);
      p.box(0.2, 0.12, 0.06, s * edge * 0.6, y, pt[2] + 0.06, C.head, 0, 0, 0, 1.0);
      p.box(0.1, 0.1, 0.06, s * edge * 0.79, y, pt[2] + 0.06, C.tail, 0, 0, 0, 1.0);
    }
  }

  // LED destination header display (with emissive aGlow)
  if (st.wsHi) {
    const yD = st.wsHi + 0.07;
    const pd = fn(0, yD);
    const w = Math.abs(fn(st.hw, yD)[0]) * 0.72;
    p.box(w, 0.1, 0.05, 0, yD, pd[2] + 0.025, C.led, 0, 0, 0, 0.85);
  }
}

// ---------------------------------------------------------------------------
// Passenger car (EMU / DMU / metro / tram / bullet)
// ---------------------------------------------------------------------------
function buildPassengerCar(cls, role, withPanto) {
  const st = styleFor(cls.code);
  const L = carLengthM(cls, role === 'head' ? 0 : 1);
  const { pts: half, xAt } = makeProfile(st);
  const livery = {
    body: cls.bodyColor,
    stripe: cls.stripeColor,
    roof: cls.roofColor,
    window: C.glass,
    skirt: C.under,
    glass: C.glass,
    mask: C.mask
  };
  const p = new Parts();
  const z0 = -L / 2;
  const isHead = role === 'head';
  const zN = isHead ? L / 2 - st.noseLen : L / 2;

  const rings = [
    { fn: identityRing(z0), meta: { t: -1 } },
    { fn: identityRing(zN), meta: { t: 0 } }
  ];
  let noseFnAt = null;
  if (isHead) {
    const bullet = st.nose === 'bullet';
    const steps = bullet ? 13 : 5;
    const tMax = bullet ? 0.985 : 1;
    noseFnAt = t => (bullet ? bulletNoseFn(st, zN, t) : rakedNoseFn(st, zN, t));
    for (let k = 1; k <= steps; k++) {
      const t = (k / steps) * tMax;
      rings.push({ fn: noseFnAt(t), meta: { t } });
    }
  }

  const sideColor = (mid, mA, mB) => {
    let band = bandOf(st, mid.y);
    const inNose = mA.t >= 0;
    if (st.skylight && band === 'roof' && Math.abs(mid.x) < 0.95 && !inNose) return C.glassSky;
    if (inNose) {
      const tm = (mA.t + mB.t) * 0.5;
      if (st.nose === 'bullet') {
        const h = (mid.y - st.floor) / (st.roof - st.floor);
        if (tm > 0.28 && tm < 0.56 && h > 0.6) return C.glass;
        if (band === 'window' && tm > 0.06) band = 'body';
        if (band === 'roof') band = 'body';
      }
    }
    return livery[band];
  };
  const frontCap = mid => livery[capBand(st, mid)] ?? livery.body;
  const rearCap = mid => {
    // Darken gangway-facing flat end walls so no bright body gap shows between coupled cars
    if (mid >= st.floor + 0.1 && mid <= st.sY + 0.05) return C.rubber;
    const b = bandOf(st, mid);
    return b === 'window' ? livery.body : livery[b];
  };
  loft(p, half, rings, sideColor, isHead ? frontCap : rearCap, rearCap);

  addSideWindowsAndDoors(p, st, livery, z0 + 0.25, zN - 0.15, xAt);

  // under-frame, bogies, full-height gangway bellows
  const bogieA = z0 + 2.2;
  const bogieB = isHead ? Math.min(L / 2 - 2.0, zN + st.noseLen * 0.3) : L / 2 - 2.2;
  addBogie(p, bogieA, st.floor - 0.05);
  addBogie(p, bogieB, st.floor - 0.05);
  const ufLen = Math.max(1, bogieB - bogieA - 3.0);
  p.box(2.1, 0.32, ufLen, 0, st.floor - 0.12, (bogieA + bogieB) * 0.5, C.under);

  const gwW = st.cab === 'tram_tango' ? 2.42 : 2.24;
  const gwBot = st.floor + 0.06;
  const gwTop = st.sY + 0.08;
  const gwH = gwTop - gwBot;
  const gwY = (gwBot + gwTop) * 0.5;
  p.box(gwW, gwH, 0.56, 0, gwY, z0 - 0.08, C.rubber);
  if (!isHead) p.box(gwW, gwH, 0.56, 0, gwY, L / 2 + 0.08, C.rubber);

  // roof equipment
  const roofY = st.roof - 0.02;
  if (st.hvac) {
    const cz = (z0 + zN) * 0.5;
    const span = zN - z0;
    if (span > 7) {
      addHvac(p, cz - span * 0.27, roofY);
      addHvac(p, cz + span * 0.27, roofY);
    } else {
      addHvac(p, cz, roofY);
    }
  } else if (st.nose === 'bullet') {
    p.box(1.0, 0.08, zN - z0 - 1.0, 0, roofY + 0.02, (z0 + zN) * 0.5, livery.roof);
  }
  if (withPanto && st.electric) addPantograph(p, (z0 + zN) * 0.5, st.roof);
  if (!st.electric) {
    p.cylY(0.09, 0.11, 0.38, 8, 0.35, roofY + 0.18, z0 + 1.6, C.mask);
    p.cylY(0.09, 0.11, 0.38, 8, -0.35, roofY + 0.18, z0 + 1.6, C.mask);
    p.box(1.3, 0.16, 1.3, 0, roofY + 0.06, z0 + 2.9, C.roofEquip);
  }

  if (isHead) {
    if (st.nose === 'bullet') {
      const fn = noseFnAt(0.8);
      const y = st.floor + 0.62;
      for (const s of [-1, 1]) {
        const q = fn(s * xAt(y), y);
        p.box(0.11, 0.14, 0.58, q[0] + s * 0.01, q[1], q[2], C.head, 0, 0, 0, 1.0);
        const qt = fn(s * xAt(y + 0.16), y + 0.16);
        p.box(0.07, 0.06, 0.24, qt[0] + s * 0.01, qt[1], qt[2] - 0.12, C.tail, 0, 0, 0, 0.85);
      }
      const tip = noseFnAt(0.985)(0, st.floor + 0.2);
      p.box(0.5, 0.18, 0.35, 0, tip[1] - 0.05, tip[2] - 0.2, C.mask);
    } else {
      addCabFrontDetails(p, st, livery, noseFnAt(1));
      for (const s of [-1, 1]) {
        p.box(0.05, 0.26, 0.17, s * (st.hw + 0.12), st.wHi, zN - 0.15, C.mask);
      }
    }
  }
  return p.build();
}

// ---------------------------------------------------------------------------
// Freight: 20m locomotive + 15m wagon family (box / tank / hopper / container flat)
// ---------------------------------------------------------------------------
function buildFreightLoco(cls) {
  const st = styleFor('freight_loco');
  const L = carLengthM(cls, 0);
  const { pts: half, xAt } = makeProfile(st);
  const livery = {
    body: cls.bodyColor,
    stripe: cls.stripeColor,
    roof: cls.roofColor ?? 0x3a444b,
    window: cls.bodyColor,
    skirt: C.under,
    glass: C.glass,
    mask: C.mask
  };
  const p = new Parts();
  const z0 = -L / 2;
  const zN = L / 2 - st.noseLen;
  const rings = [
    { fn: identityRing(z0), meta: { t: -1 } },
    { fn: identityRing(zN), meta: { t: 0 } }
  ];
  const noseAt = t => rakedNoseFn(st, zN, t);
  for (let k = 1; k <= 5; k++) rings.push({ fn: noseAt(k / 5), meta: { t: k / 5 } });
  const sideColor = (mid, mA) => {
    const band = bandOf(st, mid.y);
    if (band === 'window' && mA.t >= 0) return C.glass;
    return livery[band];
  };
  const frontCap = mid => livery[capBand(st, mid)] ?? livery.body;
  const rearCap = mid => livery[bandOf(st, mid)];
  loft(p, half, rings, sideColor, frontCap, rearCap);

  for (const s of [-1, 1]) {
    const x = xAt(2.55) + 0.015;
    p.box(0.05, st.wHi - st.wLo, 0.9, s * x, (st.wLo + st.wHi) * 0.5, zN - 0.75, C.glass);
    p.box(0.045, 2.0, 0.75, s * (xAt(2) + 0.02), st.floor + 1.2, zN - 1.8, shade(livery.body, 0.82));
    for (let z = z0 + 0.9; z < zN - 2.5; z += 1.15) {
      p.box(0.05, 0.62, 0.78, s * x, 2.5, z, C.mask);
    }
  }
  addBogie(p, z0 + 2.6, st.floor - 0.1);
  addBogie(p, L / 2 - 2.4, st.floor - 0.1);
  p.box(2.3, 0.4, L - 6.2, 0, st.floor - 0.18, 0, C.under);
  const roofY = st.roof - 0.02;
  addPantograph(p, z0 + 2.8, st.roof);
  addPantograph(p, zN - 1.8, st.roof);
  p.box(1.5, 0.22, 3.2, 0, roofY + 0.08, (z0 + zN) * 0.5, C.roofEquip);
  addCabFrontDetails(p, st, livery, noseAt(1));
  // Rear coupler unified at y = 0.92m
  p.box(0.36, 0.26, 0.62, 0, 0.92, z0 - 0.18, C.mask);
  return p.build();
}

const WAGON_TYPES = ['box', 'tank', 'hopper', 'container'];

function addWagonChassis(p, L, deckY) {
  p.box(2.7, 0.24, L - 0.15, 0, deckY - 0.12, 0, C.under);
  p.box(0.34, 0.26, 0.56, 0, 0.92, -L / 2 - 0.14, C.mask);
  p.box(0.34, 0.26, 0.56, 0, 0.92, L / 2 + 0.14, C.mask);
  addBogie(p, -L / 2 + 1.7, 0.55);
  addBogie(p, L / 2 - 1.7, 0.55);
}

function buildWagon(cls, type, color, color2) {
  const L = carLengthM(cls, 1);
  const p = new Parts();
  const deckY = 1.05;
  addWagonChassis(p, L, deckY);
  const dark = shade(color, 0.72);
  if (type === 'box') {
    const h = 2.62;
    p.box(2.8, h, L - 0.2, 0, deckY + h / 2, 0, color);
    const roof = new THREE.CylinderGeometry(1.6, 1.6, L - 0.2, 14, 1, false, -0.62, 1.24);
    roof.rotateX(-Math.PI / 2);
    roof.scale(1, 0.28, 1);
    roof.translate(0, deckY + h - 0.3, 0);
    p.add(roof, shade(color, 0.9));
    for (const s of [-1, 1]) {
      for (let z = -L / 2 + 0.7; z < L / 2 - 0.4; z += 1.05) {
        p.box(0.04, h - 0.1, 0.08, s * 1.42, deckY + h / 2, z, dark);
      }
      p.box(0.05, h - 0.35, 2.0, s * 1.43, deckY + h / 2 - 0.1, 0, dark);
    }
  } else if (type === 'tank') {
    const r = 1.24;
    const cy = deckY + r + 0.14;
    p.cylZ(r, L - 1.4, 18, 0, cy, 0, color);
    for (const s of [-1, 1]) {
      const end = new THREE.SphereGeometry(r, 18, 8, 0, Math.PI * 2, 0, Math.PI / 2);
      end.rotateX(s * Math.PI / 2);
      end.scale(1, 1, 0.45);
      end.translate(0, cy, s * (L / 2 - 0.7));
      p.add(end, color);
      p.box(2.6, 0.18, 0.18, 0, deckY + 0.2, s * (L / 2 - 1.5), C.under);
    }
    p.cylY(0.42, 0.42, 0.3, 12, 0, cy + r + 0.06, 0, shade(color, 0.85));
    p.box(0.7, 0.05, L - 2.0, 0, cy + r - 0.02, 0, C.metal);
    for (const s of [-1, 1]) p.box(0.06, 0.14, L - 1.6, s * 1.0, cy + r * 0.72, 0, dark);
  } else if (type === 'hopper') {
    const h = 2.55;
    for (const s of [-1, 1]) {
      p.box(0.12, h, L - 0.2, s * 1.36, deckY + h / 2, 0, color);
      p.box(2.84, h, 0.12, 0, deckY + h / 2, s * (L / 2 - 0.16), color);
      for (let z = -L / 2 + 0.8; z < L / 2 - 0.5; z += 1.25) {
        p.box(0.1, h + 0.04, 0.12, s * 1.43, deckY + h / 2, z, dark);
      }
      p.box(1.6, 0.45, 1.4, 0, deckY - 0.04, s * 1.4, dark, 0, 0, 0);
    }
    const load = new THREE.CylinderGeometry(1.3, 1.3, L - 0.6, 10, 1, false, -0.9, 1.8);
    load.rotateX(-Math.PI / 2);
    load.scale(1.02, 0.28, 1);
    load.translate(0, deckY + h - 0.42, 0);
    p.add(load, C.coal);
  } else {
    p.box(2.6, 0.18, L - 0.15, 0, deckY + 0.09, 0, C.under);
    const two = L > 11.5;
    const boxes = two
      ? [
        { z: -L / 4, len: L / 2 - 0.3, c: color },
        { z: L / 4, len: L / 2 - 0.3, c: color2 }
      ]
      : [{ z: 0, len: L - 0.4, c: color }];
    const h = 2.55;
    for (const b of boxes) {
      p.box(2.45, h, b.len, 0, deckY + 0.18 + h / 2, b.z, b.c);
      const ribC = shade(b.c, 0.78);
      for (const s of [-1, 1]) {
        for (let z = b.z - b.len / 2 + 0.3; z < b.z + b.len / 2 - 0.2; z += 0.42) {
          p.box(0.03, h - 0.12, 0.05, s * 1.24, deckY + 0.18 + h / 2, z, ribC);
        }
      }
      p.box(2.47, 0.08, b.len + 0.02, 0, deckY + 0.18 + h - 0.04, b.z, ribC);
    }
  }
  return p.build();
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------
const geometryCache = new Map();
let sharedMaterial = null;

export function getTrainMaterial() {
  if (!sharedMaterial) {
    sharedMaterial = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.34,
      metalness: 0.16,
      envMapIntensity: 0.92
    });
    sharedMaterial.onBeforeCompile = shader => {
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          '#include <common>\nattribute float aGlow;\nvarying float vGlow;'
        )
        .replace(
          '#include <begin_vertex>',
          '#include <begin_vertex>\nvGlow = aGlow;'
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          '#include <common>\nvarying float vGlow;'
        )
        .replace(
          '#include <emissivemap_fragment>',
          '#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * vGlow * 0.95;'
        );
    };
    sharedMaterial.customProgramCacheKey = () => 'train-pbr-glow-v2';
  }
  return sharedMaterial;
}

function cached(key, make) {
  let g = geometryCache.get(key);
  if (!g) {
    g = make();
    geometryCache.set(key, g);
  }
  return g;
}

/**
 * Returns the shared geometry for car `ci` of a train and whether it must be
 * flipped 180° (rear-facing driving trailer).
 */
export function getCarGeometry(cls, ci, carCount, lineIndex = 0) {
  if (cls.isFreight) {
    if (ci === 0) {
      return { geometry: cached(`loco|${cls.code}|${cls.bodyColor}|${cls.stripeColor}`, () => buildFreightLoco(cls)), flip: false };
    }
    const li = Math.abs(lineIndex | 0);
    const colors = cls.wagonColors || [cls.bodyColor];
    const type = WAGON_TYPES[(ci * 3 + li) % WAGON_TYPES.length];
    const color = colors[(ci + li) % colors.length];
    const color2 = colors[(ci + li + 2) % colors.length];
    return {
      geometry: cached(`wagon|${type}|${color}|${color2}|${cls.code}`, () => buildWagon(cls, type, color, color2)),
      flip: false
    };
  }
  const isHead = ci === 0;
  const isTail = ci === carCount - 1 && carCount >= 2;
  const role = isHead || isTail ? 'head' : 'mid';
  const withPanto = role === 'head' ? carCount <= 2 && ci === 0 : ci % 2 === 1;
  const key = `pax|${cls.code}|${role}|${withPanto ? 1 : 0}|${cls.bodyColor}|${cls.stripeColor}|${cls.roofColor}`;
  return {
    geometry: cached(key, () => buildPassengerCar(cls, role, withPanto)),
    flip: isTail && !isHead
  };
}

export function clearTrainModelCache() {
  for (const g of geometryCache.values()) g.dispose();
  geometryCache.clear();
}
