// Sculpted multi-puff illustrative tree prototypes (CityRT warm architectural miniature style).
// Units: Three.js world units (1 unit = 100 m). Vertex colours encode warm bark trunk +
// multi-tier ambient-occluded crown puffs (tinted per instance via InstancedMesh.instanceColor).

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

const M = 0.01; // metres -> world units

function paintPuff(geo, rTop, gTop, bTop, rBot, gBot, bBot) {
  const g = geo.index ? geo.toNonIndexed() : geo;
  g.deleteAttribute('uv');
  g.computeBoundingBox();
  const minY = g.boundingBox.min.y;
  const spanY = Math.max(0.001, g.boundingBox.max.y - minY);
  const pos = g.attributes.position;
  const n = pos.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const t = Math.max(0, Math.min(1, (pos.getY(i) - minY) / spanY));
    const s = t * t * (3 - 2 * t);
    arr[i * 3]     = rBot + (rTop - rBot) * s;
    arr[i * 3 + 1] = gBot + (gTop - gBot) * s;
    arr[i * 3 + 2] = bBot + (bTop - bBot) * s;
  }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  g.computeVertexNormals();
  return g;
}

// Pre-compensated warm walnut bark (#8A6A50 after multiplying by olive-sage instanceColor ~[0.52, 0.64, 0.40])
const TRUNK_TOP = [0.98, 0.62, 0.56];
const TRUNK_BOT = [0.76, 0.46, 0.42];

export function buildBroadleafGeometry() {
  const trunk = paintPuff(
    new THREE.CylinderGeometry(0.32, 0.54, 4.4, 6, 1, true).translate(0, 2.2, 0),
    ...TRUNK_TOP,
    ...TRUNK_BOT
  );
  // Multi-puff organic cloud-like canopy (smooth subdivision=1 icosahedra, ~340 verts total)
  const mainPuff = paintPuff(
    new THREE.IcosahedronGeometry(3.85, 1).scale(1.06, 0.84, 1.04).translate(0.0, 7.1, 0.0),
    1.04, 1.05, 1.00,
    0.72, 0.76, 0.74
  );
  const leftPuff = paintPuff(
    new THREE.IcosahedronGeometry(2.65, 1).scale(1.02, 0.86, 0.98).translate(-1.95, 6.5, 0.85),
    1.00, 1.02, 0.98,
    0.70, 0.74, 0.72
  );
  const rightPuff = paintPuff(
    new THREE.IcosahedronGeometry(2.55, 1).scale(0.98, 0.88, 1.04).translate(1.85, 6.8, -0.75),
    1.05, 1.06, 1.00,
    0.73, 0.76, 0.74
  );
  const crownTop = paintPuff(
    new THREE.IcosahedronGeometry(2.45, 1).scale(1.02, 0.86, 1.00).translate(0.35, 9.45, 0.25),
    1.12, 1.13, 1.04,
    0.84, 0.87, 0.83
  );

  const g = mergeGeometries([trunk, mainPuff, leftPuff, rightPuff, crownTop], false);
  g.scale(M, M, M);
  g.computeVertexNormals();
  return g;
}

export function buildConiferGeometry() {
  const trunk = paintPuff(
    new THREE.CylinderGeometry(0.28, 0.46, 3.0, 6, 1, true).translate(0, 1.5, 0),
    ...TRUNK_TOP,
    ...TRUNK_BOT
  );
  const tierA = paintPuff(
    new THREE.ConeGeometry(3.55, 5.4, 8, 1, false).translate(0, 5.0, 0),
    0.96, 0.98, 0.96,
    0.68, 0.73, 0.72
  );
  const tierB = paintPuff(
    new THREE.ConeGeometry(2.85, 4.8, 8, 1, false).translate(0, 7.9, 0),
    1.02, 1.04, 1.00,
    0.74, 0.78, 0.76
  );
  const tierC = paintPuff(
    new THREE.ConeGeometry(2.10, 4.1, 8, 1, false).translate(0, 10.6, 0),
    1.08, 1.10, 1.04,
    0.80, 0.84, 0.81
  );
  const tierD = paintPuff(
    new THREE.ConeGeometry(1.30, 3.1, 7, 1, false).translate(0, 12.9, 0),
    1.13, 1.15, 1.08,
    0.86, 0.90, 0.86
  );

  const g = mergeGeometries([trunk, tierA, tierB, tierC, tierD], false);
  g.scale(M, M, M);
  g.computeVertexNormals();
  return g;
}

// Far canopy silhouette for trees occupying only a few screen pixels.
export function buildDistantTreeGeometry(conifer = false) {
  const crown = conifer
    ? new THREE.ConeGeometry(3.8, 11.8, 6).translate(0, 8, 0)
    : new THREE.IcosahedronGeometry(4.6, 0).translate(0, 7.2, 0);
  const bark = paintPuff(new THREE.CylinderGeometry(.35, .5, 4, 4, 1, true).translate(0, 2, 0),
    ...TRUNK_TOP, ...TRUNK_BOT);
  const leaves = paintPuff(crown, 1.07, 1.1, 1.02, .7, .76, .72);
  return mergeGeometries([bark, leaves], false).scale(M, M, M);
}
