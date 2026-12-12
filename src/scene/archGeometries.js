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
 * Builds a single-draw-call merged 3D architectural BufferGeometry for ALL multi-track
 * railway station complexes (X-shaped crossing transfer stations, joined fan-sector concourses,
 * Y/T-branch junctions, curved 2-wing stations, and multi-corridor Grand Central hubs).
 *
 * Every railway arm passing through a station is covered by an over-track pitched train-shed wing
 * with open train portals, side colonnade pillars, raised skylight monitor, joined fan-sector
 * concourse decks bridging crossing wedges, and a central copper-domed transfer rotunda or
 * cross-gable bridge-station pavilion.
 */
export function buildMultiTrackStationComplexGeometry(
  stationComplexes,
  sampleTerrainY,
  worldScale,
  bldgHScale,
  elevScale = 0.0128
) {
  const posArr = [];
  const normArr = [];
  const colArr = [];
  const roofArr = [];
  const maskArr = [];
  const unitYArr = [];

  const wallColorTmp = new THREE.Color();
  const roofColorTmp = new THREE.Color();
  const crownRoofCol = new THREE.Color();

  const pushTri = (a, b, c, ox, oy, oz, mask, uA, uB, uC, wCol, rCol) => {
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
    let u1 = uB;
    let u2 = uC;
    if (nx * ox + ny * oy + nz * oz < 0) {
      nx = -nx;
      ny = -ny;
      nz = -nz;
      p1 = c;
      p2 = b;
      u1 = uC;
      u2 = uB;
    }

    posArr.push(a[0], a[1], a[2], p1[0], p1[1], p1[2], p2[0], p2[1], p2[2]);
    normArr.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
    colArr.push(wCol.r, wCol.g, wCol.b, wCol.r, wCol.g, wCol.b, wCol.r, wCol.g, wCol.b);
    roofArr.push(rCol.r, rCol.g, rCol.b, rCol.r, rCol.g, rCol.b, rCol.r, rCol.g, rCol.b);
    maskArr.push(mask, mask, mask);
    unitYArr.push(uA, u1, u2);
  };

  const pushQuad = (a, b, c, d, ox, oy, oz, mask, uA, uB, uC, uD, wCol, rCol) => {
    pushTri(a, b, c, ox, oy, oz, mask, uA, uB, uC, wCol, rCol);
    pushTri(a, c, d, ox, oy, oz, mask, uA, uC, uD, wCol, rCol);
  };

  const pushOrientedBox = (
    cx, cz, ux, uz, rx, rz,
    d0, d1, w0, w1, y0, y1,
    mask, uBot, uTop, wCol, rCol,
    includeBottom = false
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

    pushQuad(bFL, bFR, tFR, tFL, ux, 0, uz, mask, uBot, uBot, uTop, uTop, wCol, rCol);
    pushQuad(bFR, bBR, tBR, tFR, rx, 0, rz, mask, uBot, uBot, uTop, uTop, wCol, rCol);
    pushQuad(bBR, bBL, tBL, tBR, -ux, 0, -uz, mask, uBot, uBot, uTop, uTop, wCol, rCol);
    pushQuad(bBL, bFL, tFL, tBL, -rx, 0, -rz, mask, uBot, uBot, uTop, uTop, wCol, rCol);
    pushQuad(tBL, tFL, tFR, tBR, 0, 1, 0, mask, uTop, uTop, uTop, uTop, wCol, rCol);
    if (includeBottom) {
      pushQuad(bBL, bBR, bFR, bFL, 0, -1, 0, mask, uBot, uBot, uBot, uBot, wCol, rCol);
    }
  };

  const pushOrientedHippedRoof = (
    cx, cz, ux, uz, rx, rz,
    bd0, bd1, bHalfW,
    td0, td1, tHalfW,
    y0, y1,
    mask, u0, u1, wCol, rCol
  ) => {
    const pt = (d, w, y) => [cx + ux * d + rx * w, y, cz + uz * d + rz * w];
    const bFL = pt(bd1, -bHalfW, y0);
    const bFR = pt(bd1, +bHalfW, y0);
    const bBR = pt(bd0, +bHalfW, y0);
    const bBL = pt(bd0, -bHalfW, y0);

    const tFL = pt(td1, -tHalfW, y1);
    const tFR = pt(td1, +tHalfW, y1);
    const tBR = pt(td0, +tHalfW, y1);
    const tBL = pt(td0, -tHalfW, y1);

    pushQuad(bFL, bFR, tFR, tFL, ux * 0.6, 0.8, uz * 0.6, mask, u0, u0, u1, u1, wCol, rCol);
    pushQuad(bFR, bBR, tBR, tFR, rx * 0.6, 0.8, rz * 0.6, mask, u0, u0, u1, u1, wCol, rCol);
    pushQuad(bBR, bBL, tBL, tBR, -ux * 0.6, 0.8, -uz * 0.6, mask, u0, u0, u1, u1, wCol, rCol);
    pushQuad(bBL, bFL, tFL, tBL, -rx * 0.6, 0.8, -rz * 0.6, mask, u0, u0, u1, u1, wCol, rCol);
    if (tHalfW > 0.002 && td1 - td0 > 0.002) {
      pushQuad(tBL, tFL, tFR, tBR, 0, 1, 0, mask, u1, u1, u1, u1, wCol, rCol);
    }
    pushQuad(bBL, bBR, bFR, bFL, 0, -1, 0, mask, u0, u0, u0, u0, wCol, rCol);
  };

  for (let si = 0; si < stationComplexes.length; si++) {
    const sc = stationComplexes[si];
    const arms = sc.arms || [];
    if (arms.length === 0) continue;

    const cx = sc.x * worldScale;
    const cz = sc.z * worldScale;

    const centerTerrY = Math.max(0.012, sampleTerrainY(cx, cz));
    let maxGroundY = centerTerrY;
    let maxArmW = 12;
    for (let ai = 0; ai < arms.length; ai++) {
      const arm = arms[ai];
      if (arm.widthM > maxArmW) maxArmW = arm.widthM;
      const tipX = cx + Math.sin(arm.angle) * arm.lenM * worldScale;
      const tipZ = cz + Math.cos(arm.angle) * arm.lenM * worldScale;
      const midX = (cx + tipX) * 0.5;
      const midZ = (cz + tipZ) * 0.5;
      maxGroundY = Math.max(maxGroundY, sampleTerrainY(midX, midZ), sampleTerrainY(tipX, tipZ));
    }

    const isMultiCorridor = Boolean(sc.isMultiCorridor || sc.isTransfer || arms.length >= 3);
    const isMain = Boolean(sc.isMain);
    // Station style diversity: ~82% flat-roofed boxes ('flat_box' + 'flat_stepped'), ~11% 'simple_pitched', ~7% 'euro_classic'
    const style = sc.stationStyle || 'flat_box';
    const isFlatStyle = style === 'flat_box' || style === 'flat_stepped';
    const crossingPlan = sc.crossingPlan || 'x_box'; // 'x_box' | 'joined_fans'

    let maxRelElevM = Number.isFinite(sc.maxRailRelElevM) ? sc.maxRailRelElevM : 0;
    for (let ai = 0; ai < arms.length; ai++) {
      if (Number.isFinite(arms[ai].railRelElevM)) {
        maxRelElevM = Math.max(maxRelElevM, arms[ai].railRelElevM);
      }
    }
    if (maxRelElevM <= 0) {
      maxRelElevM = sc.hasElevated ? 8.0 : 1.6;
    }
    const baseMinClear = sc.hasElevated ? 0.138 : isMain ? 0.096 : 0.082;
    const clearH = Math.max(baseMinClear, (maxRelElevM + 5.2) * elevScale);
    const ySoffit = maxGroundY + clearH;
    const boxBodyH = (isMain ? 5.2 : isMultiCorridor ? 4.2 : 3.5) * bldgHScale;
    const yBoxTop = ySoffit + boxBodyH;

    wallColorTmp.setHex(sc.wallColorHex || 0xeeeff2);
    roofColorTmp.setHex(sc.roofColorHex || 0xd6dde4);
    crownRoofCol.setHex(sc.crownColorHex || sc.roofColorHex || 0xd6dde4);

    // Helper: check if world-unit point (px, pz) spanning vertical interval [yBot, yTop] is outside
    // every OTHER railway arm's 3D train clearance throat so solid walls drop cleanly to ground
    // without ever blocking a crossing track on any level!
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

        // Skip collinear opposing arm belonging to the exact same track corridor & elevation
        if (skipArm && Math.abs(ukx * skipUx + ukz * skipUz) > 0.96 && Math.abs(akRelM - skipRelM) < 2.5) {
          continue;
        }

        // Skip if vertical intervals do not overlap this arm's train envelope
        const akDeckY = maxGroundY + (akRelM - 0.8) * elevScale;
        const akTopY = maxGroundY + (akRelM + 4.4) * elevScale;
        if (yTop <= akDeckY || yBot >= akTopY) continue;

        const rkx = Math.cos(ak.angle);
        const rkz = -Math.sin(ak.angle);
        const alongU = dx * ukx + dz * ukz;
        const latU = Math.abs(dx * rkx + dz * rkz);
        // Exact inner train running throat (44% of station arm width, never wider than the arm's own walls!)
        const throatHalfU = ak.widthM * 0.44 * worldScale;
        if (alongU > -0.02 && alongU < (ak.lenM + 2.5) * worldScale && latU < throatHalfU) {
          return false;
        }
      }
      return true;
    };

    // === 1. STATION TRACK WINGS (CLEAN FLAT BOXES FOR ~82% OF STATIONS, VARIED PITCHED/HERITAGE FOR ~18%) ===
    for (let ai = 0; ai < arms.length; ai++) {
      const arm = arms[ai];
      const ux = Math.sin(arm.angle);
      const uz = Math.cos(arm.angle);
      const rx = Math.cos(arm.angle);
      const rz = -Math.sin(arm.angle);

      const lenU = arm.lenM * worldScale;
      const halfWU = (arm.widthM * 0.5) * worldScale;
      // Micro-epsilon (0.35mm equivalent) completely eliminates coplanar GPU Z-fighting where flat X-wings cross!
      const yEps = ai * 0.00038;

      // 1a. Solid clean box side-apron walls:
      // - Upper enclosure wall always runs from deck level (or ground) up to roof soffit (ySoffit)
      // - Grounded lower wall / concourse podium drops all the way to terrain (gY) wherever clear of lower crossing tracks!
      const armRelM = Number.isFinite(arm.railRelElevM) ? arm.railRelElevM : (sc.hasElevated ? 8.0 : 1.6);
      const isElevArm = armRelM >= 3.8;
      const armDeckBotY = maxGroundY + Math.max(0.025, (armRelM - 1.5) * elevScale);
      const wallThicknessU = Math.max(0.85 * worldScale, 0.0085);
      const segSteps = Math.max(4, Math.ceil(arm.lenM / 7.0));

      for (const side of [-1, 1]) {
        const wOuter = side * halfWU;
        const wInner = side * (halfWU - wallThicknessU);
        const w0 = Math.min(wInner, wOuter);
        const w1 = Math.max(wInner, wOuter);

        // Pass A: Full-height grounded wall (gY -> ySoffit) wherever clear of ALL other crossing tracks
        let fullRunStart = -1;
        // Pass B: Upper-only apron wall (armDeckBotY -> ySoffit) on elevated segments that fly over a lower crossing track
        let upperRunStart = -1;

        for (let s = 0; s <= segSteps; s++) {
          const d0U = (s / segSteps) * lenU;
          const d1U = ((s + 1) / segSteps) * lenU;
          const dMidU = (d0U + d1U) * 0.5;
          const mx = cx + ux * dMidU + rx * wOuter;
          const mz = cz + uz * dMidU + rz * wOuter;
          const p0x = cx + ux * d0U + rx * wInner;
          const p0z = cz + uz * d0U + rz * wInner;
          const p1x = cx + ux * d1U + rx * wInner;
          const p1z = cz + uz * d1U + rz * wInner;
          const segGroundY = Math.max(0.003, sampleTerrainY(mx, mz)) - 0.014;

          const fullOk =
            s < segSteps &&
            isClearOfAllTrackThroats(p0x, p0z, ai, segGroundY, ySoffit) &&
            isClearOfAllTrackThroats(mx, mz, ai, segGroundY, ySoffit) &&
            isClearOfAllTrackThroats(p1x, p1z, ai, segGroundY, ySoffit);

          const upperOnlyOk =
            !fullOk &&
            isElevArm &&
            s < segSteps &&
            isClearOfAllTrackThroats(p0x, p0z, ai, armDeckBotY, ySoffit) &&
            isClearOfAllTrackThroats(mx, mz, ai, armDeckBotY, ySoffit) &&
            isClearOfAllTrackThroats(p1x, p1z, ai, armDeckBotY, ySoffit);

          if (fullOk && fullRunStart < 0) {
            fullRunStart = s;
          } else if (!fullOk && fullRunStart >= 0) {
            const rsU = (fullRunStart / segSteps) * lenU;
            const reU = (s / segSteps) * lenU;
            if (reU - rsU > 0.018) {
              const smX = cx + ux * ((rsU + reU) * 0.5) + rx * wOuter;
              const smZ = cz + uz * ((rsU + reU) * 0.5) + rz * wOuter;
              const gY = Math.max(0.003, sampleTerrainY(smX, smZ)) - 0.015;
              if (ySoffit + 0.003 > gY + 0.01) {
                pushOrientedBox(
                  cx, cz, ux, uz, rx, rz,
                  rsU, reU, w0, w1,
                  gY, ySoffit + 0.003,
                  0.0, 0.0, 0.45, wallColorTmp, roofColorTmp, false
                );
              }
            }
            fullRunStart = -1;
          }

          if (upperOnlyOk && upperRunStart < 0) {
            upperRunStart = s;
          } else if (!upperOnlyOk && upperRunStart >= 0) {
            const rsU = (upperRunStart / segSteps) * lenU;
            const reU = (s / segSteps) * lenU;
            if (reU - rsU > 0.018 && ySoffit + 0.003 > armDeckBotY + 0.01) {
              pushOrientedBox(
                cx, cz, ux, uz, rx, rz,
                rsU, reU, w0, w1,
                armDeckBotY, ySoffit + 0.003,
                0.0, 0.28, 0.45, wallColorTmp, roofColorTmp, true
              );
            }
            upperRunStart = -1;
          }
        }
      }

      if (isFlatStyle) {
        // Clean Flat-Roofed Rectangular Box Wing ("平顶方盒子")
        const yWingTop = yBoxTop + yEps;
        const parapetH = 0.55 * bldgHScale;
        pushOrientedBox(
          cx, cz, ux, uz, rx, rz,
          0.0, lenU, -halfWU, +halfWU,
          ySoffit, yWingTop,
          0.0, 0.42, 0.92, wallColorTmp, roofColorTmp, true
        );
        // Flat top roof deck slab
        pushOrientedBox(
          cx, cz, ux, uz, rx, rz,
          0.001, lenU - 0.001, -halfWU + 0.002, +halfWU - 0.002,
          yWingTop, yWingTop + parapetH,
          1.0, 0.94, 1.0, wallColorTmp, roofColorTmp, false
        );
      } else {
        // Simple Pitched (11%) or Heritage European (7%) Wing
        const corniceH = 0.55 * bldgHScale;
        const roofRise = (style === 'euro_classic' ? (isMain ? 4.4 : 3.2) : 2.3) * bldgHScale;
        const yFas1 = ySoffit + boxBodyH * 0.68;
        const yCor1 = yFas1 + corniceH;
        const yRidge = yCor1 + roofRise + yEps;

        pushOrientedBox(
          cx, cz, ux, uz, rx, rz,
          0.0, lenU, -halfWU, +halfWU,
          ySoffit, yFas1,
          0.0, 0.40, 0.72, wallColorTmp, roofColorTmp, true
        );
        pushOrientedBox(
          cx, cz, ux, uz, rx, rz,
          -0.005, lenU + 0.006, -halfWU * 1.035, +halfWU * 1.035,
          yFas1, yCor1,
          0.35, 0.72, 0.78, wallColorTmp, roofColorTmp, true
        );
        const tipSetbackU = Math.min(lenU * 0.30, halfWU * 0.55);
        pushOrientedHippedRoof(
          cx, cz, ux, uz, rx, rz,
          -0.006, lenU + 0.008, halfWU * 1.045,
          0.0, Math.max(0.02, lenU - tipSetbackU), halfWU * (style === 'euro_classic' ? 0.36 : 0.08),
          yCor1, yRidge,
          1.0, 0.78, 0.98, wallColorTmp, roofColorTmp
        );
      }
    }

    // === 2. JOINED FAN-SECTOR BOXES ("两个拼接的扇形站房") ON FAN-PLAN CROSSINGS & BENT STATIONS ===
    if (arms.length >= 2) {
      for (let ai = 0; ai < arms.length; ai++) {
        const a0 = arms[ai];
        const a1 = arms[(ai + 1) % arms.length];
        let dTheta = a1.angle - a0.angle;
        while (dTheta <= 0) dTheta += Math.PI * 2;

        if (arms.length === 2 && dTheta >= 3.03) continue;

        let fanRadM = 0;
        if (arms.length >= 3 && dTheta <= 2.15) {
          // Only build wide joined fan-sectors when this crossing station uses 'joined_fans' planform
          // (whereas 'x_box' keeps a crisp intersecting X-box silhouette + tight inner hub fillet!)
          if (crossingPlan === 'joined_fans') {
            const minL = Math.min(a0.lenM, a1.lenM);
            const maxSafeChordM = minL * Math.max(0.46, Math.cos(dTheta * 0.5)) * 0.78;
            fanRadM = Math.min(minL * 0.70, Math.max(Math.max(a0.widthM, a1.widthM) * 0.68, maxSafeChordM));
          } else {
            fanRadM = Math.max(a0.widthM, a1.widthM) * 0.54;
          }
        } else if (dTheta < 3.03) {
          // Bent 2-arm station or obtuse X-corner fillet
          fanRadM =
            arms.length === 2
              ? Math.min(Math.min(a0.lenM, a1.lenM) * 0.72, Math.max(a0.widthM, a1.widthM) * 0.85)
              : Math.max(a0.widthM, a1.widthM) * 0.56;
        }

        if (fanRadM < 5.5) continue;

        const rU = fanRadM * worldScale;
        // Flat-roofed box stations use crisp straight polygonal chamfer facets (1-2 straight edges, NEVER circular pie-fans!)
        const slices = isFlatStyle
          ? (dTheta > 1.35 ? 2 : 1)
          : Math.max(3, Math.min(10, Math.ceil(dTheta / 0.19)));
        const fanSoffitY = ySoffit + 0.0015;

        if (isFlatStyle) {
          // FLAT-ROOFED JOINED FAN SECTOR ("平顶拼接扇形站房")!
          const fanTopY = yBoxTop + 0.55 * bldgHScale + 0.0022 + ai * 0.0002;
          const fanWallTopY = fanTopY - 0.45 * bldgHScale;
          const centerSoffit = [cx, fanSoffitY, cz];
          const centerFlatTop = [cx, fanTopY, cz];

          for (let s = 0; s < slices; s++) {
            const t0 = a0.angle + (dTheta * s) / slices;
            const t1 = a0.angle + (dTheta * (s + 1)) / slices;
            const tm = (t0 + t1) * 0.5;
            const outX = Math.sin(tm);
            const outZ = Math.cos(tm);

            const s0 = Math.sin(t0);
            const c0 = Math.cos(t0);
            const s1 = Math.sin(t1);
            const c1 = Math.cos(t1);

            // Drop solid outer corner concourse wall all the way to ground whenever clear of all track throats!
            const midArcX = cx + outX * rU;
            const midArcZ = cz + outZ * rU;
            const arcGroundY = Math.max(0.003, sampleTerrainY(midArcX, midArcZ)) - 0.015;
            const wallBotY = isClearOfAllTrackThroats(midArcX, midArcZ, -1, arcGroundY, fanSoffitY)
              ? arcGroundY
              : fanSoffitY;

            const pBot0 = [cx + s0 * rU, wallBotY, cz + c0 * rU];
            const pBot1 = [cx + s1 * rU, wallBotY, cz + c1 * rU];
            const pWal0 = [cx + s0 * rU, fanWallTopY, cz + c0 * rU];
            const pWal1 = [cx + s1 * rU, fanWallTopY, cz + c1 * rU];
            const pTop0 = [cx + s0 * rU, fanTopY, cz + c0 * rU];
            const pTop1 = [cx + s1 * rU, fanTopY, cz + c1 * rU];

            pushQuad(pBot0, pBot1, pWal1, pWal0, outX, 0, outZ, 0.0, 0.08, 0.08, 0.92, 0.92, wallColorTmp, roofColorTmp);
            pushQuad(pWal0, pWal1, pTop1, pTop0, outX, 0, outZ, 0.35, 0.92, 0.92, 0.98, 0.98, wallColorTmp, roofColorTmp);
            pushTri(centerSoffit, [cx + s0 * rU, fanSoffitY, cz + c0 * rU], [cx + s1 * rU, fanSoffitY, cz + c1 * rU], 0, -1, 0, 0.2, 0.4, 0.4, 0.4, wallColorTmp, roofColorTmp);
            // Perfectly flat fan-sector roof!
            pushTri(centerFlatTop, pTop0, pTop1, 0, 1, 0, 1.0, 1.0, 1.0, 1.0, wallColorTmp, roofColorTmp);
          }
        } else {
          // Pitched / Heritage Fan Sector
          const fanWallTopY = ySoffit + boxBodyH * 0.74;
          const fanApexY = yBoxTop + (isMain ? 3.2 : 2.2) * bldgHScale;
          const centerSoffit = [cx, fanSoffitY, cz];
          const centerApex = [cx, fanApexY, cz];

          for (let s = 0; s < slices; s++) {
            const t0 = a0.angle + (dTheta * s) / slices;
            const t1 = a0.angle + (dTheta * (s + 1)) / slices;
            const tm = (t0 + t1) * 0.5;
            const outX = Math.sin(tm);
            const outZ = Math.cos(tm);
            const s0 = Math.sin(t0);
            const c0 = Math.cos(t0);
            const s1 = Math.sin(t1);
            const c1 = Math.cos(t1);

            const midArcX = cx + outX * rU;
            const midArcZ = cz + outZ * rU;
            const arcGroundY = Math.max(0.003, sampleTerrainY(midArcX, midArcZ)) - 0.015;
            const wallBotY = isClearOfAllTrackThroats(midArcX, midArcZ, -1, arcGroundY, fanSoffitY)
              ? arcGroundY
              : fanSoffitY;

            const pBot0 = [cx + s0 * rU, wallBotY, cz + c0 * rU];
            const pBot1 = [cx + s1 * rU, wallBotY, cz + c1 * rU];
            const pTop0 = [cx + s0 * rU, fanWallTopY, cz + c0 * rU];
            const pTop1 = [cx + s1 * rU, fanWallTopY, cz + c1 * rU];

            pushQuad(pBot0, pBot1, pTop1, pTop0, outX, 0, outZ, 0.0, 0.08, 0.08, 0.74, 0.74, wallColorTmp, roofColorTmp);
            pushTri(centerSoffit, [cx + s0 * rU, fanSoffitY, cz + c0 * rU], [cx + s1 * rU, fanSoffitY, cz + c1 * rU], 0, -1, 0, 0.25, 0.36, 0.36, 0.36, wallColorTmp, roofColorTmp);
            pushTri(centerApex, pTop0, pTop1, outX * 0.45, 0.9, outZ * 0.45, 1.0, 0.98, 0.76, 0.76, wallColorTmp, roofColorTmp);
          }
        }
      }
    }

    // === 3. OPTIONAL CENTRAL VOLUME (ONLY FOR 'flat_stepped' FLAT BOX OR RARE ~7% 'euro_classic') ===
    if (style === 'flat_stepped') {
      // Clean flat-roofed central concourse box (NO spires, NO pitched roof!)
      const mainAng = arms[0].angle;
      const ux = Math.sin(mainAng);
      const uz = Math.cos(mainAng);
      const rx = Math.cos(mainAng);
      const rz = -Math.sin(mainAng);
      const stepH = (isMain ? 3.4 : 2.3) * bldgHScale;
      const yStep0 = yBoxTop + 0.3 * bldgHScale;
      const yStep1 = yStep0 + stepH;

      const cHalfD = Math.min(arms[0].lenM * 0.38, Math.max(6.8, maxArmW * 0.56)) * worldScale;
      const cHalfW = (maxArmW * (isMultiCorridor ? 0.56 : 0.54)) * worldScale;

      pushOrientedBox(
        cx, cz, ux, uz, rx, rz,
        -cHalfD, +cHalfD, -cHalfW, +cHalfW,
        yStep0, yStep1,
        0.0, 0.65, 0.96, wallColorTmp, crownRoofCol, false
      );
      pushOrientedBox(
        cx, cz, ux, uz, rx, rz,
        -cHalfD + 0.002, +cHalfD - 0.002, -cHalfW + 0.002, +cHalfW - 0.002,
        yStep1, yStep1 + 0.4 * bldgHScale,
        1.0, 0.96, 1.0, wallColorTmp, crownRoofCol, false
      );
    } else if (style === 'euro_classic') {
      // Rare (~7%) European Heritage Station Central Pavilion
      const rotRadU = Math.max(6.5, Math.min(isMain ? 16.0 : 10.5, maxArmW * 0.50)) * worldScale;
      const rotEaveU = rotRadU * 1.06;
      const yDrum0 = ySoffit + boxBodyH * 0.68;
      const yDrum1 = yBoxTop + (isMain ? 4.8 : 3.2) * bldgHScale;
      const yDomeTop = yDrum1 + (isMain ? 4.8 : 3.4) * bldgHScale;

      const sides = 8;
      const rotOff = (arms[0]?.angle || 0) + Math.PI / sides;
      const apexDome = [cx, yDomeTop, cz];

      for (let k = 0; k < sides; k++) {
        const a0 = rotOff + (k / sides) * Math.PI * 2;
        const a1 = rotOff + ((k + 1) / sides) * Math.PI * 2;
        const am = (a0 + a1) * 0.5;
        const ox = Math.sin(am);
        const oz = Math.cos(am);
        const s0 = Math.sin(a0);
        const c0 = Math.cos(a0);
        const s1 = Math.sin(a1);
        const c1 = Math.cos(a1);

        pushQuad(
          [cx + s0 * rotRadU, yDrum0, cz + c0 * rotRadU],
          [cx + s1 * rotRadU, yDrum0, cz + c1 * rotRadU],
          [cx + s1 * rotRadU, yDrum1, cz + c1 * rotRadU],
          [cx + s0 * rotRadU, yDrum1, cz + c0 * rotRadU],
          ox, 0, oz, 0.0, 0.55, 0.55, 0.88, 0.88, wallColorTmp, crownRoofCol
        );
        pushTri(
          apexDome,
          [cx + s0 * rotEaveU, yDrum1, cz + c0 * rotEaveU],
          [cx + s1 * rotEaveU, yDrum1, cz + c1 * rotEaveU],
          ox * 0.65, 0.76, oz * 0.65, 1.0, 1.0, 0.90, 0.90, wallColorTmp, crownRoofCol
        );
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(posArr, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normArr, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colArr, 3));
  geo.setAttribute('aRoofColor', new THREE.Float32BufferAttribute(roofArr, 3));
  geo.setAttribute('aPartMask', new THREE.Float32BufferAttribute(maskArr, 1));
  geo.setAttribute('aUnitY', new THREE.Float32BufferAttribute(unitYArr, 1));
  return geo;
}
