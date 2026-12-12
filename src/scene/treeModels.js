// Low-poly tree prototypes for the instanced woodland (style after the streamed
// OSM trees of ownerofglory/transport-simulator: trunk + faceted crown).
// Units: Three.js world units (1 unit = 100 m). Vertex colours: brown trunk,
// white crown (tinted per instance via InstancedMesh.instanceColor).

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

const M = 0.01; // metres -> world units

function paint(geo, r, g, b) {
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    arr[i * 3] = r;
    arr[i * 3 + 1] = g;
    arr[i * 3 + 2] = b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  geo.deleteAttribute('uv');
  return geo.index ? geo.toNonIndexed() : geo;
}

// Trunk colour is pre-divided by a typical crown tint so it reads brown after tinting.
const TRUNK = [0.95, 0.52, 0.42];

export function buildBroadleafGeometry() {
  const trunk = paint(new THREE.CylinderGeometry(0.35, 0.5, 4.2, 5, 1, true).translate(0, 2.1, 0), ...TRUNK);
  const crownA = paint(new THREE.DodecahedronGeometry(4.4, 0).scale(1, 0.9, 1).translate(0, 7.4, 0), 1, 1, 1);
  const crownB = paint(new THREE.DodecahedronGeometry(3.0, 0).translate(1.9, 9.6, -0.8), 1.08, 1.1, 1.0);
  const g = mergeGeometries([trunk, crownA, crownB], false);
  g.scale(M, M, M);
  g.computeVertexNormals();
  return g;
}

export function buildConiferGeometry() {
  const trunk = paint(new THREE.CylinderGeometry(0.28, 0.42, 2.6, 5, 1, true).translate(0, 1.3, 0), ...TRUNK);
  const tierA = paint(new THREE.ConeGeometry(3.6, 7.0, 7, 1, true).translate(0, 5.4, 0), 0.92, 0.95, 0.95);
  const tierB = paint(new THREE.ConeGeometry(2.7, 5.6, 7, 1, true).translate(0, 9.0, 0), 1, 1, 1);
  const tierC = paint(new THREE.ConeGeometry(1.7, 4.2, 7, 1, true).translate(0, 12.2, 0), 1.06, 1.08, 1.06);
  const g = mergeGeometries([trunk, tierA, tierB, tierC], false);
  g.scale(M, M, M);
  g.computeVertexNormals();
  return g;
}
