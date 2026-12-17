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

/**
 * 5-face bottomless box helper (10 triangles instead of 12 — skips unseen underground bottom face).
 */
function makeBoxPart(w, h, d, cx, y0, cz, mask = 0.0) {
  const hw = w * 0.5;
  const hd = d * 0.5;
  const x0 = cx - hw;
  const x1 = cx + hw;
  const z0 = cz - hd;
  const z1 = cz + hd;
  const y1 = y0 + h;

  const pos = new Float32Array([
    // +Z front
    x0, y0, z1,  x1, y0, z1,  x1, y1, z1,
    x0, y0, z1,  x1, y1, z1,  x0, y1, z1,
    // -Z back
    x1, y0, z0,  x0, y0, z0,  x0, y1, z0,
    x1, y0, z0,  x0, y1, z0,  x1, y1, z0,
    // +X right
    x1, y0, z1,  x1, y0, z0,  x1, y1, z0,
    x1, y0, z1,  x1, y1, z0,  x1, y1, z1,
    // -X left
    x0, y0, z0,  x0, y0, z1,  x0, y1, z1,
    x0, y0, z0,  x0, y1, z1,  x0, y1, z0,
    // +Y top
    x0, y1, z1,  x1, y1, z1,  x1, y1, z0,
    x0, y1, z1,  x1, y1, z0,  x0, y1, z0
  ]);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.computeVertexNormals();
  return { geo, mask };
}

/**
 * Straight bottomless extruded polygon prism from y0..y1 (zero stepped podium!).
 */
function makeStraightPrismPart(pts2D, y0, y1, mask = 0.22) {
  const n = pts2D.length;
  const tris = [];
  const pushQuad = (a, b, c, d) => {
    tris.push(...a, ...b, ...c, ...a, ...c, ...d);
  };
  for (let i = 0; i < n; i++) {
    const [ax, az] = pts2D[i];
    const [bx, bz] = pts2D[(i + 1) % n];
    pushQuad([ax, y0, az], [bx, y0, bz], [bx, y1, bz], [ax, y1, az]);
  }
  // Top cap (convex fan around centroid)
  let cx = 0, cz = 0;
  for (let i = 0; i < n; i++) {
    cx += pts2D[i][0];
    cz += pts2D[i][1];
  }
  cx /= n;
  cz /= n;
  for (let i = 0; i < n; i++) {
    const [ax, az] = pts2D[i];
    const [bx, bz] = pts2D[(i + 1) % n];
    tris.push(cx, y1, cz, ax, y1, az, bx, y1, bz);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(tris), 3));
  geo.computeVertexNormals();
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
  pushQuad(b0, t0, t1, b1); // -Z
  pushQuad(b1, t1, t2, b2); // +X
  pushQuad(b2, t2, t3, b3); // +Z
  pushQuad(b3, t3, t0, b0); // -X
  if (tx > 0.005 && tz > 0.005) {
    pushQuad(t0, t3, t2, t1);
  }
  pushQuad(b0, b1, b2, b3);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(tris), 3));
  geo.computeVertexNormals();
  return { geo, mask };
}

/**
 * Overhanging 2-slope pitched gable roof with triangular gable end walls!
 */
function makeGableRoofWithWalls(wallW, wallD, eaveW, eaveD, yEave, yPeak, cx = 0, cz = 0, wallMask = 0.0) {
  const parts = [];
  const gShape = new THREE.Shape();
  gShape.moveTo(-wallW * 0.5, yEave);
  gShape.lineTo(wallW * 0.5, yEave);
  gShape.lineTo(0, yPeak - 0.01);
  gShape.closePath();
  const gWall = new THREE.ExtrudeGeometry(gShape, { depth: wallD, bevelEnabled: false });
  gWall.translate(cx, 0, cz - wallD * 0.5);
  parts.push({ geo: gWall, mask: wallMask });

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

/**
 * Modern Japanese single-pitch shed roof house (片流れ屋根の一戸建て)
 */
function makeShedRoofHouse(wallW, wallD, eaveW, eaveD, yLow, yHigh) {
  const parts = [];
  const hw = wallW * 0.5;
  const hd = wallD * 0.5;
  // Trapezoidal side walls + front/back walls (mask 0.12 = small house window shader)
  const sideShape = new THREE.Shape();
  sideShape.moveTo(-hw, 0);
  sideShape.lineTo(hw, 0);
  sideShape.lineTo(hw, yHigh - 0.01);
  sideShape.lineTo(-hw, yLow - 0.01);
  sideShape.closePath();
  const wallGeo = new THREE.ExtrudeGeometry(sideShape, { depth: wallD, bevelEnabled: false });
  wallGeo.translate(0, 0, -hd);
  parts.push({ geo: wallGeo, mask: 0.12 });

  // Overhanging single-slope thin roof slab
  const ehw = eaveW * 0.5;
  const ehd = eaveD * 0.5;
  const thick = 0.034;
  const rShape = new THREE.Shape();
  rShape.moveTo(-ehw, yLow - 0.02);
  rShape.lineTo(ehw, yHigh);
  rShape.lineTo(ehw, yHigh + thick);
  rShape.lineTo(-ehw, yLow - 0.02 + thick);
  rShape.closePath();
  const rGeo = new THREE.ExtrudeGeometry(rShape, { depth: ehd * 2, bevelEnabled: false });
  rGeo.translate(0, 0, -ehd);
  parts.push({ geo: rGeo, mask: 1.0 });
  return parts;
}

/**
 * Architectural Geometries (`aPartMask` encoding):
 * - 0.00 = Classical mid-rise / commercial stone facade
 * - 0.12 = Detached Japanese small house wall (renders 2-story small casement windows + front door!)
 * - 0.14 = 3-bay townhouse row wall (renders compact residential bay windows!)
 * - 0.22 = Modern Japanese glass curtain-wall office tower (straight vertical profile, zero podium setback!)
 * - 0.28 = Modern Japanese high-rise Mansion / Tower Mansion (`マンション / タワマン` balcony grid, zero podium setback!)
 * - 0.38 = Vertical architectural mullion fin / shear-wall pilaster / stone cornice trim
 * - 1.00 = Roof / copper spire / flush flat parapet cap
 */
export function createArchitecturalGeometries() {
  // 1. euro_mansard: Classical mid-rise block + cornice + mansard roof
  const euroMansard = mergeNonIndexedParts([
    makeBoxPart(0.92, 0.74, 0.88, 0, 0.0, 0, 0.0),
    makeBoxPart(0.97, 0.035, 0.93, 0, 0.735, 0, 0.38),
    makeHippedRoofPart(0.98, 0.94, 0.46, 0.40, 0.77, 0.98, 0, 0, 1.0),
    makeBoxPart(0.10, 0.09, 0.10, -0.18, 0.91, 0, 0.38)
  ]);

  // 2. euro_row_gables: 3-bay serrated multi-gable townhouse row (with residential small windows!)
  const rowParts = [];
  const bayCenters = [-0.32, 0.0, 0.32];
  const bayEaves = [0.68, 0.72, 0.66];
  const bayPeaks = [0.97, 1.00, 0.94];
  for (let b = 0; b < 3; b++) {
    const bx = bayCenters[b];
    rowParts.push(makeBoxPart(0.305, bayEaves[b], 0.86, bx, 0.0, 0, 0.14));
    rowParts.push(...makeGableRoofWithWalls(0.305, 0.86, 0.33, 0.92, bayEaves[b], bayPeaks[b], bx, 0, 0.38));
  }
  const euroRowGables = mergeNonIndexedParts(rowParts);

  // 3. euro_turret_corner: Corner apartment block + octagonal turret + copper spire
  const turretShaft = new THREE.CylinderGeometry(0.165, 0.165, 0.74, 8);
  turretShaft.translate(0.31, 0.37, 0.30);
  const turretCornice = new THREE.CylinderGeometry(0.185, 0.18, 0.035, 8);
  turretCornice.translate(0.31, 0.74, 0.30);
  const turretSpire = new THREE.ConeGeometry(0.19, 0.25, 8);
  turretSpire.translate(0.31, 0.875, 0.30);
  const euroTurretCorner = mergeNonIndexedParts([
    makeBoxPart(0.84, 0.64, 0.82, -0.04, 0.0, -0.04, 0.0),
    makeBoxPart(0.88, 0.03, 0.86, -0.04, 0.64, -0.04, 0.38),
    makeHippedRoofPart(0.89, 0.87, 0.34, 0.16, 0.67, 0.85, -0.04, -0.04, 1.0),
    { geo: turretShaft, mask: 0.0 },
    { geo: turretCornice, mask: 0.38 },
    { geo: turretSpire, mask: 1.0 }
  ]);

  // 4. euro_chateau: Station Hotel / Civic Landmark
  const mkTower = (tx, tz, r, hBody, hSpire) => {
    const s = new THREE.CylinderGeometry(r, r * 1.03, hBody, 8);
    s.translate(tx, hBody * 0.5, tz);
    const c = new THREE.ConeGeometry(r * 1.14, hSpire, 8);
    c.translate(tx, hBody + hSpire * 0.5, tz);
    return [{ geo: s, mask: 0.0 }, { geo: c, mask: 1.0 }];
  };
  const euroChateau = mergeNonIndexedParts([
    makeBoxPart(0.90, 0.56, 0.74, 0, 0.0, -0.04, 0.0),
    makeBoxPart(0.94, 0.03, 0.78, 0, 0.56, -0.04, 0.38),
    makeHippedRoofPart(0.95, 0.79, 0.42, 0.12, 0.59, 0.78, 0, -0.04, 1.0),
    ...mkTower(-0.34, 0.28, 0.135, 0.66, 0.24),
    ...mkTower(0.34, 0.28, 0.135, 0.66, 0.24),
    ...mkTower(0.0, 0.02, 0.155, 0.72, 0.28)
  ]);

  // 5. euro_courtyard: 4-wing hollow perimeter block
  const euroCourtyard = mergeNonIndexedParts([
    makeBoxPart(0.94, 0.74, 0.26, 0, 0, 0.34, 0.0),
    makeHippedRoofPart(0.96, 0.29, 0.66, 0.04, 0.74, 0.96, 0, 0.34, 1.0),
    makeBoxPart(0.94, 0.74, 0.26, 0, 0, -0.34, 0.0),
    makeHippedRoofPart(0.96, 0.29, 0.66, 0.04, 0.74, 0.96, 0, -0.34, 1.0),
    makeBoxPart(0.26, 0.74, 0.46, -0.34, 0, 0, 0.0),
    makeHippedRoofPart(0.29, 0.52, 0.04, 0.42, 0.74, 0.95, -0.34, 0, 1.0),
    makeBoxPart(0.26, 0.74, 0.46, 0.34, 0, 0, 0.0),
    makeHippedRoofPart(0.29, 0.52, 0.04, 0.42, 0.74, 0.95, 0.34, 0, 1.0)
  ]);

  // === 6 DIVERSE STRAIGHT-PROFILE MODERN JAPANESE HIGH-RISES (ZERO PODIUM-SETBACKS!) ===

  // 6. jp_curtain_tower: Marunouchi / Otemachi Straight Monolithic Glass Curtain-Wall Office Tower
  const jpCurtainTower = mergeNonIndexedParts([
    makeBoxPart(0.88, 0.965, 0.84, 0, 0.0, 0, 0.22),
    makeBoxPart(0.91, 0.965, 0.14, 0, 0.0, 0, 0.38),
    makeBoxPart(0.14, 0.965, 0.87, 0, 0.0, 0, 0.38),
    makeBoxPart(0.89, 0.020, 0.85, 0, 0.965, 0, 1.0),
    makeBoxPart(0.42, 0.015, 0.38, 0, 0.985, 0, 1.0)
  ]);

  // 7. jp_twin_fins: Shinjuku / Shibuya Interlocking Twin-Volume Vertical Office High-Rise (straight from street to sky!)
  const jpTwinFins = mergeNonIndexedParts([
    makeBoxPart(0.44, 0.98, 0.86, -0.21, 0.0, +0.03, 0.22),
    makeBoxPart(0.44, 0.90, 0.86, +0.21, 0.0, -0.03, 0.22),
    makeBoxPart(0.14, 0.94, 0.68,  0.00, 0.0,  0.00, 0.38),
    makeBoxPart(0.45, 0.02, 0.87, -0.21, 0.98, +0.03, 1.0),
    makeBoxPart(0.45, 0.02, 0.87, +0.21, 0.90, -0.03, 1.0)
  ]);

  // 8. jp_mansion_slab: Modern Japanese Straight Slab Mansion (`マンション`) with Balcony Bands & Shear-Wall End Frames
  const jpMansionSlab = mergeNonIndexedParts([
    makeBoxPart(0.90, 0.955, 0.76,  0.00, 0.0, 0, 0.28),
    makeBoxPart(0.05, 0.965, 0.80, -0.45, 0.0, 0, 0.38),
    makeBoxPart(0.05, 0.965, 0.80, +0.45, 0.0, 0, 0.38),
    makeBoxPart(0.94, 0.022, 0.78,  0.00, 0.955, 0, 1.0),
    makeBoxPart(0.20, 0.023, 0.24, +0.14, 0.977, -0.05, 1.0)
  ]);

  // 9. jp_tower_mansion: Tokyo Bay / Musashi-Kosugi Straight Cruciform Corner-Balcony Tower Mansion (`タワマン`)
  const jpTowerMansion = mergeNonIndexedParts([
    makeBoxPart(0.76, 0.965, 0.76, 0, 0.0, 0, 0.38),
    makeBoxPart(0.90, 0.955, 0.50, 0, 0.0, 0, 0.28),
    makeBoxPart(0.50, 0.955, 0.90, 0, 0.0, 0, 0.28),
    makeBoxPart(0.78, 0.025, 0.78, 0, 0.965, 0, 1.0)
  ]);

  // 10. jp_chamfer_oct: Toranomon / Roppongi Beveled-Corner Straight Octagonal Glass High-Rise (single continuous shaft!)
  const octPts = [
    [-0.31,  0.44], [ 0.31,  0.44],
    [ 0.45,  0.30], [ 0.45, -0.30],
    [ 0.31, -0.44], [-0.31, -0.44],
    [-0.45, -0.30], [-0.45,  0.30]
  ];
  const jpChamferOct = mergeNonIndexedParts([
    makeStraightPrismPart(octPts, 0.0, 0.965, 0.22),
    makeStraightPrismPart(octPts, 0.965, 0.992, 1.0)
  ]);

  // 11. jp_l_tower: Ginza / Shinagawa Straight L-Plan Modern Corner High-Rise
  const jpLTower = mergeNonIndexedParts([
    makeBoxPart(0.90, 0.955, 0.44,  0.00, 0.0,  0.21, 0.22),
    makeBoxPart(0.44, 0.955, 0.46, -0.23, 0.0, -0.22, 0.22),
    makeBoxPart(0.91, 0.025, 0.45,  0.00, 0.955,  0.21, 1.0),
    makeBoxPart(0.45, 0.025, 0.47, -0.23, 0.955, -0.22, 1.0)
  ]);

  // === 3 CHARMING JAPANESE DETACHED SMALL HOUSES (`一戸建て` — WITH SMALL WINDOWS!) ===

  // 12. ikkodate_gable: Overhanging Pitched Gable-Roof Japanese House (`切妻屋根の一戸建て`)
  const ikkodateGable = mergeNonIndexedParts([
    makeBoxPart(0.86, 0.65, 0.84, 0, 0.0, 0, 0.12),
    ...makeGableRoofWithWalls(0.86, 0.84, 0.96, 0.94, 0.65, 1.0, 0, 0, 0.38)
  ]);

  // 13. ikkodate_hip: Overhanging 4-Sloped Hipped-Roof Japanese House (`寄棟屋根の一戸建て`)
  const ikkodateHip = mergeNonIndexedParts([
    makeBoxPart(0.86, 0.66, 0.86, 0, 0.0, 0, 0.12),
    makeHippedRoofPart(0.97, 0.97, 0.26, 0.10, 0.65, 1.0, 0, 0, 1.0)
  ]);

  // 14. ikkodate_shed: Modern Japanese Single-Pitch Shed-Roof House (`片流れ屋根の一戸建て`)
  const ikkodateShed = mergeNonIndexedParts(
    makeShedRoofHouse(0.84, 0.84, 0.94, 0.94, 0.62, 0.96)
  );

  return {
    euro_mansard: euroMansard,
    euro_row_gables: euroRowGables,
    euro_turret_corner: euroTurretCorner,
    euro_chateau: euroChateau,
    euro_courtyard: euroCourtyard,
    jp_curtain_tower: jpCurtainTower,
    jp_twin_fins: jpTwinFins,
    jp_mansion_slab: jpMansionSlab,
    jp_tower_mansion: jpTowerMansion,
    jp_chamfer_oct: jpChamferOct,
    jp_l_tower: jpLTower,
    ikkodate_gable: ikkodateGable,
    ikkodate_hip: ikkodateHip,
    ikkodate_shed: ikkodateShed
  };
}

/**
 * Shared default building environment uniforms (mutated in-place by RailwayScene time/weather loop)
 */
export function createBuildingEnvUniforms() {
  return {
    uNightFactor: { value: 0.0 },
    uTimeSec: { value: 0.0 },
    uSkyReflectColor: { value: new THREE.Color(0x567b9c) }
  };
}

/**
 * Architectural Miniature & Night-Light Material (LOD 0):
 * - Renders cute 2-story small casement windows (`小窗户`) + front door (`玄関`) on small houses (`aPartMask ≈ 0.12/0.14`)
 * - Renders reflective glass curtain-wall grids + mullions on modern Japanese office high-rises (`aPartMask ≈ 0.22`)
 * - Renders horizontal balcony spandrel bands + sliding glass doors on Japanese Mansions (`aPartMask ≈ 0.28`)
 * - Renders staggered warm/cool night city lights across houses, apartments, offices & red rooftop aviation beacons (`航空障害灯`)!
 */
export function createArchitecturalBuildingMaterial({
  vertexColors = false,
  useAttrUnitY = false,
  envUniforms = null
} = {}) {
  const env = envUniforms || createBuildingEnvUniforms();
  const mat = new THREE.MeshLambertMaterial({ color: 0xffffff, vertexColors });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uNightFactor = env.uNightFactor;
    shader.uniforms.uTimeSec = env.uTimeSec;
    shader.uniforms.uSkyReflectColor = env.uSkyReflectColor;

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
        varying vec3 vObjPosArch;
        varying vec3 vWorldPosArch;
        varying vec3 vObjNormArch;
        varying float vInstSeed;
        varying float vBldgHWorld;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vPartMask = aPartMask;
        vRoofCol = aRoofColor;
        vUnitY = ${useAttrUnitY ? 'aUnitY' : 'position.y'};
        vObjPosArch = position;
        vObjNormArch = normal;
        vec4 wpArch = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          wpArch = instanceMatrix * wpArch;
          vec3 instOrig = (modelMatrix * vec4(instanceMatrix[3].xyz, 1.0)).xyz;
          vInstSeed = fract(sin(dot(instOrig.xz, vec2(12.9898, 78.233))) * 43758.5453);
          vBldgHWorld = length(instanceMatrix[1].xyz);
        #else
          vInstSeed = 0.37;
          vBldgHWorld = 0.35;
        #endif
        vWorldPosArch = (modelMatrix * wpArch).xyz;`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uNightFactor;
        uniform float uTimeSec;
        uniform vec3 uSkyReflectColor;
        varying float vPartMask;
        varying vec3 vRoofCol;
        varying float vUnitY;
        varying vec3 vObjPosArch;
        varying vec3 vWorldPosArch;
        varying vec3 vObjNormArch;
        varying float vInstSeed;
        varying float vBldgHWorld;

        float archHash2(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
        }`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        vec3 archEmissive = vec3(0.0);
        float roofMix = smoothstep(0.32, 0.92, vPartMask);
        if (vPartMask > 0.32 && vPartMask < 0.45) {
          // Mullion fin / cornice / shear-wall trim
          diffuseColor.rgb = mix(diffuseColor.rgb * 0.94, vRoofCol, 0.35);
        } else {
          diffuseColor.rgb = mix(diffuseColor.rgb, vRoofCol, roofMix);
        }

        // 1. Soft ground-contact Ambient Occlusion along bottom of walls
        float baseAO = mix(0.84, 1.0, smoothstep(0.0, 0.22, vUnitY));
        diffuseColor.rgb *= baseAO;

        float isVerticalWall = (1.0 - smoothstep(0.16, 0.42, abs(vObjNormArch.y))) * (1.0 - step(0.35, vPartMask));

        if (isVerticalWall > 0.01) {
          bool isSmallHouse = (vPartMask > 0.08 && vPartMask < 0.16);
          bool isCurtainOffice = (vPartMask > 0.18 && vPartMask < 0.25);
          bool isJpMansion = (vPartMask > 0.25 && vPartMask < 0.32);

          if (isSmallHouse) {
            // === SMALL DETACHED HOUSES & TOWNHOUSE ROWS: CUTE 2-STORY SMALL WINDOWS + GENKAN DOOR ===
            float fwY = fwidth(vUnitY);
            float winDetailVis = 1.0 - smoothstep(0.075, 0.22, fwY);
            if (winDetailVis > 0.01 || uNightFactor > 0.02) {
              bool xFacing = abs(vObjNormArch.x) > 0.5;
              float uRaw = xFacing ? vObjPosArch.z : vObjPosArch.x;
              float sideId = xFacing ? (vObjNormArch.x > 0.0 ? 1.0 : 2.0) : (vObjNormArch.z > 0.0 ? 0.0 : 3.0);

              // For 3-bay townhouse rows (0.14), fold uRaw into local bay [-0.15..0.15] -> scaled to [-0.42..0.42]
              float uLocal = (vPartMask > 0.13)
                ? (fract((uRaw + 0.48) / 0.32) - 0.5) * 0.84
                : uRaw;
              float bayGroup = (vPartMask > 0.13) ? floor((uRaw + 0.48) / 0.32) : 0.0;

              // Two stories of small windows: ground floor [0.13..0.29], upper floor [0.38..0.55]
              float f1 = step(0.13, vUnitY) * (1.0 - step(0.29, vUnitY));
              float f2 = step(0.38, vUnitY) * (1.0 - step(0.55, vUnitY));
              float inStory = max(f1, f2);
              float floorId = f2 > 0.5 ? 2.0 : 1.0;

              // Left & right small casement windows on each facade: |uLocal| in [0.115..0.285]
              float absU = abs(uLocal);
              float inWinX = step(0.115, absU) * (1.0 - step(0.285, absU));
              float winSide = uLocal >= 0.0 ? 1.0 : 0.0;
              float inWin = inStory * inWinX;

              // Front wooden Genkan entrance door on +Z ground floor center
              float inDoor = (sideId < 0.5 && vPartMask < 0.13)
                ? step(0.01, vUnitY) * (1.0 - step(0.26, vUnitY)) * (1.0 - step(0.062, absU))
                : 0.0;

              if (inDoor > 0.5 && winDetailVis > 0.01) {
                vec3 woodDoor = vec3(0.36, 0.24, 0.16);
                diffuseColor.rgb = mix(diffuseColor.rgb, woodDoor, winDetailVis * 0.88);
              } else if (inWin > 0.5) {
                // Thin window frame & center vertical mullion bar
                float vLocal = f2 > 0.5 ? (vUnitY - 0.38) / 0.17 : (vUnitY - 0.13) / 0.16;
                float uPane = (absU - 0.115) / 0.17;
                bool isFrame = (uPane < 0.10 || uPane > 0.90 || vLocal < 0.11 || vLocal > 0.89 || abs(uPane - 0.5) < 0.055);
                vec3 frameCol = min(vec3(0.97), diffuseColor.rgb * 1.08 + vec3(0.05));
                vec3 dayGlass = mix(diffuseColor.rgb * 0.34, uSkyReflectColor * 0.62, 0.62);
                vec3 winDayCol = isFrame ? frameCol : dayGlass;
                diffuseColor.rgb = mix(diffuseColor.rgb, winDayCol, winDetailVis * 0.92);

                if (!isFrame && uNightFactor > 0.02) {
                  float wHash = archHash2(vec2(vInstSeed * 53.1 + bayGroup * 7.7 + winSide * 3.1, floorId * 11.3 + sideId * 5.9));
                  float turnOn = smoothstep(0.12 + wHash * 0.45, 0.28 + wHash * 0.45, uNightFactor);
                  float isLit = step(0.36, wHash) * turnOn;
                  vec3 warmHome = mix(vec3(1.00, 0.80, 0.44), vec3(1.00, 0.91, 0.70), fract(wHash * 7.9));
                  archEmissive += warmHome * isLit * (0.78 * max(0.35, winDetailVis));
                }
              }
            }
          } else {
            // === HIGH-RISES & URBAN BLOCKS: CURTAIN WALLS, MANSION BALCONIES & NIGHT SKYLINE ===
            float storyH = isCurtainOffice ? 0.043 : (isJpMansion ? 0.0355 : 0.040);
            float bayW   = isCurtainOffice ? 0.026 : (isJpMansion ? 0.033  : 0.031);
            float faceCoord = abs(vObjNormArch.x) > 0.5 ? vWorldPosArch.z : vWorldPosArch.x;

            float storyCoord = vWorldPosArch.y / storyH;
            float bayCoord = faceCoord / bayW;
            float fw = max(fwidth(storyCoord), fwidth(bayCoord) * 0.65);
            float detailVis = 1.0 - smoothstep(0.24, 0.82, fw);

            float fStory = fract(storyCoord);
            float fBay = fract(bayCoord);
            float floorId = floor(storyCoord);
            float bayId = floor(bayCoord);

            if (isCurtainOffice) {
              // Modern Japanese Glass Curtain-Wall Tower: sleek reflective blue-silver glass + crisp mullion grid
              vec3 glassTint = mix(diffuseColor.rgb * 0.64, uSkyReflectColor * 0.96, 0.52);
              if (detailVis > 0.01) {
                float spandrel = smoothstep(0.76, 0.84, fStory);
                float mullion = smoothstep(0.80, 0.88, fBay);
                float gridMask = max(spandrel, mullion * 0.85);
                vec3 frameMetal = diffuseColor.rgb * 1.02 + vec3(0.02);
                vec3 curtainDay = mix(glassTint, frameMetal, gridMask);
                diffuseColor.rgb = mix(mix(diffuseColor.rgb, glassTint, 0.55), curtainDay, detailVis);
              } else {
                diffuseColor.rgb = mix(diffuseColor.rgb, glassTint, 0.52);
              }

              if (uNightFactor > 0.02) {
                float paneMask = detailVis > 0.02
                  ? (1.0 - smoothstep(0.74, 0.84, fStory)) * (1.0 - smoothstep(0.78, 0.88, fBay))
                  : 0.68;
                float floorRand = archHash2(vec2(floorId, vInstSeed * 91.7));
                float zoneRand  = archHash2(vec2(floor(bayId * 0.25), floorId + vInstSeed * 37.3));
                float cellRand  = archHash2(vec2(bayId, floorId * 1.7 + vInstSeed * 61.9));
                // Japanese offices: full overtime floor strips + half-floor suites + scattered single offices
                float litProb = (floorRand < 0.24) ? 0.92 : (floorRand < 0.58 && zoneRand < 0.52) ? 0.80 : (cellRand < 0.16 ? 0.72 : 0.0);
                float turnOn = smoothstep(0.10 + floorRand * 0.42, 0.26 + floorRand * 0.42, uNightFactor);
                vec3 officeCol = mix(vec3(0.84, 0.93, 1.00), vec3(1.00, 0.92, 0.76), step(0.52, zoneRand));
                archEmissive += officeCol * (litProb * turnOn * paneMask * 0.82);
              }
            } else if (isJpMansion) {
              // Modern Japanese Mansion / Tower Mansion: crisp horizontal balcony bands + recessed dark windows
              if (detailVis > 0.01) {
                float isBalconyRail = 1.0 - smoothstep(0.32, 0.40, fStory);
                float isCeilingSlab = smoothstep(0.88, 0.94, fStory);
                float isPartyWall   = smoothstep(0.86, 0.93, fBay);
                float railMask = max(max(isBalconyRail, isCeilingSlab), isPartyWall * 0.75);
                vec3 railCol = diffuseColor.rgb * 1.03;
                vec3 recessGlass = mix(diffuseColor.rgb * 0.36, uSkyReflectColor * 0.55, 0.42);
                diffuseColor.rgb = mix(diffuseColor.rgb, mix(recessGlass, railCol, railMask), detailVis * 0.88);
              }
              if (uNightFactor > 0.02) {
                float winMask = detailVis > 0.02
                  ? smoothstep(0.36, 0.42, fStory) * (1.0 - smoothstep(0.84, 0.90, fStory)) * (1.0 - smoothstep(0.82, 0.90, fBay))
                  : 0.48;
                float aptRand = archHash2(vec2(bayId + vInstSeed * 43.1, floorId * 2.3 + vInstSeed * 19.7));
                float turnOn = smoothstep(0.14 + aptRand * 0.46, 0.30 + aptRand * 0.46, uNightFactor);
                float isLit = step(0.42, aptRand) * turnOn;
                vec3 aptWarm = mix(vec3(1.00, 0.81, 0.46), vec3(1.00, 0.92, 0.74), fract(aptRand * 9.3));
                archEmissive += aptWarm * (isLit * winMask * 0.80);
              }
            } else {
              // Classical Mid-Rise / Commercial Townhouse Facades
              float inWinPane = smoothstep(0.20, 0.27, fStory) * (1.0 - smoothstep(0.73, 0.80, fStory)) *
                                smoothstep(0.20, 0.27, fBay)   * (1.0 - smoothstep(0.73, 0.80, fBay));
              if (detailVis > 0.01) {
                float slab = smoothstep(0.84, 0.93, fStory);
                vec3 winDark = mix(diffuseColor.rgb * 0.44, uSkyReflectColor * 0.58, 0.45);
                vec3 wallLit = diffuseColor.rgb * mix(1.0, 1.04, slab);
                diffuseColor.rgb = mix(diffuseColor.rgb, mix(wallLit, winDark, inWinPane * 0.85), detailVis);
              }
              if (uNightFactor > 0.02) {
                float winMask = detailVis > 0.02 ? inWinPane : 0.40;
                float wRand = archHash2(vec2(bayId * 1.3 + vInstSeed * 71.3, floorId + vInstSeed * 29.1));
                float turnOn = smoothstep(0.15 + wRand * 0.45, 0.32 + wRand * 0.45, uNightFactor);
                float isLit = step(0.46, wRand) * turnOn;
                vec3 warmClassic = mix(vec3(1.00, 0.78, 0.42), vec3(1.00, 0.89, 0.66), fract(wRand * 6.7));
                archEmissive += warmClassic * (isLit * winMask * 0.78);
              }
            }
          }
        }

        // 3. Japanese Rooftop Red Aviation Obstruction Beacons (航空障害灯) on tall skyscrapers (> 48m) at night!
        if (uNightFactor > 0.22 && vBldgHWorld > 0.55 && vUnitY > 0.962) {
          float cornerDist = max(abs(vObjPosArch.x), abs(vObjPosArch.z));
          if (cornerDist > 0.39 && abs(abs(vObjPosArch.x) - abs(vObjPosArch.z)) < 0.08) {
            float blink = 0.55 + 0.45 * sin(uTimeSec * 2.6 + vInstSeed * 25.1);
            archEmissive += vec3(1.0, 0.15, 0.10) * (blink * smoothstep(0.22, 0.55, uNightFactor) * 1.15);
          }
        }

        // 4. Subtle architectural model crease lines along roof ridges & corners
        float crease = length(fwidth(vObjNormArch));
        float edgeDark = 1.0 - clamp(crease * 0.15, 0.0, 0.12);
        diffuseColor.rgb *= edgeDark;`
      )
      .replace(
        '#include <opaque_fragment>',
        `outgoingLight += archEmissive;
        #include <opaque_fragment>`
      );
  };
  mat.customProgramCacheKey = () => `arch-main-v2-${vertexColors ? 1 : 0}-${useAttrUnitY ? 1 : 0}`;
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
 * Lightweight Mid/Far LOD building material (zero fwidth() derivative math!):
 * Evaluates base AO, wall/roof blend, and derivative-free distant night city glow
 * so all 12 cities and 666 TOD districts sparkle from 10–80 km altitude at night!
 */
export function createLodBuildingMaterial(envUniforms = null) {
  const env = envUniforms || createBuildingEnvUniforms();
  const mat = new THREE.MeshLambertMaterial({ color: 0xffffff });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uNightFactor = env.uNightFactor;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute float aPartMask;
        attribute vec3 aRoofColor;
        varying float vPartMask;
        varying vec3 vRoofCol;
        varying float vBaseAO;
        varying vec3 vLodWorldPos;
        varying float vLodSeed;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vPartMask = aPartMask;
        vRoofCol = aRoofColor;
        vBaseAO = mix(0.84, 1.0, smoothstep(0.0, 0.26, position.y));
        vec4 wpLod = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          wpLod = instanceMatrix * wpLod;
          vLodSeed = fract(sin(dot(instanceMatrix[3].xz, vec2(12.9898, 78.233))) * 43758.5453);
        #else
          vLodSeed = 0.5;
        #endif
        vLodWorldPos = (modelMatrix * wpLod).xyz;`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uNightFactor;
        varying float vPartMask;
        varying vec3 vRoofCol;
        varying float vBaseAO;
        varying vec3 vLodWorldPos;
        varying float vLodSeed;`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        diffuseColor.rgb = mix(diffuseColor.rgb, vRoofCol, clamp(vPartMask, 0.0, 1.0)) * vBaseAO;
        vec3 lodNightGlow = vec3(0.0);
        if (uNightFactor > 0.02 && vPartMask < 0.5) {
          float fy = floor(vLodWorldPos.y * 23.0);
          float fx = floor((vLodWorldPos.x + vLodWorldPos.z) * 28.0);
          float h = fract(sin(fx * 127.1 + fy * 311.7 + vLodSeed * 73.1) * 43758.5453);
          float on = step(0.46, h) * smoothstep(0.10 + h * 0.4, 0.35 + h * 0.4, uNightFactor);
          vec3 glowCol = mix(vec3(1.00, 0.80, 0.45), vec3(0.88, 0.94, 1.00), step(0.74, h));
          lodNightGlow = glowCol * (on * 0.62);
        }`
      )
      .replace(
        '#include <opaque_fragment>',
        `outgoingLight += lodNightGlow;
        #include <opaque_fragment>`
      );
  };
  mat.customProgramCacheKey = () => 'arch-lod-lambert-v2';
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
  elevScale = 0.0128,
  trackQuery = null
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
    let maxArmLenU = 0.45;
    for (let ai = 0; ai < arms.length; ai++) {
      maxArmLenU = Math.max(maxArmLenU, (arms[ai].lenM || 85) * worldScale + 0.18);
    }
    const maxNearbyRailY = trackQuery?.maxRailYInRadius
      ? trackQuery.maxRailYInRadius(cx, cz, maxArmLenU)
      : -Infinity;
    const yEave = Math.max(maxGroundY + clearH, Number.isFinite(maxNearbyRailY) ? maxNearbyRailY + 0.066 : -Infinity);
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
          const colCheckRad = Math.max(colW, colD) * 0.65 + 0.006;
          const clearActualCol = (yB, yT) =>
            !trackQuery?.isBoxClearOfTracks || trackQuery.isBoxClearOfTracks(px, pz, colCheckRad, yB, yT);
          if (isClearOfAllTrackThroats(px, pz, ai, gY, yArmEave) && clearActualCol(gY, yArmEave)) {
            colBotY = gY;
          } else if (isElevArm && isClearOfAllTrackThroats(px, pz, ai, armDeckBotY, yArmEave) && clearActualCol(armDeckBotY, yArmEave)) {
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

        // Side glass curtain walls + mid-height horizontal steel mullion (only where clear of crossing or curving tracks)
        for (const side of [-1, 1]) {
          const wGlass = side * (halfWU - colW * 0.5);
          const mx = cx + ux * dMid + rx * wGlass;
          const mz = cz + uz * dMid + rz * wGlass;
          const gY = Math.max(0.005, sampleTerrainY(mx, mz));
          const bayWallClearActual = (yB, yT) => {
            if (!trackQuery?.isBoxClearOfTracks) return true;
            for (const dSample of [d0 + bayLenU * 0.16, dMid, d1 - bayLenU * 0.16]) {
              const sx = cx + ux * dSample + rx * wGlass;
              const sz = cz + uz * dSample + rz * wGlass;
              if (!trackQuery.isBoxClearOfTracks(sx, sz, bayLenU * 0.24 + 0.005, yB, yT)) return false;
            }
            return true;
          };
          const wallBotY = (isClearOfAllTrackThroats(mx, mz, ai, gY, yArmEave) && bayWallClearActual(gY + 0.006, yArmEave))
            ? gY + 0.006
            : (isElevArm && isClearOfAllTrackThroats(mx, mz, ai, armDeckBotY, yArmEave) && bayWallClearActual(armDeckBotY, yArmEave) ? armDeckBotY : null);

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
