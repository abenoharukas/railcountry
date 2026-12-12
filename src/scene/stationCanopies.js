import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/**
 * Procedural 3D Station Platform Canopies & Surface Furniture
 * Ported from transport-simulator (vvs/components/canopy.ts & surfaceFurniture.ts)
 * for railcountry's passing-loop & surface station platforms.
 *
 * All static sub-parts sharing a material are merged at build time so each canopy
 * costs only 4 draw calls instead of 11+, with cached accent fascia materials.
 */

export function createCanopyMaterials() {
  const roof = new THREE.MeshLambertMaterial({ color: 0xe6ebef });
  const glassRoof = new THREE.MeshLambertMaterial({
    color: 0xb9d7e8,
    transparent: true,
    opacity: 0.72
  });
  const frame = new THREE.MeshLambertMaterial({ color: 0x3b4856 });
  const light = new THREE.MeshBasicMaterial({ color: 0xfff3d4 });
  const mast = new THREE.MeshLambertMaterial({ color: 0x4b5563 });
  const fasciaCache = new Map();

  return {
    roof,
    glassRoof,
    frame,
    light,
    mast,
    getFascia(hex) {
      let m = fasciaCache.get(hex);
      if (!m) {
        m = new THREE.MeshLambertMaterial({ color: hex });
        fasciaCache.set(hex, m);
      }
      return m;
    },
    dispose() {
      roof.dispose();
      glassRoof.dispose();
      frame.dispose();
      light.dispose();
      mast.dispose();
      for (const m of fasciaCache.values()) m.dispose();
      fasciaCache.clear();
    }
  };
}

/**
 * Builds a 3D platform canopy (flat/slanted roof, accent fascia, support posts,
 * and under-canopy light strip) positioned along a platform centerline segment.
 */
export function buildPlatformCanopyGroup({
  ux,
  uy,
  uz,
  angle,
  side,
  lengthM = 85,
  accentColorHex = 0x1a6db8,
  materials,
  worldScale = 0.01,
  elevScale = 0.0128
}) {
  const group = new THREE.Group();
  group.position.set(ux, uy, uz);
  group.rotation.y = angle;

  const lenU = lengthM * worldScale;
  const widthU = 3.8 * worldScale;
  const roofY = 4.2 * elevScale;
  const tilt = side * -0.045;

  // 1. Canopy roof slab
  const roofGeo = new THREE.BoxGeometry(widthU, 0.22 * elevScale, lenU);
  roofGeo.rotateZ(tilt);
  roofGeo.translate(0, roofY, 0);
  const roofMesh = new THREE.Mesh(roofGeo, materials.roof);
  roofMesh.userData.sharedMaterials = true;
  group.add(roofMesh);

  // 2. Merged accent fascia strips + approach sign plate (1 draw call)
  const fasciaMat = materials.getFascia
    ? materials.getFascia(accentColorHex)
    : new THREE.MeshLambertMaterial({ color: accentColorHex });
  const fasciaParts = [];
  for (const edge of [-1, 1]) {
    const fg = new THREE.BoxGeometry(0.18 * worldScale, 0.38 * elevScale, lenU + 0.2 * worldScale);
    fg.translate(
      edge * (widthU * 0.48),
      roofY - 0.10 * elevScale + Math.sin(tilt) * edge * (widthU * 0.48),
      0
    );
    fasciaParts.push(fg);
  }
  const mastH = 4.6 * elevScale;
  const signGeo = new THREE.BoxGeometry(0.14 * worldScale, 0.7 * elevScale, 1.3 * worldScale);
  signGeo.translate(side * 1.1 * worldScale, mastH * 0.82, -lenU * 0.54);
  fasciaParts.push(signGeo);

  const mergedFascia = mergeGeometries(fasciaParts, false);
  for (const g of fasciaParts) g.dispose();
  if (mergedFascia) {
    const fasciaMesh = new THREE.Mesh(mergedFascia, fasciaMat);
    fasciaMesh.userData.sharedMaterials = Boolean(materials.getFascia);
    group.add(fasciaMesh);
  }

  // 3. Under-canopy warm light strip
  const lightGeo = new THREE.BoxGeometry(0.28 * worldScale, 0.10 * elevScale, lenU * 0.88);
  lightGeo.translate(0, roofY - 0.14 * elevScale, 0);
  const lightStrip = new THREE.Mesh(lightGeo, materials.light);
  lightStrip.userData.sharedMaterials = true;
  group.add(lightStrip);

  // 4. Merged support columns + approach totem mast (1 draw call instead of postCount + 1)
  const postCount = Math.max(3, Math.round(lengthM / 18) + 1);
  const postH = roofY - 0.1 * elevScale;
  const frameParts = [];
  for (let i = 0; i < postCount; i++) {
    const zOff = (i / (postCount - 1) - 0.5) * (lenU - 6 * worldScale);
    const pg = new THREE.BoxGeometry(0.22 * worldScale, postH, 0.22 * worldScale);
    pg.translate(side * 0.9 * worldScale, postH * 0.5, zOff);
    frameParts.push(pg);
  }
  const mastGeo = new THREE.CylinderGeometry(0.10 * worldScale, 0.12 * worldScale, mastH, 6);
  mastGeo.translate(side * 1.1 * worldScale, mastH * 0.5, -lenU * 0.54);
  frameParts.push(mastGeo);

  const mergedFrame = mergeGeometries(frameParts, false);
  for (const g of frameParts) g.dispose();
  if (mergedFrame) {
    const frameMesh = new THREE.Mesh(mergedFrame, materials.frame);
    frameMesh.userData.sharedMaterials = true;
    group.add(frameMesh);
  }

  return group;
}
