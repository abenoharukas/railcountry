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

function samplePalette(stops, val) {
  if (val <= stops[0][0]) return [...stops[0][1]];
  const last = stops[stops.length - 1];
  if (val >= last[0]) return [...last[1]];
  for (let i = 0; i < stops.length - 1; i++) {
    const [v0, c0] = stops[i];
    const [v1, c1] = stops[i + 1];
    if (val >= v0 && val <= v1) {
      const t = (val - v0) / (v1 - v0);
      return [
        lerp(c0[0], c1[0], t),
        lerp(c0[1], c1[1], t),
        lerp(c0[2], c1[2], t)
      ];
    }
  }
  return [...last[1]];
}

const SEA_STOPS = [
  [-160, [138, 184, 196]],
  [-70,  [152, 196, 206]],
  [-25,  [168, 208, 216]],
  [-6,   [184, 218, 224]],
  [0,    [194, 224, 229]]
];

// Lush countryside palette: fresh coastal meadows -> deeper green hills ->
// alpine scrub -> bare rock -> snow caps.
const LAND_STOPS = [
  [0,    [190, 212, 152]],
  [45,   [170, 202, 134]],
  [120,  [150, 189, 117]],
  [260,  [130, 171, 104]],
  [460,  [124, 153, 98]],
  [700,  [148, 152, 118]],
  [980,  [170, 163, 146]],
  [1320, [238, 238, 235]]
];

const SAND_RGB = [228, 219, 184];
const FOREST_RGB = [92, 138, 82];
const FOREST_HIGH_RGB = [78, 118, 82];

export function buildTopographicCanvas(terrain, urbanData = null, opts = {}) {
  const showContours = opts.showContours ?? true;

  // High-DPI 2500px+ cartographic canvas with bicubic smooth upsampling
  const scale = Math.max(5, Math.min(7, Math.round(2560 / terrain.cols)));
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
  const sunX = -0.62;
  const sunY = -0.62;
  const sunZ = 0.48;

  for (let py = 0; py < h; py++) {
    const yPrev = Math.max(0, py - 1);
    const yNext = Math.min(h - 1, py + 1);
    const worldZ = ((py + 0.5) / h - 0.5) * terrain.heightM;
    const dRow = Math.max(0, Math.min(dRows - 1, Math.floor((worldZ + halfHM) / dCellM)));

    for (let px = 0; px < w; px++) {
      const xPrev = Math.max(0, px - 1);
      const xNext = Math.min(w - 1, px + 1);
      const idx = py * w + px;
      const z = pixH[idx];

      const zL = pixH[py * w + xPrev];
      const zR = pixH[py * w + xNext];
      const zU = pixH[yPrev * w + px];
      const zD = pixH[yNext * w + px];

      const gradPx = Math.max(0.04, Math.hypot(zR - zL, zD - zU) * 0.5);
      // Signed pixel distance to 0m shoreline for silky anti-aliased coastlines
      const sdfCoastPx = z / gradPx;

      let seaRgb = null;
      let landRgb = null;

      if (sdfCoastPx < 1.25) {
        seaRgb = samplePalette(SEA_STOPS, Math.min(0, z));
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
        landRgb = samplePalette(LAND_STOPS, Math.max(0, z));
        // Sandy beach fringe along the shoreline
        if (z < 4.5) {
          const sand = 1.0 - smoothstep(1.2, 4.5, z);
          landRgb[0] = lerp(landRgb[0], SAND_RGB[0], sand);
          landRgb[1] = lerp(landRgb[1], SAND_RGB[1], sand);
          landRgb[2] = lerp(landRgb[2], SAND_RGB[2], sand);
        }
        const worldX = ((px + 0.5) / w - 0.5) * terrain.widthM;
        const dzdx = (zR - zL) / (2 * pixelSizeM);
        const dzdy = (zD - zU) / (2 * pixelSizeM);
        const slopeMag = Math.hypot(dzdx, dzdy);

        let maxUrban = 0;
        let inTodCore = 0;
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
              if (u > maxUrban) maxUrban = u;
              const todR = d.todRadiusM || 0;
              if (todR > 0 && dist <= todR * 1.06) {
                inTodCore = Math.max(inTodCore, 1.0 - dist / (todR * 1.06));
              }
            }
          }
        }

        // Sunlit patchwork agricultural farmland parcels across gentle lowland plains outside dense urban blocks!
        if (z > 1.2 && z < 98 && slopeMag < 0.055 && maxUrban < 0.55) {
          const elevFade = smoothstep(1.2, 4.5, z) * (1.0 - smoothstep(64, 98, z));
          const slopeFade = 1.0 - smoothstep(0.028, 0.055, slopeMag);
          const urbanClear = 1.0 - smoothstep(0.16, 0.52, maxUrban);
          const farmStrength = elevFade * slopeFade * urbanClear;

          if (farmStrength > 0.02) {
            // Gently warped & locally rotated agricultural parcel coordinates (~165m x 230m plots)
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

            // Deterministic per-parcel crop palette (paddy sage, golden wheat, meadow olive, loamy fallow)
            const hVal = Math.sin(iu * 127.1 + iv * 311.7) * 43758.5453;
            const cropRoll = hVal - Math.floor(hVal);
            let fR, fG, fB;
            if (cropRoll < 0.32) {
              // Fresh green rice paddy
              fR = 166; fG = 204; fB = 126;
            } else if (cropRoll < 0.56) {
              // Golden wheat / rapeseed field
              fR = 222; fG = 208; fB = 138;
            } else if (cropRoll < 0.80) {
              // Lush pasture / vegetable plot
              fR = 146; fG = 190; fB = 112;
            } else {
              // Warm loamy fallow parcel
              fR = 196; fG = 182; fB = 142;
            }

            // Subtle furrow stripe direction & delicate parcel bund/hedgerow edge
            const edgeDist = Math.min(fu, 1.0 - fu, fv, 1.0 - fv);
            const isBund = edgeDist < 0.032;
            if (isBund) {
              fR -= 13;
              fG -= 11;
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

        // Woodland canopy (same density field that scatters the 3D trees)
        if (forestDensity && maxUrban < 0.6) {
          const fd = forestDensity(worldX, worldZ, z) * (1.0 - smoothstep(0.1, 0.6, maxUrban));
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
          // Green neighborhood park lawns woven organically into suburban fabric
          const parkField =
            0.5 + 0.5 * Math.sin(worldX * 0.0048 + 0.9) * Math.cos(worldZ * 0.0052 - 0.6);
          const isParkPatch = inTodCore < 0.15 && parkField > 0.78;
          const uBlend = Math.min(0.90, maxUrban * 1.22);
          if (isParkPatch) {
            landRgb[0] = lerp(landRgb[0], 146, uBlend * 0.85);
            landRgb[1] = lerp(landRgb[1], 192, uBlend * 0.85);
            landRgb[2] = lerp(landRgb[2], 118, uBlend * 0.85);
          } else {
            landRgb[0] = lerp(landRgb[0], 228, uBlend);
            landRgb[1] = lerp(landRgb[1], 226, uBlend);
            landRgb[2] = lerp(landRgb[2], 216, uBlend);
          }
        }
        if (inTodCore > 0) {
          const cBlend = Math.min(0.72, 0.26 + inTodCore * 0.56);
          landRgb[0] = lerp(landRgb[0], 236, cBlend);
          landRgb[1] = lerp(landRgb[1], 226, cBlend);
          landRgb[2] = lerp(landRgb[2], 214, cBlend);
        }

        const nx = -dzdx * 1.6;
        const ny = -dzdy * 1.6;
        const nz = 1.0;
        const dot = (nx * sunX + ny * sunY + nz * sunZ) / Math.hypot(nx, ny, nz);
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

      let rgb;
      if (sdfCoastPx <= -1.25) {
        rgb = seaRgb;
      } else if (sdfCoastPx >= 1.25) {
        rgb = landRgb;
      } else {
        // Sub-pixel anti-aliased transition across 0m shoreline + crisp #689ec2 shoreline ink
        const landMix = smoothstep(-0.8, 0.8, sdfCoastPx);
        rgb = [
          lerp(seaRgb[0], landRgb[0], landMix),
          lerp(seaRgb[1], landRgb[1], landMix),
          lerp(seaRgb[2], landRgb[2], landMix)
        ];
        const strokeBell = Math.max(0, 1.0 - Math.abs(sdfCoastPx) / 0.95) * 0.65;
        rgb[0] = lerp(rgb[0], 104, strokeBell);
        rgb[1] = lerp(rgb[1], 158, strokeBell);
        rgb[2] = lerp(rgb[2], 194, strokeBell);
      }

      const p4 = idx * 4;
      data[p4] = rgb[0];
      data[p4 + 1] = rgb[1];
      data[p4 + 2] = rgb[2];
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
