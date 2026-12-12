/**
 * Full-fleet adapter for transport-simulator's real 3D vehicle models
 * (src/vendor/transport-simulator/vehicles/).
 *
 * - Every passenger train class (G/D/S/Y/M/T/C) renders with authentic
 *   transport-simulator geometry across the ENTIRE map via a 2-draw-call baked
 *   mesh (merged vertex-colored opaque shell + merged tinted glass) for 60 FPS.
 * - Followed and nearby close-up trains seamlessly upgrade to the full unmerged
 *   PBR transport-simulator hierarchy (clearcoat, LED destination displays,
 *   interior seating/handrails, doors, roof HVAC, pantographs, bogies).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { buildTransitVehicle } from '../vendor/transport-simulator/vehicles/index';
import { MODEL_UNITS_PER_M } from './trainModels.js';

const DESIGN_MAP = {
  // G 特快动车组: El Insurgente CAF (buildSBahnVehicle 曲面前脸高速城际动车)
  express_emu: {
    id: 'cdmx-insurgente-caf',
    vehicleDesignId: 'cdmx-insurgente-caf',
    vehicleKind: 's-bahn',
    modeId: 's-bahn',
    line: 'G',
    destination: 'EXPRESS',
    lineAccentColor: '#c8102e'
  },
  // D 城际快速列: DB BR 430 (buildSBahnVehicle 德国国铁红白城际快车)
  intercity: {
    id: 'db-br430-sbahn',
    vehicleDesignId: 'db-br430-sbahn',
    vehicleKind: 's-bahn',
    modeId: 's-bahn',
    line: 'D',
    destination: 'INTERCITY',
    lineAccentColor: '#d42027'
  },
  // S 地方通勤列: Karlsruhe AVG Citylink (procedural.ts 经典黄红双流制市域车)
  regional_dmu: {
    id: 'karlsruhe-avg-citylink',
    vehicleDesignId: 'karlsruhe-avg-citylink',
    vehicleKind: 'stadtbahn',
    modeId: 'stadtbahn',
    line: 'S',
    destination: 'REGIONAL',
    lineAccentColor: '#0069b4'
  },
  // Y 环状电车: Stuttgart SSB DT8 Tango 黄色经典城铁 (procedural.ts createStadtbahnVehicle — 原游戏主页黄色列车!)
  metro_loop: {
    id: 'stuttgart-stadtbahn-dt8',
    vehicleDesignId: undefined,
    vehicleKind: 'stadtbahn',
    modeId: 'stadtbahn',
    line: 'U1',
    destination: 'LOOP',
    lineAccentColor: '#ffd800'
  },
  // M 市内地铁: Vancouver SkyTrain Mark III (procedural.ts createSkytrainVehicle 流线地铁)
  metro_subway: {
    id: 'vancouver-skytrain',
    vehicleDesignId: undefined,
    vehicleKind: 'skytrain',
    modeId: 'skytrain',
    line: 'M',
    destination: 'METRO',
    lineAccentColor: '#0033a0'
  },
  // T 路面电车: Karlsruhe VBK Tram (procedural.ts createKarlsruheTramVehicle 低地板电车)
  urban_tram: {
    id: 'karlsruhe-vbk-tram',
    vehicleDesignId: 'karlsruhe-vbk-tram',
    vehicleKind: 'stadtbahn',
    modeId: 'tram',
    line: 'T',
    destination: 'TRAM',
    lineAccentColor: '#e2001a'
  },
  // C 海岸观光列: Stuttgart Zacke 黄白全景观光列车 (procedural.ts createZackeVehicle — 替代简陋蓝方块!)
  coastal_scenic: {
    id: 'stuttgart-zacke',
    vehicleDesignId: undefined,
    vehicleKind: 'zacke',
    modeId: 'zacke',
    line: '10',
    destination: 'COASTAL',
    lineAccentColor: '#ffd800'
  }
};

let _sharedInteriorMat = null;
function makeInteriorDisplayMaterial() {
  if (!_sharedInteriorMat) {
    _sharedInteriorMat = new THREE.MeshBasicMaterial({ color: 0x162432 });
  }
  return _sharedInteriorMat;
}

let _sharedBakedOpaqueMat = null;
let _sharedBakedGlassMat = null;
function getBakedMaterials() {
  if (!_sharedBakedOpaqueMat) {
    _sharedBakedOpaqueMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.42,
      metalness: 0.18
    });
  }
  if (!_sharedBakedGlassMat) {
    _sharedBakedGlassMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.46,
      roughness: 0.08,
      metalness: 0.15,
      side: THREE.DoubleSide
    });
  }
  return { opaqueMat: _sharedBakedOpaqueMat, glassMat: _sharedBakedGlassMat };
}

/**
 * Bake an authentic transport-simulator car Group into a lightweight 2-draw-call
 * Group (1 merged opaque vertex-colored mesh + 1 merged tinted glass mesh)
 * with identical geometry, silhouette, proportions, and colors.
 */
function bakeCarGroup(pivot) {
  pivot.updateMatrixWorld(true);
  const invRoot = pivot.matrixWorld.clone().invert();
  const relMat = new THREE.Matrix4();
  const opaqueGeos = [];
  const glassGeos = [];
  const tmpColor = new THREE.Color();

  pivot.traverse(obj => {
    if (!obj.isMesh || !obj.geometry || !obj.visible) return;
    const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
    if (!mat) return;

    const raw = obj.geometry;
    const posAttr = raw.getAttribute('position');
    if (!posAttr || posAttr.count === 0) return;

    const g = raw.index ? raw.toNonIndexed() : raw.clone();
    // Strip extra attributes so mergeGeometries succeeds cleanly
    for (const key of Object.keys(g.attributes)) {
      if (key !== 'position' && key !== 'normal') {
        g.deleteAttribute(key);
      }
    }
    if (!g.getAttribute('normal')) {
      g.computeVertexNormals();
    }

    relMat.multiplyMatrices(invRoot, obj.matrixWorld);
    g.applyMatrix4(relMat);

    // Determine effective vertex color from material
    if (mat.color && mat.color.isColor) {
      tmpColor.copy(mat.color);
    } else {
      tmpColor.setHex(0xd8dde2);
    }
    if (mat.emissive && mat.emissive.isColor && (mat.emissiveIntensity ?? 1) > 0.25) {
      tmpColor.lerp(mat.emissive, 0.55);
    }

    const vCount = g.getAttribute('position').count;
    const colors = new Float32Array(vCount * 3);
    for (let i = 0; i < vCount; i++) {
      colors[i * 3] = tmpColor.r;
      colors[i * 3 + 1] = tmpColor.g;
      colors[i * 3 + 2] = tmpColor.b;
    }
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3));

    const isGlass = Boolean(mat.transparent) && (mat.opacity ?? 1) < 0.85;
    if (isGlass) {
      glassGeos.push(g);
    } else {
      opaqueGeos.push(g);
    }
  });

  const { opaqueMat, glassMat } = getBakedMaterials();
  const baked = new THREE.Group();

  if (opaqueGeos.length > 0) {
    const mergedOpaque = mergeGeometries(opaqueGeos, false);
    for (const g of opaqueGeos) g.dispose();
    if (mergedOpaque) {
      const m = new THREE.Mesh(mergedOpaque, opaqueMat);
      m.userData.sharedResources = true;
      baked.add(m);
    }
  }
  if (glassGeos.length > 0) {
    const mergedGlass = mergeGeometries(glassGeos, false);
    for (const g of glassGeos) g.dispose();
    if (mergedGlass) {
      const m = new THREE.Mesh(mergedGlass, glassMat);
      m.userData.sharedResources = true;
      baked.add(m);
    }
  }

  return baked;
}

const _fullTemplateCache = new Map();

function buildFullTemplateForClass(cls) {
  const spec = DESIGN_MAP[cls.code];
  if (!spec) return null;
  if (_fullTemplateCache.has(cls.code)) return _fullTemplateCache.get(cls.code);

  const instance = buildTransitVehicle({
    definition: {
      id: spec.id || spec.vehicleDesignId || spec.vehicleKind,
      modeId: spec.modeId,
      vehicleKind: spec.vehicleKind,
      vehicleDesignId: spec.vehicleDesignId,
      interiorCameraProfile: spec.vehicleKind === 's-bahn' ? 's-bahn' : 'rail',
      line: spec.line,
      destination: spec.destination,
      lineAccentColor: spec.lineAccentColor
    },
    makeInteriorDisplayMaterial
  });

  if (instance.setExteriorLightsOn) {
    instance.setExteriorLightsOn(true);
  }

  // Strip PointLight / SpotLight nodes so WebGL shader light-uniform limits are never exceeded
  const lightsToRemove = [];
  instance.root.traverse(obj => {
    if (obj.isLight) lightsToRemove.push(obj);
  });
  for (const l of lightsToRemove) {
    l.parent?.remove(l);
  }

  instance.root.updateMatrixWorld(true);

  const rawCars = instance.cars && instance.cars.length > 0 ? [...instance.cars] : [instance.root];
  const carSet = new Set(rawCars);

  const carEntries = rawCars.map((car, idx) => {
    const box = new THREE.Box3().setFromObject(car);
    const boxCenterZ = box.isEmpty() ? 0 : (box.min.z + box.max.z) * 0.5;
    const logicalZ = typeof car.userData?.centerOffsetM === 'number' ? car.userData.centerOffsetM : boxCenterZ;
    return { car, idx, boxCenterZ, logicalZ };
  });

  // Sort front-to-rear (-Z front, +Z rear in transport-simulator)
  carEntries.sort((a, b) => a.logicalZ - b.logicalZ);

  // Reparent root-level attachments (pantographs, bogies, couplers, gangways) onto the nearest car
  const extraChildren = instance.root.children.filter(ch => !carSet.has(ch));
  for (const extra of extraChildren) {
    const eBox = new THREE.Box3().setFromObject(extra);
    if (eBox.isEmpty()) continue;
    const ez = (eBox.min.z + eBox.max.z) * 0.5;
    let best = carEntries[0];
    let bestDist = Infinity;
    for (const entry of carEntries) {
      const d = Math.abs(entry.logicalZ - ez);
      if (d < bestDist) {
        bestDist = d;
        best = entry;
      }
    }
    if (typeof best.car.userData?.centerOffsetM === 'number' && Math.abs(best.car.position.z) < 0.01) {
      extra.position.z -= best.logicalZ;
      best.car.add(extra);
    } else {
      best.car.attach(extra);
    }
  }

  const carTemplates = carEntries.map(({ car }) => {
    car.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(car);
    const centerZ = box.isEmpty() ? 0 : (box.min.z + box.max.z) * 0.5;
    const minY = box.isEmpty() ? 0 : box.min.y;
    const lengthM = box.isEmpty() ? 16 : Math.max(6, box.max.z - box.min.z);

    // Keep the FULL original transport-simulator meshes & PBR materials intact
    const pivot = new THREE.Group();
    const inner = new THREE.Group();
    car.position.z -= centerZ;
    car.position.y -= minY;
    inner.add(car);
    // Align transport-simulator -Z front -> railcountry +Z forward
    inner.rotation.y = Math.PI;
    inner.scale.setScalar(MODEL_UNITS_PER_M);
    pivot.add(inner);

    pivot.traverse(obj => {
      if (obj.isMesh) {
        obj.userData.sharedResources = true;
      }
    });

    const bakedGroup = bakeCarGroup(pivot);
    return { group: pivot, bakedGroup, lengthM };
  });

  const tpl = { carTemplates };
  _fullTemplateCache.set(cls.code, tpl);
  return tpl;
}

export function hasTransportSimulatorModel(cls) {
  return Boolean(DESIGN_MAP[cls.code]);
}

export function getTransportConsistLayoutUnits(cls, carCount) {
  const tpl = buildFullTemplateForClass(cls);
  if (!tpl) return null;
  const src = tpl.carTemplates;
  const nSrc = src.length;

  const lengthsM = [];
  for (let ci = 0; ci < carCount; ci++) {
    let pick;
    if (ci === 0) pick = src[0];
    else if (ci === carCount - 1 && nSrc >= 2) pick = src[nSrc - 1];
    else pick = nSrc >= 3 ? src[1 + ((ci - 1) % (nSrc - 2))] : src[ci % nSrc];
    lengthsM.push(pick.lengthM);
  }

  const gapM = 0.25;
  const totalM = lengthsM.reduce((s, l) => s + l, 0) + gapM * Math.max(0, carCount - 1);
  let cursorM = totalM * 0.5;
  const offsets = [];
  for (let ci = 0; ci < carCount; ci++) {
    const halfL = lengthsM[ci] * 0.5;
    cursorM -= halfL;
    offsets.push(cursorM * MODEL_UNITS_PER_M);
    cursorM -= halfL + gapM;
  }

  return {
    offsets,
    lengthsM,
    halfSpanUnits: (totalM * 0.5) * MODEL_UNITS_PER_M
  };
}

export function createBakedTransportCarGroup(cls, ci, carCount) {
  const tpl = buildFullTemplateForClass(cls);
  if (!tpl) return null;
  const src = tpl.carTemplates;
  const nSrc = src.length;

  let pick;
  if (ci === 0) pick = src[0];
  else if (ci === carCount - 1 && nSrc >= 2) pick = src[nSrc - 1];
  else pick = nSrc >= 3 ? src[1 + ((ci - 1) % (nSrc - 2))] : src[ci % nSrc];

  return pick.bakedGroup.clone(true);
}

export function createFullTransportCarGroup(cls, ci, carCount) {
  const tpl = buildFullTemplateForClass(cls);
  if (!tpl) return null;
  const src = tpl.carTemplates;
  const nSrc = src.length;

  let pick;
  if (ci === 0) pick = src[0];
  else if (ci === carCount - 1 && nSrc >= 2) pick = src[nSrc - 1];
  else pick = nSrc >= 3 ? src[1 + ((ci - 1) % (nSrc - 2))] : src[ci % nSrc];

  return pick.group.clone(true);
}

// Keep alias for train-gallery.html compatibility
export const createTransportCarGroup = createFullTransportCarGroup;
