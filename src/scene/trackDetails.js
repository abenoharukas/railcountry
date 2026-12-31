import * as THREE from 'three';

/**
 * A-Train 9 (A列車で行こう9) High-Detail 3D Railway Track & Infrastructure Engine
 *
 * Designed for RailCountry's 80x50 km procedural world (WORLD_SCALE = 0.01 -> 1m = 0.01u):
 * 1. Individual 3D Trapezoidal Crushed-Stone Ballast Embankments (バラスト盛土) & Viaduct PC Slab Pads (スラブ軌道)
 *    that organically merge on parallel tracks (forming real 3D V-shaped inter-track drainage ditches) and
 *    cleanly split apart at turnouts, crossovers, passing loops, and branch junctions.
 * 2. Continuous 3D Extruded Steel Dual-Rails (±0.735m standard gauge, dark vertical steel web + metallic silver
 *    rail head) + Turnout Extended Creosote Timber Bearers (長尺分岐まくらぎ), Frog Wing/Check Guard Rails
 *    (轍叉・翼軌・護輪軌), and Cast-Iron Electric Switch Point Machines (電気転轍機).
 * 3. Authentic Japanese Overhead Catenary System: Open-Web Double-Chord Steel Lattice Portal Gantries
 *    (トラス門型架線柱) dynamically widening across turnout throats, Single-Track Cantilever Poles (片持ち架線柱),
 *    and Overhead Contact + Parabolic Messenger Wires with Droppers (トロリー線・吊架線・ハンガー).
 * 4. Verdigris/Teal Steel Warren Through-Truss Bridges (青緑色ワーレントラス鉄橋) with Open Timber Tie-Decks
 *    (開床式明橋面) and Flared Concrete Bank Abutments (コンクリート橋台) over rivers and sea bays.
 * 5. Japanese 3-Aspect Wayside Color-Light Railway Signals (3灯式色灯信号機), Relay Cabinets (器具箱),
 *    and Between-Rail ATS Transponders (ATS地上子).
 * 6. Japanese Tactile-Strip Platforms (黄色い点字ブロック付きホーム) & Enclosed Overpass Footbridges (跨線橋).
 *
 * Performance Architecture:
 * - Close-up 3D rails, switches, catenary, wires, and signals are partitioned into configurable spatial chunks
 *   (`default 50 units`) and merged into at most 4 draw calls per visible near-camera chunk (0 draw calls > 3 km).
 */

const CHUNK_SIZE_U = 50;

function packChunkKey(cx, cz) {
  return ((cx + 16384) << 16) | ((cz + 16384) & 0xffff);
}

/**
 * Winding-verified hard-edged quad emitter: ensures geometric CCW triangle normal `(b-a)x(c-a)`
 * strictly aligns with outward normal `(ox, oy, oz)` so Three.js lighting never inverts.
 */
function pushOrientedTri(posArr, normArr, colArr, uvArr, a, b, c, ox, oy, oz, r, g, bl, ua = null, ub = null, uc = null) {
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
  if (len < 1e-11) return;
  nx /= len;
  ny /= len;
  nz /= len;

  let p1 = b, p2 = c, u1 = ub, u2 = uc;
  if (nx * ox + ny * oy + nz * oz < 0) {
    nx = -nx;
    ny = -ny;
    nz = -nz;
    p1 = c;
    p2 = b;
    u1 = uc;
    u2 = ub;
  }

  // Use explicit target normal direction when normalized, else exact face normal
  const olen = Math.hypot(ox, oy, oz);
  const fnx = olen > 0.5 ? ox / olen : nx;
  const fny = olen > 0.5 ? oy / olen : ny;
  const fnz = olen > 0.5 ? oz / olen : nz;

  posArr.push(a[0], a[1], a[2], p1[0], p1[1], p1[2], p2[0], p2[1], p2[2]);
  normArr.push(fnx, fny, fnz, fnx, fny, fnz, fnx, fny, fnz);
  if (colArr) {
    colArr.push(r, g, bl, r, g, bl, r, g, bl);
  }
  if (uvArr && ua && u1 && u2) {
    uvArr.push(ua[0], ua[1], ua[2], u1[0], u1[1], u1[2], u2[0], u2[1], u2[2]);
  }
}

function pushOrientedQuad(posArr, normArr, colArr, uvArr, a, b, c, d, ox, oy, oz, r, g, bl, ua = null, ub = null, uc = null, ud = null) {
  pushOrientedTri(posArr, normArr, colArr, uvArr, a, b, c, ox, oy, oz, r, g, bl, ua, ub, uc);
  pushOrientedTri(posArr, normArr, colArr, uvArr, a, c, d, ox, oy, oz, r, g, bl, ua, uc, ud);
}

/**
 * Push a 3D oriented rectangular beam/box in local frame `(Origin = (cx, 0, cz), Forward = (tx, 0, tz), Right = (nx, 0, nz))`
 * spanning longitudinal `[d0, d1]`, lateral `[w0, w1]`, vertical `[y0, y1]`.
 */
function pushLocalBox(posArr, normArr, colArr, cx, cz, tx, tz, nx, nz, d0, d1, w0, w1, y0, y1, col, skipBottom = false) {
  const r = col.r, g = col.g, bl = col.b;
  const pt = (d, w, y) => [cx + tx * d + nx * w, y, cz + tz * d + nz * w];

  const bFL = pt(d1, w0, y0);
  const bFR = pt(d1, w1, y0);
  const bBR = pt(d0, w1, y0);
  const bBL = pt(d0, w0, y0);

  const tFL = pt(d1, w0, y1);
  const tFR = pt(d1, w1, y1);
  const tBR = pt(d0, w1, y1);
  const tBL = pt(d0, w0, y1);

  pushOrientedQuad(posArr, normArr, colArr, null, bFL, bFR, tFR, tFL, tx, 0, tz, r, g, bl);
  pushOrientedQuad(posArr, normArr, colArr, null, bFR, bBR, tBR, tFR, nx, 0, nz, r, g, bl);
  pushOrientedQuad(posArr, normArr, colArr, null, bBR, bBL, tBL, tBR, -tx, 0, -tz, r, g, bl);
  pushOrientedQuad(posArr, normArr, colArr, null, bBL, bFL, tFL, tBL, -nx, 0, -nz, r, g, bl);
  pushOrientedQuad(posArr, normArr, colArr, null, tBL, tFL, tFR, tBR, 0, 1, 0, r, g, bl);
  if (!skipBottom) {
    pushOrientedQuad(posArr, normArr, colArr, null, bBL, bBR, bFR, bFL, 0, -1, 0, r, g, bl);
  }
}

/**
 * Push a 3D rectangular strut connecting arbitrary 3D endpoints `pA -> pB` with half-thickness `hw` (lateral) & `hh` (vertical/perp).
 */
function pushStrut3D(posArr, normArr, colArr, pA, pB, refRightX, refRightZ, hw, hh, col) {
  const dx = pB[0] - pA[0];
  const dy = pB[1] - pA[1];
  const dz = pB[2] - pA[2];
  const len = Math.hypot(dx, dy, dz);
  if (len < 1e-6) return;
  const fx = dx / len, fy = dy / len, fz = dz / len;

  // Lateral axis = normalized refRight orthogonalized against f
  let rx = refRightX, ry = 0, rz = refRightZ;
  const dotRF = rx * fx + ry * fy + rz * fz;
  rx -= fx * dotRF;
  ry -= fy * dotRF;
  rz -= fz * dotRF;
  let rLen = Math.hypot(rx, ry, rz);
  if (rLen < 1e-5) {
    rx = -fz;
    ry = 0;
    rz = fx;
    rLen = Math.hypot(rx, ry, rz) || 1;
  }
  rx /= rLen;
  ry /= rLen;
  rz /= rLen;

  // Upward perpendicular axis = f x r (or r x f)
  let ux = fy * rz - fz * ry;
  let uy = fz * rx - fx * rz;
  let uz = fx * ry - fy * rx;
  const uLen = Math.hypot(ux, uy, uz) || 1;
  ux /= uLen;
  uy /= uLen;
  uz /= uLen;

  const r = col.r, g = col.g, bl = col.b;
  const corner = (p, sr, su) => [
    p[0] + rx * (sr * hw) + ux * (su * hh),
    p[1] + ry * (sr * hw) + uy * (su * hh),
    p[2] + rz * (sr * hw) + uz * (su * hh)
  ];

  const a00 = corner(pA, -1, -1);
  const a10 = corner(pA, +1, -1);
  const a11 = corner(pA, +1, +1);
  const a01 = corner(pA, -1, +1);

  const b00 = corner(pB, -1, -1);
  const b10 = corner(pB, +1, -1);
  const b11 = corner(pB, +1, +1);
  const b01 = corner(pB, -1, +1);

  pushOrientedQuad(posArr, normArr, colArr, null, a01, a11, b11, b01, ux, uy, uz, r, g, bl);
  pushOrientedQuad(posArr, normArr, colArr, null, a00, b00, b10, a10, -ux, -uy, -uz, r, g, bl);
  pushOrientedQuad(posArr, normArr, colArr, null, a10, b10, b11, a11, rx, ry, rz, r, g, bl);
  pushOrientedQuad(posArr, normArr, colArr, null, a00, a01, b01, b00, -rx, -ry, -rz, r, g, bl);
}

// ============================================================================
// 1. PROCEDURAL CRUSHED-STONE BALLAST & PC SLAB-TRACK SHADER MATERIAL
// ============================================================================

export function createTrackBedMaterial(fogColorUniform) {
  const mat = new THREE.MeshLambertMaterial({
    vertexColors: true,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1
  });
  mat.userData.baseOpacity = 1.0;

  mat.onBeforeCompile = shader => {
    shader.uniforms.uFogColor = fogColorUniform;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute vec3 aBedMeta; // x = signed lateral (-1.8..+1.8), y = longitudinal distM, z = mode (0=ballast, 1=slab, 2=tram)
        varying vec3 vBedMeta;
        varying float vBedDepth;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vBedMeta = aBedMeta;
        vec4 mvBed = modelViewMatrix * vec4(transformed, 1.0);
        vBedDepth = max(0.2, -mvBed.z);`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform vec3 uFogColor;
        varying vec3 vBedMeta;
        varying float vBedDepth;

        float bedHash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
        }`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        float grainVis = 1.0 - smoothstep(10.0, 34.0, vBedDepth);
        if (grainVis > 0.01) {
          float lat = vBedMeta.x;
          float distM = vBedMeta.y;
          float kind = vBedMeta.z;

          if (kind < 0.5) {
            // Crushed grey-buff granite railway ballast (バラスト砕石)
            float gFine = bedHash(floor(vec2(lat * 11.5, distM * 5.8)));
            float gCoarse = bedHash(floor(vec2(lat * 4.2 + 13.7, distM * 2.1)));
            float speckle = (gFine - 0.5) * 0.13 + (gCoarse - 0.5) * 0.08;
            diffuseColor.rgb += vec3(speckle * 0.95, speckle * 0.92, speckle * 0.86) * grainVis;

            // Subtle weathered brake-dust/oil darkening along track centerline & ballast toe shadow
            float centerWear = 1.0 - smoothstep(0.08, 0.56, abs(lat));
            diffuseColor.rgb *= mix(1.0, 0.91, centerWear * grainVis);
            float toeAO = smoothstep(1.02, 1.68, abs(lat));
            diffuseColor.rgb *= mix(1.0, 0.86, toeAO * grainVis);
          } else if (kind < 1.5) {
            // Precast Japanese PC Slab Track (スラブ軌道: 4.95m slab joints + center CA-mortar pads)
            float slabCycle = fract(distM / 4.95);
            float joint = (1.0 - smoothstep(0.0, 0.035, slabCycle)) + smoothstep(0.965, 1.0, slabCycle);
            float padHole = smoothstep(0.32, 0.36, slabCycle) * (1.0 - smoothstep(0.64, 0.68, slabCycle))
                          * (1.0 - smoothstep(0.18, 0.24, abs(lat)));
            diffuseColor.rgb *= mix(1.0, 0.84, clamp(joint, 0.0, 1.0) * grainVis);
            diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 0.88, padHole * 0.65 * grainVis);
          }
        }`
      );
  };
  mat.customProgramCacheKey = () => 'atrain9-trackbed-lambert-v1';
  return mat;
}

/**
 * Builds a single merged 3D BufferGeometry for a list of individual `TrackPath` polylines.
 * Each track gets its own 3D trapezoidal gravel ballast embankment (or concrete slab pad on viaducts),
 * so parallel tracks form crisp 3D V-grooves and diverging turnout tracks cleanly separate!
 */
export function build3DTrackBedGeometry(trackPaths) {
  const pos = [];
  const norm = [];
  const col = [];
  const meta = [];

  // Authentic A-Train 9 warm grey-beige crushed stone ballast & viaduct PC slab palettes
  const colBallastCrown = new THREE.Color(0xa69f94);
  const colBallastSlope = new THREE.Color(0x938c81);
  const colSlabCrown = new THREE.Color(0xcbd1d7);
  const colSlabSide = new THREE.Color(0xb2bac2);
  const colTramBed = new THREE.Color(0x8e949a);

  for (let pi = 0; pi < trackPaths.length; pi++) {
    const path = trackPaths[pi];
    const pts = path.samples;
    if (!pts || pts.length < 2) continue;

    const isUrban = Boolean(path.isUrban);
    const isTram = Boolean(path.isTram);
    const isTurnout = Boolean(path.isTurnout);
    const railYOff = path.railYOffset ?? (isUrban ? 0.0219 : 0.0221);
    const deckYOff = path.deckYOffset ?? (isUrban ? 0.0172 : 0.0195);

    const halfCrown = isTram ? 0.0110 : isUrban ? 0.0128 : 0.0145;
    const halfToeBallast = isTram ? 0.0155 : isUrban ? 0.0214 : 0.0252;
    const halfToeSlab = halfCrown + 0.0016;

    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      if (a.mode === 'tunnel' || b.mode === 'tunnel' || a.mode === 'truss_open' || b.mode === 'truss_open') {
        continue;
      }

      const isTunnelBed = a.mode === 'tunnel_bed' || b.mode === 'tunnel_bed';
      const isSlab = isTunnelBed || a.mode === 'slab' || b.mode === 'slab';
      const isTramPaved = isTram && !isSlab;
      const kindVal = isSlab ? 1.0 : isTramPaved ? 2.0 : 0.0;

      const hToe = isSlab ? halfToeSlab : halfToeBallast;
      const cTop = isTunnelBed ? colBallastCrown : isSlab ? colSlabCrown : isTramPaved ? colTramBed : colBallastCrown;
      const cSide = isTunnelBed ? colBallastSlope : isSlab ? colSlabSide : isTramPaved ? colTramBed : colBallastSlope;

      const microTurnoutLift = isTurnout ? (0.00014 + (pi % 5) * 0.00008) : ((pi % 3) * 0.00003);
      const yTopA = a.uy + railYOff - 0.00158 + microTurnoutLift;
      const yTopB = b.uy + railYOff - 0.00158 + microTurnoutLift;

      let yBotA, yBotB;
      if (isTunnelBed) {
        yBotA = yTopA - 0.0052;
        yBotB = yTopB - 0.0052;
      } else if (isSlab) {
        yBotA = Math.min(yTopA - 0.0008, a.uy + deckYOff - 0.0001);
        yBotB = Math.min(yTopB - 0.0008, b.uy + deckYOff - 0.0001);
      } else {
        const minDrop = isTramPaved ? 0.0022 : 0.0052;
        const maxDrop = isTramPaved ? 0.0065 : 0.0560;
        yBotA = Math.max(yTopA - maxDrop, Math.min(yTopA - minDrop, (a.terrY ?? (yTopA - minDrop)) - 0.0038));
        yBotB = Math.max(yTopB - maxDrop, Math.min(yTopB - minDrop, (b.terrY ?? (yTopB - minDrop)) - 0.0038));
      }

      const dropA = Math.max(0.001, yTopA - yBotA);
      const dropB = Math.max(0.001, yTopB - yBotB);
      const hToeA = isSlab || isTramPaved ? hToe : Math.max(halfToeBallast, halfCrown + dropA * 1.15);
      const hToeB = isSlab || isTramPaved ? hToe : Math.max(halfToeBallast, halfCrown + dropB * 1.15);

      const alx = a.ux - a.nx * halfCrown, alz = a.uz - a.nz * halfCrown;
      const arx = a.ux + a.nx * halfCrown, arz = a.uz + a.nz * halfCrown;
      const blx = b.ux - b.nx * halfCrown, blz = b.uz - b.nz * halfCrown;
      const brx = b.ux + b.nx * halfCrown, brz = b.uz + b.nz * halfCrown;

      const atlx = a.ux - a.nx * hToeA, atlz = a.uz - a.nz * hToeA;
      const atrx = a.ux + a.nx * hToeA, atrz = a.uz + a.nz * hToeA;
      const btlx = b.ux - b.nx * hToeB, btlz = b.uz - b.nz * hToeB;
      const btrx = b.ux + b.nx * hToeB, btrz = b.uz + b.nz * hToeB;

      const avgNx = (a.nx + b.nx) * 0.5;
      const avgNz = (a.nz + b.nz) * 0.5;
      const dropAvg = (dropA + dropB) * 0.5;
      const runW = Math.max(0.0008, ((hToeA + hToeB) * 0.5) - halfCrown);

      // 1. Flat Ballast/Slab Crown (+Y)
      pushOrientedQuad(
        pos, norm, col, meta,
        [alx, yTopA, alz], [blx, yTopB, blz], [brx, yTopB, brz], [arx, yTopA, arz],
        0, 1, 0,
        cTop.r, cTop.g, cTop.b,
        [-1.0, a.distM, kindVal], [-1.0, b.distM, kindVal], [+1.0, b.distM, kindVal], [+1.0, a.distM, kindVal]
      );

      // 2. Left 3D Sloped Ballast Shoulder (-N, +Up)
      pushOrientedQuad(
        pos, norm, col, meta,
        [atlx, yBotA, atlz], [btlx, yBotB, btlz], [blx, yTopB, blz], [alx, yTopA, alz],
        -avgNx * dropAvg, runW, -avgNz * dropAvg,
        cSide.r, cSide.g, cSide.b,
        [-1.7, a.distM, kindVal], [-1.7, b.distM, kindVal], [-1.0, b.distM, kindVal], [-1.0, a.distM, kindVal]
      );

      // 3. Right 3D Sloped Ballast Shoulder (+N, +Up)
      pushOrientedQuad(
        pos, norm, col, meta,
        [arx, yTopA, arz], [brx, yTopB, brz], [btrx, yBotB, btrz], [atrx, yBotA, atrz],
        avgNx * dropAvg, runW, avgNz * dropAvg,
        cSide.r, cSide.g, cSide.b,
        [+1.0, a.distM, kindVal], [+1.0, b.distM, kindVal], [+1.7, b.distM, kindVal], [+1.7, a.distM, kindVal]
      );
    }
  }

  if (pos.length === 0) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setAttribute('aBedMeta', new THREE.Float32BufferAttribute(meta, 3));
  geo.userData = { totalIndices: pos.length / 3 };
  return geo;
}

// ============================================================================
// 2. WATER-CROSSING CLASSIFIER & TEAL STEEL WARREN THROUGH-TRUSS BRIDGES
// ============================================================================

/**
 * Splits a bridge stake interval `[i0 .. i1]` into:
 * - `trussSpans`: river / bay / strait water crossings (>= 50m) rendered as A-Train 9 teal steel Warren through-trusses
 * - `viaductSpans`: dry overland elevated viaduct spans rendered as hard-edged Japanese PC concrete box girders
 */
export function partitionBridgeWaterSpans(stakes, i0, i1, terrain, excludeDistRanges = null) {
  if (!terrain || i1 <= i0) {
    return { trussSpans: [], viaductSpans: i1 > i0 ? [{ i0, i1 }] : [] };
  }
  const n = i1 - i0 + 1;
  const isWet = new Uint8Array(n);
  const isExcluded = new Uint8Array(n);

  if (Array.isArray(excludeDistRanges) && excludeDistRanges.length > 0) {
    for (let k = 0; k < n; k++) {
      const d = stakes[i0 + k].distM ?? 0;
      for (let ri = 0; ri < excludeDistRanges.length; ri++) {
        const r = excludeDistRanges[ri];
        if (d >= r.d0 && d <= r.d1) {
          isExcluded[k] = 1;
          break;
        }
      }
    }
  }

  for (let k = 0; k < n; k++) {
    if (isExcluded[k]) continue;
    const s = stakes[i0 + k];
    const mx = k < n - 1 ? (s.x + stakes[i0 + k + 1].x) * 0.5 : s.x;
    const mz = k < n - 1 ? (s.z + stakes[i0 + k + 1].z) * 0.5 : s.z;
    const h = terrain.sampleElevationWorld(s.x, s.z);
    const rf = terrain.sampleRiverWorld(s.x, s.z);
    const hm = terrain.sampleElevationWorld(mx, mz);
    const rfm = terrain.sampleRiverWorld(mx, mz);
    if (h < 0.45 || rf > 0.27 || hm < 0.35 || rfm > 0.30) {
      isWet[k] = 1;
    }
  }

  // Bridge 1-stake sandbar gaps inside a river/estuary (never across excluded station/turnout zones)
  for (let k = 1; k < n - 1; k++) {
    if (!isWet[k] && !isExcluded[k] && isWet[k - 1] && isWet[k + 1]) isWet[k] = 1;
  }

  const rawTruss = [];
  let runStart = -1;
  for (let k = 0; k <= n; k++) {
    const w = k < n && isWet[k] === 1;
    if (w && runStart < 0) {
      runStart = k;
    } else if (!w && runStart >= 0) {
      const a = runStart > 0 && !isExcluded[runStart - 1] ? runStart - 1 : runStart;
      const b = k < n && !isExcluded[k] ? k : k - 1;
      const lenM = (stakes[i0 + b].distM ?? 0) - (stakes[i0 + a].distM ?? 0);
      if (b > a && lenM >= 42) {
        if (rawTruss.length > 0 && a <= rawTruss[rawTruss.length - 1].b) {
          rawTruss[rawTruss.length - 1].b = Math.max(rawTruss[rawTruss.length - 1].b, b);
        } else {
          rawTruss.push({ a, b });
        }
      }
      runStart = -1;
    }
  }

  if (rawTruss.length === 0) {
    return { trussSpans: [], viaductSpans: [{ i0, i1 }] };
  }

  const trussSpans = rawTruss.map(r => ({ i0: i0 + r.a, i1: i0 + r.b }));
  const viaductSpans = [];
  let cursor = i0;
  for (const ts of trussSpans) {
    if (ts.i0 > cursor) {
      viaductSpans.push({ i0: cursor, i1: ts.i0 });
    }
    cursor = ts.i1;
  }
  if (cursor < i1) {
    viaductSpans.push({ i0: cursor, i1 });
  }

  return { trussSpans, viaductSpans };
}

/**
 * Builds an authentic A-Train 9 Verdigris/Teal Steel Warren Through-Truss Railway Bridge
 * (`青緑色ワーレントラス鉄橋`) with open girder tie-deck (`開床式明橋面`), overhead sway bracing,
 * flared concrete bank abutments (`橋台`), and aligned intermediate river/sea piers!
 */
export function buildWarrenTrussBridgeGeometry({
  stakes,
  i0,
  i1,
  laneIndices,
  physSpacing,
  railYOffset,
  worldScale,
  sampleStakeYFn,
  sampleTerrainYFn,
  lineId = null
}) {
  if (i1 <= i0) return null;

  const pos = [];
  const norm = [];
  const col = [];
  const piers = [];

  // Iconic A-Train 9 Japanese verdigris/cyan-teal steel truss colors
  const colTrussMain = new THREE.Color(0x5da4ad);
  const colTrussLight = new THREE.Color(0x6fb5be);
  const colDeckGirder = new THREE.Color(0x427780);
  const colBridgeTie = new THREE.Color(0x463a31);
  const colAbutment = new THREE.Color(0xc4cbd2);
  const colAbutCoping = new THREE.Color(0xd7dde3);

  const dStart = stakes[i0].distM ?? 0;
  const dEnd = stakes[i1].distM ?? (dStart + 75);
  const totalSpanM = Math.max(30, dEnd - dStart);

  // Sample continuous centerline at arbitrary distance d in [dStart, dEnd]
  let searchIdx = i0;
  const sampleAtD = d => {
    while (searchIdx < i1 - 1 && (stakes[searchIdx + 1].distM ?? 0) < d) searchIdx++;
    while (searchIdx > i0 && (stakes[searchIdx].distM ?? 0) > d) searchIdx--;
    const sA = stakes[searchIdx];
    const sB = stakes[Math.min(i1, searchIdx + 1)];
    const span = Math.max(1e-3, (sB.distM ?? 0) - (sA.distM ?? 0));
    const t = Math.max(0, Math.min(1, (d - (sA.distM ?? 0)) / span));
    const x = sA.x + (sB.x - sA.x) * t;
    const z = sA.z + (sB.z - sA.z) * t;
    let tx = sA.tx + (sB.tx - sA.tx) * t;
    let tz = sA.tz + (sB.tz - sA.tz) * t;
    const tl = Math.hypot(tx, tz) || 1;
    tx /= tl;
    tz /= tl;
    const uy = sampleStakeYFn(sA, 0) * (1 - t) + sampleStakeYFn(sB, 0) * t;
    return {
      ux: x * worldScale,
      uy,
      uz: z * worldScale,
      tx,
      tz,
      nx: -tz,
      nz: tx
    };
  };

  const minLane = laneIndices[0];
  const maxLane = laneIndices[laneIndices.length - 1];
  const outerTrackEdgeU = Math.max(Math.abs(minLane), Math.abs(maxLane)) * physSpacing;
  const trussHalfW = outerTrackEdgeU + 0.034; // Generous kinematic structure gauge even on curved river spans

  const yBotOff = railYOffset - 0.0085;
  const yFloorOff = railYOffset - 0.0042;
  const yTieBotOff = railYOffset - 0.0022;
  const yTieTopOff = railYOffset - 0.0009;
  const yTopOff = railYOffset + 0.0685; // 6.85m above rail head (clears 5.0m catenary contact wire!)

  const chordW = 0.0042;
  const chordH = 0.0046;
  const diagW = 0.0030;
  const diagH = 0.0032;

  // Subdivide into realistic ~68m modular Warren Through-Truss spans
  const bayCount = Math.max(1, Math.round(totalSpanM / 68));
  const bayLenM = totalSpanM / bayCount;

  // 1. Landward Concrete Bridge Abutments (コンクリート橋台) at both ends
  for (const endInfo of [
    { d: dStart, sign: -1 },
    { d: dEnd, sign: +1 }
  ]) {
    searchIdx = i0;
    const f = sampleAtD(endInfo.d);
    const terrY = sampleTerrainYFn(f.ux, f.uz);
    const ySeat = f.uy + yBotOff;
    const yRail = f.uy + railYOffset;
    const yBase = Math.min(ySeat - 0.028, terrY - 0.045);
    const abutW = trussHalfW + 0.0075;
    const dFront = endInfo.sign * 0.003;
    const dBack = endInfo.sign * 0.032;
    const d0 = Math.min(dFront, dBack);
    const d1 = Math.max(dFront, dBack);

    // Main concrete abutment pier block + ballast headwall + flared side wing-walls (kept strictly outside trussHalfW!)
    pushLocalBox(pos, norm, col, f.ux, f.uz, f.tx, f.tz, f.nx, f.nz, d0, d1, -abutW, +abutW, yBase, ySeat + 0.002, colAbutment, true);
    const hw0 = Math.min(endInfo.sign * 0.012, dBack);
    const hw1 = Math.max(endInfo.sign * 0.012, dBack);
    pushLocalBox(pos, norm, col, f.ux, f.uz, f.tx, f.tz, f.nx, f.nz, hw0, hw1, -abutW * 0.96, +abutW * 0.96, ySeat, yRail - 0.0016, colAbutCoping, true);
    for (const s of [-1, 1]) {
      const wingIn = trussHalfW + 0.0025;
      const wingOut = abutW + 0.0035;
      pushLocalBox(
        pos, norm, col, f.ux, f.uz, f.tx, f.tz, f.nx, f.nz,
        d0, d1,
        Math.min(s * wingIn, s * wingOut),
        Math.max(s * wingIn, s * wingOut),
        ySeat, yRail + 0.0065, colAbutCoping, true
      );
    }
  }

  // 2. Build each Modular Warren Through-Truss Span (open multi-track cage, zero inner center wall)
  const trussWalls = [-trussHalfW, +trussHalfW];
  const railGauge = physSpacing <= 0.036 ? 0.0060 : physSpacing <= 0.043 ? 0.0069 : 0.00735;

  for (let bi = 0; bi < bayCount; bi++) {
    const bStartM = dStart + bi * bayLenM;
    const bEndM = bStartM + bayLenM;

    // Intermediate river/marine pier at joints between truss bays
    if (bi > 0) {
      searchIdx = i0;
      const pj = sampleAtD(bStartM);
      const yTop = pj.uy + yBotOff + 0.002;
      const yBot = sampleTerrainYFn(pj.ux, pj.uz) - 0.06;
      if (yTop - yBot > 0.025) {
        piers.push({
          ux: pj.ux,
          uz: pj.uz,
          yTop,
          yBot,
          angle: Math.atan2(pj.tx, pj.tz),
          w: trussHalfW * 2.15,
          d: 0.048,
          lineId
        });
      }
    }

    // Even number of panels >= 6 (~11.5m panel pitch minimizes chord sagitta on curved river crossings!)
    const panelCount = Math.max(6, Math.round(bayLenM / 11.5) * 2);
    const frames = [];
    searchIdx = i0;
    for (let k = 0; k <= panelCount; k++) {
      frames.push(sampleAtD(bStartM + (bayLenM * k) / panelCount));
    }

    // 2a. Truss Side Walls (Bottom Chords, Top Chords, Inclined Portal End-Posts, Warren Diagonals & Verticals)
    for (let wi = 0; wi < trussWalls.length; wi++) {
      const latW = trussWalls[wi];
      const isCenter = Math.abs(latW) < 1e-4;
      const cw = isCenter ? chordW * 0.78 : chordW;

      for (let k = 0; k < panelCount; k++) {
        const fA = frames[k];
        const fB = frames[k + 1];

        const bA = [fA.ux + fA.nx * latW, fA.uy + yBotOff, fA.uz + fA.nz * latW];
        const bB = [fB.ux + fB.nx * latW, fB.uy + yBotOff, fB.uz + fB.nz * latW];
        const tA = [fA.ux + fA.nx * latW, fA.uy + yTopOff, fA.uz + fA.nz * latW];
        const tB = [fB.ux + fB.nx * latW, fB.uy + yTopOff, fB.uz + fB.nz * latW];

        // Continuous lower deck chord
        pushStrut3D(pos, norm, col, bA, bB, fA.nx, fA.nz, cw, chordH, colTrussMain);

        if (k === 0) {
          // Inclined Entry Portal End-Post: bA -> tB
          pushStrut3D(pos, norm, col, bA, tB, fA.nx, fA.nz, cw * 1.05, chordH * 1.05, colTrussLight);
          // First vertical hanger at panel 1
          pushStrut3D(pos, norm, col, bB, tB, fB.nx, fB.nz, diagW * 0.85, diagW * 0.85, colTrussMain);
        } else if (k === panelCount - 1) {
          // Inclined Exit Portal End-Post: tA -> bB
          pushStrut3D(pos, norm, col, tA, bB, fA.nx, fA.nz, cw * 1.05, chordH * 1.05, colTrussLight);
        } else {
          // Top horizontal chord across interior panels [1 .. panelCount - 1]
          pushStrut3D(pos, norm, col, tA, tB, fA.nx, fA.nz, cw, chordH, colTrussLight);

          // Alternating Warren diagonal web members (\ then / then \ then /)
          if (k % 2 === 1) {
            pushStrut3D(pos, norm, col, tA, bB, fA.nx, fA.nz, diagW, diagH, colTrussMain);
          } else {
            pushStrut3D(pos, norm, col, bA, tB, fA.nx, fA.nz, diagW, diagH, colTrussMain);
          }
          // Vertical hanger post at node k+1
          pushStrut3D(pos, norm, col, bB, tB, fB.nx, fB.nz, diagW * 0.78, diagW * 0.78, colTrussMain);
        }
      }
    }

    // 2b. Overhead Transverse Portal Cross-Beams & Top X-Sway Bracing + Lower Transverse Floor Beams
    for (let k = 0; k <= panelCount; k++) {
      const fk = frames[k];
      const fbL = [fk.ux - fk.nx * trussHalfW, fk.uy + yFloorOff, fk.uz - fk.nz * trussHalfW];
      const fbR = [fk.ux + fk.nx * trussHalfW, fk.uy + yFloorOff, fk.uz + fk.nz * trussHalfW];
      pushStrut3D(pos, norm, col, fbL, fbR, fk.tx, fk.tz, 0.0028, 0.0036, colDeckGirder);

      if (k >= 1 && k <= panelCount - 1) {
        const tpL = [fk.ux - fk.nx * trussHalfW, fk.uy + yTopOff, fk.uz - fk.nz * trussHalfW];
        const tpR = [fk.ux + fk.nx * trussHalfW, fk.uy + yTopOff, fk.uz + fk.nz * trussHalfW];
        const isPortalEnd = k === 1 || k === panelCount - 1;
        pushStrut3D(
          pos, norm, col, tpL, tpR, fk.tx, fk.tz,
          isPortalEnd ? 0.0040 : 0.0026,
          isPortalEnd ? 0.0048 : 0.0028,
          colTrussLight
        );
        // Deep knee-braced portal header beam at entry & exit portals (just like A-Train 9!)
        if (isPortalEnd) {
          const lowY = fk.uy + yTopOff - 0.0105;
          const kpL = [fk.ux - fk.nx * trussHalfW, lowY, fk.uz - fk.nz * trussHalfW];
          const kpR = [fk.ux + fk.nx * trussHalfW, lowY, fk.uz + fk.nz * trussHalfW];
          pushStrut3D(pos, norm, col, kpL, kpR, fk.tx, fk.tz, 0.0024, 0.0024, colTrussMain);
        }

        // Top lateral X-sway bracing between top nodes k and k+1
        if (k < panelCount - 1) {
          const fn = frames[k + 1];
          const npL = [fn.ux - fn.nx * trussHalfW, fn.uy + yTopOff, fn.uz - fn.nz * trussHalfW];
          const npR = [fn.ux + fn.nx * trussHalfW, fn.uy + yTopOff, fn.uz + fn.nz * trussHalfW];
          pushStrut3D(pos, norm, col, tpL, npR, fk.tx, fk.tz, 0.0016, 0.0016, colTrussMain);
          pushStrut3D(pos, norm, col, tpR, npL, fk.tx, fk.tz, 0.0016, 0.0016, colTrussMain);
        }
      }
    }

    // 2c. Open Girder Tie-Deck (開床式明橋面): Longitudinal Steel Rail Stringers + Open Timber Cross-Ties!
    for (let k = 0; k < panelCount; k++) {
      const fA = frames[k];
      const fB = frames[k + 1];
      for (let li = 0; li < laneIndices.length; li++) {
        const laneOff = laneIndices[li] * physSpacing;
        for (const sRail of [-1, 1]) {
          const wStr = laneOff + sRail * railGauge;
          const sA = [fA.ux + fA.nx * wStr, fA.uy + yFloorOff + 0.0014, fA.uz + fA.nz * wStr];
          const sB = [fB.ux + fB.nx * wStr, fB.uy + yFloorOff + 0.0014, fB.uz + fB.nz * wStr];
          pushStrut3D(pos, norm, col, sA, sB, fA.nx, fA.nz, 0.0014, 0.0024, colDeckGirder);
        }
      }
    }

    // Individual 3D open-deck bridge timber sleepers spaced every 1.15m (leaves real water gaps between ties!)
    const tiePitchM = 1.15;
    const tieHalfLenU = railGauge + 0.0048;
    const tieCount = Math.max(2, Math.floor(bayLenM / tiePitchM));
    searchIdx = i0;
    for (let ti = 0; ti <= tieCount; ti++) {
      const dTie = bStartM + (ti / tieCount) * bayLenM;
      const ft = sampleAtD(dTie);
      for (let li = 0; li < laneIndices.length; li++) {
        const laneOff = laneIndices[li] * physSpacing;
        pushLocalBox(
          pos, norm, col,
          ft.ux, ft.uz, ft.tx, ft.tz, ft.nx, ft.nz,
          -0.0016, +0.0016,
          laneOff - tieHalfLenU, laneOff + tieHalfLenU,
          ft.uy + yTieBotOff, ft.uy + yTieTopOff,
          colBridgeTie,
          true
        );
      }
    }
  }

  if (pos.length === 0) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.userData = { totalIndices: pos.length / 3 };
  return { geo, piers };
}

// ============================================================================
// 3. JAPANESE PLATFORMS (YELLOW TACTILE STRIPS) & ENCLOSED OVERPASS FOOTBRIDGES
// ============================================================================

/**
 * Builds a detailed Japanese Railway Platform (`ホーム`) along `samples` (`[{ x, z, tx, tz, ... }]`):
 * - Recessed concrete structural base wall
 * - Overhanging light-grey concrete platform edge coping (`縁石`)
 * - Asphalt-grey walking surface (`アスファルト舗装`)
 * - Crisp continuous Yellow Braille Tactile Safety Line (`黄色い点字ブロック`) along track-facing side(s)!
 *
 * `trackSide`: `-1` = track is on -N (left) side, `+1` = track is on +N (right) side, `0` = island platform (both sides!).
 */
export function buildJapanesePlatformGeometry({
  samples,
  halfW,
  deckThick,
  yTopFn,
  yBotFn,
  worldScale,
  trackSide = 0
}) {
  if (!samples || samples.length < 2) return null;

  const pos = [];
  const norm = [];
  const col = [];

  const colAsphalt = new THREE.Color(0x8e959d);
  const colCoping = new THREE.Color(0xd8dfe6);
  const colYellow = new THREE.Color(0xf2c518);
  const colSubWall = new THREE.Color(0x6d757e);
  const colFence = new THREE.Color(0xd2d8de);

  const copingW = Math.min(0.0038, halfW * 0.22);
  const yellowW = Math.min(0.0028, halfW * 0.16);
  const copingThick = Math.min(0.0036, deckThick * 0.22);
  const recessW = Math.max(halfW * 0.72, halfW - 0.0024);

  const hasYellowL = trackSide <= 0;
  const hasYellowR = trackSide >= 0;

  // Transverse deck strips from left (-halfW) to right (+halfW)
  const strips = [];
  let cursor = -halfW;
  const addStrip = (wEnd, c) => {
    if (wEnd > cursor + 1e-6) {
      strips.push({ w0: cursor, w1: wEnd, col: c });
      cursor = wEnd;
    }
  };

  if (hasYellowL) {
    addStrip(-halfW + copingW, colCoping);
    addStrip(-halfW + copingW + yellowW, colYellow);
  } else {
    addStrip(-halfW + copingW * 0.75, colCoping);
  }
  const rightStart = hasYellowR ? halfW - copingW - yellowW : halfW - copingW * 0.75;
  addStrip(rightStart, colAsphalt);
  if (hasYellowR) {
    addStrip(halfW - copingW, colYellow);
    addStrip(halfW, colCoping);
  } else {
    addStrip(halfW, colCoping);
  }

  const rings = samples.map(s => {
    const ux = s.x * worldScale;
    const uz = s.z * worldScale;
    const tl = Math.hypot(s.tx, s.tz) || 1;
    const tx = s.tx / tl;
    const tz = s.tz / tl;
    const nx = -tz;
    const nz = tx;
    const yTop = yTopFn(s, ux, uz);
    const yCopBot = yTop - copingThick;
    const yBot = Math.min(yCopBot - 0.003, yBotFn(s, ux, uz, yTop));
    return { ux, uz, tx, tz, nx, nz, yTop, yCopBot, yBot };
  });

  for (let i = 0; i < rings.length - 1; i++) {
    const A = rings[i];
    const B = rings[i + 1];
    const avgNx = (A.nx + B.nx) * 0.5;
    const avgNz = (A.nz + B.nz) * 0.5;

    // 1. Multi-band top platform deck (Coping + Yellow Tactile Line + Asphalt Surface)
    for (let si = 0; si < strips.length; si++) {
      const st = strips[si];
      pushOrientedQuad(
        pos, norm, col, null,
        [A.ux + A.nx * st.w0, A.yTop, A.uz + A.nz * st.w0],
        [B.ux + B.nx * st.w0, B.yTop, B.uz + B.nz * st.w0],
        [B.ux + B.nx * st.w1, B.yTop, B.uz + B.nz * st.w1],
        [A.ux + A.nx * st.w1, A.yTop, A.uz + A.nz * st.w1],
        0, 1, 0,
        st.col.r, st.col.g, st.col.b
      );
    }

    // 2. Left & Right Overhanging Coping Fascia + Recessed Concrete Base Wall
    // Left (-N)
    pushOrientedQuad(
      pos, norm, col, null,
      [A.ux - A.nx * halfW, A.yCopBot, A.uz - A.nz * halfW],
      [B.ux - B.nx * halfW, B.yCopBot, B.uz - B.nz * halfW],
      [B.ux - B.nx * halfW, B.yTop, B.uz - B.nz * halfW],
      [A.ux - A.nx * halfW, A.yTop, A.uz - A.nz * halfW],
      -avgNx, 0, -avgNz,
      colCoping.r, colCoping.g, colCoping.b
    );
    pushOrientedQuad(
      pos, norm, col, null,
      [A.ux - A.nx * recessW, A.yBot, A.uz - A.nz * recessW],
      [B.ux - B.nx * recessW, B.yBot, B.uz - B.nz * recessW],
      [B.ux - B.nx * recessW, B.yCopBot, B.uz - B.nz * recessW],
      [A.ux - A.nx * recessW, A.yCopBot, A.uz - A.nz * recessW],
      -avgNx, 0, -avgNz,
      colSubWall.r, colSubWall.g, colSubWall.b
    );

    // Right (+N)
    pushOrientedQuad(
      pos, norm, col, null,
      [A.ux + A.nx * halfW, A.yTop, A.uz + A.nz * halfW],
      [B.ux + B.nx * halfW, B.yTop, B.uz + B.nz * halfW],
      [B.ux + B.nx * halfW, B.yCopBot, B.uz + B.nz * halfW],
      [A.ux + A.nx * halfW, A.yCopBot, A.uz + A.nz * halfW],
      avgNx, 0, avgNz,
      colCoping.r, colCoping.g, colCoping.b
    );
    pushOrientedQuad(
      pos, norm, col, null,
      [A.ux + A.nx * recessW, A.yCopBot, A.uz + A.nz * recessW],
      [B.ux + B.nx * recessW, B.yCopBot, B.uz + B.nz * recessW],
      [B.ux + B.nx * recessW, B.yBot, B.uz + B.nz * recessW],
      [A.ux + A.nx * recessW, A.yBot, A.uz + A.nz * recessW],
      avgNx, 0, avgNz,
      colSubWall.r, colSubWall.g, colSubWall.b
    );
  }

  // 3. End Caps & Platform-End Safety Fences (ホーム端安全柵)
  for (const [endR, sign] of [[rings[0], -1], [rings[rings.length - 1], +1]]) {
    pushOrientedQuad(
      pos, norm, col, null,
      [endR.ux - endR.nx * halfW, endR.yBot, endR.uz - endR.nz * halfW],
      [endR.ux + endR.nx * halfW, endR.yBot, endR.uz + endR.nz * halfW],
      [endR.ux + endR.nx * halfW, endR.yTop, endR.uz + endR.nz * halfW],
      [endR.ux - endR.nx * halfW, endR.yTop, endR.uz - endR.nz * halfW],
      endR.tx * sign, 0, endR.tz * sign,
      colCoping.r, colCoping.g, colCoping.b
    );
    // Low 1.1m safety barrier fence across platform end
    const d0 = sign < 0 ? 0.0005 : -0.0020;
    const d1 = sign < 0 ? 0.0020 : -0.0005;
    pushLocalBox(
      pos, norm, col,
      endR.ux, endR.uz, endR.tx, endR.tz, endR.nx, endR.nz,
      d0, d1, -halfW * 0.88, +halfW * 0.88,
      endR.yTop, endR.yTop + 0.011,
      colFence, true
    );
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.userData = { totalIndices: pos.length / 3 };
  return geo;
}

// ============================================================================
// 4. 8x8 KM SPATIAL CHUNK ACCUMULATOR FOR 3D RAILS, SWITCHES, CATENARY & SIGNALS
// ============================================================================

export class TrackDetailChunkSystem {
  constructor({ worldScale = 0.01, nightFactorUniform = null, chunkSize = CHUNK_SIZE_U } = {}) {
    this.chunkSize = chunkSize;
    this.worldScale = worldScale;
    this.chunks = new Map();
    this.isClearOfTracksFn = null;
    this.recordAudit = false;
    this.auditSupports = [];

    // Shared 1-compile materials across all configurable detail chunks
    this.railMaterial = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.28,
      metalness: 0.76
    });
    this.infraMaterial = new THREE.MeshLambertMaterial({
      vertexColors: true
    });
    this.signalGlowMaterial = new THREE.MeshBasicMaterial({
      vertexColors: true
    });
    this.wireMaterial = new THREE.LineBasicMaterial({
      color: 0x3b444d,
      transparent: true,
      opacity: 0.68
    });
    this._nightUniform = nightFactorUniform;
  }

  clear() {
    this.chunks.clear();
    this.auditSupports.length = 0;
  }

  _emitViaductCorbelIfNeeded(ch, fc, wInViaductFrame, halfSpanU, deckLeftW, deckRightW, yDeckTop, dHalfU = 0.0046) {
    if (fc.mode !== 'slab') return false;
    const sideW = wInViaductFrame < 0 ? deckLeftW : deckRightW;
    if (!Number.isFinite(sideW)) return false;
    const outerAbs = Math.abs(wInViaductFrame) + halfSpanU;
    if (outerAbs <= sideW + 0.0002) return false;
    const colCorbel = new THREE.Color(0xd2d9e0);
    const sign = wInViaductFrame < 0 ? -1 : 1;
    const innerAnchor = sign * Math.max(0.004, sideW - 0.009);
    const outerTip = wInViaductFrame + sign * (halfSpanU + 0.0028);
    const w0 = Math.min(innerAnchor, outerTip);
    const w1 = Math.max(innerAnchor, outerTip);
    pushLocalBox(
      ch.infraPos, ch.infraNorm, ch.infraCol,
      fc.ux, fc.uz, fc.tx, fc.tz, fc.nx, fc.nz,
      -dHalfU, +dHalfU, w0, w1,
      yDeckTop - 0.0145, yDeckTop + 0.0004,
      colCorbel, false
    );
    return true;
  }

  _getChunk(ux, uy, uz) {
    const cx = Math.floor(ux / this.chunkSize);
    const cz = Math.floor(uz / this.chunkSize);
    const key = packChunkKey(cx, cz);
    let ch = this.chunks.get(key);
    if (!ch) {
      ch = {
        cx,
        cz,
        minX: Infinity,
        maxX: -Infinity,
        minY: Infinity,
        maxY: -Infinity,
        minZ: Infinity,
        maxZ: -Infinity,
        railPos: [],
        railNorm: [],
        railCol: [],
        infraPos: [],
        infraNorm: [],
        infraCol: [],
        glowPos: [],
        glowNorm: [],
        glowCol: [],
        wireVerts: []
      };
      this.chunks.set(key, ch);
    }
    const pad = 0.8;
    if (ux - pad < ch.minX) ch.minX = ux - pad;
    if (ux + pad > ch.maxX) ch.maxX = ux + pad;
    if (uy - 0.1 < ch.minY) ch.minY = uy - 0.1;
    if (uy + 0.18 > ch.maxY) ch.maxY = uy + 0.18;
    if (uz - pad < ch.minZ) ch.minZ = uz - pad;
    if (uz + pad > ch.maxZ) ch.maxZ = uz + pad;
    return ch;
  }

  /**
   * Extrudes true 3D dual steel rails (bright metallic rail head + dark steel vertical webs)
   * and optional overhead catenary contact + parabolic messenger wires along a `TrackPath`.
   */
  addTrackPath3D(path) {
    const pts = path.samples;
    if (!pts || pts.length < 2) return;

    const isUrban = Boolean(path.isUrban);
    const isTram = Boolean(path.isTram);
    const electrify = path.electrified !== false;
    const lineId = path.lineId || null;
    const railYOff = path.railYOffset ?? (isUrban ? 0.0219 : 0.0221);
    const gaugeOff = isTram ? 0.0060 : isUrban ? 0.0069 : 0.00735;
    const railHalfW = isTram ? 0.00072 : 0.00084;
    const railH = isTram ? 0.0011 : 0.00165;

    const colHead = new THREE.Color(0xe0e7ef);
    const colWeb = new THREE.Color(0x3a3430);

    // 1. Extrude Left & Right 3D Steel Rails
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      if (a.mode === 'tunnel' || b.mode === 'tunnel') continue;

      const ch = this._getChunk((a.ux + b.ux) * 0.5, (a.uy + b.uy) * 0.5, (a.uz + b.uz) * 0.5);
      const yTopA = a.uy + railYOff;
      const yTopB = b.uy + railYOff;
      const yBotA = yTopA - railH;
      const yBotB = yTopB - railH;
      const avgNx = (a.nx + b.nx) * 0.5;
      const avgNz = (a.nz + b.nz) * 0.5;

      for (const side of [-1, 1]) {
        const wC = side * gaugeOff;
        const wL = wC - railHalfW;
        const wR = wC + railHalfW;

        const alx = a.ux + a.nx * wL, alz = a.uz + a.nz * wL;
        const arx = a.ux + a.nx * wR, arz = a.uz + a.nz * wR;
        const blx = b.ux + b.nx * wL, blz = b.uz + b.nz * wL;
        const brx = b.ux + b.nx * wR, brz = b.uz + b.nz * wR;

        // Polished silver-steel running head (+Y)
        pushOrientedQuad(
          ch.railPos, ch.railNorm, ch.railCol, null,
          [alx, yTopA, alz], [blx, yTopB, blz], [brx, yTopB, brz], [arx, yTopA, arz],
          0, 1, 0,
          colHead.r, colHead.g, colHead.b
        );
        // Outer & inner vertical steel rail webs (-N, +N)
        pushOrientedQuad(
          ch.railPos, ch.railNorm, ch.railCol, null,
          [alx, yBotA, alz], [blx, yBotB, blz], [blx, yTopB, blz], [alx, yTopA, alz],
          -avgNx, 0, -avgNz,
          colWeb.r, colWeb.g, colWeb.b
        );
        pushOrientedQuad(
          ch.railPos, ch.railNorm, ch.railCol, null,
          [arx, yTopA, arz], [brx, yTopB, brz], [brx, yBotB, brz], [arx, yBotA, arz],
          avgNx, 0, avgNz,
          colWeb.r, colWeb.g, colWeb.b
        );
      }
    }

    // 2. Overhead Contact Wire (トロリー線) + Parabolic Catenary Messenger Wire (吊架線) + Droppers
    if (electrify) {
      const contactH = isTram ? 0.0465 : 0.0500;
      const msgPeakH = isTram ? 0.0510 : 0.0574;
      const msgSagAmp = isTram ? 0.0020 : 0.0046;
      const spanPeriodM = 50.0;

      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i];
        const b = pts[i + 1];
        if (a.mode === 'tunnel' || b.mode === 'tunnel' || a.mode === 'tunnel_bed' || b.mode === 'tunnel_bed') continue;

        const segLenM = Math.max(0.5, Math.abs((b.distM ?? 0) - (a.distM ?? 0)));
        const subs = Math.max(1, Math.min(6, Math.ceil(segLenM / 15)));
        const ch = this._getChunk((a.ux + b.ux) * 0.5, (a.uy + b.uy) * 0.5 + 0.05, (a.uz + b.uz) * 0.5);
        const wv = ch.wireVerts;

        for (let s = 0; s < subs; s++) {
          const t0 = s / subs;
          const t1 = (s + 1) / subs;
          const x0 = a.ux + (b.ux - a.ux) * t0;
          const z0 = a.uz + (b.uz - a.uz) * t0;
          const y0 = a.uy + (b.uy - a.uy) * t0 + railYOff;
          const d0 = (a.distM ?? 0) + ((b.distM ?? 0) - (a.distM ?? 0)) * t0;

          const x1 = a.ux + (b.ux - a.ux) * t1;
          const z1 = a.uz + (b.uz - a.uz) * t1;
          const y1 = a.uy + (b.uy - a.uy) * t1 + railYOff;
          const d1 = (a.distM ?? 0) + ((b.distM ?? 0) - (a.distM ?? 0)) * t1;

          // Taut Contact Wire (skip subsegment if an adjacent elevated/branching track gauge intersects it)
          const cy0 = y0 + contactH;
          const cy1 = y1 + contactH;
          if (
            this.isClearOfTracksFn &&
            !this.isClearOfTracksFn((x0 + x1) * 0.5, (z0 + z1) * 0.5, 0.004, Math.min(cy0, cy1) - 0.002, Math.max(cy0, cy1) + 0.010, lineId)
          ) {
            continue;
          }
          wv.push(x0, cy0, z0, x1, cy1, z1);

          // Parabolic Messenger Wire (simple trolley on trams, compound catenary on heavy/urban rail)
          if (!isTram) {
            const u0 = ((d0 % spanPeriodM) + spanPeriodM) % spanPeriodM / spanPeriodM;
            const u1 = ((d1 % spanPeriodM) + spanPeriodM) % spanPeriodM / spanPeriodM;
            const sag0 = 4.0 * u0 * (1.0 - u0) * msgSagAmp;
            const sag1 = 4.0 * u1 * (1.0 - u1) * msgSagAmp;
            const my0 = y0 + msgPeakH - sag0;
            const my1 = y1 + msgPeakH - sag1;
            wv.push(x0, my0, z0, x1, my1, z1);

            // Vertical dropper wire near mid-subsegment
            const xm = (x0 + x1) * 0.5;
            const zm = (z0 + z1) * 0.5;
            wv.push(xm, (cy0 + cy1) * 0.5, zm, xm, (my0 + my1) * 0.5, zm);
          }
        }
      }
    }
  }

  /**
   * Adds authentic A-Train 9 Turnout Switch & Frog hardware (`分岐器`):
   * - Extended dark creosote timber turnout bearers (`長尺分岐まくらぎ`) spanning across straight & diverging tracks
   * - Cast-iron Electric Point Machine (`電気転轍機`) + tie rods beside the switch toe
   * - 3D Steel Check/Guard Rails (`護輪軌`) & Frog Wing Rails (`翼軌`) right at the geometric frog crossing!
   */
  addTurnoutHardware3D({
    sampleCenterFn,
    dStart,
    dEnd,
    laneStart,
    laneEnd,
    physSpacing,
    railYOffset = 0.0221,
    isUrban = false,
    lineId = null
  }) {
    const spanM = Math.abs(dEnd - dStart);
    if (spanM < 18 || Math.abs(laneEnd - laneStart) < 0.35) return;

    const dirSign = dEnd >= dStart ? 1 : -1;
    const branchSide = laneEnd >= laneStart ? 1 : -1;
    const gaugeOff = isUrban ? 0.0069 : 0.00735;
    const laneFn = u => {
      const sm = u * u * (3 - 2 * u);
      return laneStart + (laneEnd - laneStart) * sm;
    };

    // Find exact `uFrog` where diverging inner rail crosses straight inner rail: |Δlane| * physSpacing = 2 * gaugeOff
    const targetDeltaLane = Math.min(Math.abs(laneEnd - laneStart) * 0.88, (2.0 * gaugeOff) / Math.max(0.02, physSpacing));
    let uFrog = 0.42;
    for (let k = 1; k <= 32; k++) {
      const u = k / 32;
      if (Math.abs(laneFn(u) - laneStart) >= targetDeltaLane) {
        uFrog = u;
        break;
      }
    }

    const fToe = sampleCenterFn(dStart + dirSign * Math.min(8, spanM * 0.07));
    if (!fToe || fToe.mode === 'tunnel') return;
    const ch = this._getChunk(fToe.ux, fToe.uy, fToe.uz);

    const colTimber = new THREE.Color(0x47392f);
    const colMotor = new THREE.Color(0x6e7780);
    const colRod = new THREE.Color(0x282e34);
    const colTarget = new THREE.Color(0x2b72b8);
    const colGuardHead = new THREE.Color(0xd5dde6);
    const colGuardWeb = new THREE.Color(0x36312d);

    // 1. Extended Dark-Timber Turnout Bearers (長尺分岐まくらぎ) from switch toe through frog (u = 0.03 .. uFrog + 0.16)
    const uMaxBearer = Math.min(0.76, uFrog + 0.16);
    const bearerLenM = spanM * (uMaxBearer - 0.03);
    const bearerSteps = Math.max(6, Math.min(44, Math.floor(bearerLenM / 1.15)));
    const padOut = gaugeOff + 0.0052;

    for (let k = 0; k <= bearerSteps; k++) {
      const u = 0.03 + (uMaxBearer - 0.03) * (k / bearerSteps);
      const d = dStart + (dEnd - dStart) * u;
      const fc = sampleCenterFn(d);
      if (!fc || fc.mode === 'tunnel') continue;

      const lCur = laneFn(u);
      const wMin = Math.min(laneStart, lCur) * physSpacing - padOut;
      const wMax = Math.max(laneStart, lCur) * physSpacing + padOut;
      const yTop = fc.uy + railYOffset - 0.00112; // Cleanly above PC sleeper ribbons, strictly below 3D steel rails!
      const yBot = yTop - 0.00095;

      pushLocalBox(
        ch.infraPos, ch.infraNorm, ch.infraCol,
        fc.ux, fc.uz, fc.tx, fc.tz, fc.nx, fc.nz,
        -0.0015, +0.0015, wMin, wMax, yBot, yTop,
        colTimber, true
      );
    }

    // 2. Electric Switch Point Machine (電気転轍機) placed on the outer field side clear of train bodies
    const wStraight = laneStart * physSpacing;
    const outerSide = Math.abs(laneStart) > 0.12 ? Math.sign(laneStart) : -branchSide;
    const motorCenterW = wStraight + outerSide * (gaugeOff + 0.0185);
    const yBase = fToe.uy + railYOffset - 0.0026;
    const mUx = fToe.ux + fToe.nx * motorCenterW;
    const mUz = fToe.uz + fToe.nz * motorCenterW;
    const motorClear = !this.isClearOfTracksFn || (
      this.isClearOfTracksFn(mUx, mUz, 0.0102, yBase - 0.002, yBase + 0.0065, lineId) &&
      this.isClearOfTracksFn(mUx - fToe.tx * 0.005, mUz - fToe.tz * 0.005, 0.0090, yBase - 0.002, yBase + 0.0065, lineId) &&
      this.isClearOfTracksFn(mUx + fToe.tx * 0.005, mUz + fToe.tz * 0.005, 0.0090, yBase - 0.002, yBase + 0.0065, lineId)
    );
    if (motorClear) {
      pushLocalBox(
        ch.infraPos, ch.infraNorm, ch.infraCol,
        fToe.ux, fToe.uz, fToe.tx, fToe.tz, fToe.nx, fToe.nz,
        -0.0046, +0.0046, motorCenterW - 0.0028, motorCenterW + 0.0028,
        yBase, yBase + 0.0024,
        colMotor, true
      );
      const rodW0 = Math.min(wStraight - gaugeOff, motorCenterW);
      const rodW1 = Math.max(wStraight + gaugeOff, motorCenterW);
      pushLocalBox(
        ch.infraPos, ch.infraNorm, ch.infraCol,
        fToe.ux, fToe.uz, fToe.tx, fToe.tz, fToe.nx, fToe.nz,
        -0.0010, +0.0010, rodW0, rodW1,
        yBase + 0.0002, yBase + 0.0008,
        colRod, true
      );
      pushLocalBox(
        ch.infraPos, ch.infraNorm, ch.infraCol,
        fToe.ux, fToe.uz, fToe.tx, fToe.tz, fToe.nx, fToe.nz,
        -0.0013, +0.0013, motorCenterW + outerSide * 0.0016, motorCenterW + outerSide * 0.0032,
        yBase + 0.0024, yBase + 0.0032,
        colTarget, true
      );
    }

    // 3. 3D Steel Check/Guard Rails (護輪軌) & Frog Wing Rails (翼軌) at uFrog!
    const dFrog = dStart + (dEnd - dStart) * uFrog;
    const guardHalfLenM = 2.8;
    const fG0 = sampleCenterFn(dFrog - guardHalfLenM);
    const fG1 = sampleCenterFn(dFrog + guardHalfLenM);
    if (fG0 && fG1 && fG0.mode !== 'tunnel' && fG1.mode !== 'tunnel') {
      const lFrog = laneFn(uFrog);
      const yGTop0 = fG0.uy + railYOffset + 0.00015;
      const yGTop1 = fG1.uy + railYOffset + 0.00015;

      // Guard rail 1: tucked 0.22m inside straight outer stock rail
      const wOuterStraight = laneStart * physSpacing - branchSide * (gaugeOff - 0.0023);
      // Guard rail 2: tucked 0.22m inside diverging outer stock rail
      const wOuterBranch = lFrog * physSpacing + branchSide * (gaugeOff - 0.0023);
      // Frog point check bar right at rail intersection
      const wFrogCenter = laneStart * physSpacing + branchSide * gaugeOff;

      for (const wGuard of [wOuterStraight, wOuterBranch, wFrogCenter]) {
        const p0 = [fG0.ux + fG0.nx * wGuard, yGTop0 - 0.0007, fG0.uz + fG0.nz * wGuard];
        const p1 = [fG1.ux + fG1.nx * wGuard, yGTop1 - 0.0007, fG1.uz + fG1.nz * wGuard];
        pushStrut3D(ch.railPos, ch.railNorm, ch.railCol, p0, p1, fG0.nx, fG0.nz, 0.00058, 0.00075, colGuardHead);
        void colGuardWeb;
      }
    }
  }

  /**
   * Adds an A-Train 9 Multi-Track Open-Web Steel Lattice Catenary Portal Gantry (`トラス門型架線柱`)
   * or Single-Track Cantilever Mast (`片持ち架線柱`) at frame `fc`.
   */
  addCatenarySupport3D({
    fc,
    minLane,
    maxLane,
    activeLanes,
    physSpacing,
    railYOffset = 0.0221,
    deckYOffset = null,
    deckLeftW = null,
    deckRightW = null,
    lineId = null,
    extraMastClearU = 0.0215,
    poleSide = 1,
    isTram = false
  }) {
    if (!fc || fc.mode === 'tunnel' || fc.mode === 'truss_open') return;
    const ch = this._getChunk(fc.ux, fc.uy, fc.uz);

    const colMast = new THREE.Color(0x919aa3);
    const colBeam = new THREE.Color(0x7c858f);
    const colInsulator = new THREE.Color(0xe6ecf2);

    const yRail = fc.uy + railYOffset;
    const effDeckYOff = deckYOffset ?? (railYOffset <= 0.0220 ? 0.0172 : 0.0195);
    const yDeckTop = fc.uy + effDeckYOff;
    const yMastBot = fc.mode === 'slab'
      ? yDeckTop - 0.010
      : Math.min(yRail - 0.008, (fc.terrY ?? yRail) - 0.006);
    const contactH = isTram ? 0.0465 : 0.0500;

    const isSingleCantilever = Math.abs(maxLane - minLane) < 0.18 && (!activeLanes || activeLanes.length <= 1);

    if (isSingleCantilever) {
      // === Japanese Single-Track Cantilever Mast (片持ち架線柱) ===
      const laneW = minLane * physSpacing;
      const minClearOff = Math.max(extraMastClearU, isTram ? 0.0195 : 0.0245);
      const yMastTop = yRail + (isTram ? 0.055 : 0.066);
      const mastR = isTram ? 0.0014 : 0.0018;
      const sideOffFor = s => {
        const sideDeckW = s < 0 ? deckLeftW : deckRightW;
        if (fc.mode === 'slab' && Number.isFinite(sideDeckW)) {
          const edgeW = sideDeckW - mastR - 0.0018 - s * laneW;
          if (edgeW >= minClearOff) return edgeW;
        }
        return minClearOff;
      };
      let chosenSide = poleSide;
      let wMast = laneW + chosenSide * sideOffFor(chosenSide);
      if (this.isClearOfTracksFn) {
        const yArmLo = yRail + contactH - 0.0055;
        const yArmHi = yRail + (isTram ? 0.053 : 0.061);
        const tryPos = (s, extra) => {
          const wm = laneW + s * (sideOffFor(s) + extra);
          if (!this.isClearOfTracksFn(fc.ux + fc.nx * wm, fc.uz + fc.nz * wm, mastR + 0.0042, yMastBot, yMastTop, lineId)) {
            return null;
          }
          const wt = laneW - s * 0.0045;
          for (const t of [0.25, 0.5, 0.75, 1.0]) {
            const wa = wm + (wt - wm) * t;
            if (!this.isClearOfTracksFn(fc.ux + fc.nx * wa, fc.uz + fc.nz * wa, 0.0045, yArmLo, yArmHi, lineId)) {
              return null;
            }
          }
          return wm;
        };
        const cand = tryPos(poleSide, 0) ?? tryPos(-poleSide, 0) ?? tryPos(poleSide, 0.014) ?? tryPos(-poleSide, 0.014);
        if (cand === null) return;
        wMast = cand;
        chosenSide = wMast >= laneW ? 1 : -1;
      }

      const hasCorbel = this._emitViaductCorbelIfNeeded(ch, fc, wMast, mastR, deckLeftW, deckRightW, yDeckTop);
      if (this.recordAudit) {
        this.auditSupports.push({
          kind: 'cantilever', mode: fc.mode, ux: fc.ux, uz: fc.uz, w: wMast, halfW: mastR,
          deckSideW: wMast < 0 ? deckLeftW : deckRightW, hasCorbel, yBot: yMastBot, yDeckTop, lineId
        });
      }

      // Vertical tapered steel/concrete mast
      pushLocalBox(
        ch.infraPos, ch.infraNorm, ch.infraCol,
        fc.ux, fc.uz, fc.tx, fc.tz, fc.nx, fc.nz,
        -mastR, +mastR, wMast - mastR, wMast + mastR,
        yMastBot, yMastTop, colMast, true
      );

      // Horizontal registration arm & upper diagonal stay bracket reaching over track centerline
      const pArmMast = [fc.ux + fc.nx * wMast, yRail + contactH + 0.0022, fc.uz + fc.nz * wMast];
      const pTopMast = [fc.ux + fc.nx * wMast, yRail + (isTram ? 0.052 : 0.060), fc.uz + fc.nz * wMast];
      const wTip = laneW - chosenSide * 0.0045;
      const pTip = [fc.ux + fc.nx * wTip, yRail + contactH + 0.0016, fc.uz + fc.nz * wTip];
      const pMsg = [fc.ux + fc.nx * laneW, yRail + (isTram ? 0.050 : 0.0574), fc.uz + fc.nz * laneW];

      pushStrut3D(ch.infraPos, ch.infraNorm, ch.infraCol, pArmMast, pTip, fc.tx, fc.tz, 0.00085, 0.00085, colBeam);
      pushStrut3D(ch.infraPos, ch.infraNorm, ch.infraCol, pTopMast, pMsg, fc.tx, fc.tz, 0.00075, 0.00075, colBeam);
      pushStrut3D(ch.infraPos, ch.infraNorm, ch.infraCol, pMsg, pTip, fc.tx, fc.tz, 0.00065, 0.00065, colInsulator);
    } else {
      // === A-Train 9 Multi-Track Open-Web Steel Lattice Portal Gantry (トラス固定ビーム架線柱) ===
      const mastHalf = 0.0021;
      const clearOff = Math.max(extraMastClearU, isTram ? 0.0195 : 0.0245);
      const minGaugeWL = minLane * physSpacing - clearOff;
      const minGaugeWR = maxLane * physSpacing + clearOff;
      const baseWL = (fc.mode === 'slab' && Number.isFinite(deckLeftW))
        ? Math.min(minGaugeWL, -(deckLeftW - mastHalf - 0.0018))
        : minGaugeWL;
      const baseWR = (fc.mode === 'slab' && Number.isFinite(deckRightW))
        ? Math.max(minGaugeWR, +(deckRightW - mastHalf - 0.0018))
        : minGaugeWR;
      let wL = baseWL;
      let wR = baseWR;
      let yBeamLo = yRail + 0.0578;
      let yBeamHi = yRail + 0.0642;
      let yMastTop = yBeamHi + 0.0032;

      if (this.isClearOfTracksFn) {
        let placed = false;
        for (let liftStep = 0; liftStep <= 4; liftStep++) {
          const candBeamLo = yRail + 0.0578 + liftStep * 0.012;
          const candBeamHi = candBeamLo + 0.0064;
          const candMastTop = candBeamHi + 0.0032;

          let candWL = null;
          for (let step = 0; step <= 3; step++) {
            const cL = baseWL - step * 0.024;
            if (this.isClearOfTracksFn(fc.ux + fc.nx * cL, fc.uz + fc.nz * cL, mastHalf + 0.0042, yMastBot, candMastTop, lineId)) {
              candWL = cL;
              break;
            }
          }
          if (candWL === null) continue;

          let candWR = null;
          for (let step = 0; step <= 3; step++) {
            const cR = baseWR + step * 0.024;
            if (this.isClearOfTracksFn(fc.ux + fc.nx * cR, fc.uz + fc.nz * cR, mastHalf + 0.0042, yMastBot, candMastTop, lineId)) {
              candWR = cR;
              break;
            }
          }
          if (candWR === null) continue;

          // Verify horizontal lattice cross-beam clears all adjacent or slightly higher tracks across [candWL .. candWR]
          const beamSamples = Math.max(6, Math.ceil((candWR - candWL) / 0.014));
          let beamClear = true;
          for (let bs = 0; bs <= beamSamples; bs++) {
            const wb = candWL + ((candWR - candWL) * bs) / beamSamples;
            if (!this.isClearOfTracksFn(fc.ux + fc.nx * wb, fc.uz + fc.nz * wb, 0.0075, candBeamLo - 0.011, candBeamHi + 0.004, lineId)) {
              beamClear = false;
              break;
            }
          }
          if (beamClear) {
            wL = candWL;
            wR = candWR;
            yBeamLo = candBeamLo;
            yBeamHi = candBeamHi;
            yMastTop = candMastTop;
            placed = true;
            break;
          }
        }
        if (!placed) return;
      }

      // Left & Right Vertical Steel H-Masts (solidly landed on viaduct parapet or cantilevered concrete corbel)
      for (const wM of [wL, wR]) {
        const hasCorbel = this._emitViaductCorbelIfNeeded(ch, fc, wM, mastHalf, deckLeftW, deckRightW, yDeckTop);
        if (this.recordAudit) {
          this.auditSupports.push({
            kind: 'portal_mast', mode: fc.mode, ux: fc.ux, uz: fc.uz, w: wM, halfW: mastHalf,
            deckSideW: wM < 0 ? deckLeftW : deckRightW, hasCorbel, yBot: yMastBot, yDeckTop, lineId
          });
        }
        pushLocalBox(
          ch.infraPos, ch.infraNorm, ch.infraCol,
          fc.ux, fc.uz, fc.tx, fc.tz, fc.nx, fc.nz,
          -mastHalf, +mastHalf, wM - mastHalf, wM + mastHalf,
          yMastBot, yMastTop, colMast, true
        );
      }

      // Open-Web Double-Chord Lattice Cross-Beam (Top Chord + Bottom Chord + Warren Diagonal Webs!)
      const pLoL = [fc.ux + fc.nx * wL, yBeamLo, fc.uz + fc.nz * wL];
      const pLoR = [fc.ux + fc.nx * wR, yBeamLo, fc.uz + fc.nz * wR];
      const pHiL = [fc.ux + fc.nx * wL, yBeamHi, fc.uz + fc.nz * wL];
      const pHiR = [fc.ux + fc.nx * wR, yBeamHi, fc.uz + fc.nz * wR];

      pushStrut3D(ch.infraPos, ch.infraNorm, ch.infraCol, pLoL, pLoR, fc.tx, fc.tz, 0.0013, 0.0013, colBeam);
      pushStrut3D(ch.infraPos, ch.infraNorm, ch.infraCol, pHiL, pHiR, fc.tx, fc.tz, 0.0013, 0.0013, colBeam);

      const spanU = Math.max(0.02, wR - wL);
      const webPanels = Math.max(4, Math.min(18, Math.round(spanU / 0.022)));
      for (let k = 0; k < webPanels; k++) {
        const wa = wL + (spanU * k) / webPanels;
        const wb = wL + (spanU * (k + 1)) / webPanels;
        const loA = [fc.ux + fc.nx * wa, yBeamLo, fc.uz + fc.nz * wa];
        const hiA = [fc.ux + fc.nx * wa, yBeamHi, fc.uz + fc.nz * wa];
        const loB = [fc.ux + fc.nx * wb, yBeamLo, fc.uz + fc.nz * wb];
        const hiB = [fc.ux + fc.nx * wb, yBeamHi, fc.uz + fc.nz * wb];

        if (k > 0) {
          pushStrut3D(ch.infraPos, ch.infraNorm, ch.infraCol, loA, hiA, fc.tx, fc.tz, 0.00075, 0.00075, colBeam);
        }
        if (k % 2 === 0) {
          pushStrut3D(ch.infraPos, ch.infraNorm, ch.infraCol, loA, hiB, fc.tx, fc.tz, 0.00075, 0.00075, colBeam);
        } else {
          pushStrut3D(ch.infraPos, ch.infraNorm, ch.infraCol, hiA, loB, fc.tx, fc.tz, 0.00075, 0.00075, colBeam);
        }
      }

      // Drop ceramic insulators & steady registration arms over each active track centerline
      const lanes = activeLanes && activeLanes.length > 0 ? activeLanes : [minLane, maxLane];
      for (let li = 0; li < lanes.length; li++) {
        const lw = lanes[li] * physSpacing;
        if (lw < wL + 0.008 || lw > wR - 0.008) continue;
        const yDropBot = yRail + contactH + 0.0004;
        if (
          this.isClearOfTracksFn &&
          !this.isClearOfTracksFn(fc.ux + fc.nx * lw, fc.uz + fc.nz * lw, 0.005, yDropBot - 0.010, yBeamLo, lineId)
        ) {
          continue;
        }
        pushLocalBox(
          ch.infraPos, ch.infraNorm, ch.infraCol,
          fc.ux, fc.uz, fc.tx, fc.tz, fc.nx, fc.nz,
          -0.0009, +0.0009, lw - 0.0010, lw + 0.0010,
          yDropBot, yBeamLo,
          colInsulator, true
        );
      }
    }
  }

  /**
   * Adds a Japanese 3-Aspect Wayside Color-Light Railway Signal (`3灯式色灯信号機`)
   * with matte-black target hood, sun visors, white relay cabinet (`器具箱`), and
   * between-rail white ATS transponder (`ATS地上子`)!
   *
   * `travelDir`: `+1` (facing forward along `+T`) or `-1` (facing backward along `-T`).
   * `aspect`: `'green'` (`進行`), `'amber'` (`注意`), or `'red'` (`停止`).
   */
  addWaysideSignal3D({
    fc,
    trackLane,
    signalSideOffsetU,
    physSpacing,
    railYOffset = 0.0221,
    deckYOffset = null,
    deckLeftW = null,
    deckRightW = null,
    lineId = null,
    travelDir = 1,
    aspect = 'green'
  }) {
    if (!fc || fc.mode === 'tunnel' || fc.mode === 'truss_open') return;
    const ch = this._getChunk(fc.ux, fc.uy, fc.uz);

    const ftx = fc.tx * travelDir;
    const ftz = fc.tz * travelDir;
    const fnx = -ftz;
    const fnz = ftx;

    const trackW = trackLane * physSpacing * travelDir;
    let sigW = trackW + signalSideOffsetU; // Left shoulder in travel direction (-N in local forward frame)
    const yRail = fc.uy + railYOffset;
    const effDeckYOff = deckYOffset ?? (railYOffset <= 0.0220 ? 0.0172 : 0.0195);
    const yDeckTop = fc.uy + effDeckYOff;
    const yBot = fc.mode === 'slab'
      ? yDeckTop - 0.009
      : Math.min(yRail - 0.006, (fc.terrY ?? yRail) - 0.004);
    if (this.isClearOfTracksFn) {
      let clearSig = false;
      for (let step = 0; step <= 4; step++) {
        const candW = sigW + Math.sign(signalSideOffsetU || -1) * step * 0.012;
        const sx = fc.ux + fnx * candW;
        const sz = fc.uz + fnz * candW;
        if (
          this.isClearOfTracksFn(sx, sz, 0.0118, yBot, yRail + 0.049, lineId) &&
          this.isClearOfTracksFn(sx - ftx * 0.004, sz - ftz * 0.004, 0.0118, yBot, yRail + 0.049, lineId)
        ) {
          sigW = candW;
          clearSig = true;
          break;
        }
      }
      if (!clearSig) return;
    }

    const wViaduct = sigW * travelDir;
    const hasCorbel = this._emitViaductCorbelIfNeeded(ch, fc, wViaduct, 0.0034, deckLeftW, deckRightW, yDeckTop);
    if (this.recordAudit) {
      this.auditSupports.push({
        kind: 'signal', mode: fc.mode, ux: fc.ux, uz: fc.uz, w: wViaduct, halfW: 0.0034,
        deckSideW: wViaduct < 0 ? deckLeftW : deckRightW, hasCorbel, yBot, yDeckTop, lineId
      });
    }

    const colPost = new THREE.Color(0x9aa3ac);
    const colHood = new THREE.Color(0x1b2026);
    const colRelay = new THREE.Color(0xe3e8ed);
    const colBalise = new THREE.Color(0xedf2f7);
    const colLensOff = new THREE.Color(0x283038);
    const colGreen = new THREE.Color(0x1ce868);
    const colAmber = new THREE.Color(0xffb01f);
    const colRed = new THREE.Color(0xff382e);

    // 1. Signal mast + white wayside relay cabinet (器具箱)
    pushLocalBox(
      ch.infraPos, ch.infraNorm, ch.infraCol,
      fc.ux, fc.uz, ftx, ftz, fnx, fnz,
      -0.0011, +0.0011, sigW - 0.0011, sigW + 0.0011,
      yBot, yRail + 0.043,
      colPost, true
    );
    pushLocalBox(
      ch.infraPos, ch.infraNorm, ch.infraCol,
      fc.ux, fc.uz, ftx, ftz, fnx, fnz,
      -0.0048, -0.0014, sigW - 0.0032, sigW + 0.0032,
      yRail - 0.0012, yRail + 0.0095,
      colRelay, true
    );

    // 2. Matte-black 3-aspect signal head backplate & sun visor hood (facing approaching train, i.e. -ftx/-ftz!)
    const yHeadLo = yRail + 0.0315;
    const yHeadHi = yRail + 0.0465;
    pushLocalBox(
      ch.infraPos, ch.infraNorm, ch.infraCol,
      fc.ux, fc.uz, ftx, ftz, fnx, fnz,
      -0.0022, +0.0016, sigW - 0.0034, sigW + 0.0034,
      yHeadLo, yHeadHi,
      colHood, false
    );

    // 3. Three vertical signal lenses facing approaching driver (-ftx, -ftz)
    const lensYs = [yHeadHi - 0.0034, (yHeadLo + yHeadHi) * 0.5, yHeadLo + 0.0034]; // Top=Amber/Green, Mid=Red/Amber, Bot=Green
    const activeIdx = aspect === 'amber' ? 0 : aspect === 'red' ? 1 : 2;
    const activeCol = aspect === 'amber' ? colAmber : aspect === 'red' ? colRed : colGreen;

    for (let li = 0; li < 3; li++) {
      const ly = lensYs[li];
      const isLit = li === activeIdx;
      const lc = isLit ? activeCol : colLensOff;
      const targetPos = isLit ? ch.glowPos : ch.infraPos;
      const targetNorm = isLit ? ch.glowNorm : ch.infraNorm;
      const targetCol = isLit ? ch.glowCol : ch.infraCol;

      // Visor hood
      pushLocalBox(
        ch.infraPos, ch.infraNorm, ch.infraCol,
        fc.ux, fc.uz, ftx, ftz, fnx, fnz,
        -0.0042, -0.0020, sigW - 0.0017, sigW + 0.0017,
        ly + 0.0011, ly + 0.0019,
        colHood, true
      );
      // Glowing or unlit lens face
      pushLocalBox(
        targetPos, targetNorm, targetCol,
        fc.ux, fc.uz, ftx, ftz, fnx, fnz,
        -0.0029, -0.0021, sigW - 0.0014, sigW + 0.0014,
        ly - 0.0014, ly + 0.0014,
        lc, false
      );
    }

    // 4. White ATS Track Transponder (ATS地上子) mounted on sleepers between the two rails right at the signal frame!
    pushLocalBox(
      ch.infraPos, ch.infraNorm, ch.infraCol,
      fc.ux, fc.uz, ftx, ftz, fnx, fnz,
      -0.011, -0.003, trackW - 0.0024, trackW + 0.0024,
      yRail - 0.0015, yRail - 0.0005,
      colBalise, true
    );
  }

  /**
   * Adds an A-Train 9 Enclosed Overhead Station Pedestrian Footbridge (`跨線橋`, `Kosenkyo`)
   * spanning across multi-track platforms with ribbon windows & covered platform staircases!
   */
  addOverpassFootbridge3D({
    fc,
    leftPlatW,
    rightPlatW,
    railYOffset = 0.0221,
    platSurfaceLift = 0.0096
  }) {
    if (!fc || fc.mode === 'tunnel') return;
    const ch = this._getChunk(fc.ux, fc.uy + 0.06, fc.uz);

    const colWall = new THREE.Color(0xdbe1e7);
    const colRoof = new THREE.Color(0x97a2ad);
    const colTrim = new THREE.Color(0x6e7882);
    const colWindow = new THREE.Color(0x3a4d5e);

    const yRail = fc.uy + railYOffset;
    const yPlat = yRail + platSurfaceLift;
    const yBridgeBot = yRail + 0.0645; // Clears 5.0m contact wire & 6.38m catenary portals cleanly
    const yBridgeTop = yBridgeBot + 0.0290;
    const yRoofTop = yBridgeTop + 0.0045;
    const halfD = 0.0185; // 3.7m wide enclosed walkway

    const wMin = Math.min(leftPlatW, rightPlatW) - 0.008;
    const wMax = Math.max(leftPlatW, rightPlatW) + 0.008;

    // 1. Enclosed overhead corridor body + pitched/ribbed roof cap + dark ribbon windows
    pushLocalBox(
      ch.infraPos, ch.infraNorm, ch.infraCol,
      fc.ux, fc.uz, fc.tx, fc.tz, fc.nx, fc.nz,
      -halfD, +halfD, wMin, wMax,
      yBridgeBot, yBridgeTop,
      colWall, false
    );
    pushLocalBox(
      ch.infraPos, ch.infraNorm, ch.infraCol,
      fc.ux, fc.uz, fc.tx, fc.tz, fc.nx, fc.nz,
      -halfD * 1.12, +halfD * 1.12, wMin - 0.003, wMax + 0.003,
      yBridgeTop, yRoofTop,
      colRoof, false
    );
    // Horizontal ribbon windows along both longitudinal faces of the overpass
    pushLocalBox(
      ch.infraPos, ch.infraNorm, ch.infraCol,
      fc.ux, fc.uz, fc.tx, fc.tz, fc.nx, fc.nz,
      -halfD - 0.0008, +halfD + 0.0008, wMin + 0.008, wMax - 0.008,
      yBridgeBot + 0.0105, yBridgeBot + 0.0215,
      colWindow, true
    );

    // 2. Support legs & enclosed covered staircase wings descending onto Left & Right platforms
    for (const wPlat of [leftPlatW, rightPlatW]) {
      if (
        this.isClearOfTracksFn &&
        (!this.isClearOfTracksFn(fc.ux + fc.nx * wPlat, fc.uz + fc.nz * wPlat, 0.014, yPlat, yBridgeBot) ||
         !this.isClearOfTracksFn(fc.ux + fc.tx * 0.09 + fc.nx * wPlat, fc.uz + fc.tz * 0.09 + fc.nx * wPlat, 0.014, yPlat, yBridgeBot))
      ) {
        continue;
      }
      // Main support tower on platform
      pushLocalBox(
        ch.infraPos, ch.infraNorm, ch.infraCol,
        fc.ux, fc.uz, fc.tx, fc.tz, fc.nx, fc.nz,
        -halfD * 0.85, +halfD * 0.85, wPlat - 0.009, wPlat + 0.009,
        yPlat - 0.002, yBridgeBot + 0.001,
        colWall, true
      );
      // Sloped enclosed staircase housing extending +14m along the platform!
      const stairSteps = 4;
      for (let s = 0; s < stairSteps; s++) {
        const u0 = s / stairSteps;
        const u1 = (s + 1) / stairSteps;
        const d0 = halfD * 0.85 + u0 * 0.135;
        const d1 = halfD * 0.85 + u1 * 0.135;
        const yStepTop = yBridgeTop - u0 * (yBridgeBot - yPlat) * 0.82;
        const yStepBot = Math.max(yPlat - 0.001, yBridgeBot - u1 * (yBridgeBot - yPlat) * 1.02);
        pushLocalBox(
          ch.infraPos, ch.infraNorm, ch.infraCol,
          fc.ux, fc.uz, fc.tx, fc.tz, fc.nx, fc.nz,
          d0, d1, wPlat - 0.0082, wPlat + 0.0082,
          yStepBot, yStepTop,
          colWall, true
        );
        pushLocalBox(
          ch.infraPos, ch.infraNorm, ch.infraCol,
          fc.ux, fc.uz, fc.tx, fc.tz, fc.nx, fc.nz,
          d0 - 0.001, d1 + 0.001, wPlat - 0.0095, wPlat + 0.0095,
          yStepTop, yStepTop + 0.0032,
          colRoof, true
        );
      }
      void colTrim;
    }
  }

  /**
   * Finalizes all non-empty configurable spatial detail chunks into GPU BufferGeometries & Meshes,
   * mounting them into `parentGroup` and returning the chunk descriptor array for frustum + distance LOD culling.
   */
  finalizeIntoGroup(parentGroup) {
    const outChunks = [];

    for (const ch of this.chunks.values()) {
      if (!Number.isFinite(ch.minX)) continue;
      const hasRail = ch.railPos.length > 0;
      const hasInfra = ch.infraPos.length > 0;
      const hasGlow = ch.glowPos.length > 0;
      const hasWire = ch.wireVerts.length > 0;
      if (!hasRail && !hasInfra && !hasGlow && !hasWire) continue;

      const root = new THREE.Group();
      let railMesh = null;
      let infraMesh = null;
      let glowMesh = null;
      let wireMesh = null;

      if (hasRail) {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(ch.railPos, 3));
        g.setAttribute('normal', new THREE.Float32BufferAttribute(ch.railNorm, 3));
        g.setAttribute('color', new THREE.Float32BufferAttribute(ch.railCol, 3));
        railMesh = new THREE.Mesh(g, this.railMaterial);
        railMesh.frustumCulled = false;
        railMesh.userData.sharedMaterials = true;
        railMesh.renderOrder = 22;
        root.add(railMesh);
      }

      if (hasInfra) {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(ch.infraPos, 3));
        g.setAttribute('normal', new THREE.Float32BufferAttribute(ch.infraNorm, 3));
        g.setAttribute('color', new THREE.Float32BufferAttribute(ch.infraCol, 3));
        infraMesh = new THREE.Mesh(g, this.infraMaterial);
        infraMesh.frustumCulled = false;
        infraMesh.userData.sharedMaterials = true;
        infraMesh.renderOrder = 21;
        root.add(infraMesh);
      }

      if (hasGlow) {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(ch.glowPos, 3));
        g.setAttribute('normal', new THREE.Float32BufferAttribute(ch.glowNorm, 3));
        g.setAttribute('color', new THREE.Float32BufferAttribute(ch.glowCol, 3));
        glowMesh = new THREE.Mesh(g, this.signalGlowMaterial);
        glowMesh.frustumCulled = false;
        glowMesh.userData.sharedMaterials = true;
        glowMesh.renderOrder = 24;
        root.add(glowMesh);
      }

      if (hasWire) {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(ch.wireVerts, 3));
        wireMesh = new THREE.LineSegments(g, this.wireMaterial);
        wireMesh.frustumCulled = false;
        wireMesh.userData.sharedMaterials = true;
        wireMesh.renderOrder = 23;
        root.add(wireMesh);
      }

      const cxMid = (ch.minX + ch.maxX) * 0.5;
      const cyMid = (ch.minY + ch.maxY) * 0.5;
      const czMid = (ch.minZ + ch.maxZ) * 0.5;
      const dx = (ch.maxX - ch.minX) * 0.5;
      const dy = (ch.maxY - ch.minY) * 0.5;
      const dz = (ch.maxZ - ch.minZ) * 0.5;
      const horizRadius = Math.hypot(dx, dz);
      const sphere = new THREE.Sphere(
        new THREE.Vector3(cxMid, cyMid, czMid),
        Math.hypot(horizRadius, dy) + 1.5
      );

      parentGroup.add(root);
      outChunks.push({
        cx: ch.cx,
        cz: ch.cz,
        root,
        railMesh,
        infraMesh,
        glowMesh,
        wireMesh,
        sphere,
        horizRadius
      });

      // Release temporary JS build arrays immediately
      ch.railPos = ch.railNorm = ch.railCol = null;
      ch.infraPos = ch.infraNorm = ch.infraCol = null;
      ch.glowPos = ch.glowNorm = ch.glowCol = null;
      ch.wireVerts = null;
    }

    this.chunks.clear();
    return outChunks;
  }
}
