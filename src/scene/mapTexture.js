// Clean 2D Digital Map Base Cartography (OSM / Apple Maps / OpenRailwayMap Style)
// Renders crisp ocean bathymetry, urban built-up landuse tint, soft stepped elevation
// hypsometric bands, subtle relief shading, and clean 100m/300m contour lines.

function lerp(a, b, t) {
  return a + (b - a) * t;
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

// Crisp digital map water blues
const SEA_STOPS = [
  [-160, [142, 191, 226]],
  [-70,  [158, 203, 234]],
  [-25,  [174, 214, 240]],
  [-6,   [190, 224, 245]],
  [0,    [202, 231, 248]]
];

// Clean 2D GIS / topographic map land tints
const LAND_STOPS = [
  [0,    [243, 240, 232]], // Coastal lowland ivory
  [45,   [236, 241, 228]], // Gentle plain
  [120,  [223, 235, 213]], // Low green hills
  [260,  [211, 227, 201]], // Forested hills
  [460,  [219, 225, 198]], // Mid mountain
  [700,  [227, 220, 197]], // High ridge warm buff
  [980,  [222, 213, 198]], // Alpine crest
  [1320, [238, 236, 232]]  // Summit
];

export function buildTopographicCanvas(terrain, urbanData = null, opts = {}) {
  const showContours = opts.showContours ?? true;

  // Target ~2200px width for razor-sharp 2D coastlines & contours
  const scale = Math.max(4, Math.min(6, Math.round(2200 / terrain.cols)));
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

  const sampleGridH = (gx, gy) => {
    const x0 = Math.max(0, Math.min(cols - 1, Math.floor(gx)));
    const y0 = Math.max(0, Math.min(rows - 1, Math.floor(gy)));
    const x1 = Math.min(cols - 1, x0 + 1);
    const y1 = Math.min(rows - 1, y0 + 1);
    const tx = Math.max(0, Math.min(1, gx - x0));
    const ty = Math.max(0, Math.min(1, gy - y0));
    const h00 = elev[y0 * cols + x0];
    const h10 = elev[y0 * cols + x1];
    const h01 = elev[y1 * cols + x0];
    const h11 = elev[y1 * cols + x1];
    return (h00 * (1 - tx) + h10 * tx) * (1 - ty) + (h01 * (1 - tx) + h11 * tx) * ty;
  };

  const pixH = new Float32Array(w * h);
  for (let py = 0; py < h; py++) {
    const gy = (py + 0.5) / scale - 0.5;
    const rowOff = py * w;
    for (let px = 0; px < w; px++) {
      const gx = (px + 0.5) / scale - 0.5;
      pixH[rowOff + px] = sampleGridH(gx, gy);
    }
  }

  // Precompute urban built-up tint lookup per pixel row/col if districts exist
  const districts = urbanData?.districts || [];
  const pixelSizeM = terrain.cellSizeM / scale;
  const sunX = -0.62;
  const sunY = -0.62;
  const sunZ = 0.48;

  for (let py = 0; py < h; py++) {
    const yPrev = Math.max(0, py - 1);
    const yNext = Math.min(h - 1, py + 1);
    const worldZ = ((py + 0.5) / h - 0.5) * terrain.heightM;

    for (let px = 0; px < w; px++) {
      const xPrev = Math.max(0, px - 1);
      const xNext = Math.min(w - 1, px + 1);
      const idx = py * w + px;
      const z = pixH[idx];

      const zL = pixH[py * w + xPrev];
      const zR = pixH[py * w + xNext];
      const zU = pixH[yPrev * w + px];
      const zD = pixH[yNext * w + px];

      let rgb;
      if (z < 0) {
        rgb = samplePalette(SEA_STOPS, z);

        if (showContours && z < -6) {
          const bathyStep = 30;
          const b0 = Math.floor(z / bathyStep);
          if (b0 !== Math.floor(zR / bathyStep) || b0 !== Math.floor(zD / bathyStep)) {
            rgb[0] = lerp(rgb[0], 112, 0.22);
            rgb[1] = lerp(rgb[1], 164, 0.22);
            rgb[2] = lerp(rgb[2], 204, 0.22);
          }
        }
      } else {
        rgb = samplePalette(LAND_STOPS, z);

        // Urban built-up zone warm neutral map tint + Japanese 400m Ekimae TOD Commercial Zone tint
        if (districts.length > 0 && z < 280) {
          const worldX = ((px + 0.5) / w - 0.5) * terrain.widthM;
          let maxUrban = 0;
          let inTodCore = 0;
          for (let di = 0; di < districts.length; di++) {
            const d = districts[di];
            const dx = worldX - d.x;
            const dz = worldZ - d.z;
            const dist2 = dx * dx + dz * dz;
            const r2 = d.radiusM * d.radiusM;
            if (dist2 < r2) {
              const dist = Math.sqrt(dist2);
              const u = 1.0 - dist / d.radiusM;
              if (u > maxUrban) maxUrban = u;
              const todR = d.todRadiusM || 400;
              if (dist <= todR * 1.08) {
                inTodCore = Math.max(inTodCore, 1.0 - dist / (todR * 1.08));
              }
            }
          }
          if (maxUrban > 0) {
            const uBlend = Math.min(0.84, maxUrban * 1.15);
            rgb[0] = lerp(rgb[0], 237, uBlend);
            rgb[1] = lerp(rgb[1], 233, uBlend);
            rgb[2] = lerp(rgb[2], 225, uBlend);
          }
          if (inTodCore > 0) {
            // Soft OSM/Zenrin commercial zone peach-sand tint inside 400m station core
            const cBlend = Math.min(0.65, 0.25 + inTodCore * 0.55);
            rgb[0] = lerp(rgb[0], 238, cBlend);
            rgb[1] = lerp(rgb[1], 221, cBlend);
            rgb[2] = lerp(rgb[2], 208, cBlend);
          }
        }

        // Subtle, clean 2D cartographic relief shading (gentle so map always stays bright & flat-looking)
        const dzdx = (zR - zL) / (2 * pixelSizeM);
        const dzdy = (zD - zU) / (2 * pixelSizeM);
        const nx = -dzdx * 1.6;
        const ny = -dzdy * 1.6;
        const nz = 1.0;
        const dot = (nx * sunX + ny * sunY + nz * sunZ) / Math.hypot(nx, ny, nz);
        const shade = Math.max(0.86, Math.min(1.07, 0.97 + (dot - 0.48) * 0.28));

        rgb[0] = Math.min(255, rgb[0] * shade);
        rgb[1] = Math.min(255, rgb[1] * shade);
        rgb[2] = Math.min(255, rgb[2] * shade);

        // Clean 80m minor & 240m major topographic contour lines
        if (showContours && z > 12) {
          const minorStep = 80;
          const majorStep = 240;
          const c0 = Math.floor(z / minorStep);
          const cR = Math.floor(zR / minorStep);
          const cD = Math.floor(zD / minorStep);
          if (c0 !== cR || c0 !== cD) {
            const level = Math.max(c0, cR, cD) * minorStep;
            const isMajor = level % majorStep === 0;
            const alpha = isMajor ? 0.30 : 0.13;
            rgb[0] = lerp(rgb[0], 138, alpha);
            rgb[1] = lerp(rgb[1], 128, alpha);
            rgb[2] = lerp(rgb[2], 108, alpha);
          }
        }
      }

      // Crisp 2D map coastline stroke (#679ec2)
      const isCoast =
        (z >= 0 && (zL < 0 || zR < 0 || zU < 0 || zD < 0)) ||
        (z < 0 && (zL >= 0 || zR >= 0 || zU >= 0 || zD >= 0));
      if (isCoast) {
        rgb[0] = 104;
        rgb[1] = 158;
        rgb[2] = 194;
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
  ctx.strokeStyle = 'rgba(85, 102, 114, 0.10)';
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
