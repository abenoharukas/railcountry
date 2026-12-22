// Clean 2D Digital Map Base Cartography (OSM / Apple Maps / OpenRailwayMap Style)
// Uses Bicubic Catmull-Rom elevation interpolation + analytical sub-pixel SDF coastline
// anti-aliasing so shorelines and contours remain silky smooth when zoomed in.

import { createForestField } from '../core/vegetation.js';

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(e0, e1, x) {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

function cubicHermite(p0, p1, p2, p3, t) {
  const a = -0.5 * p0 + 1.5 * p1 - 1.5 * p2 + 0.5 * p3;
  const b = p0 - 2.5 * p1 + 2.0 * p2 - 0.5 * p3;
  const c = -0.5 * p0 + 0.5 * p2;
  return ((a * t + b) * t + c) * t + p1;
}

function samplePaletteInto(stops, val, out) {
  if (val <= stops[0][0]) {
    const c = stops[0][1];
    out[0] = c[0]; out[1] = c[1]; out[2] = c[2];
    return;
  }
  const last = stops[stops.length - 1];
  if (val >= last[0]) {
    const c = last[1];
    out[0] = c[0]; out[1] = c[1]; out[2] = c[2];
    return;
  }
  for (let i = 0; i < stops.length - 1; i++) {
    const [v0, c0] = stops[i];
    const [v1, c1] = stops[i + 1];
    if (val >= v0 && val <= v1) {
      const t = (val - v0) / (v1 - v0);
      out[0] = lerp(c0[0], c1[0], t);
      out[1] = lerp(c0[1], c1[1], t);
      out[2] = lerp(c0[2], c1[2], t);
      return;
    }
  }
  const c = last[1];
  out[0] = c[0]; out[1] = c[1]; out[2] = c[2];
}

const SEA_STOPS = [
  [-160, [104, 152, 184]],
  [-70,  [118, 166, 196]],
  [-25,  [134, 179, 206]],
  [-6,   [154, 194, 214]],
  [0,    [172, 206, 220]]
];

// CityRT warm sunlit architectural miniature landscape palette:
// warm olive meadows (#9DB77A / #B8CB93) -> deeper sage hills (#7F9B61) ->
// alpine scrub -> warm limestone rock -> snow caps.
const LAND_STOPS = [
  [0,    [174, 198, 138]],
  [45,   [157, 184, 122]],
  [120,  [140, 169, 106]],
  [260,  [124, 153, 94]],
  [460,  [116, 141, 89]],
  [700,  [144, 147, 114]],
  [980,  [172, 163, 145]],
  [1320, [240, 238, 232]]
];

const SAND_RGB = [230, 211, 168];
const FOREST_RGB = [104, 136, 78];
const FOREST_HIGH_RGB = [88, 118, 74];

export function buildTopographicCanvas(terrain, urbanData = null, opts = {}) {
  const showContours = opts.showContours ?? true;

  // Crisp 2K cartographic canvas with bicubic smooth upsampling & zero per-pixel GC allocations
  const scale = Math.max(4, Math.min(5, Math.round(2000 / terrain.cols)));
  const w = terrain.cols * scale;
  const h = terrain.rows * scale;

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(w, h);
  const data = img.data;

  const cols = terrain.cols;
  const rows = terrain.rows;
  const elev = terrain.elevation;

  const getCell = (c, r) => {
    const cc = c < 0 ? 0 : c >= cols ? cols - 1 : c;
    const rr = r < 0 ? 0 : r >= rows ? rows - 1 : r;
    return elev[rr * cols + cc];
  };

  // Separable 2-pass Bicubic Catmull-Rom upsampling (fast & completely eliminates grid square facets!)
  const horiz = new Float32Array(w * rows);
  for (let r = 0; r < rows; r++) {
    const rOff = r * w;
    for (let px = 0; px < w; px++) {
      const gx = (px + 0.5) / scale - 0.5;
      const c1 = Math.floor(gx);
      const tx = gx - c1;
      horiz[rOff + px] = cubicHermite(
        getCell(c1 - 1, r),
        getCell(c1, r),
        getCell(c1 + 1, r),
        getCell(c1 + 2, r),
        tx
      );
    }
  }

  const getHoriz = (px, r) => {
    const rr = r < 0 ? 0 : r >= rows ? rows - 1 : r;
    return horiz[rr * w + px];
  };

  const pixH = new Float32Array(w * h);
  for (let py = 0; py < h; py++) {
    const gy = (py + 0.5) / scale - 0.5;
    const r1 = Math.floor(gy);
    const ty = gy - r1;
    const rowOff = py * w;
    for (let px = 0; px < w; px++) {
      pixH[rowOff + px] = cubicHermite(
        getHoriz(px, r1 - 1),
        getHoriz(px, r1),
        getHoriz(px, r1 + 1),
        getHoriz(px, r1 + 2),
        ty
      );
    }
  }

  const districts = urbanData?.districts || [];
  const forestDensity = urbanData?.forestSeed != null ? createForestField(urbanData.forestSeed) : null;
  // Bucket station catchment districts into a coarse 2.5km spatial grid for O(1) per-pixel lookup
  const dCellM = 2500;
  const dCols = Math.max(1, Math.ceil(terrain.widthM / dCellM));
  const dRows = Math.max(1, Math.ceil(terrain.heightM / dCellM));
  const dBuckets = Array.from({ length: dCols * dRows }, () => []);
  const halfWM = terrain.widthM * 0.5;
  const halfHM = terrain.heightM * 0.5;
  for (let di = 0; di < districts.length; di++) {
    const d = districts[di];
    const boundR = d.boundRadiusM || d.radiusM;
    const c0 = Math.max(0, Math.floor((d.x - boundR + halfWM) / dCellM));
    const c1 = Math.min(dCols - 1, Math.floor((d.x + boundR + halfWM) / dCellM));
    const r0 = Math.max(0, Math.floor((d.z - boundR + halfHM) / dCellM));
    const r1 = Math.min(dRows - 1, Math.floor((d.z + boundR + halfHM) / dCellM));
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        dBuckets[r * dCols + c].push(d);
      }
    }
  }

  const pixelSizeM = terrain.cellSizeM / scale;
  const invTwoPixelM = 1.0 / (2 * pixelSizeM);
  const sunX = -0.62;
  const sunY = -0.62;
  const sunZ = 0.48;

  // Precompute urban catchment & woodland canopy density on a 2x2 pixel grid (4x fewer polygon & noise evaluations!)
  const cw = (w >> 1) + 1;
  const ch = (h >> 1) + 1;
  const coarseUrban = new Float32Array(cw * ch);
  const coarseTod = new Float32Array(cw * ch);
  const coarseForest = forestDensity ? new Float32Array(cw * ch) : null;

  for (let cy = 0; cy < ch; cy++) {
    const py = Math.min(h - 1, cy << 1);
    const worldZ = ((py + 0.5) / h - 0.5) * terrain.heightM;
    const dRow = Math.max(0, Math.min(dRows - 1, Math.floor((worldZ + halfHM) / dCellM)));
    const rowOff = cy * cw;
    const pRowOff = py * w;
    for (let cx = 0; cx < cw; cx++) {
      const px = Math.min(w - 1, cx << 1);
      const z = pixH[pRowOff + px];
      if (z <= -1.5) continue;
      const worldX = ((px + 0.5) / w - 0.5) * terrain.widthM;

      let maxU = 0;
      let inCore = 0;
      if (districts.length > 0 && z < 340) {
        const dCol = Math.max(0, Math.min(dCols - 1, Math.floor((worldX + halfWM) / dCellM)));
        const cellDistricts = dBuckets[dRow * dCols + dCol];
        for (let di = 0; di < cellDistricts.length; di++) {
          const d = cellDistricts[di];
          const boundR = d.boundRadiusM || d.radiusM;
          const dx = worldX - d.x;
          const dz = worldZ - d.z;
          if (Math.abs(dx) > boundR || Math.abs(dz) > boundR) continue;
          let dist = 0;
          if (d.polyPlanes) {
            const planes = d.polyPlanes;
            for (let pi = 0; pi < planes.length; pi++) {
              const pl = planes[pi];
              const pd = (dx * pl.nx + dz * pl.nz) * pl.invH;
              if (pd > dist) {
                dist = pd;
                if (dist >= d.radiusM) break;
              }
            }
          } else {
            dist = Math.hypot(dx, dz);
          }
          if (dist < d.radiusM) {
            const u = 1.0 - dist / d.radiusM;
            if (u > maxU) maxU = u;
            const todR = d.todRadiusM || 0;
            if (todR > 0 && dist <= todR * 1.06) {
              const cVal = 1.0 - dist / (todR * 1.06);
              if (cVal > inCore) inCore = cVal;
            }
          }
        }
      }
      coarseUrban[rowOff + cx] = maxU;
      coarseTod[rowOff + cx] = inCore;
      if (coarseForest && maxU < 0.6) {
        coarseForest[rowOff + cx] = forestDensity(worldX, worldZ, z) * (1.0 - smoothstep(0.1, 0.6, maxU));
      }
    }
  }

  const seaRgb = new Float32Array(3);
  const landRgb = new Float32Array(3);

  for (let py = 0; py < h; py++) {
    const yPrev = py > 0 ? py - 1 : 0;
    const yNext = py < h - 1 ? py + 1 : h - 1;
    const worldZ = ((py + 0.5) / h - 0.5) * terrain.heightM;
    const cRowOff = (py >> 1) * cw;

    for (let px = 0; px < w; px++) {
      const xPrev = px > 0 ? px - 1 : 0;
      const xNext = px < w - 1 ? px + 1 : w - 1;
      const idx = py * w + px;
      const z = pixH[idx];

      const zL = pixH[py * w + xPrev];
      const zR = pixH[py * w + xNext];
      const zU = pixH[yPrev * w + px];
      const zD = pixH[yNext * w + px];

      const gx = (zR - zL) * 0.5;
      const gz = (zD - zU) * 0.5;
      const gradPx = Math.max(0.04, Math.sqrt(gx * gx + gz * gz));
      const sdfCoastPx = z / gradPx;

      if (sdfCoastPx < 1.25) {
        samplePaletteInto(SEA_STOPS, z < 0 ? z : 0, seaRgb);
        if (showContours && z < -6) {
          const bathyStep = 30;
          const b0 = Math.floor(z / bathyStep);
          if (b0 !== Math.floor(zR / bathyStep) || b0 !== Math.floor(zD / bathyStep)) {
            seaRgb[0] = lerp(seaRgb[0], 112, 0.20);
            seaRgb[1] = lerp(seaRgb[1], 164, 0.20);
            seaRgb[2] = lerp(seaRgb[2], 204, 0.20);
          }
        }
      }

      if (sdfCoastPx > -1.25) {
        samplePaletteInto(LAND_STOPS, z > 0 ? z : 0, landRgb);
        if (z < 4.5) {
          const sand = 1.0 - smoothstep(1.2, 4.5, z);
          landRgb[0] = lerp(landRgb[0], SAND_RGB[0], sand);
          landRgb[1] = lerp(landRgb[1], SAND_RGB[1], sand);
          landRgb[2] = lerp(landRgb[2], SAND_RGB[2], sand);
        }
        const worldX = ((px + 0.5) / w - 0.5) * terrain.widthM;
        const dzdx = (zR - zL) * invTwoPixelM;
        const dzdy = (zD - zU) * invTwoPixelM;
        const slopeMag = Math.sqrt(dzdx * dzdx + dzdy * dzdy);

        const cIdx = cRowOff + (px >> 1);
        const maxUrban = coarseUrban[cIdx];
        const inTodCore = coarseTod[cIdx];

        if (z > 1.2 && z < 98 && slopeMag < 0.055 && maxUrban < 0.55) {
          const elevFade = smoothstep(1.2, 4.5, z) * (1.0 - smoothstep(64, 98, z));
          const slopeFade = 1.0 - smoothstep(0.028, 0.055, slopeMag);
          const urbanClear = 1.0 - smoothstep(0.16, 0.52, maxUrban);
          const farmStrength = elevFade * slopeFade * urbanClear;

          if (farmStrength > 0.02) {
            const warpX = worldX + Math.sin(worldZ * 0.0011 + 0.7) * 58 + Math.cos(worldX * 0.0008) * 34;
            const warpZ = worldZ + Math.cos(worldX * 0.0010 - 0.4) * 58 + Math.sin(worldZ * 0.0009) * 34;
            const rotA = 0.28 + 0.22 * Math.sin(worldX * 0.00022 + worldZ * 0.00019);
            const ca = Math.cos(rotA);
            const sa = Math.sin(rotA);
            const uField = (warpX * ca - warpZ * sa) / 168.0;
            const vField = (warpX * sa + warpZ * ca) / 236.0;

            const iu = Math.floor(uField);
            const iv = Math.floor(vField);
            const fu = uField - iu;
            const fv = vField - iv;

            const hVal = Math.sin(iu * 127.1 + iv * 311.7) * 43758.5453;
            const cropRoll = hVal - Math.floor(hVal);
            let fR, fG, fB;
            if (cropRoll < 0.34) {
              fR = 158; fG = 188; fB = 118;
            } else if (cropRoll < 0.58) {
              fR = 216; fG = 198; fB = 134;
            } else if (cropRoll < 0.82) {
              fR = 140; fG = 174; fB = 104;
            } else {
              fR = 196; fG = 178; fB = 138;
            }

            const edgeDist = Math.min(fu, 1.0 - fu, fv, 1.0 - fv);
            if (edgeDist < 0.032) {
              fR -= 15;
              fG -= 13;
              fB -= 12;
            } else {
              const furrow = Math.sin((cropRoll < 0.5 ? uField : vField) * 36.0) * 2.2;
              fR += furrow;
              fG += furrow;
              fB += furrow * 0.8;
            }

            const mixAmt = farmStrength * 0.72;
            landRgb[0] = lerp(landRgb[0], fR, mixAmt);
            landRgb[1] = lerp(landRgb[1], fG, mixAmt);
            landRgb[2] = lerp(landRgb[2], fB, mixAmt);
          }
        }

        if (coarseForest && maxUrban < 0.6) {
          const fd = coarseForest[cIdx];
          if (fd > 0.02) {
            const hi = smoothstep(150, 520, z);
            const fR = lerp(FOREST_RGB[0], FOREST_HIGH_RGB[0], hi);
            const fG = lerp(FOREST_RGB[1], FOREST_HIGH_RGB[1], hi);
            const fB = lerp(FOREST_RGB[2], FOREST_HIGH_RGB[2], hi);
            const amt = fd * 0.82;
            landRgb[0] = lerp(landRgb[0], fR, amt);
            landRgb[1] = lerp(landRgb[1], fG, amt);
            landRgb[2] = lerp(landRgb[2], fB, amt);
          }
        }

        if (maxUrban > 0) {
          const parkField =
            0.5 + 0.5 * Math.sin(worldX * 0.0048 + 0.9) * Math.cos(worldZ * 0.0052 - 0.6);
          const gardenPatch =
            0.5 + 0.5 * Math.sin(worldX * 0.0175 - 0.4) * Math.cos(worldZ * 0.0182 + 1.1);
          const isParkPatch =
            (inTodCore < 0.18 && parkField > 0.72) ||
            (inTodCore < 0.55 && gardenPatch > 0.80);
          const uBlend = Math.min(0.92, maxUrban * 1.24);
          if (isParkPatch) {
            // CityRT warm pocket-park & courtyard lawn (#9DB77A)
            landRgb[0] = lerp(landRgb[0], 154, uBlend * 0.88);
            landRgb[1] = lerp(landRgb[1], 181, uBlend * 0.88);
            landRgb[2] = lerp(landRgb[2], 118, uBlend * 0.88);
          } else {
            // CityRT warm stone / oat sidewalk & block courtyard (#D4C9B6 -> #DDD2BF)
            const courtWarm = gardenPatch > 0.45 ? 1.0 : 0.0;
            landRgb[0] = lerp(landRgb[0], courtWarm ? 218 : 210, uBlend);
            landRgb[1] = lerp(landRgb[1], courtWarm ? 208 : 200, uBlend);
            landRgb[2] = lerp(landRgb[2], courtWarm ? 191 : 183, uBlend);
          }
        }
        if (inTodCore > 0) {
          const plazaCheck =
            0.5 + 0.5 * Math.sin(worldX * 0.024 + 0.5) * Math.cos(worldZ * 0.024 - 0.3);
          const isCoreLawn = plazaCheck > 0.78 && inTodCore < 0.75;
          const cBlend = Math.min(0.78, 0.28 + inTodCore * 0.54);
          if (isCoreLawn) {
            landRgb[0] = lerp(landRgb[0], 148, cBlend * 0.86);
            landRgb[1] = lerp(landRgb[1], 176, cBlend * 0.86);
            landRgb[2] = lerp(landRgb[2], 112, cBlend * 0.86);
          } else {
            landRgb[0] = lerp(landRgb[0], 216, cBlend);
            landRgb[1] = lerp(landRgb[1], 206, cBlend);
            landRgb[2] = lerp(landRgb[2], 189, cBlend);
          }
        }

        const nx = -dzdx * 1.6;
        const ny = -dzdy * 1.6;
        const dot = (nx * sunX + ny * sunY + sunZ) / Math.sqrt(nx * nx + ny * ny + 1.0);
        const shade = Math.max(0.86, Math.min(1.07, 0.97 + (dot - 0.48) * 0.28));

        landRgb[0] = Math.min(255, landRgb[0] * shade);
        landRgb[1] = Math.min(255, landRgb[1] * shade);
        landRgb[2] = Math.min(255, landRgb[2] * shade);

        if (showContours && z > 14) {
          const minorStep = 80;
          const majorStep = 240;
          const c0 = Math.floor(z / minorStep);
          const cR = Math.floor(zR / minorStep);
          const cD = Math.floor(zD / minorStep);
          if (c0 !== cR || c0 !== cD) {
            const level = Math.max(c0, cR, cD) * minorStep;
            const isMajor = level % majorStep === 0;
            const alpha = isMajor ? 0.28 : 0.12;
            landRgb[0] = lerp(landRgb[0], 138, alpha);
            landRgb[1] = lerp(landRgb[1], 128, alpha);
            landRgb[2] = lerp(landRgb[2], 108, alpha);
          }
        }
      }

      const p4 = idx * 4;
      if (sdfCoastPx <= -1.25) {
        data[p4] = seaRgb[0];
        data[p4 + 1] = seaRgb[1];
        data[p4 + 2] = seaRgb[2];
      } else if (sdfCoastPx >= 1.25) {
        data[p4] = landRgb[0];
        data[p4 + 1] = landRgb[1];
        data[p4 + 2] = landRgb[2];
      } else {
        const landMix = smoothstep(-0.8, 0.8, sdfCoastPx);
        const strokeBell = Math.max(0, 1.0 - Math.abs(sdfCoastPx) / 0.95) * 0.65;
        data[p4] = lerp(lerp(seaRgb[0], landRgb[0], landMix), 104, strokeBell);
        data[p4 + 1] = lerp(lerp(seaRgb[1], landRgb[1], landMix), 158, strokeBell);
        data[p4 + 2] = lerp(lerp(seaRgb[2], landRgb[2], landMix), 194, strokeBell);
      }
      data[p4 + 3] = 255;
    }
  }

  ctx.putImageData(img, 0, 0);

  // Subtle 10 km map coordinate grid
  ctx.save();
  const kmStep = terrain.widthKm >= 70 ? 10 : 5;
  ctx.strokeStyle = 'rgba(85, 102, 114, 0.09)';
  ctx.lineWidth = 1;
  for (let km = kmStep; km < terrain.widthKm; km += kmStep) {
    const x = (km / terrain.widthKm) * w;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();
  }
  for (let km = kmStep; km < terrain.heightKm; km += kmStep) {
    const y = (km / terrain.heightKm) * h;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }
  ctx.restore();

  return canvas;
}
