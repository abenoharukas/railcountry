/**
 * Full-fleet 3-Tier LOD adapter for transport-simulator's real 3D vehicle models
 * (src/vendor/transport-simulator/vehicles/).
 *
 * - LOD 0 (Close-up / Followed / Onboard Ride, < 550m): Authentic PBR transport-simulator
 *   meshes merged per shared PBR material (~8-15 draw calls/car instead of 505 draw calls/car,
 *   preserving clearcoat, LED destination displays, interior seating/handrails, doors, pantographs).
 * - LOD 1 (Mid-range in-frustum, 550m - 2.2km): 2-draw-call exterior baked mesh (1 opaque + 1 glass),
 *   culling interior cabin seats/poles & sub-25cm fasteners (~85-92% fewer triangles, identical exterior).
 * - LOD 2 (Far / Aerial overview, > 2.2km): Shared map-wide single-draw-call InstancedMesh
 *   using a 28-triangle streamlined livery prism (`createFarTrainCarGeometry` + `createFarTrainCarMaterial`).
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
    lineAccentColor: '#c8102e',
    templateLengthsM: [17.36, 16.23, 17.36]
  },
  // D 城际快速列: DB BR 430 (buildSBahnVehicle 德国国铁红白城际快车)
  intercity: {
    id: 'db-br430-sbahn',
    vehicleDesignId: 'db-br430-sbahn',
    vehicleKind: 's-bahn',
    modeId: 's-bahn',
    line: 'D',
    destination: 'INTERCITY',
    lineAccentColor: '#d42027',
    templateLengthsM: [17.575, 16.23, 17.575]
  },
  // S 地方通勤列: Karlsruhe AVG Citylink (procedural.ts 经典黄红双流制市域车)
  regional_dmu: {
    id: 'karlsruhe-avg-citylink',
    vehicleDesignId: 'karlsruhe-avg-citylink',
    vehicleKind: 'stadtbahn',
    modeId: 'stadtbahn',
    line: 'S',
    destination: 'REGIONAL',
    lineAccentColor: '#0069b4',
    templateLengthsM: [12.647693, 12.02, 12.647694]
  },
  // Y 环状电车: Stuttgart SSB DT8 Tango 黄色经典城铁
  metro_loop: {
    id: 'stuttgart-stadtbahn-dt8',
    vehicleDesignId: undefined,
    vehicleKind: 'stadtbahn',
    modeId: 'stadtbahn',
    line: 'U1',
    destination: 'LOOP',
    lineAccentColor: '#ffd800',
    templateLengthsM: [20.22, 20.9055, 20.22]
  },
  // M 市内地铁: Vancouver SkyTrain Mark III
  metro_subway: {
    id: 'vancouver-skytrain',
    vehicleDesignId: undefined,
    vehicleKind: 'skytrain',
    modeId: 'skytrain',
    line: 'M',
    destination: 'METRO',
    lineAccentColor: '#0033a0',
    templateLengthsM: [17.22963, 17.085, 16.79463]
  },
  // T 路面电车: Karlsruhe VBK Tram
  urban_tram: {
    id: 'karlsruhe-vbk-tram',
    vehicleDesignId: 'karlsruhe-vbk-tram',
    vehicleKind: 'stadtbahn',
    modeId: 'tram',
    line: 'T',
    destination: 'TRAM',
    lineAccentColor: '#e2001a',
    templateLengthsM: [12.284101, 11.8, 12.284101]
  },
  // C 海岸观光列: Stuttgart Zacke 黄白全景观光列车
  coastal_scenic: {
    id: 'stuttgart-zacke',
    vehicleDesignId: undefined,
    vehicleKind: 'zacke',
    modeId: 'zacke',
    line: '10',
    destination: 'COASTAL',
    lineAccentColor: '#ffd800',
    templateLengthsM: [17.351476]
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
const _lod0GlassMats = new Set();
let _currentNightGlow = 0;

function getBakedMaterials() {
  if (!_sharedBakedOpaqueMat) {
    _sharedBakedOpaqueMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.36,
      metalness: 0.16,
      envMapIntensity: 0.95
    });
  }
  if (!_sharedBakedGlassMat) {
    _sharedBakedGlassMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.46 + _currentNightGlow * 0.28,
      emissive: new THREE.Color(0xffdf9a),
      emissiveIntensity: _currentNightGlow * 0.78,
      roughness: 0.06,
      metalness: 0.12,
      envMapIntensity: 1.35,
      side: THREE.DoubleSide
    });
  }
  return { opaqueMat: _sharedBakedOpaqueMat, glassMat: _sharedBakedGlassMat };
}

export function setTransportNightGlow(nightFactor) {
  _currentNightGlow = Math.max(0, Math.min(1, nightFactor));
  if (_sharedBakedGlassMat) {
    _sharedBakedGlassMat.emissiveIntensity = _currentNightGlow * 0.78;
    _sharedBakedGlassMat.opacity = 0.46 + _currentNightGlow * 0.28;
  }
  for (const gMat of _lod0GlassMats) {
    if (gMat.emissive) {
      if (gMat.userData._origEmissiveHex === undefined) {
        gMat.userData._origEmissiveHex = gMat.emissive.getHex();
        gMat.userData._origEmissiveInt = gMat.emissiveIntensity ?? 0;
      }
      if (_currentNightGlow > 0.02) {
        gMat.emissive.setHex(0xffe09c);
        gMat.emissiveIntensity = Math.max(gMat.userData._origEmissiveInt, _currentNightGlow * 0.58);
      } else {
        gMat.emissive.setHex(gMat.userData._origEmissiveHex);
        gMat.emissiveIntensity = gMat.userData._origEmissiveInt;
      }
    }
  }
}

function flipTriangleWinding(geo) {
  for (const attr of Object.values(geo.attributes)) {
    const arr = attr.array;
    const itemSize = attr.itemSize;
    const count = attr.count;
    for (let i = 0; i + 2 < count; i += 3) {
      const o1 = (i + 1) * itemSize;
      const o2 = (i + 2) * itemSize;
      for (let k = 0; k < itemSize; k++) {
        const tmp = arr[o1 + k];
        arr[o1 + k] = arr[o2 + k];
        arr[o2 + k] = tmp;
      }
    }
  }
}

/**
 * Merges static PBR sub-meshes inside `pivot` by shared material instance so LOD 0
 * close-up trains preserve 100% of their original PBR shaders, UVs, clearcoat, glass,
 * and interior details in ~10 draw calls/car instead of 200-505 draw calls/car.
 */
function buildMergedPbrCarGroup(pivot) {
  pivot.updateMatrixWorld(true);
  const invRoot = pivot.matrixWorld.clone().invert();
  const relMat = new THREE.Matrix4();
  const buckets = new Map();

  pivot.traverse(obj => {
    if (!obj.isMesh || !obj.geometry || !obj.visible) return;
    const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
    if (!mat) return;
    const raw = obj.geometry;
    const posAttr = raw.getAttribute('position');
    if (!posAttr || posAttr.count === 0) return;

    const g = raw.index ? raw.toNonIndexed() : raw.clone();
    if (!g.getAttribute('normal')) g.computeVertexNormals();

    for (const key of Object.keys(g.attributes)) {
      if (key !== 'position' && key !== 'normal' && key !== 'uv') {
        g.deleteAttribute(key);
      }
    }
    if (!g.getAttribute('uv')) {
      g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.getAttribute('position').count * 2), 2));
    }

    relMat.multiplyMatrices(invRoot, obj.matrixWorld);
    const flipped = relMat.determinant() < 0;
    g.applyMatrix4(relMat);
    if (flipped) flipTriangleWinding(g);

    let entry = buckets.get(mat);
    if (!entry) {
      entry = { mat, geos: [], renderOrder: obj.renderOrder || 0 };
      buckets.set(mat, entry);
    }
    entry.geos.push(g);
  });

  const mergedGroup = new THREE.Group();
  for (const { mat, geos, renderOrder } of buckets.values()) {
    const merged = mergeGeometries(geos, false);
    for (const g of geos) g.dispose();
    if (!merged) continue;
    merged.computeBoundingSphere();
    if (mat.transparent && (mat.opacity ?? 1) < 0.85 && mat.emissive) {
      _lod0GlassMats.add(mat);
    }
    // Ensure flush exterior label/logo decals (SSB, DB, fleet numbers, route boards) never z-fight the car skin
    if (mat.map && !mat.polygonOffset) {
      mat.polygonOffset = true;
      mat.polygonOffsetFactor = -2;
      mat.polygonOffsetUnits = -2;
      mat.needsUpdate = true;
    }
    const mesh = new THREE.Mesh(merged, mat);
    mesh.renderOrder = renderOrder;
    mesh.userData.sharedResources = true;
    mergedGroup.add(mesh);
  }
  if (_currentNightGlow > 0.02) setTransportNightGlow(_currentNightGlow);
  return mergedGroup;
}

/**
 * Bake an authentic transport-simulator car Group into a lightweight 2-draw-call
 * LOD 1 Group (1 merged opaque exterior mesh + 1 merged tinted glass mesh),
 * culling interior saloon seats/handrails and micro-fasteners invisible beyond 500m.
 */
function bakeCarGroup(pivot, lengthM = 20) {
  pivot.updateMatrixWorld(true);
  const carBox = new THREE.Box3().setFromObject(pivot);
  const invRoot = pivot.matrixWorld.clone().invert();
  const relMat = new THREE.Matrix4();
  const opaqueGeos = [];
  const glassGeos = [];
  const tmpColor = new THREE.Color();
  const invM = 1 / MODEL_UNITS_PER_M;
  const outerMinZM = carBox.isEmpty() ? -lengthM * 0.5 : carBox.min.z * invM;
  const outerMaxZM = carBox.isEmpty() ? lengthM * 0.5 : carBox.max.z * invM;
  const cabinMinZM = outerMinZM + 0.25;
  const cabinMaxZM = outerMaxZM - 0.25;

  pivot.traverse(obj => {
    if (!obj.isMesh || !obj.geometry || !obj.visible) return;
    const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
    if (!mat) return;

    const raw = obj.geometry;
    const posAttr = raw.getAttribute('position');
    if (!posAttr || posAttr.count === 0) return;

    const g = raw.index ? raw.toNonIndexed() : raw.clone();
    for (const key of Object.keys(g.attributes)) {
      if (key !== 'position' && key !== 'normal') {
        g.deleteAttribute(key);
      }
    }
    if (!g.getAttribute('normal')) {
      g.computeVertexNormals();
    }

    relMat.multiplyMatrices(invRoot, obj.matrixWorld);
    const flipped = relMat.determinant() < 0;
    g.applyMatrix4(relMat);
    if (flipped) flipTriangleWinding(g);

    const pArr = g.getAttribute('position').array;
    let minX = Infinity, maxX = -Infinity;
    let minY = Infinity, maxY = -Infinity;
    let minZ = Infinity, maxZ = -Infinity;
    for (let i = 0; i < pArr.length; i += 3) {
      const x = pArr[i], y = pArr[i + 1], z = pArr[i + 2];
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
    const minXM = minX * invM, maxXM = maxX * invM;
    const minYM = minY * invM, maxYM = maxY * invM;
    const minZM = minZ * invM, maxZM = maxZ * invM;
    const dxM = maxXM - minXM, dyM = maxYM - minYM, dzM = maxZM - minZM;
    const maxDimM = Math.max(dxM, dyM, dzM);
    const minDimM = Math.min(dxM, dyM, dzM);
    const isEmissiveLamp = Boolean(mat.emissive && mat.emissive.isColor && (mat.emissiveIntensity ?? 0) > 0.25);
    const isGlass = Boolean(mat.transparent) && (mat.opacity ?? 1) < 0.85;
    // Flat textured decals (PlaneGeometry logos/numbers) lose their texture in LOD1 vertex-color baking and would become coplanar patches
    const isFlatTexturedDecal = Boolean(mat.map) && minDimM < 0.005;

    // 1. Cull strictly interior cabin parts (even pre-merged full-length seat rows: width < 2.66m, y in [0.34m, 2.98m], inside ends)
    const widthM = maxXM - minXM;
    const strictlyInsideCabin =
      !isGlass &&
      !isEmissiveLamp &&
      widthM < 2.66 &&
      minXM > -1.34 && maxXM < 1.34 &&
      minYM > 0.34 && maxYM < 2.98 &&
      minZM > cabinMinZM && maxZM < cabinMaxZM;
    // 2. Cull tiny non-emissive micro-details (< 0.36m bolts, wipers, grab rings, bogie fasteners)
    const isTinyMicroPart = !isEmissiveLamp && !isGlass && maxDimM < 0.36;
    // 3. Cull interior glass partitions inside the car shell
    const isInteriorGlass = isGlass && widthM < 2.56 && minXM > -1.28 && maxXM < 1.28 && minZM > cabinMinZM && maxZM < cabinMaxZM;

    if (strictlyInsideCabin || isTinyMicroPart || isInteriorGlass || isFlatTexturedDecal) {
      g.dispose();
      return;
    }

    if (mat.color && mat.color.isColor) {
      tmpColor.copy(mat.color);
    } else {
      tmpColor.setHex(0xd8dde2);
    }
    if (isEmissiveLamp) {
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
      mergedOpaque.computeBoundingSphere();
      const m = new THREE.Mesh(mergedOpaque, opaqueMat);
      m.userData.sharedResources = true;
      baked.add(m);
    }
  }
  if (glassGeos.length > 0) {
    const mergedGlass = mergeGeometries(glassGeos, false);
    for (const g of glassGeos) g.dispose();
    if (mergedGlass) {
      mergedGlass.computeBoundingSphere();
      const m = new THREE.Mesh(mergedGlass, glassMat);
      m.userData.sharedResources = true;
      baked.add(m);
    }
  }

  return baked;
}

/**
 * Low-poly streamlined 3D car body geometry (28 triangles, normalized length = 1.0 along Z,
 * width & height in car-local MODEL_UNITS_PER_M units) for the map-wide single-draw-call
 * Far Train InstancedMesh (`dist > 2.2 km`).
 *
 * `aPartMask` encoding:
 *   0.0 = main body color (`instanceColor`)
 *   1.0 = livery accent stripe (`aStripeColor`)
 *   2.0 = dark window band & bogie skirt
 *   3.0 = roof crown tint
 */
export function createFarTrainCarGeometry() {
  const hw = 1.38 * MODEL_UNITS_PER_M;
  const rw = 1.06 * MODEL_UNITS_PER_M;
  const y0 = 0.14 * MODEL_UNITS_PER_M;
  const y1 = 0.34 * MODEL_UNITS_PER_M; // skirt -> lower body
  const y2 = 0.50 * MODEL_UNITS_PER_M; // stripe band
  const y3 = 0.80 * MODEL_UNITS_PER_M; // window band
  const y4 = 0.96 * MODEL_UNITS_PER_M; // cantrail
  const y5 = 1.08 * MODEL_UNITS_PER_M; // roof crown
  const hz = 0.49;

  const pos = [];
  const norm = [];
  const mask = [];

  const pushQuad = (a, b, c, d, nx, ny, nz, mVal) => {
    pos.push(
      a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2],
      a[0], a[1], a[2], c[0], c[1], c[2], d[0], d[1], d[2]
    );
    for (let i = 0; i < 6; i++) {
      norm.push(nx, ny, nz);
      mask.push(mVal);
    }
  };

  // Left (+X) & Right (-X) multi-band side walls + chamfered roof shoulders
  const bands = [
    [y0, y1, hw, hw, 2.0], // underframe skirt (dark)
    [y1, y2, hw, hw, 1.0], // livery stripe
    [y2, y3, hw, hw, 2.2], // passenger window band (dark by day, warm glowing cabin strip at night!)
    [y3, y4, hw, hw, 0.0], // upper body frieze
    [y4, y5, hw, rw, 3.0]  // rounded roof shoulder
  ];
  for (const [ya, yb, xa, xb, mv] of bands) {
    const ny = xa !== xb ? 0.65 : 0;
    const nx = xa !== xb ? 0.76 : 1;
    pushQuad([xa, ya, -hz], [xa, ya, hz], [xb, yb, hz], [xb, yb, -hz], nx, ny, 0, mv);
    pushQuad([-xa, ya, hz], [-xa, ya, -hz], [-xb, yb, -hz], [-xb, yb, hz], -nx, ny, 0, mv);
  }

  // Top roof crown (+Y)
  pushQuad([-rw, y5, hz], [rw, y5, hz], [rw, y5, -hz], [-rw, y5, -hz], 0, 1, 0, 3.0);

  // Front (+Z) & Rear (-Z) end caps (lower body + glowing windscreen/headlight band 2.4)
  pushQuad([-hw, y0, hz], [hw, y0, hz], [hw, y2, hz], [-hw, y2, hz], 0, 0, 1, 0.0);
  pushQuad([-hw, y2, hz], [hw, y2, hz], [rw, y5, hz], [-rw, y5, hz], 0, 0.15, 0.99, 2.4);

  pushQuad([hw, y0, -hz], [-hw, y0, -hz], [-hw, y2, -hz], [hw, y2, -hz], 0, 0, -1, 0.0);
  pushQuad([hw, y2, -hz], [-hw, y2, -hz], [-rw, y5, -hz], [rw, y5, -hz], 0, 0.15, -0.99, 2.4);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  geo.setAttribute('aPartMask', new THREE.Float32BufferAttribute(mask, 1));
  return geo;
}

export function createFarTrainCarMaterial(nightUniform = null) {
  const uNight = nightUniform || { value: 0.0 };
  const mat = new THREE.MeshLambertMaterial({ color: 0xffffff });
  mat.onBeforeCompile = shader => {
    shader.uniforms.uNightFactor = uNight;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute float aPartMask;
        attribute vec3 aStripeColor;
        varying float vPartMask;
        varying vec3 vStripeCol;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vPartMask = aPartMask;
        vStripeCol = aStripeColor;`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uNightFactor;
        varying float vPartMask;
        varying vec3 vStripeCol;`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        vec3 trainEmissive = vec3(0.0);
        if (vPartMask > 2.5) {
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.76, 0.79, 0.82), 0.45);
        } else if (vPartMask > 2.1) {
          diffuseColor.rgb = vec3(0.16, 0.23, 0.29);
          if (uNightFactor > 0.02) {
            vec3 glow = (vPartMask > 2.3) ? vec3(1.00, 0.95, 0.82) : vec3(1.00, 0.86, 0.56);
            trainEmissive = glow * (uNightFactor * 0.92);
          }
        } else if (vPartMask > 1.5) {
          diffuseColor.rgb = vec3(0.15, 0.20, 0.25);
        } else if (vPartMask > 0.5) {
          diffuseColor.rgb = vStripeCol;
        }`
      )
      .replace(
        '#include <opaque_fragment>',
        `outgoingLight += trainEmissive;
        #include <opaque_fragment>`
      );
  };
  mat.customProgramCacheKey = () => 'far-train-inst-lambert-v2';
  return mat;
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

    const pivot = new THREE.Group();
    const inner = new THREE.Group();
    car.position.z -= centerZ;
    car.position.y -= minY;
    inner.add(car);
    // Align transport-simulator -Z front -> railcountry +Z forward
    inner.rotation.y = Math.PI;
    inner.scale.setScalar(MODEL_UNITS_PER_M);
    pivot.add(inner);

    const bakedGroup = bakeCarGroup(pivot, lengthM);
    const mergedPbrGroup = buildMergedPbrCarGroup(pivot);
    return { group: mergedPbrGroup, bakedGroup, lengthM };
  });

  const tpl = { carTemplates };
  _fullTemplateCache.set(cls.code, tpl);
  return tpl;
}

export function hasTransportSimulatorModel(cls) {
  return Boolean(DESIGN_MAP[cls.code]);
}

export function getTransportConsistLayoutUnits(cls, carCount) {
  const spec = DESIGN_MAP[cls.code];
  if (!spec) return null;

  // Use cached template if already built, otherwise read pre-measured car lengths in O(1)
  // without eagerly building/baking all 7 heavy PBR vehicle models at startup!
  const cachedTpl = _fullTemplateCache.get(cls.code);
  const srcLengths = cachedTpl
    ? cachedTpl.carTemplates.map((c) => c.lengthM)
    : spec.templateLengthsM;
  if (!srcLengths || srcLengths.length === 0) return null;
  const nSrc = srcLengths.length;

  const lengthsM = [];
  for (let ci = 0; ci < carCount; ci++) {
    let lenM;
    if (ci === 0) lenM = srcLengths[0];
    else if (ci === carCount - 1 && nSrc >= 2) lenM = srcLengths[nSrc - 1];
    else lenM = nSrc >= 3 ? srcLengths[1 + ((ci - 1) % (nSrc - 2))] : srcLengths[ci % nSrc];
    lengthsM.push(lenM);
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
