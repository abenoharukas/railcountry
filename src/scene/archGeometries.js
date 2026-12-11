import * as THREE from 'three';

/**
 * Procedural Architectural 3D Building Typologies & Miniature-City Shader
 * Combines European classical urban blocks (mansard roofs, 3-bay gable townhouse rows,
 * copper-spired corner turrets, château landmarks, perimeter courtyard blocks),
 * modern rail-TOD towers (3-tier setback skyscrapers, slab apartments, cylindrical &
 * triangular Flatiron towers), and overhanging gable/hipped residential 一户建 houses.
 *
 * Every unit geometry is normalized strictly inside x,z ∈ [-0.5, 0.5], y ∈ [0, 1]
 * with per-vertex `aPartMask`:
 *   0.0 = main facade wall (uses instanceColor)
 *   0.4 = stone cornice / podium trim (blends wall & roof)
 *   1.0 = pitched roof / copper spire / tower crown (uses per-instance aRoofColor)
 */

function mergeNonIndexedParts(parts) {
  let totalVerts = 0;
  const converted = [];
  for (const { geo, mask } of parts) {
    const g = geo.index ? geo.toNonIndexed() : geo;
    g.computeVertexNormals();
    totalVerts += g.getAttribute('position').count;
    converted.push({ g, mask });
  }

  const posOut = new Float32Array(totalVerts * 3);
  const normOut = new Float32Array(totalVerts * 3);
  const maskOut = new Float32Array(totalVerts);

  let offset = 0;
  for (const { g, mask } of converted) {
    const p = g.getAttribute('position');
    const n = g.getAttribute('normal');
    posOut.set(p.array, offset * 3);
    normOut.set(n.array, offset * 3);
    for (let i = 0; i < p.count; i++) {
      maskOut[offset + i] = mask;
    }
    offset += p.count;
    g.dispose();
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(posOut, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(normOut, 3));
  out.setAttribute('aPartMask', new THREE.BufferAttribute(maskOut, 1));
  return out;
}

function makeBoxPart(w, h, d, cx, y0, cz, mask = 0.0) {
  const geo = new THREE.BoxGeometry(w, h, d);
  geo.translate(cx, y0 + h * 0.5, cz);
  return { geo, mask };
}

/**
 * 4-sloped hipped or mansard pyramid frustum roof from y0..y1
 * Base rectangle: bx x bz; Top ridge/deck rectangle: tx x tz
 */
function makeHippedRoofPart(bx, bz, tx, tz, y0, y1, cx = 0, cz = 0, mask = 1.0) {
  const hx0 = bx * 0.5;
  const hz0 = bz * 0.5;
  const hx1 = tx * 0.5;
  const hz1 = tz * 0.5;

  const b0 = [cx - hx0, y0, cz - hz0];
  const b1 = [cx + hx0, y0, cz - hz0];
  const b2 = [cx + hx0, y0, cz + hz0];
  const b3 = [cx - hx0, y0, cz + hz0];

  const t0 = [cx - hx1, y1, cz - hz1];
  const t1 = [cx + hx1, y1, cz - hz1];
  const t2 = [cx + hx1, y1, cz + hz1];
  const t3 = [cx - hx1, y1, cz + hz1];

  const tris = [];
  const pushQuad = (a, b, c, d) => {
    tris.push(...a, ...b, ...c, ...a, ...c, ...d);
  };
  // 4 sloped roof faces (CCW outward)
  pushQuad(b0, t0, t1, b1); // -Z
  pushQuad(b1, t1, t2, b2); // +X
  pushQuad(b2, t2, t3, b3); // +Z
  pushQuad(b3, t3, t0, b0); // -X
  // Top flat deck (if mansard)
  if (tx > 0.005 && tz > 0.005) {
    pushQuad(t0, t3, t2, t1);
  }
  // Under-eave soffit
  pushQuad(b0, b1, b2, b3);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(tris), 3));
  geo.computeVertexNormals();
  return { geo, mask };
}

/**
 * Overhanging 2-slope pitched gable roof with triangular gable end walls!
 */
function makeGableRoofWithWalls(wallW, wallD, eaveW, eaveD, yEave, yPeak, cx = 0, cz = 0) {
  const parts = [];
  // Triangular gable end-walls (mask 0.0 = wall color)
  const gShape = new THREE.Shape();
  gShape.moveTo(-wallW * 0.5, yEave);
  gShape.lineTo(wallW * 0.5, yEave);
  gShape.lineTo(0, yPeak - 0.01);
  gShape.closePath();
  const gWall = new THREE.ExtrudeGeometry(gShape, { depth: wallD, bevelEnabled: false });
  gWall.translate(cx, 0, cz - wallD * 0.5);
  parts.push({ geo: gWall, mask: 0.0 });

  // Thin overhanging roof slab slopes (mask 1.0 = roof color)
  const thick = 0.032;
  const hw = eaveW * 0.5;
  const hd = eaveD * 0.5;
  const rShape = new THREE.Shape();
  rShape.moveTo(-hw, yEave - 0.015);
  rShape.lineTo(0, yPeak);
  rShape.lineTo(hw, yEave - 0.015);
  rShape.lineTo(hw, yEave + thick - 0.015);
  rShape.lineTo(0, yPeak + thick);
  rShape.lineTo(-hw, yEave + thick - 0.015);
  rShape.closePath();
  const rGeo = new THREE.ExtrudeGeometry(rShape, { depth: hd * 2, bevelEnabled: false });
  rGeo.translate(cx, 0, cz - hd);
  parts.push({ geo: rGeo, mask: 1.0 });

  return parts;
}

export function createArchitecturalGeometries() {
  // 1. euro_mansard: European limestone block + overhanging cornice + steep mansard/hipped roof + dormers
  const euroMansard = mergeNonIndexedParts([
    makeBoxPart(0.92, 0.74, 0.88, 0, 0.0, 0, 0.0),
    makeBoxPart(0.97, 0.035, 0.93, 0, 0.735, 0, 0.4),
    makeHippedRoofPart(0.98, 0.94, 0.46, 0.40, 0.77, 0.98, 0, 0, 1.0),
    makeBoxPart(0.10, 0.09, 0.10, -0.18, 0.91, 0, 0.4)
  ]);

  // 2. euro_row_gables: 3-bay serrated multi-gable European townhouse row (like video 00:03 / 00:05)
  const rowParts = [];
  const bayCenters = [-0.32, 0.0, 0.32];
  const bayEaves = [0.68, 0.72, 0.66];
  const bayPeaks = [0.97, 1.00, 0.94];
  for (let b = 0; b < 3; b++) {
    const bx = bayCenters[b];
    rowParts.push(makeBoxPart(0.305, bayEaves[b], 0.86, bx, 0.0, 0, 0.0));
    rowParts.push(...makeGableRoofWithWalls(0.305, 0.86, 0.33, 0.92, bayEaves[b], bayPeaks[b], bx, 0));
  }
  const euroRowGables = mergeNonIndexedParts(rowParts);

  // 3. euro_turret_corner: European corner apartment block + octagonal turret + steep copper spire!
  const turretShaft = new THREE.CylinderGeometry(0.165, 0.165, 0.74, 8);
  turretShaft.translate(0.31, 0.37, 0.30);
  const turretCornice = new THREE.CylinderGeometry(0.185, 0.18, 0.035, 8);
  turretCornice.translate(0.31, 0.74, 0.30);
  const turretSpire = new THREE.ConeGeometry(0.19, 0.25, 8);
  turretSpire.translate(0.31, 0.875, 0.30);
  const euroTurretCorner = mergeNonIndexedParts([
    makeBoxPart(0.84, 0.64, 0.82, -0.04, 0.0, -0.04, 0.0),
    makeBoxPart(0.88, 0.03, 0.86, -0.04, 0.64, -0.04, 0.4),
    makeHippedRoofPart(0.89, 0.87, 0.34, 0.16, 0.67, 0.85, -0.04, -0.04, 1.0),
    { geo: turretShaft, mask: 0.0 },
    { geo: turretCornice, mask: 0.4 },
    { geo: turretSpire, mask: 1.0 }
  ]);

  // 4. euro_chateau: Grand Twin-Turret + Central Copper Spire Landmark (station hotel / civic hall)
  const mkTower = (tx, tz, r, hBody, hSpire) => {
    const s = new THREE.CylinderGeometry(r, r * 1.03, hBody, 8);
    s.translate(tx, hBody * 0.5, tz);
    const c = new THREE.ConeGeometry(r * 1.14, hSpire, 8);
    c.translate(tx, hBody + hSpire * 0.5, tz);
    return [{ geo: s, mask: 0.0 }, { geo: c, mask: 1.0 }];
  };
  const euroChateau = mergeNonIndexedParts([
    makeBoxPart(0.90, 0.56, 0.74, 0, 0.0, -0.04, 0.0),
    makeBoxPart(0.94, 0.03, 0.78, 0, 0.56, -0.04, 0.4),
    makeHippedRoofPart(0.95, 0.79, 0.42, 0.12, 0.59, 0.78, 0, -0.04, 1.0),
    ...mkTower(-0.34, 0.28, 0.135, 0.66, 0.24),
    ...mkTower(0.34, 0.28, 0.135, 0.66, 0.24),
    ...mkTower(0.0, 0.02, 0.155, 0.72, 0.28)
  ]);

  // 5. euro_courtyard: 4-wing hollow perimeter European block with pitched hipped roofs
  const euroCourtyard = mergeNonIndexedParts([
    // Front & back wings
    makeBoxPart(0.94, 0.74, 0.26, 0, 0, 0.34, 0.0),
    makeHippedRoofPart(0.96, 0.29, 0.66, 0.04, 0.74, 0.96, 0, 0.34, 1.0),
    makeBoxPart(0.94, 0.74, 0.26, 0, 0, -0.34, 0.0),
    makeHippedRoofPart(0.96, 0.29, 0.66, 0.04, 0.74, 0.96, 0, -0.34, 1.0),
    // Left & right wings
    makeBoxPart(0.26, 0.74, 0.46, -0.34, 0, 0, 0.0),
    makeHippedRoofPart(0.29, 0.52, 0.04, 0.42, 0.74, 0.95, -0.34, 0, 1.0),
    makeBoxPart(0.26, 0.74, 0.46, 0.34, 0, 0, 0.0),
    makeHippedRoofPart(0.29, 0.52, 0.04, 0.42, 0.74, 0.95, 0.34, 0, 1.0)
  ]);

  // 6. modern_setback: 3-Tier Setback Skyscraper (Art-Deco / Manhattan / Tokyo Midtown TOD Tower)
  const modernSetback = mergeNonIndexedParts([
    makeBoxPart(0.96, 0.22, 0.94, 0, 0.0, 0, 0.0),
    makeBoxPart(0.98, 0.02, 0.96, 0, 0.22, 0, 0.4),
    makeBoxPart(0.78, 0.44, 0.76, 0, 0.24, 0, 0.0),
    makeBoxPart(0.80, 0.02, 0.78, 0, 0.68, 0, 0.4),
    makeBoxPart(0.58, 0.24, 0.56, 0, 0.70, 0, 0.0),
    makeBoxPart(0.36, 0.06, 0.36, 0, 0.94, 0, 1.0)
  ]);

  // 7. modern_slab: Sleek wide apartment / office slab with rooftop parapet & twin penthouses
  const modernSlab = mergeNonIndexedParts([
    makeBoxPart(0.96, 0.91, 0.88, 0, 0.0, 0, 0.0),
    makeBoxPart(0.99, 0.03, 0.92, 0, 0.91, 0, 1.0),
    makeBoxPart(0.18, 0.06, 0.34, -0.22, 0.94, 0, 1.0),
    makeBoxPart(0.16, 0.05, 0.30, 0.24, 0.94, 0, 1.0)
  ]);

  // 8. modern_cylinder: Sculpted Cylindrical / Elliptical Tower with Podium & Crown Drum
  const cylBase = new THREE.CylinderGeometry(0.47, 0.48, 0.20, 22);
  cylBase.translate(0, 0.10, 0);
  const cylShaft = new THREE.CylinderGeometry(0.39, 0.40, 0.72, 22);
  cylShaft.translate(0, 0.56, 0);
  const cylCrown = new THREE.CylinderGeometry(0.27, 0.30, 0.08, 22);
  cylCrown.translate(0, 0.96, 0);
  const modernCylinder = mergeNonIndexedParts([
    { geo: cylBase, mask: 0.4 },
    { geo: cylShaft, mask: 0.0 },
    { geo: cylCrown, mask: 1.0 }
  ]);

  // 9. modern_triangle: Chamfered Flatiron Triangular Tower with Stepped Crown
  const mkTriExtrude = (scale, y0, h, mask) => {
    const s = new THREE.Shape();
    s.moveTo(-0.46 * scale, -0.40 * scale);
    s.lineTo(0.46 * scale, -0.40 * scale);
    s.lineTo(0.04 * scale, 0.46 * scale);
    s.lineTo(-0.04 * scale, 0.46 * scale);
    s.closePath();
    const g = new THREE.ExtrudeGeometry(s, { depth: h, bevelEnabled: false });
    g.rotateX(-Math.PI * 0.5);
    g.translate(0, y0, 0);
    return { geo: g, mask };
  };
  const modernTriangle = mergeNonIndexedParts([
    mkTriExtrude(1.0, 0.0, 0.22, 0.4),
    mkTriExtrude(0.84, 0.22, 0.70, 0.0),
    mkTriExtrude(0.60, 0.92, 0.08, 1.0)
  ]);

  // 10. ikkodate_gable: Overhanging Pitched Gable-Roof Residential House (一户建 / 村镇民居)
  const ikkodateGable = mergeNonIndexedParts([
    makeBoxPart(0.86, 0.65, 0.84, 0, 0.0, 0, 0.0),
    ...makeGableRoofWithWalls(0.86, 0.84, 0.96, 0.94, 0.65, 1.0, 0, 0)
  ]);

  // 11. ikkodate_hip: Overhanging 4-Sloped Hipped-Roof Residential House (寄栋造一户建 / 欧式小洋房)
  const ikkodateHip = mergeNonIndexedParts([
    makeBoxPart(0.86, 0.66, 0.86, 0, 0.0, 0, 0.0),
    makeHippedRoofPart(0.97, 0.97, 0.26, 0.10, 0.65, 1.0, 0, 0, 1.0)
  ]);

  return {
    euro_mansard: euroMansard,
    euro_row_gables: euroRowGables,
    euro_turret_corner: euroTurretCorner,
    euro_chateau: euroChateau,
    euro_courtyard: euroCourtyard,
    modern_setback: modernSetback,
    modern_slab: modernSlab,
    modern_cylinder: modernCylinder,
    modern_triangle: modernTriangle,
    ikkodate_gable: ikkodateGable,
    ikkodate_hip: ikkodateHip
  };
}

/**
 * Miniature Architectural Daylight Material:
 * - Blends per-instance wall color (`instanceColor`) and roof/spire color (`aRoofColor`) via `aPartMask`
 * - Adds ground-contact ambient occlusion at building bases so streets & blocks read with crisp depth
 * - Adds distance-faded story/floor micro-banding on vertical walls when zoomed in for inspection
 * - Adds subtle screen-space normal crease shading so gables, turrets, and setbacks pop like a real model
 */
export function createArchitecturalBuildingMaterial() {
  const mat = new THREE.MeshLambertMaterial({ color: 0xffffff });
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute float aPartMask;
        attribute vec3 aRoofColor;
        varying float vPartMask;
        varying vec3 vRoofCol;
        varying float vUnitY;
        varying vec3 vWorldPosArch;
        varying vec3 vObjNormArch;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vPartMask = aPartMask;
        vRoofCol = aRoofColor;
        vUnitY = position.y;
        vObjNormArch = normal;
        vec4 wpArch = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          wpArch = instanceMatrix * wpArch;
        #endif
        vWorldPosArch = (modelMatrix * wpArch).xyz;`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying float vPartMask;
        varying vec3 vRoofCol;
        varying float vUnitY;
        varying vec3 vWorldPosArch;
        varying vec3 vObjNormArch;`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        diffuseColor.rgb = mix(diffuseColor.rgb, vRoofCol, clamp(vPartMask, 0.0, 1.0));

        // 1. Soft ground-contact Ambient Occlusion along bottom of walls
        float baseAO = mix(0.83, 1.0, smoothstep(0.0, 0.24, vUnitY));
        diffuseColor.rgb *= baseAO;

        // 2. Anti-aliased horizontal floor-slab & window rhythm on vertical facades when zoomed in!
        float isWall = (1.0 - smoothstep(0.15, 0.45, abs(vObjNormArch.y))) * (1.0 - step(0.5, vPartMask));
        if (isWall > 0.01) {
          // 1 Three unit = ~87m building height -> ~0.040 units per 3.5m story
          float storyCoord = vWorldPosArch.y / 0.041;
          float fw = fwidth(storyCoord);
          float bandFade = 1.0 - smoothstep(0.22, 0.75, fw);
          if (bandFade > 0.01) {
            float slab = smoothstep(0.76, 0.92, fract(storyCoord));
            float winBay = 0.5 + 0.5 * sin((vWorldPosArch.x + vWorldPosArch.z) * 145.0);
            float micro = mix(0.955, 1.02, slab) * mix(0.975, 1.015, winBay);
            diffuseColor.rgb *= mix(1.0, micro, bandFade * isWall * 0.85);
          }
        }

        // 3. Subtle architectural model crease lines along roof ridges, gables, spires & setbacks
        float crease = length(fwidth(vObjNormArch));
        float edgeDark = 1.0 - clamp(crease * 0.16, 0.0, 0.13);
        diffuseColor.rgb *= edgeDark;`
      );
  };
  return mat;
}
