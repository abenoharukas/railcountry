import * as THREE from 'three';

/**
 * Procedural 3D Station Platform Canopies & Surface Furniture
 * Ported from transport-simulator (vvs/components/canopy.ts & surfaceFurniture.ts)
 * for railcountry's passing-loop & surface station platforms.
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

  return {
    roof,
    glassRoof,
    frame,
    light,
    mast,
    dispose() {
      roof.dispose();
      glassRoof.dispose();
      frame.dispose();
      light.dispose();
      mast.dispose();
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
  const roofMesh = new THREE.Mesh(
    new THREE.BoxGeometry(widthU, 0.22 * elevScale, lenU),
    materials.roof
  );
  roofMesh.position.set(0, roofY, 0);
  roofMesh.rotation.z = tilt;
  roofMesh.userData.sharedMaterials = true;
  group.add(roofMesh);

  // 2. Accent fascia strips along both long edges
  const fasciaMat = new THREE.MeshLambertMaterial({ color: accentColorHex });
  for (const edge of [-1, 1]) {
    const fascia = new THREE.Mesh(
      new THREE.BoxGeometry(0.18 * worldScale, 0.38 * elevScale, lenU + 0.2 * worldScale),
      fasciaMat
    );
    fascia.position.set(
      edge * (widthU * 0.48),
      roofY - 0.10 * elevScale + Math.sin(tilt) * edge * (widthU * 0.48),
      0
    );
    group.add(fascia);
  }

  // 3. Under-canopy warm light strip
  const lightStrip = new THREE.Mesh(
    new THREE.BoxGeometry(0.28 * worldScale, 0.10 * elevScale, lenU * 0.88),
    materials.light
  );
  lightStrip.position.set(0, roofY - 0.14 * elevScale, 0);
  lightStrip.userData.sharedMaterials = true;
  group.add(lightStrip);

  // 4. Support columns along platform spine
  const postCount = Math.max(3, Math.round(lengthM / 18) + 1);
  const postH = roofY - 0.1 * elevScale;
  const postGeo = new THREE.BoxGeometry(0.22 * worldScale, postH, 0.22 * worldScale);
  for (let i = 0; i < postCount; i++) {
    const zOff = (i / (postCount - 1) - 0.5) * (lenU - 6 * worldScale);
    const post = new THREE.Mesh(postGeo, materials.frame);
    post.position.set(side * 0.9 * worldScale, postH * 0.5, zOff);
    post.userData.sharedMaterials = true;
    group.add(post);
  }

  // 5. Station mast / totem at platform approach end
  const mastH = 4.6 * elevScale;
  const mastMesh = new THREE.Mesh(
    new THREE.CylinderGeometry(0.10 * worldScale, 0.12 * worldScale, mastH, 6),
    materials.mast
  );
  mastMesh.position.set(side * 1.1 * worldScale, mastH * 0.5, -lenU * 0.54);
  mastMesh.userData.sharedMaterials = true;
  group.add(mastMesh);

  const signPlate = new THREE.Mesh(
    new THREE.BoxGeometry(0.14 * worldScale, 0.7 * elevScale, 1.3 * worldScale),
    fasciaMat
  );
  signPlate.position.set(side * 1.1 * worldScale, mastH * 0.82, -lenU * 0.54);
  group.add(signPlate);

  return group;
}
