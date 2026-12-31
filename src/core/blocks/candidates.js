/**
 * Pure building candidate generation extracted from urban.js (D01).
 * Zero Three.js / scene dependencies; preserves exact RNG call ordering.
 * Harbor piers (`_addHarborPiers`) intentionally stay on their independent path.
 */

export const BUILDING_PALETTES = Object.freeze({
  // CityRT Master Architectural Miniature Pigments:
  // Warm sun-washed paper, cream, oat, manilla, blush plaster, celadon mist & terracotta brick walls
  WALL_HISTORIC: Object.freeze([
    0xefe6d5, 0xe9d8bc, 0xe3cca8, 0xdfc09a, 0xe0b9a6, 0xd09b77, 0xc48466
  ]),
  WALL_JP_GLASS: Object.freeze([
    0xf0e9dc, 0xe8dfd0, 0xe2d5c1, 0xdccbb4, 0xd3dfe2, 0xd6dfd2, 0xdad1c3, 0xe7d8c5
  ]),
  WALL_JP_MANSION: Object.freeze([
    0xede3d2, 0xe6d6be, 0xdfd0ba, 0xd8c3a8, 0xe2c2af, 0xd1c5b5, 0xcabaa5, 0xe5d9c7
  ]),
  WALL_HOUSE: Object.freeze([
    0xefe7d8, 0xe9dcc6, 0xe2d2b8, 0xdcc7ab,
    0xe3c8b5, 0xd4decb, 0xd2dce2, 0xd8cbb9
  ]),
  // CityRT Varied Miniature Roof Palette: warm slate, terracotta, slate-blue, sage-olive, walnut-brown
  ROOF_TERRACOTTA: Object.freeze([0xcc785c, 0xc0573f, 0xb9674e, 0xd18266]),
  ROOF_COPPER: Object.freeze([0x6f8661, 0x5e7894, 0x5b746e, 0x7d5a45]),
  ROOF_SLATE: Object.freeze([0x5f6670, 0x545c66, 0x676f79, 0x4e555e, 0x59626c]),
  CROWN_MODERN: Object.freeze([0xd6cfc3, 0xcec6b9, 0xd9d2c6, 0xc7bfb2])
});

export function buildPlotId({ sourceKey = '', segIndex, slotIndex, side, rowIndex = 0 }) {
  const sideTag = side > 0 ? 'R' : 'L';
  const base = `seg${segIndex}_slot${slotIndex}_${sideTag}_r${rowIndex}`;
  return sourceKey ? `${sourceKey}_${base}` : base;
}

export function buildAnchorPlotId({ sourceKey = '', stationId, funcType, segIndex, tIndex, side }) {
  const sideTag = side > 0 ? 'R' : 'L';
  const base = `anchor_${stationId}_${funcType}_seg${segIndex}_t${tIndex}_${sideTag}`;
  return sourceKey ? `${sourceKey}_${base}` : base;
}

/**
 * Generates countryside farmsteads, TOD core towers/heritage quarters, and
 * dense low-rise residential neighborhoods along street segments.
 *
 * Explicit dependencies (no `this` binding):
 * - segments: street segments `{ x0, z0, x1, z1, isArterial }`
 * - terrain: `{ sampleElevationWorld(x, z), sampleRiverWorld(x, z) }`
 * - evaluateTodAtPoint: `(x, z) => null | { zone, prox, houseProgress, node }`
 * - canPlaceBuilding: `(bx, bz, w, d, padGapM, angle, meta?) => boolean`
 * - registerBuilding: `(building) => void`
 * - rng: `() => number` in [0, 1)
 * - sourceKey?: optional deterministic prefix for `plotId`
 * - onCandidate?: optional observer `(record) => void` (consumes 0 RNG)
 */
export function populateStrictTwoTierBuildings({
  segments,
  terrain,
  evaluateTodAtPoint,
  canPlaceBuilding,
  registerBuilding,
  rng,
  sourceKey = '',
  onCandidate = null
}) {
  if (!Array.isArray(segments)) throw new TypeError('segments must be an array');
  if (!terrain || typeof terrain.sampleElevationWorld !== 'function' || typeof terrain.sampleRiverWorld !== 'function') {
    throw new TypeError('terrain must provide sampleElevationWorld and sampleRiverWorld');
  }
  if (typeof evaluateTodAtPoint !== 'function') throw new TypeError('evaluateTodAtPoint must be a function');
  if (typeof canPlaceBuilding !== 'function') throw new TypeError('canPlaceBuilding must be a function');
  if (typeof registerBuilding !== 'function') throw new TypeError('registerBuilding must be a function');
  if (typeof rng !== 'function') throw new TypeError('rng must be a function');

  const PAL_WALL_HISTORIC = BUILDING_PALETTES.WALL_HISTORIC;
  const PAL_WALL_JP_GLASS = BUILDING_PALETTES.WALL_JP_GLASS;
  const PAL_WALL_JP_MANSION = BUILDING_PALETTES.WALL_JP_MANSION;
  const PAL_WALL_HOUSE = BUILDING_PALETTES.WALL_HOUSE;
  const PAL_ROOF_TERRACOTTA = BUILDING_PALETTES.ROOF_TERRACOTTA;
  const PAL_ROOF_COPPER = BUILDING_PALETTES.ROOF_COPPER;
  const PAL_ROOF_SLATE = BUILDING_PALETTES.ROOF_SLATE;
  const PAL_CROWN_MODERN = BUILDING_PALETTES.CROWN_MODERN;

  const pickEuroRoof = (preferPatina = false) => {
    const r = rng();
    if (preferPatina) {
      return r < 0.48
        ? PAL_ROOF_COPPER[Math.floor(rng() * PAL_ROOF_COPPER.length)]
        : r < 0.78
          ? PAL_ROOF_TERRACOTTA[Math.floor(rng() * PAL_ROOF_TERRACOTTA.length)]
          : PAL_ROOF_SLATE[Math.floor(rng() * PAL_ROOF_SLATE.length)];
    }
    if (r < 0.52) return PAL_ROOF_SLATE[Math.floor(rng() * PAL_ROOF_SLATE.length)];
    if (r < 0.80) return PAL_ROOF_TERRACOTTA[Math.floor(rng() * PAL_ROOF_TERRACOTTA.length)];
    return PAL_ROOF_COPPER[Math.floor(rng() * PAL_ROOF_COPPER.length)];
  };

  let attempted = 0;
  let placed = 0;
  let rejected = 0;

  for (let si = 0; si < segments.length; si++) {
    const seg = segments[si];
    const dx = seg.x1 - seg.x0;
    const dz = seg.z1 - seg.z0;
    const segLen = Math.hypot(dx, dz);
    if (segLen < 10) continue;

    const ux = dx / segLen;
    const uz = dz / segLen;
    const nx = -uz;
    const nz = ux;
    const segAngle = Math.atan2(ux, uz);
    const streetHalf = seg.isArterial ? 5.6 : 3.4;

    const midEval = evaluateTodAtPoint((seg.x0 + seg.x1) * 0.5, (seg.z0 + seg.z1) * 0.5);
    const plotStride = !midEval ? 22.0 : midEval.zone === 2 ? 23.5 : 10.4;
    const steps = Math.max(1, Math.floor(segLen / plotStride));

    for (let s = 0; s < steps; s++) {
      const t = (s + 0.5) / steps;
      const px = seg.x0 + dx * t;
      const pz = seg.z0 + dz * t;

      for (const side of [1, -1]) {
        const probeX = px + nx * side * (streetHalf + 8.5);
        const probeZ = pz + nz * side * (streetHalf + 8.5);
        const tod = evaluateTodAtPoint(probeX, probeZ);

        if (!tod) {
          // === COUNTRYSIDE & FARMLAND ROADSIDE FARMSTEADS / SMALL HAMLETS ===
          const hamletField =
            0.5 + 0.5 * Math.sin(probeX * 0.0055 + 1.1) * Math.cos(probeZ * 0.0058 - 0.8);
          const farmProb = hamletField > 0.70 ? 0.34 : hamletField > 0.52 ? 0.08 : 0.024;
          if (rng() > farmProb) continue;

          const sr = rng();
          const fShape =
            sr < 0.44 ? 'ikkodate_gable' :
            sr < 0.74 ? 'ikkodate_hip' :
            sr < 0.90 ? 'ikkodate_shed' : 'euro_row_gables';
          const fw = fShape === 'euro_row_gables' ? 10.8 + rng() * 2.5 : 7.0 + rng() * 2.4;
          const fd = 6.6 + rng() * 2.2;
          const fh = 5.5 + rng() * 2.4;
          const fOff = streetHalf + fd * 0.5 + 2.5;
          const fx = px + nx * side * fOff + (rng() - 0.5) * 1.2;
          const fz = pz + nz * side * fOff + (rng() - 0.5) * 1.2;
          const fElev = terrain.sampleElevationWorld(fx, fz);
          if (fElev < 1.8 || fElev > 98 || terrain.sampleRiverWorld(fx, fz) > 0.26) continue;
          const fAngle = fShape === 'euro_row_gables' ? segAngle : segAngle + (rng() < 0.5 ? 0 : Math.PI * 0.5);

          const plotId = buildPlotId({ sourceKey, segIndex: si, slotIndex: s, side, rowIndex: 0 });
          const meta = { plotId, segIndex: si, slotIndex: s, side, rowIndex: 0, zone: 0, scaleTry: 1.0 };
          attempted++;
          const ok = canPlaceBuilding(fx, fz, fw, fd, 2.2, fAngle, meta);
          if (onCandidate) {
            onCandidate({
              ...meta,
              x: fx,
              z: fz,
              y: fElev,
              w: fw,
              d: fd,
              h: fh,
              angle: fAngle,
              padGapM: 2.2,
              shape: fShape,
              category: 'house',
              accepted: Boolean(ok)
            });
          }
          if (ok) {
            const rr = rng();
            placed++;
            registerBuilding({
              x: fx,
              z: fz,
              y: fElev,
              w: fw,
              d: fd,
              h: fh,
              shape: fShape,
              angle: fAngle,
              colorHex: PAL_WALL_HOUSE[Math.floor(rng() * PAL_WALL_HOUSE.length)],
              roofColorHex:
                rr < 0.48
                  ? PAL_ROOF_SLATE[Math.floor(rng() * PAL_ROOF_SLATE.length)]
                  : rr < 0.80
                    ? PAL_ROOF_TERRACOTTA[Math.floor(rng() * PAL_ROOF_TERRACOTTA.length)]
                    : PAL_ROOF_COPPER[Math.floor(rng() * PAL_ROOF_COPPER.length)],
              category: 'house',
              isHighRise: false,
              plotId,
              segIndex: si,
              slotIndex: s,
              side,
              rowIndex: 0
            });
          } else {
            rejected++;
          }
          continue;
        }

        if (tod.zone === 2) {
          // === CITYRT FUTURISTIC + JAPANESE TOD CORE & HERITAGE QUARTERS (24 ARCHETYPES, <= 3:1 PROPORTIONS) ===
          const nd = tod.node;
          const maxStationH = nd.maxTowerH || 45;
          const ridership = nd.ridershipWan || 10;

          const redevWave =
            0.5 +
            0.5 * Math.sin(probeX * 0.026 + probeZ * 0.017) * Math.cos(probeX * 0.018 - probeZ * 0.025);
          const newEraProb = Math.min(0.68, (0.18 + 0.36 * tod.prox + 0.24 * redevWave) * Math.min(1.20, ridership / 19));
          const historicProb = Math.max(0.14, 0.34 - 0.14 * tod.prox - 0.12 * redevWave);
          const eraRoll = rng();
          const era = eraRoll < historicProb ? 0 : eraRoll < 1.0 - newEraProb ? 1 : 2;

          const shapeRoll = rng();
          let shape = 'euro_mansard';
          let w;
          let d;
          let h;
          let colorHex;
          let roofColorHex;
          let isLandmarkPeak = false;

          if (era === 0) {
            if (shapeRoll < 0.34) {
              shape = 'euro_row_gables';
              w = 16.5 + rng() * 6.5;
              d = 12.0 + rng() * 3.8;
            } else if (shapeRoll < 0.62) {
              shape = 'euro_mansard';
              w = 16.0 + rng() * 7.5;
              d = 13.5 + rng() * 5.0;
            } else if (shapeRoll < 0.82) {
              shape = 'euro_turret_corner';
              w = 16.5 + rng() * 6.5;
              d = 15.0 + rng() * 5.5;
            } else {
              shape = 'euro_courtyard';
              w = 20.0 + rng() * 7.5;
              d = 18.5 + rng() * 6.5;
            }
            h = 12.5 + rng() * Math.min(13.5, maxStationH * 0.30);
            colorHex = PAL_WALL_HISTORIC[Math.floor(rng() * PAL_WALL_HISTORIC.length)];
            roofColorHex = pickEuroRoof(shape === 'euro_turret_corner');
          } else if (era === 1) {
            // Mid-Rise CityRT Urban & Japanese Mansion Belt: Balcony Mansions, Rounded Terraces, Oval Ribbons & Stepped Blocks
            const distMod = 0.55 + 0.45 * Math.pow(tod.prox, 0.85);
            if (shapeRoll < 0.22) {
              shape = 'jp_balcony_mansion';
              w = 22.0 + rng() * 8.5;
              d = 16.5 + rng() * 4.5;
              colorHex = PAL_WALL_JP_MANSION[Math.floor(rng() * PAL_WALL_JP_MANSION.length)];
              roofColorHex = PAL_CROWN_MODERN[Math.floor(rng() * PAL_CROWN_MODERN.length)];
            } else if (shapeRoll < 0.36) {
              shape = 'fut_oval_ribbon';
              w = 20.5 + rng() * 7.5;
              d = 17.5 + rng() * 5.0;
              colorHex = PAL_WALL_JP_GLASS[Math.floor(rng() * PAL_WALL_JP_GLASS.length)];
              roofColorHex = PAL_CROWN_MODERN[Math.floor(rng() * PAL_CROWN_MODERN.length)];
            } else if (shapeRoll < 0.48) {
              shape = 'fut_rounded_terrace';
              w = 22.0 + rng() * 8.0;
              d = 19.5 + rng() * 6.0;
              colorHex = PAL_WALL_JP_GLASS[Math.floor(rng() * PAL_WALL_JP_GLASS.length)];
              roofColorHex = PAL_CROWN_MODERN[Math.floor(rng() * PAL_CROWN_MODERN.length)];
            } else if (shapeRoll < 0.60) {
              shape = 'jp_mansion_slab';
              w = 21.5 + rng() * 8.5;
              d = 16.5 + rng() * 4.5;
              colorHex = PAL_WALL_JP_MANSION[Math.floor(rng() * PAL_WALL_JP_MANSION.length)];
              roofColorHex = PAL_CROWN_MODERN[Math.floor(rng() * PAL_CROWN_MODERN.length)];
            } else if (shapeRoll < 0.72) {
              shape = 'jp_stepped_ribbon';
              w = 21.5 + rng() * 8.0;
              d = 18.0 + rng() * 5.5;
              colorHex = PAL_WALL_JP_GLASS[Math.floor(rng() * PAL_WALL_JP_GLASS.length)];
              roofColorHex = PAL_CROWN_MODERN[Math.floor(rng() * PAL_CROWN_MODERN.length)];
            } else if (shapeRoll < 0.82) {
              shape = 'metro_diagrid_glass';
              w = 20.0 + rng() * 7.5;
              d = 18.0 + rng() * 5.5;
              colorHex = PAL_WALL_JP_GLASS[Math.floor(rng() * PAL_WALL_JP_GLASS.length)];
              roofColorHex = PAL_CROWN_MODERN[Math.floor(rng() * PAL_CROWN_MODERN.length)];
            } else if (shapeRoll < 0.91) {
              shape = 'jp_slot_complex';
              w = 21.5 + rng() * 7.5;
              d = 18.0 + rng() * 5.5;
              colorHex = PAL_WALL_JP_MANSION[Math.floor(rng() * PAL_WALL_JP_MANSION.length)];
              roofColorHex = PAL_CROWN_MODERN[Math.floor(rng() * PAL_CROWN_MODERN.length)];
            } else {
              shape = 'jp_l_tower';
              w = 19.5 + rng() * 7.0;
              d = 18.0 + rng() * 6.0;
              colorHex = PAL_WALL_JP_GLASS[Math.floor(rng() * PAL_WALL_JP_GLASS.length)];
              roofColorHex = PAL_CROWN_MODERN[Math.floor(rng() * PAL_CROWN_MODERN.length)];
            }
            h = 17.5 + maxStationH * (0.24 + 0.28 * rng()) * distMod;
          } else {
            // High-Variety CityRT Futuristic & Modern TOD Core (All 16 Modern/Futuristic Typologies!)
            const distMod = 0.64 + 0.36 * Math.pow(tod.prox, 0.78);
            let isMansion = false;
            let ratioScale = 1.0;
            if (shapeRoll < 0.14) {
              shape = 'fut_rounded_terrace';
              w = 24.5 + rng() * 8.5;
              d = 21.5 + rng() * 7.0;
              ratioScale = 0.86;
            } else if (shapeRoll < 0.26) {
              shape = 'fut_oval_ribbon';
              w = 22.5 + rng() * 8.0;
              d = 19.5 + rng() * 6.5;
              ratioScale = 0.92;
            } else if (shapeRoll < 0.35) {
              shape = 'fut_aframe_atrium';
              w = 23.0 + rng() * 8.0;
              d = 20.0 + rng() * 6.5;
            } else if (shapeRoll < 0.43) {
              shape = 'jp_skybridge_portal';
              w = 25.0 + rng() * 8.5;
              d = 20.0 + rng() * 6.5;
            } else if (shapeRoll < 0.52) {
              shape = 'metro_diagrid_glass';
              w = 22.5 + rng() * 8.0;
              d = 20.0 + rng() * 6.5;
              ratioScale = 0.90;
            } else if (shapeRoll < 0.61) {
              shape = 'jp_balcony_mansion';
              w = 24.0 + rng() * 8.5;
              d = 18.0 + rng() * 5.0;
              isMansion = true;
              ratioScale = 0.90;
            } else if (shapeRoll < 0.69) {
              shape = 'jp_curtain_tower';
              w = 22.5 + rng() * 8.0;
              d = 20.0 + rng() * 7.0;
            } else if (shapeRoll < 0.77) {
              shape = 'jp_vert_fin_tower';
              w = 22.0 + rng() * 8.0;
              d = 20.0 + rng() * 7.0;
            } else if (shapeRoll < 0.84) {
              shape = 'jp_stepped_ribbon';
              w = 23.5 + rng() * 8.5;
              d = 20.5 + rng() * 7.0;
              isMansion = true;
              ratioScale = 0.90;
            } else if (shapeRoll < 0.90) {
              shape = 'jp_vert_blade_pair';
              w = 23.5 + rng() * 8.5;
              d = 20.0 + rng() * 7.0;
            } else if (shapeRoll < 0.95) {
              shape = rng() < 0.5 ? 'jp_twin_fins' : 'jp_slot_complex';
              w = 23.5 + rng() * 8.0;
              d = 20.0 + rng() * 6.5;
            } else {
              shape = rng() < 0.4 ? 'jp_chamfer_oct' : (rng() < 0.7 ? 'jp_l_tower' : 'jp_tower_mansion');
              w = 22.5 + rng() * 8.0;
              d = 20.5 + rng() * 6.5;
            }
            isLandmarkPeak = tod.prox > 0.65 && ridership >= 35 && rng() < 0.28;
            const minFoot = Math.min(w, d);
            const targetRatio = (isLandmarkPeak ? (2.15 + rng() * 0.62) : (1.55 + rng() * 0.68)) * ratioScale;
            h = Math.min(maxStationH * (0.60 + 0.38 * rng()) * distMod, minFoot * targetRatio);
            h = Math.max(20, h);
            colorHex = isMansion
              ? PAL_WALL_JP_MANSION[Math.floor(rng() * PAL_WALL_JP_MANSION.length)]
              : PAL_WALL_JP_GLASS[Math.floor(rng() * PAL_WALL_JP_GLASS.length)];
            roofColorHex = PAL_CROWN_MODERN[Math.floor(rng() * PAL_CROWN_MODERN.length)];
          }

          const plotId = buildPlotId({ sourceKey, segIndex: si, slotIndex: s, side, rowIndex: 0 });
          const category = era === 2 ? 'tod_tower' : 'commercial';
          let placedW = w;
          let placedD = d;
          let placedH = h;
          let fx = 0;
          let fz = 0;
          let elev = 0;
          let fits = false;
          for (const scaleTry of [1.0, 0.78]) {
            const tw = w * scaleTry;
            const td = d * scaleTry;
            const off = streetHalf + td * 0.5 + 2.2;
            const cxTry = px + nx * side * off;
            const czTry = pz + nz * side * off;
            const eTry = terrain.sampleElevationWorld(cxTry, czTry);
            if (eTry < 1.8 || terrain.sampleRiverWorld(cxTry, czTry) > 0.28) break;
            const meta = { plotId, segIndex: si, slotIndex: s, side, rowIndex: 0, zone: 2, scaleTry };
            attempted++;
            const ok = canPlaceBuilding(cxTry, czTry, tw, td, 1.3, segAngle, meta);
            if (onCandidate) {
              onCandidate({
                ...meta,
                x: cxTry,
                z: czTry,
                y: eTry,
                w: tw,
                d: td,
                h: h * scaleTry,
                angle: segAngle,
                padGapM: 1.3,
                shape,
                category,
                accepted: Boolean(ok)
              });
            }
            if (ok) {
              placedW = tw;
              placedD = td;
              placedH = h * scaleTry;
              fx = cxTry;
              fz = czTry;
              elev = eTry;
              fits = true;
              break;
            }
            rejected++;
          }
          if (!fits) continue;

          placed++;
          registerBuilding({
            x: fx,
            z: fz,
            y: elev,
            w: placedW,
            d: placedD,
            h: placedH,
            shape,
            angle: segAngle,
            colorHex,
            roofColorHex,
            category,
            isLandmarkPeak,
            isHighRise: placedH >= 26,
            plotId,
            segIndex: si,
            slotIndex: s,
            side,
            rowIndex: 0
          });
        } else {
          // === DENSE LOW-RISE RESIDENTIAL NEIGHBORHOODS & STATION VILLAGES (Warm CityRT Roofs & Plaster) ===
          const nd = tod.node;
          const distToSt = Math.hypot(probeX - nd.x, probeZ - nd.z);

          let keepProb;
          if (tod.houseProgress <= 0.74) {
            keepProb = 0.96 - tod.houseProgress * 0.08;
          } else {
            const fringeT = (tod.houseProgress - 0.74) / 0.26;
            const hamletField =
              0.5 + 0.5 * Math.sin(probeX * 0.021 + 1.3) * Math.cos(probeZ * 0.021 - 0.7);
            keepProb = Math.max(0.20, (0.88 - fringeT * 0.60) * (0.55 + 0.65 * hamletField));
          }
          if (rng() > keepProb) continue;

          const isVillageFront = nd.coreR === 0 && distToSt < 82 && rng() < 0.72;

          let shape = 'ikkodate_gable';
          let w;
          let d;
          let h;
          let roofHex;
          if (isVillageFront) {
            const sr = rng();
            if (sr < 0.45) {
              shape = 'euro_row_gables';
              w = 13.5 + rng() * 4.5;
              d = 8.8 + rng() * 2.4;
              roofHex = pickEuroRoof(false);
            } else if (sr < 0.75) {
              shape = 'jp_balcony_mansion';
              w = 14.0 + rng() * 4.5;
              d = 10.2 + rng() * 2.8;
              roofHex = PAL_CROWN_MODERN[0];
            } else {
              shape = 'euro_turret_corner';
              w = 11.2 + rng() * 3.2;
              d = 10.4 + rng() * 2.8;
              roofHex = pickEuroRoof(true);
            }
            h = 10.0 + rng() * 6.8;
          } else {
            const sr = rng();
            if (sr < 0.42) {
              shape = 'ikkodate_gable';
              w = 6.8 + rng() * 2.2;
              d = 6.5 + rng() * 2.0;
            } else if (sr < 0.72) {
              shape = 'ikkodate_hip';
              w = 6.8 + rng() * 2.2;
              d = 6.6 + rng() * 2.0;
            } else if (sr < 0.88) {
              shape = 'ikkodate_shed';
              w = 6.6 + rng() * 2.1;
              d = 6.4 + rng() * 1.9;
            } else {
              shape = 'euro_row_gables';
              w = 10.2 + rng() * 2.6;
              d = 6.6 + rng() * 1.8;
            }
            h = 5.6 + (1.0 - tod.houseProgress) * 1.8 + rng() * 2.0;
            const rr = rng();
            roofHex =
              rr < 0.52
                ? PAL_ROOF_SLATE[Math.floor(rng() * PAL_ROOF_SLATE.length)]
                : rr < 0.82
                  ? PAL_ROOF_TERRACOTTA[Math.floor(rng() * PAL_ROOF_TERRACOTTA.length)]
                  : PAL_ROOF_COPPER[Math.floor(rng() * PAL_ROOF_COPPER.length)];
          }

          const off = streetHalf + d * 0.5 + 2.15;
          const fx = px + nx * side * off + (rng() - 0.5) * 0.35;
          const fz = pz + nz * side * off + (rng() - 0.5) * 0.35;

          const elev = terrain.sampleElevationWorld(fx, fz);
          if (elev < 1.8 || terrain.sampleRiverWorld(fx, fz) > 0.28) continue;
          const hAngle1 = (shape === 'euro_row_gables' || shape === 'jp_balcony_mansion')
            ? segAngle
            : segAngle + (rng() < 0.5 ? 0 : Math.PI * 0.5) + (rng() - 0.5) * 0.05;

          const plotId1 = buildPlotId({ sourceKey, segIndex: si, slotIndex: s, side, rowIndex: 0 });
          const meta1 = { plotId: plotId1, segIndex: si, slotIndex: s, side, rowIndex: 0, zone: 1, scaleTry: 1.0 };
          attempted++;
          const ok1 = canPlaceBuilding(fx, fz, w, d, 0.9, hAngle1, meta1);
          if (onCandidate) {
            onCandidate({
              ...meta1,
              x: fx,
              z: fz,
              y: elev,
              w,
              d,
              h,
              angle: hAngle1,
              padGapM: 0.9,
              shape,
              category: 'house',
              accepted: Boolean(ok1)
            });
          }
          if (ok1) {
            const cHex = PAL_WALL_HOUSE[Math.floor(rng() * PAL_WALL_HOUSE.length)];
            placed++;
            registerBuilding({
              x: fx,
              z: fz,
              y: elev,
              w,
              d,
              h,
              shape,
              angle: hAngle1,
              colorHex: cHex,
              roofColorHex: roofHex,
              category: 'house',
              isHighRise: false,
              plotId: plotId1,
              segIndex: si,
              slotIndex: s,
              side,
              rowIndex: 0
            });
          } else {
            rejected++;
          }

          // Second inner-courtyard row
          if (!isVillageFront && tod.houseProgress < 0.82 && rng() < keepProb * 0.90) {
            const w2 = 6.5 + rng() * 2.0;
            const d2 = 6.3 + rng() * 1.9;
            const off2 = off + d * 0.5 + d2 * 0.5 + 2.7;
            const fx2 = px + nx * side * off2 + (rng() - 0.5) * 0.6;
            const fz2 = pz + nz * side * off2 + (rng() - 0.5) * 0.6;
            const tod2 = evaluateTodAtPoint(fx2, fz2);
            if (tod2 && tod2.zone === 1) {
              const elev2 = terrain.sampleElevationWorld(fx2, fz2);
              const hAngle2 = segAngle + (rng() < 0.5 ? 0 : Math.PI * 0.5) + (rng() - 0.5) * 0.06;
              if (elev2 >= 1.8 && terrain.sampleRiverWorld(fx2, fz2) <= 0.28) {
                const plotId2 = buildPlotId({ sourceKey, segIndex: si, slotIndex: s, side, rowIndex: 1 });
                const meta2 = { plotId: plotId2, segIndex: si, slotIndex: s, side, rowIndex: 1, zone: 1, scaleTry: 1.0 };
                attempted++;
                const ok2 = canPlaceBuilding(fx2, fz2, w2, d2, 0.9, hAngle2, meta2);
                if (onCandidate) {
                  onCandidate({
                    ...meta2,
                    x: fx2,
                    z: fz2,
                    y: elev2,
                    w: w2,
                    d: d2,
                    h: null,
                    angle: hAngle2,
                    padGapM: 0.9,
                    shape: null,
                    category: 'house',
                    accepted: Boolean(ok2)
                  });
                }
                if (ok2) {
                  const rr2 = rng();
                  const sr2 = rng();
                  const shape2 = sr2 < 0.46 ? 'ikkodate_gable' : sr2 < 0.80 ? 'ikkodate_hip' : 'ikkodate_shed';
                  placed++;
                  registerBuilding({
                    x: fx2,
                    z: fz2,
                    y: elev2,
                    w: w2,
                    d: d2,
                    h: 5.4 + rng() * 3.0,
                    shape: shape2,
                    angle: hAngle2,
                    colorHex: PAL_WALL_HOUSE[Math.floor(rng() * PAL_WALL_HOUSE.length)],
                    roofColorHex:
                      rr2 < 0.52
                        ? PAL_ROOF_SLATE[Math.floor(rng() * PAL_ROOF_SLATE.length)]
                        : rr2 < 0.82
                          ? PAL_ROOF_TERRACOTTA[Math.floor(rng() * PAL_ROOF_TERRACOTTA.length)]
                          : PAL_ROOF_COPPER[Math.floor(rng() * PAL_ROOF_COPPER.length)],
                    category: 'house',
                    isHighRise: false,
                    plotId: plotId2,
                    segIndex: si,
                    slotIndex: s,
                    side,
                    rowIndex: 1
                  });
                } else {
                  rejected++;
                }
              }
            }
          }
        }
      }
    }
  }

  return { attempted, placed, rejected };
}

/**
 * Places macro TOD core functional anchor buildings (commercial, office, hospital, fire, civic)
 * around a major station along surrounding city road segments.
 *
 * Explicit dependencies (no `this` binding):
 * - station: `{ id, x, z, populationWan }`
 * - citySegments: array of `{ x0, z0, x1, z1, isArterial }`
 * - todPois?: array to push placed POI descriptors into
 * - terrain: `{ sampleElevationWorld(x, z), sampleRiverWorld(x, z) }`
 * - canPlaceBuilding: `(bx, bz, w, d, padGapM, angle, meta?) => boolean`
 * - registerBuilding: `(building) => void`
 * - rng: `() => number` in [0, 1)
 * - sourceKey?: optional deterministic prefix for `plotId`
 * - onCandidate?: optional observer `(record) => void` (consumes 0 RNG)
 */
export function placeTodCoreFunctionalAnchors({
  station,
  citySegments,
  todPois = [],
  terrain,
  canPlaceBuilding,
  registerBuilding,
  rng,
  sourceKey = '',
  onCandidate = null
}) {
  if (!station || !Number.isFinite(station.x) || !Number.isFinite(station.z)) {
    throw new TypeError('station must provide finite x and z coordinates');
  }
  if (!Array.isArray(citySegments)) throw new TypeError('citySegments must be an array');
  if (!terrain || typeof terrain.sampleElevationWorld !== 'function' || typeof terrain.sampleRiverWorld !== 'function') {
    throw new TypeError('terrain must provide sampleElevationWorld and sampleRiverWorld');
  }
  if (typeof canPlaceBuilding !== 'function') throw new TypeError('canPlaceBuilding must be a function');
  if (typeof registerBuilding !== 'function') throw new TypeError('registerBuilding must be a function');
  if (typeof rng !== 'function') throw new TypeError('rng must be a function');

  const slots = [];
  for (let segIndex = 0; segIndex < citySegments.length; segIndex++) {
    const seg = citySegments[segIndex];
    const dx = seg.x1 - seg.x0;
    const dz = seg.z1 - seg.z0;
    const len = Math.hypot(dx, dz) || 1;
    if (len < 18) continue;
    const nx = -dz / len;
    const nz = dx / len;
    const angle = Math.atan2(dx, dz);
    const streetHalf = seg.isArterial ? 5.6 : 3.4;
    const tSamples = len >= 84 ? [0.28, 0.5, 0.72] : [0.5];
    for (let tIndex = 0; tIndex < tSamples.length; tIndex++) {
      const t = tSamples[tIndex];
      const mx = seg.x0 + dx * t;
      const mz = seg.z0 + dz * t;
      const dist = Math.hypot(mx - station.x, mz - station.z);
      if (dist < 62 || dist > 355) continue;
      for (const side of [1, -1]) {
        slots.push({
          mx,
          mz,
          nx: nx * side,
          nz: nz * side,
          streetHalf,
          r: dist,
          angle,
          score: rng() + (seg.isArterial ? 0.25 : 0),
          segIndex,
          tIndex,
          side
        });
      }
    }
  }

  const innerSlots = [...slots].sort((a, b) => a.r - b.r);
  const midTodSlots = [...slots].filter((s) => s.r >= 120 && s.r <= 340).sort((a, b) => b.score - a.score);

  let attempted = 0;
  let placed = 0;
  let rejected = 0;
  const placedPois = [];

  const placeFacility = (candidateList, spec) => {
    for (let slotOrder = 0; slotOrder < candidateList.length; slotOrder++) {
      const slot = candidateList[slotOrder];
      const offset = slot.streetHalf + spec.d * 0.5 + 2.8;
      const bx = slot.mx + slot.nx * offset;
      const bz = slot.mz + slot.nz * offset;
      const r = Math.hypot(bx - station.x, bz - station.z);
      if (r < 60 || r > 365) continue;
      const h = terrain.sampleElevationWorld(bx, bz);
      if (h <= 1.6 || terrain.sampleRiverWorld(bx, bz) >= 0.25) continue;

      const plotId = buildAnchorPlotId({
        sourceKey,
        stationId: station.id ?? 'station',
        funcType: spec.funcType,
        segIndex: slot.segIndex,
        tIndex: slot.tIndex,
        side: slot.side
      });
      const meta = {
        plotId,
        segIndex: slot.segIndex,
        slotIndex: slot.tIndex,
        side: slot.side,
        rowIndex: 0,
        zone: 'anchor',
        funcType: spec.funcType,
        stationId: station.id ?? null
      };
      attempted++;
      const ok = canPlaceBuilding(bx, bz, spec.w, spec.d, 2.5, slot.angle, meta);
      if (onCandidate) {
        onCandidate({
          ...meta,
          x: bx,
          z: bz,
          y: h,
          w: spec.w,
          d: spec.d,
          h: spec.h,
          angle: slot.angle,
          padGapM: 2.5,
          shape: spec.shape || 'euro_chateau',
          category: spec.funcType,
          accepted: Boolean(ok)
        });
      }
      if (!ok) {
        rejected++;
        continue;
      }

      placed++;
      registerBuilding({
        x: bx,
        z: bz,
        y: h,
        w: spec.w,
        d: spec.d,
        h: spec.h,
        shape: spec.shape || 'euro_chateau',
        angle: slot.angle,
        colorHex: spec.colorHex,
        roofColorHex: spec.roofColorHex,
        category: spec.funcType,
        isLandmarkPeak: Boolean(spec.isLandmarkPeak),
        isHighRise: spec.h >= 26,
        plotId,
        segIndex: slot.segIndex,
        slotIndex: slot.tIndex,
        side: slot.side,
        rowIndex: 0,
        stationId: station.id ?? null
      });

      const poi = {
        stationId: station.id,
        funcType: spec.funcType,
        label: spec.label,
        shortTag: spec.shortTag,
        x: bx,
        z: bz
      };
      todPois.push(poi);
      placedPois.push(poi);
      return true;
    }
    return false;
  };

  const pop = station.populationWan || 30;
  const scaleH = Math.min(1.18, Math.max(0.55, pop / 68));

  placeFacility(innerSlots, {
    funcType: 'commercial',
    label: '站前商业百货大厦',
    shortTag: '商业',
    shape: rng() < 0.55 ? 'fut_rounded_terrace' : 'metro_diagrid_glass',
    w: pop >= 55 ? 35 : 29,
    d: pop >= 55 ? 31 : 25,
    h: Math.round(48 * scaleH),
    colorHex: 0xf3ede0,
    roofColorHex: 0xd6cfc3
  });

  placeFacility(innerSlots, {
    funcType: 'office',
    label: '核心办公双子大厦',
    shortTag: '办公',
    shape: rng() < 0.45 ? 'jp_skybridge_portal' : (rng() < 0.75 ? 'fut_aframe_atrium' : 'jp_twin_fins'),
    w: pop >= 55 ? 36 : 30,
    d: pop >= 55 ? 30 : 25,
    h: Math.round(64 * scaleH),
    isLandmarkPeak: true,
    colorHex: 0xf0eee6,
    roofColorHex: 0xd6cfc3
  });

  placeFacility(midTodSlots.length ? midTodSlots : innerSlots, {
    funcType: 'hospital',
    label: '✚ 综合医院',
    shortTag: '✚医院',
    shape: rng() < 0.55 ? 'fut_oval_ribbon' : 'euro_courtyard',
    w: pop >= 55 ? 34 : 28,
    d: pop >= 55 ? 28 : 23,
    h: Math.round(28 * scaleH),
    colorHex: 0xf3ede0,
    roofColorHex: 0x5e7894
  });

  placeFacility(midTodSlots.length ? midTodSlots : innerSlots, {
    funcType: 'fire',
    label: '消防署',
    shortTag: '消防',
    shape: 'euro_turret_corner',
    w: 23,
    d: 20,
    h: 21,
    colorHex: 0xe8c4b4,
    roofColorHex: 0xc0573f
  });

  if (pop >= 32) {
    placeFacility(midTodSlots.length ? midTodSlots : innerSlots, {
      funcType: 'civic',
      label: '市役所',
      shortTag: '市政',
      shape: 'euro_chateau',
      w: 34,
      d: 28,
      h: Math.round(35 * scaleH),
      colorHex: 0xefe3c8,
      roofColorHex: 0x6f8661
    });
  }

  return { attempted, placed, rejected, pois: placedPois };
}
