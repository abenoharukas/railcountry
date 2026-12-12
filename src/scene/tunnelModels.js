import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/**
 * Procedural 3D Tunnel Cross-Sections, Swept Bores & Concrete Portal Headwalls
 * Ported from transport-simulator (src/world/tunnels/tunnelSection.ts) and adapted
 * to railcountry's world coordinate system (WORLD_SCALE = 0.01, ELEV_SCALE = 0.0128).
 *
 * - Mined long tunnels (> 420 m) use an arched semi-elliptical crown ('arched').
 * - Short cut-and-cover tunnels (<= 420 m) use a chamfered flat-slab box ('box').
 * - Swept bore normals face INWARD so the tunnel shell is back-face culled from
 *   above ground (zero clutter in satellite overview) while rendering full concrete
 *   lining, walkways, ceiling luminaires, wall cables, and catenary inside.
 */

const SECTIONS_BY_TRACKS = {
  1: {
    halfWidthM: 3.6,
    springlineM: 2.7,
    crownM: 5.4,
    trackbedHalfWidthM: 2.7,
    walkwayM: 0.55,
    contactWireM: 4.5,
    luminaireSpacingM: 12,
    trackOffsetsM: [0]
  },
  2: {
    halfWidthM: 5.1,
    springlineM: 3.0,
    crownM: 6.1,
    trackbedHalfWidthM: 4.1,
    walkwayM: 0.58,
    contactWireM: 4.9,
    luminaireSpacingM: 13,
    trackOffsetsM: [-2.1, 2.1]
  },
  4: {
    halfWidthM: 9.8,
    springlineM: 3.3,
    crownM: 6.8,
    trackbedHalfWidthM: 8.6,
    walkwayM: 0.62,
    contactWireM: 5.1,
    luminaireSpacingM: 15,
    trackOffsetsM: [-6.6, -2.2, 2.2, 6.6]
  }
};

export function tunnelSectionFor(trackCount = 2) {
  if (trackCount >= 4) return SECTIONS_BY_TRACKS[4];
  if (trackCount <= 1) return SECTIONS_BY_TRACKS[1];
  return SECTIONS_BY_TRACKS[2];
}

export function tunnelSectionKindFor(lengthM) {
  return lengthM > 420 ? 'arched' : 'box';
}

function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = Math.imul(state ^ (state >>> 15), 1 | state);
    state ^= state + Math.imul(state ^ (state >>> 7), 61 | state);
    return ((state ^ (state >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function concreteTexture() {
  if (typeof document === 'undefined') return null;
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const random = seededRandom(0x51a7b0e);
  if (ctx) {
    ctx.fillStyle = '#8e8b85';
    ctx.fillRect(0, 0, size, size);
    for (let i = 0; i < 90; i++) {
      const x = random() * size;
      const width = 1 + random() * 6;
      const shade = 118 + random() * 42;
      ctx.fillStyle = `rgba(${shade}, ${shade - 3}, ${shade - 8}, ${0.12 + random() * 0.3})`;
      ctx.fillRect(x, random() * size * 0.4, width, size);
    }
    ctx.fillStyle = 'rgba(72, 70, 66, 0.55)';
    for (const y of [0, size / 2]) ctx.fillRect(0, y, size, 2);
    for (let i = 0; i < 40; i++) {
      const shade = 96 + random() * 60;
      ctx.fillStyle = `rgba(${shade}, ${shade}, ${shade - 6}, 0.16)`;
      ctx.beginPath();
      ctx.ellipse(random() * size, random() * size, 6 + random() * 26, 10 + random() * 40, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

export function createTunnelMaterials() {
  const map = concreteTexture();
  const lining = new THREE.MeshLambertMaterial({
    map,
    color: 0x8d8a84,
    emissive: 0x1c1b18,
    emissiveIntensity: 0.35
  });
  const portal = new THREE.MeshLambertMaterial({
    map,
    color: 0x9fa6ab,
    emissive: 0x141412,
    emissiveIntensity: 0.15,
    side: THREE.DoubleSide
  });
  const coping = new THREE.MeshLambertMaterial({
    color: 0x7c848b
  });
  const backing = new THREE.MeshBasicMaterial({
    color: 0x11171d,
    side: THREE.DoubleSide
  });
  const luminaire = new THREE.MeshBasicMaterial({ color: 0xfff0cf });
  const fitting = new THREE.MeshLambertMaterial({ color: 0x2f3134 });
  const wire = new THREE.MeshLambertMaterial({ color: 0x6a6257 });

  return {
    lining,
    portal,
    coping,
    backing,
    luminaire,
    fitting,
    wire,
    dispose() {
      map?.dispose();
      lining.dispose();
      portal.dispose();
      coping.dispose();
      backing.dispose();
      luminaire.dispose();
      fitting.dispose();
      wire.dispose();
    }
  };
}

function sectionProfileUnits(spec, kind, worldScale, elevScale) {
  const hw = spec.halfWidthM * worldScale;
  const bed = spec.trackbedHalfWidthM * worldScale;
  const walk = spec.walkwayM * elevScale;
  const springY = spec.springlineM * elevScale;
  const crownY = spec.crownM * elevScale;

  const points = [
    new THREE.Vector2(-bed, 0),
    new THREE.Vector2(bed, 0),
    new THREE.Vector2(bed, walk),
    new THREE.Vector2(hw, walk),
    new THREE.Vector2(hw, springY)
  ];

  if (kind === 'arched') {
    const arcSteps = 10;
    const rise = crownY - springY;
    for (let i = 1; i < arcSteps; i++) {
      const angle = (i / arcSteps) * Math.PI;
      points.push(new THREE.Vector2(Math.cos(angle) * hw, springY + Math.sin(angle) * rise));
    }
  } else {
    const chamferX = 0.45 * worldScale;
    const chamferY = 0.45 * elevScale;
    points.push(new THREE.Vector2(hw, crownY - chamferY));
    points.push(new THREE.Vector2(hw - chamferX, crownY));
    points.push(new THREE.Vector2(-hw + chamferX, crownY));
    points.push(new THREE.Vector2(-hw, crownY - chamferY));
  }

  points.push(new THREE.Vector2(-hw, springY));
  points.push(new THREE.Vector2(-hw, walk));
  points.push(new THREE.Vector2(-bed, walk));
  points.push(points[0].clone());
  return points;
}

function frameAt(curve, t, lateral, up) {
  const tangent = curve.getTangentAt(t);
  lateral.set(tangent.z, 0, -tangent.x);
  if (lateral.lengthSq() < 1e-8) lateral.set(1, 0, 0);
  lateral.normalize();
  up.crossVectors(tangent, lateral).normalize();
}

function sweepSection(curve, profile, rings, lengthM, worldScale) {
  const ringCount = rings + 1;
  const profileCount = profile.length;
  const positions = new Float32Array(ringCount * profileCount * 3);
  const uvs = new Float32Array(ringCount * profileCount * 2);
  const indices = [];

  const perimeter = [0];
  for (let i = 1; i < profileCount; i++) {
    perimeter.push(perimeter[i - 1] + profile[i].distanceTo(profile[i - 1]));
  }
  const uvScaleU = 1 / Math.max(0.01, 4 * worldScale);

  const point = new THREE.Vector3();
  const lateral = new THREE.Vector3();
  const up = new THREE.Vector3();

  for (let ring = 0; ring < ringCount; ring++) {
    const t = ring / rings;
    curve.getPointAt(t, point);
    frameAt(curve, t, lateral, up);
    const v = (t * lengthM) / 6;

    for (let i = 0; i < profileCount; i++) {
      const offset = (ring * profileCount + i) * 3;
      const pp = profile[i];
      positions[offset] = point.x + lateral.x * pp.x + up.x * pp.y;
      positions[offset + 1] = point.y + lateral.y * pp.x + up.y * pp.y;
      positions[offset + 2] = point.z + lateral.z * pp.x + up.z * pp.y;

      const uvOffset = (ring * profileCount + i) * 2;
      uvs[uvOffset] = perimeter[i] * uvScaleU;
      uvs[uvOffset + 1] = v;
    }
  }

  for (let ring = 0; ring < rings; ring++) {
    for (let i = 0; i < profileCount - 1; i++) {
      const a = ring * profileCount + i;
      const b = a + 1;
      const c = a + profileCount;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

function buildPortalHeadwallGeometry(profile, spec, kind, worldScale, elevScale) {
  const hw = spec.halfWidthM * worldScale;
  const crownY = spec.crownM * elevScale;
  const marginX = 3.2 * worldScale;
  const marginTop = 2.6 * elevScale;
  const apronBot = -1.2 * elevScale;

  const outer = new THREE.Shape();
  outer.moveTo(-hw - marginX, apronBot);
  outer.lineTo(hw + marginX, apronBot);
  outer.lineTo(hw + marginX, crownY + marginTop);
  outer.lineTo(-hw - marginX, crownY + marginTop);
  outer.closePath();

  const hole = new THREE.Path();
  hole.moveTo(profile[0].x, profile[0].y);
  for (let i = 1; i < profile.length; i++) {
    hole.lineTo(profile[i].x, profile[i].y);
  }
  hole.closePath();
  outer.holes.push(hole);

  const depth = 1.6 * worldScale;
  const geo = new THREE.ExtrudeGeometry(outer, {
    depth,
    bevelEnabled: false,
    curveSegments: kind === 'arched' ? 10 : 1
  });
  geo.translate(0, 0, -depth * 0.5);
  return geo;
}

export function buildTunnelPortalGroup({
  ux,
  uy,
  uz,
  angle,
  trackCount = 2,
  lengthM = 600,
  materials,
  worldScale = 0.01,
  elevScale = 0.0128
}) {
  const spec = tunnelSectionFor(trackCount);
  const kind = tunnelSectionKindFor(lengthM);
  const profile = sectionProfileUnits(spec, kind, worldScale, elevScale);

  const group = new THREE.Group();
  group.position.set(ux, uy, uz);
  group.rotation.y = angle;

  const hw = spec.halfWidthM * worldScale;
  const crownY = spec.crownM * elevScale;
  const marginX = 3.2 * worldScale;
  const marginTop = 2.6 * elevScale;

  // 1. Concrete headwall + flared retaining wingwalls merged into 1 single mesh!
  const headwallGeo = buildPortalHeadwallGeometry(profile, spec, kind, worldScale, elevScale);
  const wingLen = 5.2 * worldScale;
  const wingThick = 0.9 * worldScale;
  const wingH = crownY + marginTop * 0.6;
  const portalParts = [headwallGeo.index ? headwallGeo.toNonIndexed() : headwallGeo];
  if (headwallGeo.index) headwallGeo.dispose();

  for (const side of [-1, 1]) {
    const wg = new THREE.BoxGeometry(wingThick, wingH, wingLen).toNonIndexed();
    wg.rotateY(side * -0.24);
    wg.translate(
      side * (hw + marginX * 0.85),
      wingH * 0.5 - 0.8 * elevScale,
      -wingLen * 0.42
    );
    portalParts.push(wg);
  }
  const mergedPortal = mergeGeometries(portalParts, false);
  for (const g of portalParts) g.dispose();
  if (mergedPortal) {
    const portalMesh = new THREE.Mesh(mergedPortal, materials.portal);
    portalMesh.userData.sharedMaterials = true;
    group.add(portalMesh);
  }

  // 2. Top parapet coping slab
  const copingW = (hw + marginX) * 2 + 0.8 * worldScale;
  const copingH = 0.75 * elevScale;
  const copingD = 2.4 * worldScale;
  const copingGeo = new THREE.BoxGeometry(copingW, copingH, copingD);
  copingGeo.translate(0, crownY + marginTop + copingH * 0.4, 0);
  const copingMesh = new THREE.Mesh(copingGeo, materials.coping);
  copingMesh.userData.sharedMaterials = true;
  group.add(copingMesh);

  // 3. Short dark-lined throat collar extending 10m into the mountain
  const throatLen = 10 * worldScale;
  const throatCurve = new THREE.LineCurve3(
    new THREE.Vector3(0, 0, -0.5 * worldScale),
    new THREE.Vector3(0, 0, throatLen)
  );
  const throatMesh = new THREE.Mesh(
    sweepSection(throatCurve, profile, 2, 10, worldScale),
    materials.backing
  );
  throatMesh.userData.sharedMaterials = true;
  group.add(throatMesh);

  return group;
}

export function buildTunnelBoreFromPoints({
  points,
  lengthM,
  trackCount = 2,
  materials,
  worldScale = 0.01,
  elevScale = 0.0128,
  detail = 'full'
}) {
  const group = new THREE.Group();
  if (!points || points.length < 2) return group;

  const curve = new THREE.CatmullRomCurve3(points, false, 'centripetal');
  const spec = tunnelSectionFor(trackCount);
  const kind = tunnelSectionKindFor(lengthM);
  const profile = sectionProfileUnits(spec, kind, worldScale, elevScale);

  const rings = THREE.MathUtils.clamp(Math.ceil(lengthM / 18), 8, 220);
  const lining = new THREE.Mesh(
    sweepSection(curve, profile, rings, lengthM, worldScale),
    materials.lining
  );
  lining.userData.sharedMaterials = true;
  group.add(lining);

  if (detail === 'full' && lengthM >= 60) {
    const count = THREE.MathUtils.clamp(Math.floor(lengthM / spec.luminaireSpacingM), 2, 180);
    const lamps = new THREE.InstancedMesh(
      new THREE.BoxGeometry(0.32 * worldScale, 0.12 * elevScale, 1.6 * worldScale),
      materials.luminaire,
      count
    );
    const housings = new THREE.InstancedMesh(
      new THREE.BoxGeometry(0.42 * worldScale, 0.18 * elevScale, 1.8 * worldScale),
      materials.fitting,
      count
    );
    const matrix = new THREE.Matrix4();
    const quaternion = new THREE.Quaternion();
    const scale = new THREE.Vector3(1, 1, 1);
    const pos = new THREE.Vector3();
    const lateral = new THREE.Vector3();
    const up = new THREE.Vector3();
    const basis = new THREE.Matrix4();

    const sideOffset = (spec.halfWidthM - 0.55) * worldScale;
    const height = (kind === 'arched' ? spec.springlineM + 0.95 : spec.crownM - 0.25) * elevScale;

    for (let i = 0; i < count; i++) {
      const t = (i + 0.5) / count;
      curve.getPointAt(t, pos);
      frameAt(curve, t, lateral, up);
      const tangent = curve.getTangentAt(t);
      basis.makeBasis(lateral, up, tangent);
      quaternion.setFromRotationMatrix(basis);

      pos.addScaledVector(lateral, sideOffset).addScaledVector(up, height);
      matrix.compose(pos, quaternion, scale);
      lamps.setMatrixAt(i, matrix);

      pos.addScaledVector(up, 0.12 * elevScale);
      matrix.compose(pos, quaternion, scale);
      housings.setMatrixAt(i, matrix);
    }
    lamps.instanceMatrix.needsUpdate = true;
    housings.instanceMatrix.needsUpdate = true;
    lamps.userData.sharedMaterials = true;
    housings.userData.sharedMaterials = true;
    group.add(lamps, housings);

    // Merged wall cables & merged overhead contact wires
    const samples = THREE.MathUtils.clamp(Math.ceil(lengthM / 26), 6, 96);
    const offsetCurve = (latU, upU) => {
      const pts = [];
      for (let i = 0; i <= samples; i++) {
        const t = i / samples;
        const p = curve.getPointAt(t);
        frameAt(curve, t, lateral, up);
        pts.push(p.addScaledVector(lateral, latU).addScaledVector(up, upU));
      }
      return new THREE.CatmullRomCurve3(pts, false, 'centripetal');
    };

    const cableGeos = [];
    for (const side of [-1, 1]) {
      for (const hM of [spec.springlineM - 0.55, spec.springlineM - 0.9]) {
        const cable = offsetCurve(side * (spec.halfWidthM - 0.18) * worldScale, hM * elevScale);
        cableGeos.push(new THREE.TubeGeometry(cable, samples, 0.06 * worldScale, 4, false));
      }
    }
    if (cableGeos.length > 0) {
      const mergedCables = mergeGeometries(cableGeos, false);
      for (const g of cableGeos) g.dispose();
      if (mergedCables) {
        const cableMesh = new THREE.Mesh(mergedCables, materials.fitting);
        cableMesh.userData.sharedMaterials = true;
        group.add(cableMesh);
      }
    }

    if (spec.contactWireM > 0) {
      const wireY = spec.contactWireM * elevScale;
      const wireGeos = [];
      for (const trackOffsetM of spec.trackOffsetsM) {
        const wireCurve = offsetCurve(trackOffsetM * worldScale, wireY);
        wireGeos.push(new THREE.TubeGeometry(wireCurve, samples, 0.04 * worldScale, 4, false));
      }
      if (wireGeos.length > 0) {
        const mergedWires = mergeGeometries(wireGeos, false);
        for (const g of wireGeos) g.dispose();
        if (mergedWires) {
          const wireMesh = new THREE.Mesh(mergedWires, materials.wire);
          wireMesh.userData.sharedMaterials = true;
          group.add(wireMesh);
        }
      }
    }
  }

  return group;
}
