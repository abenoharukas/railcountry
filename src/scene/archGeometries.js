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
export function createArchitecturalBuildingMaterial({ vertexColors = false, useAttrUnitY = false } = {}) {
  const mat = new THREE.MeshLambertMaterial({ color: 0xffffff, vertexColors });
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute float aPartMask;
        attribute vec3 aRoofColor;
        ${useAttrUnitY ? 'attribute float aUnitY;' : ''}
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
        vUnitY = ${useAttrUnitY ? 'aUnitY' : 'position.y'};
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

/**
 * 5-face bottomless box geometry (10 triangles) for Mid/Far spatial chunk LODs.
 * Preserves exact 0.90 footprint fill and `aPartMask` (0.0 on walls, 1.0 on roof)
 * so wall/roof two-tone colors match LOD 0 seamlessly without sub-pixel gable aliasing.
 */
export function createLodBuildingBoxGeometry() {
  const hw = 0.45;
  const hd = 0.44;
  const pos = new Float32Array([
    // +Z front wall
    -hw, 0,  hd,   hw, 0,  hd,   hw, 1,  hd,
    -hw, 0,  hd,   hw, 1,  hd,  -hw, 1,  hd,
    // -Z back wall
     hw, 0, -hd,  -hw, 0, -hd,  -hw, 1, -hd,
     hw, 0, -hd,  -hw, 1, -hd,   hw, 1, -hd,
    // +X right wall
     hw, 0,  hd,   hw, 0, -hd,   hw, 1, -hd,
     hw, 0,  hd,   hw, 1, -hd,   hw, 1,  hd,
    // -X left wall
    -hw, 0, -hd,  -hw, 0,  hd,  -hw, 1,  hd,
    -hw, 0, -hd,  -hw, 1,  hd,  -hw, 1, -hd,
    // +Y roof face
    -hw, 1,  hd,   hw, 1,  hd,   hw, 1, -hd,
    -hw, 1,  hd,   hw, 1, -hd,  -hw, 1, -hd
  ]);
  const norm = new Float32Array([
    0, 0, 1,  0, 0, 1,  0, 0, 1,  0, 0, 1,  0, 0, 1,  0, 0, 1,
    0, 0,-1,  0, 0,-1,  0, 0,-1,  0, 0,-1,  0, 0,-1,  0, 0,-1,
    1, 0, 0,  1, 0, 0,  1, 0, 0,  1, 0, 0,  1, 0, 0,  1, 0, 0,
   -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0,
    0, 1, 0,  0, 1, 0,  0, 1, 0,  0, 1, 0,  0, 1, 0,  0, 1, 0
  ]);
  const mask = new Float32Array(30);
  for (let i = 24; i < 30; i++) mask[i] = 1.0;

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  geo.setAttribute('aPartMask', new THREE.BufferAttribute(mask, 1));
  return geo;
}

/**
 * Lightweight Mid/Far LOD building material: evaluates base AO and wall/roof blend
 * without per-fragment fwidth() story-banding derivative math.
 */
export function createLodBuildingMaterial() {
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
        varying float vBaseAO;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vPartMask = aPartMask;
        vRoofCol = aRoofColor;
        vBaseAO = mix(0.84, 1.0, smoothstep(0.0, 0.26, position.y));`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying float vPartMask;
        varying vec3 vRoofCol;
        varying float vBaseAO;`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        diffuseColor.rgb = mix(diffuseColor.rgb, vRoofCol, clamp(vPartMask, 0.0, 1.0)) * vBaseAO;`
      );
  };
  mat.customProgramCacheKey = () => 'arch-lod-lambert-v1';
  return mat;
}

/**
 * Builds two lightweight merged 3D BufferGeometries (`{ frameGeo, glassGeo }`) for ALL
 * railway stations in a Crystal Palace / modern European glass-and-steel train-shed style:
 *
 * - Repeating steel "口字形" portal frames (vertical H-columns + overhead tie-beam +
 *   shallow vaulted roof rafters + longitudinal eave/ridge purlins & glass mullions)
 * - Crystal-clear tinted glass roof & side curtain walls (`depthWrite: false`, low opacity)
 *   so helicopter tracking and orbit views ALWAYS see trains cleanly inside every station!
 * - Zero solid concrete walls and zero diagonal fan-sector wedges blocking tracks.
 */
export function buildMultiTrackStationComplexGeometry(
  stationComplexes,
  sampleTerrainY,
  worldScale,
  bldgHScale,
  elevScale = 0.0128
) {
  const fPos = [];
  const fNorm = [];
  const fCol = [];

  const gPos = [];
  const gNorm = [];

  const steelDark = new THREE.Color(0x36434f);   // Primary steel portal frames
  const steelMid = new THREE.Color(0x526475);    // Longitudinal purlins & mullions
  const steelLight = new THREE.Color(0x7c8f9f);  // Ridge / arch highlights
  const frameTint = new THREE.Color();

  const pushTriTo = (posOut, normOut, colOut, a, b, c, ox, oy, oz, col) => {
    const abx = b[0] - a[0];
    const aby = b[1] - a[1];
    const abz = b[2] - a[2];
    const acx = c[0] - a[0];
    const acy = c[1] - a[1];
    const acz = c[2] - a[2];
    let nx = aby * acz - abz * acy;
    let ny = abz * acx - abx * acz;
    let nz = abx * acy - aby * acx;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-9) return;
    nx /= len;
    ny /= len;
    nz /= len;

    let p1 = b;
    let p2 = c;
    if (nx * ox + ny * oy + nz * oz < 0) {
      nx = -nx;
      ny = -ny;
      nz = -nz;
      p1 = c;
      p2 = b;
    }

    posOut.push(a[0], a[1], a[2], p1[0], p1[1], p1[2], p2[0], p2[1], p2[2]);
    normOut.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
    if (colOut && col) {
      colOut.push(col.r, col.g, col.b, col.r, col.g, col.b, col.r, col.g, col.b);
    }
  };

  const pushFrameQuad = (a, b, c, d, ox, oy, oz, col) => {
    pushTriTo(fPos, fNorm, fCol, a, b, c, ox, oy, oz, col);
    pushTriTo(fPos, fNorm, fCol, a, c, d, ox, oy, oz, col);
  };

  const pushGlassQuad = (a, b, c, d, ox, oy, oz) => {
    pushTriTo(gPos, gNorm, null, a, b, c, ox, oy, oz, null);
    pushTriTo(gPos, gNorm, null, a, c, d, ox, oy, oz, null);
  };

  const pushOrientedSteelBox = (
    cx, cz, ux, uz, rx, rz,
    d0, d1, w0, w1, y0, y1, col
  ) => {
    const pt = (d, w, y) => [cx + ux * d + rx * w, y, cz + uz * d + rz * w];
    const bFL = pt(d1, w0, y0);
    const bFR = pt(d1, w1, y0);
    const bBR = pt(d0, w1, y0);
    const bBL = pt(d0, w0, y0);

    const tFL = pt(d1, w0, y1);
    const tFR = pt(d1, w1, y1);
    const tBR = pt(d0, w1, y1);
    const tBL = pt(d0, w0, y1);

    pushFrameQuad(bFL, bFR, tFR, tFL, ux, 0, uz, col);
    pushFrameQuad(bFR, bBR, tBR, tFR, rx, 0, rz, col);
    pushFrameQuad(bBR, bBL, tBL, tBR, -ux, 0, -uz, col);
    pushFrameQuad(bBL, bFL, tFL, tBL, -rx, 0, -rz, col);
    pushFrameQuad(tBL, tFL, tFR, tBR, 0, 1, 0, col);
    pushFrameQuad(bBL, bBR, bFR, bFL, 0, -1, 0, col);
  };

  // Sloped steel rafter beam between (wA, yA) and (wB, yB) over longitudinal slice [d0, d1]
  const pushSlopedSteelBeam = (
    cx, cz, ux, uz, rx, rz,
    d0, d1, wA, yA, wB, yB, thickY, col
  ) => {
    const pt = (d, w, y) => [cx + ux * d + rx * w, y, cz + uz * d + rz * w];
    const bA0 = pt(d0, wA, yA);
    const bA1 = pt(d1, wA, yA);
    const bB0 = pt(d0, wB, yB);
    const bB1 = pt(d1, wB, yB);

    const tA0 = pt(d0, wA, yA + thickY);
    const tA1 = pt(d1, wA, yA + thickY);
    const tB0 = pt(d0, wB, yB + thickY);
    const tB1 = pt(d1, wB, yB + thickY);

    pushFrameQuad(tA0, tA1, tB1, tB0, 0, 1, 0, col);
    pushFrameQuad(bA0, bB0, bB1, bA1, 0, -1, 0, col);
    pushFrameQuad(bA1, bB1, tB1, tA1, ux, 0, uz, col);
    pushFrameQuad(bB0, bA0, tA0, tB0, -ux, 0, -uz, col);
  };

  for (let si = 0; si < stationComplexes.length; si++) {
    const sc = stationComplexes[si];
    const arms = sc.arms || [];
    if (arms.length === 0) continue;

    const cx = sc.x * worldScale;
    const cz = sc.z * worldScale;

    const centerTerrY = Math.max(0.012, sampleTerrainY(cx, cz));

    // Compact modern subway entrance pavilion for pure-underground metro stations (no empty train shed!)
    if (sc.isSubwayEntrance) {
      const ang = arms[0]?.angle || 0;
      const ux = Math.sin(ang);
      const uz = Math.cos(ang);
      const rx = Math.cos(ang);
      const rz = -Math.sin(ang);
      const halfL = 6.2 * worldScale;
      const halfW = 4.6 * worldScale;
      const baseY = centerTerrY - 0.012;
      const wallTopY = centerTerrY + 4.0 * bldgHScale;
      const roofTopY = wallTopY + 0.65 * bldgHScale;
      const colW = Math.max(0.42 * worldScale, 0.0042);

      // Sleek architectural steel frame + overhanging flat canopy + glass entrance enclosure
      pushOrientedSteelBox(cx, cz, ux, uz, rx, rz, -halfL, +halfL, -halfW, +halfW, baseY, centerTerrY + 0.45 * bldgHScale, steelMid);
      pushOrientedSteelBox(cx, cz, ux, uz, rx, rz, -halfL * 1.12, +halfL * 1.12, -halfW * 1.12, +halfW * 1.12, wallTopY, roofTopY, steelDark);
      for (const sd of [-1, 1]) {
        for (const sw of [-1, 1]) {
          const d0 = sd * (halfL - colW);
          const d1 = sd * halfL;
          const w0 = sw * (halfW - colW);
          const w1 = sw * halfW;
          pushOrientedSteelBox(
            cx, cz, ux, uz, rx, rz,
            Math.min(d0, d1), Math.max(d0, d1),
            Math.min(w0, w1), Math.max(w0, w1),
            baseY, wallTopY, steelDark
          );
        }
      }
      // Glass walls on all 4 sides of the compact subway headhouse
      const pt = (d, w, y) => [cx + ux * d + rx * w, y, cz + uz * d + rz * w];
      const yG0 = centerTerrY + 0.45 * bldgHScale;
      const yG1 = wallTopY;
      pushGlassQuad(pt(-halfL, -halfW, yG0), pt(+halfL, -halfW, yG0), pt(+halfL, -halfW, yG1), pt(-halfL, -halfW, yG1), -rx, 0, -rz);
      pushGlassQuad(pt(+halfL, +halfW, yG0), pt(-halfL, +halfW, yG0), pt(-halfL, +halfW, yG1), pt(+halfL, +halfW, yG1), rx, 0, rz);
      pushGlassQuad(pt(-halfL, +halfW, yG0), pt(-halfL, -halfW, yG0), pt(-halfL, -halfW, yG1), pt(-halfL, +halfW, yG1), -ux, 0, -uz);
      pushGlassQuad(pt(+halfL, -halfW, yG0), pt(+halfL, +halfW, yG0), pt(+halfL, +halfW, yG1), pt(+halfL, -halfW, yG1), ux, 0, uz);
      continue;
    }

    let maxGroundY = centerTerrY;
    for (let ai = 0; ai < arms.length; ai++) {
      const arm = arms[ai];
      const tipX = cx + Math.sin(arm.angle) * arm.lenM * worldScale;
      const tipZ = cz + Math.cos(arm.angle) * arm.lenM * worldScale;
      const midX = (cx + tipX) * 0.5;
      const midZ = (cz + tipZ) * 0.5;
      maxGroundY = Math.max(maxGroundY, sampleTerrainY(midX, midZ), sampleTerrainY(tipX, tipZ));
    }

    const isMain = Boolean(sc.isMain);
    let maxRelElevM = Number.isFinite(sc.maxRailRelElevM) ? sc.maxRailRelElevM : 0;
    for (let ai = 0; ai < arms.length; ai++) {
      if (Number.isFinite(arms[ai].railRelElevM)) {
        maxRelElevM = Math.max(maxRelElevM, arms[ai].railRelElevM);
      }
    }
    if (maxRelElevM <= 0) {
      maxRelElevM = sc.hasElevated ? 8.0 : 1.6;
    }

    const baseMinClear = sc.hasElevated ? 0.138 : isMain ? 0.098 : 0.084;
    const clearH = Math.max(baseMinClear, (maxRelElevM + 5.4) * elevScale);
    const yEave = maxGroundY + clearH;
    const vaultRise = (isMain ? 3.2 : 2.1) * bldgHScale;

    // Subtle steel tint variation per station (cool architectural iron / brushed slate)
    frameTint.copy(steelDark).lerp(steelMid, (si % 3) * 0.18);

    const isClearOfAllTrackThroats = (px, pz, skipArmIdx = -1, yBot = -Infinity, yTop = Infinity) => {
      const dx = px - cx;
      const dz = pz - cz;
      const skipArm = skipArmIdx >= 0 ? arms[skipArmIdx] : null;
      const skipUx = skipArm ? Math.sin(skipArm.angle) : 0;
      const skipUz = skipArm ? Math.cos(skipArm.angle) : 0;
      const skipRelM = skipArm && Number.isFinite(skipArm.railRelElevM)
        ? skipArm.railRelElevM
        : (sc.hasElevated ? 8.0 : 1.6);

      for (let k = 0; k < arms.length; k++) {
        if (k === skipArmIdx) continue;
        const ak = arms[k];
        const ukx = Math.sin(ak.angle);
        const ukz = Math.cos(ak.angle);
        const akRelM = Number.isFinite(ak.railRelElevM) ? ak.railRelElevM : (sc.hasElevated ? 8.0 : 1.6);

        if (skipArm && Math.abs(ukx * skipUx + ukz * skipUz) > 0.96 && Math.abs(akRelM - skipRelM) < 2.5) {
          continue;
        }

        const akDeckY = maxGroundY + (akRelM - 0.8) * elevScale;
        const akTopY = maxGroundY + (akRelM + 4.4) * elevScale;
        if (yTop <= akDeckY || yBot >= akTopY) continue;

        const rkx = Math.cos(ak.angle);
        const rkz = -Math.sin(ak.angle);
        const alongU = dx * ukx + dz * ukz;
        const latU = Math.abs(dx * rkx + dz * rkz);
        const throatHalfU = ak.widthM * 0.45 * worldScale;
        if (alongU > -0.02 && alongU < (ak.lenM + 2.5) * worldScale && latU < throatHalfU) {
          return false;
        }
      }
      return true;
    };

    for (let ai = 0; ai < arms.length; ai++) {
      const arm = arms[ai];
      const ux = Math.sin(arm.angle);
      const uz = Math.cos(arm.angle);
      const rx = Math.cos(arm.angle);
      const rz = -Math.sin(arm.angle);

      const lenU = arm.lenM * worldScale;
      const halfWU = (arm.widthM * 0.5) * worldScale;
      const yEps = ai * 0.00045;
      const yArmEave = yEave + yEps;
      const yArmMid = yArmEave + vaultRise * 0.68;
      const yArmRidge = yArmEave + vaultRise;

      const armRelM = Number.isFinite(arm.railRelElevM) ? arm.railRelElevM : (sc.hasElevated ? 8.0 : 1.6);
      const isElevArm = armRelM >= 3.8;
      const armDeckBotY = maxGroundY + Math.max(0.024, (armRelM - 1.2) * elevScale);

      // Steel member dimensions (sleek iron-and-glass Crystal Palace proportions)
      const colW = Math.max(0.45 * worldScale, 0.0048);
      const colD = Math.max(0.55 * worldScale, 0.0058);
      const beamH = Math.max(0.42 * bldgHScale, 0.0052);
      const purlinW = colW * 0.72;
      const purlinH = beamH * 0.78;

      // Repeating "口字形" steel portal bays every ~7.5m
      const bayCount = Math.max(2, Math.round(arm.lenM / 7.5));
      const bayLenU = lenU / bayCount;

      // 1. Portal Frame Ribs (i = 0 .. bayCount)
      for (let bi = 0; bi <= bayCount; bi++) {
        const dCenter = bi * bayLenU;
        const d0 = Math.max(0, dCenter - colD * 0.5);
        const d1 = Math.min(lenU, dCenter + colD * 0.5);

        // Left & Right vertical steel H-columns (drop to ground or deck where clear of crossing tracks)
        for (const side of [-1, 1]) {
          const wOuter = side * halfWU;
          const wInner = side * (halfWU - colW);
          const w0 = Math.min(wInner, wOuter);
          const w1 = Math.max(wInner, wOuter);

          const px = cx + ux * dCenter + rx * wOuter;
          const pz = cz + uz * dCenter + rz * wOuter;
          const gY = Math.max(0.003, sampleTerrainY(px, pz)) - 0.012;

          let colBotY = null;
          if (isClearOfAllTrackThroats(px, pz, ai, gY, yArmEave)) {
            colBotY = gY;
          } else if (isElevArm && isClearOfAllTrackThroats(px, pz, ai, armDeckBotY, yArmEave)) {
            colBotY = armDeckBotY;
          }
          if (colBotY !== null && yArmEave > colBotY + 0.008) {
            pushOrientedSteelBox(
              cx, cz, ux, uz, rx, rz,
              d0, d1, w0, w1,
              colBotY, yArmEave + beamH,
              frameTint
            );
          }
        }

        // Overhead horizontal steel tie-beam (completes the "口字形" portal!)
        pushOrientedSteelBox(
          cx, cz, ux, uz, rx, rz,
          d0, d1, -halfWU, +halfWU,
          yArmEave, yArmEave + beamH * 0.75,
          frameTint
        );

        // Crystal Palace vaulted 4-segment steel arch rafters over the portal
        const midW = halfWU * 0.52;
        pushSlopedSteelBeam(cx, cz, ux, uz, rx, rz, d0, d1, -halfWU, yArmEave, -midW, yArmMid, beamH * 0.85, frameTint);
        pushSlopedSteelBeam(cx, cz, ux, uz, rx, rz, d0, d1, -midW, yArmMid, 0, yArmRidge, beamH * 0.85, steelLight);
        pushSlopedSteelBeam(cx, cz, ux, uz, rx, rz, d0, d1, 0, yArmRidge, +midW, yArmMid, beamH * 0.85, steelLight);
        pushSlopedSteelBeam(cx, cz, ux, uz, rx, rz, d0, d1, +midW, yArmMid, +halfWU, yArmEave, beamH * 0.85, frameTint);
      }

      // 2. Longitudinal Steel Purlins (left eave, left vault shoulder, center ridge, right vault shoulder, right eave)
      const midW = halfWU * 0.52;
      const purlinSpecs = [
        { w: -halfWU + purlinW * 0.5, y: yArmEave, col: frameTint },
        { w: +halfWU - purlinW * 0.5, y: yArmEave, col: frameTint },
        { w: -midW, y: yArmMid, col: steelMid },
        { w: +midW, y: yArmMid, col: steelMid },
        { w: 0, y: yArmRidge, col: steelLight }
      ];
      for (const p of purlinSpecs) {
        pushOrientedSteelBox(
          cx, cz, ux, uz, rx, rz,
          0, lenU, p.w - purlinW * 0.5, p.w + purlinW * 0.5,
          p.y, p.y + purlinH,
          p.col
        );
      }

      // 3. Crystal Palace Transparent Glass Vault Roof & Side Curtain Walls per bay
      const pt = (d, w, y) => [cx + ux * d + rx * w, y, cz + uz * d + rz * w];
      const glassRoofLift = beamH * 0.52;
      for (let bi = 0; bi < bayCount; bi++) {
        const d0 = bi * bayLenU;
        const d1 = (bi + 1) * bayLenU;
        const dMid = (d0 + d1) * 0.5;

        // 4 vaulted glass roof panels (left eave -> left shoulder -> ridge -> right shoulder -> right eave)
        const roofPts = [
          [-halfWU, yArmEave + glassRoofLift],
          [-midW, yArmMid + glassRoofLift],
          [0, yArmRidge + glassRoofLift],
          [+midW, yArmMid + glassRoofLift],
          [+halfWU, yArmEave + glassRoofLift]
        ];
        for (let r = 0; r < 4; r++) {
          const [wA, yA] = roofPts[r];
          const [wB, yB] = roofPts[r + 1];
          pushGlassQuad(
            pt(d0, wA, yA),
            pt(d1, wA, yA),
            pt(d1, wB, yB),
            pt(d0, wB, yB),
            0, 1, 0
          );
        }

        // Side glass curtain walls + mid-height horizontal steel mullion (only where clear of crossing tracks)
        for (const side of [-1, 1]) {
          const wGlass = side * (halfWU - colW * 0.5);
          const mx = cx + ux * dMid + rx * wGlass;
          const mz = cz + uz * dMid + rz * wGlass;
          const gY = Math.max(0.005, sampleTerrainY(mx, mz));
          const wallBotY = isClearOfAllTrackThroats(mx, mz, ai, gY, yArmEave)
            ? gY + 0.006
            : (isElevArm && isClearOfAllTrackThroats(mx, mz, ai, armDeckBotY, yArmEave) ? armDeckBotY : null);

          if (wallBotY !== null && yArmEave > wallBotY + 0.015) {
            // Transparent glass side curtain wall
            pushGlassQuad(
              pt(d0, wGlass, wallBotY),
              pt(d1, wGlass, wallBotY),
              pt(d1, wGlass, yArmEave),
              pt(d0, wGlass, yArmEave),
              side * rx, 0, side * rz
            );
            // Mid-height horizontal steel transom bar & base rail (crisp glass-curtain grid!)
            const yMidBar = wallBotY + (yArmEave - wallBotY) * 0.52;
            pushOrientedSteelBox(
              cx, cz, ux, uz, rx, rz,
              d0, d1, wGlass - purlinW * 0.35, wGlass + purlinW * 0.35,
              yMidBar - purlinH * 0.32, yMidBar + purlinH * 0.32,
              steelMid
            );
            pushOrientedSteelBox(
              cx, cz, ux, uz, rx, rz,
              d0, d1, wGlass - purlinW * 0.45, wGlass + purlinW * 0.45,
              wallBotY, wallBotY + purlinH * 0.65,
              frameTint
            );
          }
        }
      }
    }
  }

  const frameGeo = new THREE.BufferGeometry();
  frameGeo.setAttribute('position', new THREE.Float32BufferAttribute(fPos, 3));
  frameGeo.setAttribute('normal', new THREE.Float32BufferAttribute(fNorm, 3));
  frameGeo.setAttribute('color', new THREE.Float32BufferAttribute(fCol, 3));

  const glassGeo = new THREE.BufferGeometry();
  glassGeo.setAttribute('position', new THREE.Float32BufferAttribute(gPos, 3));
  glassGeo.setAttribute('normal', new THREE.Float32BufferAttribute(gNorm, 3));

  return { frameGeo, glassGeo };
}
