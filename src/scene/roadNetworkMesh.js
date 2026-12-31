import * as THREE from 'three';
import {
  TWO_PI,
  MAX_CORNER_FILLET_ANGLE,
  clamp,
  wrap2Pi,
  tierHalfWidthsM,
  planarizeRoadSegments
} from '../core/roads/planarize.js';

export { tierHalfWidthsM, planarizeRoadSegments };

/**
 * Watertight Non-Overlapping 3D Planar Road & Outward-Flared Bellmouth Intersection Mesh Builder
 * (`stroke-linejoin: round` concentric circular curb returns + strict star-monotonic hub polygons).
 *
 * Key Geometric Guarantees:
 *   1. Outward-Flared Bellmouths (`连接处比原道路更宽，绝不变窄`):
 *      Roads NEVER pinch narrower at bends or intersections. Every 2-arm bend uses true concentric
 *      circular annulus arcs (`lineJoin: round`, constant full carriageway & sidewalk width + apex widening),
 *      and every >=3-way intersection uses tangent outward circular curb-return fillets (`R_in = R_out + sw`)
 *      with straight full-width lead-ins so the intersection flares smoothly wider across corners.
 *   2. ZERO Curb Intrusion (`[ROAD_CURB_ACROSS_MOUTH] === 0`):
 *      Sidewalk geometry exists strictly outside `[+w, +W]` / `[-W, -w]` along segment flanks and
 *      around exterior corner curb returns — NEVER across any connected road mouth and NEVER under asphalt.
 *   3. ZERO Coplanar 3D Triangle Overlap (`[ROAD_3D_Z_FIGHT] === 0`):
 *      Sidewalk strips, trimmed segments, and dedicated intersection polygons form a single disjoint,
 *      edge-sharing 2D manifold draped onto a unified 3D elevation surface `evalRoadYFn(ux, uz)`.
 */
class MeshAccum {
  constructor() {
    this.pos = [];
    this.uv4 = [];
    this.idx = [];
  }

  pushVert(x, y, z, u, d, sLen, sTier) {
    const vi = this.pos.length / 3;
    this.pos.push(x, y, z);
    this.uv4.push(u, d, sLen, sTier);
    return vi;
  }

  pushTriUp(i0, i1, i2) {
    const p = this.pos;
    const ax = p[i0 * 3], az = p[i0 * 3 + 2];
    const bx = p[i1 * 3], bz = p[i1 * 3 + 2];
    const cx = p[i2 * 3], cz = p[i2 * 3 + 2];
    const crossY = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    if (Math.abs(crossY) < 1e-11) return;
    if (crossY > 0) {
      this.idx.push(i0, i1, i2);
    } else {
      this.idx.push(i0, i2, i1);
    }
  }

  pushQuadUp(i0, i1, i2, i3) {
    this.pushTriUp(i0, i1, i2);
    this.pushTriUp(i0, i2, i3);
  }

  toGeometry() {
    if (this.idx.length === 0) return null;
    const vCount = this.pos.length / 3;
    const posArr = new Float32Array(this.pos);
    const uvArr = new Float32Array(this.uv4);
    const normArr = new Float32Array(vCount * 3);
    for (let i = 1; i < normArr.length; i += 3) normArr[i] = 1.0;
    const idxArr = vCount > 65535 ? new Uint32Array(this.idx) : new Uint16Array(this.idx);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(normArr, 3));
    geo.setAttribute('aRoadUV', new THREE.BufferAttribute(uvArr, 4));
    geo.setIndex(new THREE.BufferAttribute(idxArr, 1));
    return geo;
  }
}

/**
 * Builds watertight, non-overlapping 3D road & outward-flared bellmouth intersection geometries.
 */
// Preserve the synchronous API for the audit and eager generation.
export function buildUnifiedPlanarRoadGeometries(options) {
  const task = buildRoadGeometrySteps(options);
  let step;
  do { step = task.next(); } while (!step.done);
  return step.value;
}

export function* buildRoadGeometrySteps({
  segments,
  clipBox = null,
  worldScale = 0.01,
  evalRoadYFn,
  isCutOutFn = null
}) {
  const { nodes, edges, edgeEndArm } = planarizeRoadSegments(segments, clipBox);
  const sidewalkAcc = new MeshAccum();
  const arterialAcc = new MeshAccum();
  const localAcc = new MeshAccum();

  if (edges.length === 0) {
    return { sidewalkGeo: null, arterialAsphaltGeo: null, localAsphaltGeo: null, graph: { nodes, edges } };
  }

  const inClip = (wx, wz) => {
    if (!clipBox) return true;
    return wx >= clipBox.minX && wx < clipBox.maxX && wz >= clipBox.minZ && wz < clipBox.maxZ;
  };

  const sampleU = (wx, wz) => {
    const ux = wx * worldScale;
    const uz = wz * worldScale;
    const uy = evalRoadYFn(ux, uz);
    return [ux, uy, uz];
  };

  // 2. Negotiate trim along each edge
  for (let i = 0; i < edges.length; i++) {
    if (i % 64 === 0) yield;
    const e = edges[i];
    if (!e.active) continue;
    const armU = edgeEndArm.get(`${e.id}:${e.u}`);
    const armV = edgeEndArm.get(`${e.id}:${e.v}`);
    if (!armU || !armV) continue;

    const maxBudget = Math.max(0, e.len - 0.25);
    if (armU.idealTrim + armV.idealTrim <= maxBudget) {
      armU.trim = armU.idealTrim;
      armV.trim = armV.idealTrim;
    } else if (armU.minMiterTrim + armV.minMiterTrim <= maxBudget) {
      const rem = maxBudget - (armU.minMiterTrim + armV.minMiterTrim);
      const extraU = Math.max(0, armU.idealTrim - armU.minMiterTrim);
      const extraV = Math.max(0, armV.idealTrim - armV.minMiterTrim);
      const extraSum = extraU + extraV;
      armU.trim = armU.minMiterTrim + (extraSum > 1e-4 ? rem * (extraU / extraSum) : 0);
      armV.trim = armV.minMiterTrim + (extraSum > 1e-4 ? rem * (extraV / extraSum) : 0);
    } else {
      const minSum = armU.minMiterTrim + armV.minMiterTrim;
      const sc = minSum > 1e-4 ? maxBudget / minSum : 0;
      armU.trim = armU.minMiterTrim * sc;
      armV.trim = armV.minMiterTrim * sc;
    }
  }

  // 3. Compute 100% FULL-WIDTH portal cross-sections (NEVER shrink `asphW` or `totalW`!)
  for (let ni = 0; ni < nodes.length; ni++) {
    if (ni % 64 === 0) yield;
    const nd = nodes[ni];
    if (!nd.active || !nd.sortedArms || nd.sortedArms.length === 0) continue;
    const sorted = nd.sortedArms;
    const k = sorted.length;

    if (k === 2 && sorted[0].miterShared) {
      const a0 = sorted[0];
      const a1 = sorted[1];
      let tx = a0.ux - a1.ux;
      let tz = a0.uz - a1.uz;
      const tl = Math.hypot(tx, tz) || 1;
      tx /= tl;
      tz /= tl;
      const mlx = -tz;
      const mlz = tx;
      const cosHalf = Math.max(0.85, Math.abs(mlx * a0.lx + mlz * a0.lz));
      const scale = 1.0 / cosHalf;
      const sign = (mlx * a0.lx + mlz * a0.lz) >= 0 ? 1 : -1;
      const bLx = mlx * sign;
      const bLz = mlz * sign;
      const wM = a0.asphW * scale;
      const WM = a0.totalW * scale;

      const pOuterL = [nd.x + bLx * WM, nd.z + bLz * WM];
      const pInnerL = [nd.x + bLx * wM, nd.z + bLz * wM];
      const pInnerR = [nd.x - bLx * wM, nd.z - bLz * wM];
      const pOuterR = [nd.x - bLx * WM, nd.z - bLz * WM];

      a0.px = nd.x; a0.pz = nd.z;
      a0.soL = pOuterL; a0.siL = pInnerL; a0.siR = pInnerR; a0.soR = pOuterR;

      a1.px = nd.x; a1.pz = nd.z;
      a1.soL = pOuterR; a1.siL = pInnerR; a1.siR = pInnerL; a1.soR = pOuterL;
      continue;
    }

    for (let i = 0; i < k; i++) {
      const arm = sorted[i];
      const px = nd.x + arm.ux * arm.trim;
      const pz = nd.z + arm.uz * arm.trim;
      arm.px = px;
      arm.pz = pz;
      arm.soR = [px - arm.lx * arm.totalW, pz - arm.lz * arm.totalW];
      arm.siR = [px - arm.lx * arm.asphW, pz - arm.lz * arm.asphW];
      arm.siL = [px + arm.lx * arm.asphW, pz + arm.lz * arm.asphW];
      arm.soL = [px + arm.lx * arm.totalW, pz + arm.lz * arm.totalW];
    }
  }

  // 4. Emit Trimmed Non-Overlapping Lateral-Strip Road Segments
  for (let i = 0; i < edges.length; i++) {
    if (i % 64 === 0) yield;
    const e = edges[i];
    if (!e.active) continue;
    const nu = nodes[e.u];
    const nv = nodes[e.v];
    const mxW = (nu.x + nv.x) * 0.5;
    const mzW = (nu.z + nv.z) * 0.5;
    if (!inClip(mxW, mzW)) continue;

    const armU = edgeEndArm.get(`${e.id}:${e.u}`);
    const armV = edgeEndArm.get(`${e.id}:${e.v}`);
    if (!armU || !armV) continue;

    const trimLen = e.len - armU.trim - armV.trim;
    if (trimLen < 0.12) continue;

    const asphAcc = e.tier >= 1.5 ? arterialAcc : localAcc;
    const hasJuncU = nu.sortedArms.length >= 3;
    const hasJuncV = nv.sortedArms.length >= 3;
    const signedLen = hasJuncU ? trimLen : -trimLen;
    const signedTier = hasJuncV ? e.tier : -e.tier;

    const startSoL = armU.soL, startSiL = armU.siL, startSiR = armU.siR, startSoR = armU.soR;
    const endSoL = armV.soR,   endSiL = armV.siR,   endSiR = armV.siL,   endSoR = armV.soL;

    const subs = Math.max(1, Math.min(18, Math.ceil(trimLen / 7.5)));
    let prevAsphL = -1, prevAsphR = -1;
    let prevSwLL_in = -1, prevSwLL_out = -1;
    let prevSwRR_in = -1, prevSwRR_out = -1;
    let prevCut = false;

    for (let s = 0; s <= subs; s++) {
      const t = s / subs;
      let pSoL, pSiL, pSiR, pSoR;
      if (s === 0) {
        pSoL = startSoL; pSiL = startSiL; pSiR = startSiR; pSoR = startSoR;
      } else if (s === subs) {
        pSoL = endSoL; pSiL = endSiL; pSiR = endSiR; pSoR = endSoR;
      } else {
        const cx = armU.px + armU.ux * (trimLen * t);
        const cz = armU.pz + armU.uz * (trimLen * t);
        pSoL = [cx + armU.lx * e.totalHalfW, cz + armU.lz * e.totalHalfW];
        pSiL = [cx + armU.lx * e.asphHalfW, cz + armU.lz * e.asphHalfW];
        pSiR = [cx - armU.lx * e.asphHalfW, cz - armU.lz * e.asphHalfW];
        pSoR = [cx - armU.lx * e.totalHalfW, cz - armU.lz * e.totalHalfW];
      }

      const dAlong = t * trimLen;
      const vSoL = sampleU(pSoL[0], pSoL[1]);
      const vSiL = sampleU(pSiL[0], pSiL[1]);
      const vSiR = sampleU(pSiR[0], pSiR[1]);
      const vSoR = sampleU(pSoR[0], pSoR[1]);

      const midX = (vSiL[0] + vSiR[0]) * 0.5;
      const midY = (vSiL[1] + vSiR[1]) * 0.5;
      const midZ = (vSiL[2] + vSiR[2]) * 0.5;
      const isCut = isCutOutFn ? isCutOutFn(midX, midY, midZ) : false;

      const curAsphL = asphAcc.pushVert(vSiL[0], vSiL[1], vSiL[2], +1.0, dAlong, signedLen, signedTier);
      const curAsphR = asphAcc.pushVert(vSiR[0], vSiR[1], vSiR[2], -1.0, dAlong, signedLen, signedTier);

      const curSwLL_in = sidewalkAcc.pushVert(vSiL[0], vSiL[1], vSiL[2], +0.76, dAlong, signedLen, signedTier);
      const curSwLL_out = sidewalkAcc.pushVert(vSoL[0], vSoL[1], vSoL[2], +1.00, dAlong, signedLen, signedTier);
      const curSwRR_in = sidewalkAcc.pushVert(vSiR[0], vSiR[1], vSiR[2], -0.76, dAlong, signedLen, signedTier);
      const curSwRR_out = sidewalkAcc.pushVert(vSoR[0], vSoR[1], vSoR[2], -1.00, dAlong, signedLen, signedTier);

      if (s > 0 && !isCut && !prevCut) {
        asphAcc.pushQuadUp(prevAsphR, prevAsphL, curAsphL, curAsphR);
        sidewalkAcc.pushQuadUp(prevSwLL_in, prevSwLL_out, curSwLL_out, curSwLL_in);
        sidewalkAcc.pushQuadUp(prevSwRR_out, prevSwRR_in, curSwRR_in, curSwRR_out);
      }

      prevAsphL = curAsphL; prevAsphR = curAsphR;
      prevSwLL_in = curSwLL_in; prevSwLL_out = curSwLL_out;
      prevSwRR_in = curSwRR_in; prevSwRR_out = curSwRR_out;
      prevCut = isCut;
    }
  }

  // 5. Emit Outward-Flared Bellmouth Intersections (deg >= 3), True Circular Round-Join Bends (deg == 2), & Dead-End Caps (deg == 1)
  for (let ni = 0; ni < nodes.length; ni++) {
    if (ni % 64 === 0) yield;
    const nd = nodes[ni];
    if (!nd.active || !nd.sortedArms || nd.sortedArms.length === 0) continue;
    if (!inClip(nd.x, nd.z)) continue;

    const centerU = sampleU(nd.x, nd.z);
    if (isCutOutFn && isCutOutFn(centerU[0], centerU[1], centerU[2])) continue;

    const sorted = nd.sortedArms;
    const k = sorted.length;
    const asphAcc = nd.maxTier >= 1.5 ? arterialAcc : localAcc;

    if (k === 1) {
      const arm = sorted[0];
      const STEPS = 6;
      const cAsph = asphAcc.pushVert(centerU[0], centerU[1], centerU[2], 0.0, 0.0, 0.0, 0.0);
      let prevIn = -1, prevSwIn = -1, prevSwOut = -1;
      for (let s = 0; s <= STEPS; s++) {
        const a = Math.PI * 0.5 + (s / STEPS) * Math.PI;
        const ca = Math.cos(a), sa = Math.sin(a);
        const dirX = arm.ux * ca + arm.lx * sa;
        const dirZ = arm.uz * ca + arm.lz * sa;
        const pIn = s === 0 ? arm.siL : s === STEPS ? arm.siR : [arm.px + dirX * arm.asphW, arm.pz + dirZ * arm.asphW];
        const pOut = s === 0 ? arm.soL : s === STEPS ? arm.soR : [arm.px + dirX * arm.totalW, arm.pz + dirZ * arm.totalW];
        const vIn = sampleU(pIn[0], pIn[1]);
        const vOut = sampleU(pOut[0], pOut[1]);

        const curIn = asphAcc.pushVert(vIn[0], vIn[1], vIn[2], 0.0, 0.0, 0.0, 0.0);
        const curSwIn = sidewalkAcc.pushVert(vIn[0], vIn[1], vIn[2], 0.76, 50.0, -50.0, -arm.edge.tier);
        const curSwOut = sidewalkAcc.pushVert(vOut[0], vOut[1], vOut[2], 1.00, 50.0, -50.0, -arm.edge.tier);

        if (s > 0) {
          asphAcc.pushTriUp(cAsph, prevIn, curIn);
          sidewalkAcc.pushQuadUp(prevSwIn, prevSwOut, curSwOut, curSwIn);
        }
        prevIn = curIn; prevSwIn = curSwIn; prevSwOut = curSwOut;
      }
    } else if (k === 2) {
      if (sorted[0].miterShared) continue;
      if (sorted[0].taperStraight) {
        const a0 = sorted[0], a1 = sorted[1];
        const tierT = Math.max(a0.edge.tier, a1.edge.tier);
        const v0_soL = sampleU(a0.soL[0], a0.soL[1]), v0_siL = sampleU(a0.siL[0], a0.siL[1]);
        const v0_siR = sampleU(a0.siR[0], a0.siR[1]), v0_soR = sampleU(a0.soR[0], a0.soR[1]);
        const v1_soR = sampleU(a1.soR[0], a1.soR[1]), v1_siR = sampleU(a1.siR[0], a1.siR[1]);
        const v1_siL = sampleU(a1.siL[0], a1.siL[1]), v1_soL = sampleU(a1.soL[0], a1.soL[1]);
        const c0L = asphAcc.pushVert(...v0_siL, 0, 0, 0, 0), c0R = asphAcc.pushVert(...v0_siR, 0, 0, 0, 0);
        const c1R = asphAcc.pushVert(...v1_siR, 0, 0, 0, 0), c1L = asphAcc.pushVert(...v1_siL, 0, 0, 0, 0);
        asphAcc.pushQuadUp(c0R, c0L, c1R, c1L);
        const s0Li = sidewalkAcc.pushVert(...v0_siL, +0.76, 50, -50, -tierT), s0Lo = sidewalkAcc.pushVert(...v0_soL, +1.00, 50, -50, -tierT);
        const s1Ri = sidewalkAcc.pushVert(...v1_siR, +0.76, 50, -50, -tierT), s1Ro = sidewalkAcc.pushVert(...v1_soR, +1.00, 50, -50, -tierT);
        sidewalkAcc.pushQuadUp(s0Li, s0Lo, s1Ro, s1Ri);
        const s0Ri = sidewalkAcc.pushVert(...v0_siR, -0.76, 50, -50, -tierT), s0Ro = sidewalkAcc.pushVert(...v0_soR, -1.00, 50, -50, -tierT);
        const s1Li = sidewalkAcc.pushVert(...v1_siL, -0.76, 50, -50, -tierT), s1Lo = sidewalkAcc.pushVert(...v1_soL, -1.00, 50, -50, -tierT);
        sidewalkAcc.pushQuadUp(s0Ro, s0Ri, s1Li, s1Lo);
        continue;
      }
      // === TRUE VERTEX-CENTERED SVG `stroke-linejoin="round"` BEND CONNECTOR ===
      // Inner (concave) edges meet at exact miter point `M_in`; outer (reflex) edges continue straight
      // to vertex perpendiculars at `nd` (`d = 0`), then sweep a circular arc centered directly at `nd`.
      const dAng01 = wrap2Pi(sorted[1].ang - sorted[0].ang);
      const aIn = dAng01 <= Math.PI ? sorted[0] : sorted[1];
      const aOut = dAng01 <= Math.PI ? sorted[1] : sorted[0];
      const insideGap = clamp(wrap2Pi(aOut.ang - aIn.ang), 0.24, Math.PI - 0.14);
      const turnAngle = Math.max(0.14, Math.PI - insideGap);
      const sinG = Math.sin(insideGap);
      const cosG = Math.cos(insideGap);
      const tierBend = Math.max(aIn.edge.tier, aOut.edge.tier);

      const rawInAsph = Math.max(0, (aOut.asphW + aIn.asphW * cosG) / sinG);
      const rawOutAsph = Math.max(0, (aIn.asphW + aOut.asphW * cosG) / sinG);
      const rawInTot = Math.max(0, (aOut.totalW + aIn.totalW * cosG) / sinG);
      const rawOutTot = Math.max(0, (aIn.totalW + aOut.totalW * cosG) / sinG);

      const tInA = Math.min(aIn.trim, rawInAsph);
      const tOutA = Math.min(aOut.trim, rawOutAsph);
      const tInT = Math.min(aIn.trim, rawInTot);
      const tOutT = Math.min(aOut.trim, rawOutTot);

      // Exact inner miter corners (asphalt & sidewalk outer edge)
      const pMiterAsph = [
        0.5 * ((nd.x + aIn.ux * tInA + aIn.lx * aIn.asphW) + (nd.x + aOut.ux * tOutA - aOut.lx * aOut.asphW)),
        0.5 * ((nd.z + aIn.uz * tInA + aIn.lz * aIn.asphW) + (nd.z + aOut.uz * tOutA - aOut.lz * aOut.asphW))
      ];
      const pMiterTot = [
        0.5 * ((nd.x + aIn.ux * tInT + aIn.lx * aIn.totalW) + (nd.x + aOut.ux * tOutT - aOut.lx * aOut.totalW)),
        0.5 * ((nd.z + aIn.uz * tInT + aIn.lz * aIn.totalW) + (nd.z + aOut.uz * tOutT - aOut.lz * aOut.totalW))
      ];

      // Outer edge points at vertex perpendiculars (`d = 0`)
      const pOut0_aIn_asph  = [nd.x - aIn.lx * aIn.asphW,   nd.z - aIn.lz * aIn.asphW];
      const pOut0_aIn_tot   = [nd.x - aIn.lx * aIn.totalW,  nd.z - aIn.lz * aIn.totalW];
      const pOut0_aOut_asph = [nd.x + aOut.lx * aOut.asphW, nd.z + aOut.lz * aOut.asphW];
      const pOut0_aOut_tot  = [nd.x + aOut.lx * aOut.totalW,nd.z + aOut.lz * aOut.totalW];

      // Outer edge points at `tInA` / `tOutA`
      const pOut_tInA  = [nd.x + aIn.ux * tInA - aIn.lx * aIn.asphW,    nd.z + aIn.uz * tInA - aIn.lz * aIn.asphW];
      const pOut_tOutA = [nd.x + aOut.ux * tOutA + aOut.lx * aOut.asphW, nd.z + aOut.uz * tOutA + aOut.lz * aOut.asphW];

      // Inner asphalt curb points at `tInT` / `tOutT`
      const pIn_tInT_asph  = [nd.x + aIn.ux * tInT + aIn.lx * aIn.asphW,   nd.z + aIn.uz * tInT + aIn.lz * aIn.asphW];
      const pIn_tOutT_asph = [nd.x + aOut.ux * tOutT - aOut.lx * aOut.asphW, nd.z + aOut.uz * tOutT - aOut.lz * aOut.asphW];

      const vC = centerU;
      const vMiterA = sampleU(pMiterAsph[0], pMiterAsph[1]);
      const vMiterT = sampleU(pMiterTot[0],  pMiterTot[1]);
      const vO0InA  = sampleU(pOut0_aIn_asph[0],  pOut0_aIn_asph[1]);
      const vO0InT  = sampleU(pOut0_aIn_tot[0],   pOut0_aIn_tot[1]);
      const vO0OutA = sampleU(pOut0_aOut_asph[0], pOut0_aOut_asph[1]);
      const vO0OutT = sampleU(pOut0_aOut_tot[0],  pOut0_aOut_tot[1]);
      const vOtInA  = sampleU(pOut_tInA[0],  pOut_tInA[1]);
      const vOtOutA = sampleU(pOut_tOutA[0], pOut_tOutA[1]);
      const vItInT  = sampleU(pIn_tInT_asph[0],  pIn_tInT_asph[1]);
      const vItOutT = sampleU(pIn_tOutT_asph[0], pIn_tOutT_asph[1]);

      // --- 1. ASPHALT: disjoint lead-in quads + vertex trapezoids + circular round-join cap centered at `nd` ---
      const cVertA   = asphAcc.pushVert(...vC, 0, 0, 0, 0);
      const mVertA   = asphAcc.pushVert(...vMiterA, 0, 0, 0, 0);
      const o0InA    = asphAcc.pushVert(...vO0InA, 0, 0, 0, 0);
      const o0OutA   = asphAcc.pushVert(...vO0OutA, 0, 0, 0, 0);
      const otInA_v  = asphAcc.pushVert(...vOtInA, 0, 0, 0, 0);
      const otOutA_v = asphAcc.pushVert(...vOtOutA, 0, 0, 0, 0);

      // Lead-in straight asphalt quad on aIn (from aIn.trim down to tInA)
      if (aIn.trim - tInA > 0.04) {
        const vInTrimL = sampleU(aIn.siL[0], aIn.siL[1]);
        const vInTrimR = sampleU(aIn.siR[0], aIn.siR[1]);
        const iTL = asphAcc.pushVert(...vInTrimL, 0, 0, 0, 0);
        const iTR = asphAcc.pushVert(...vInTrimR, 0, 0, 0, 0);
        asphAcc.pushQuadUp(iTR, iTL, mVertA, otInA_v);
      }
      // Convex trapezoid on aIn (tInA -> 0)
      asphAcc.pushTriUp(o0InA, otInA_v, mVertA);
      asphAcc.pushTriUp(o0InA, mVertA, cVertA);

      // Circular round-join fan centered directly at `nd` sweeping aIn.-L -> aOut.+L
      const startAng = Math.atan2(-aIn.lz, -aIn.lx);
      const SLICES = Math.max(6, Math.min(12, Math.ceil(turnAngle / 0.22)));

      // Record true curved midpoint for Check 8
      {
        const midAng = startAng - 0.5 * turnAngle;
        const mrx = Math.cos(midAng), mrz = Math.sin(midAng);
        const wAvg = (aIn.asphW + aOut.asphW) * 0.5;
        const apexX = nd.x + mrx * wAvg;
        const apexZ = nd.z + mrz * wAvg;
        nd.bendArcMid = {
          x: 0.5 * (pMiterAsph[0] + apexX),
          z: 0.5 * (pMiterAsph[1] + apexZ),
          tx: -mrz,
          tz: mrx,
          lx: mrx,
          lz: mrz,
          asphW: wAvg
        };
      }

      let prevOutA = o0InA;
      let prevSwOut_i = sidewalkAcc.pushVert(...vO0InA, -0.76, 50, -50, -tierBend);
      let prevSwOut_o = sidewalkAcc.pushVert(...vO0InT, -1.00, 50, -50, -tierBend);

      for (let s = 1; s <= SLICES; s++) {
        const tau = s / SLICES;
        const ang = startAng - tau * turnAngle;
        const rx = Math.cos(ang), rz = Math.sin(ang);
        const wHere = aIn.asphW + (aOut.asphW - aIn.asphW) * tau;
        const WHere = aIn.totalW + (aOut.totalW - aIn.totalW) * tau;

        const curOutA = s === SLICES
          ? o0OutA
          : asphAcc.pushVert(...sampleU(nd.x + rx * wHere, nd.z + rz * wHere), 0, 0, 0, 0);
        asphAcc.pushTriUp(cVertA, prevOutA, curOutA);
        prevOutA = curOutA;

        const curSwOut_i = s === SLICES
          ? sidewalkAcc.pushVert(...vO0OutA, -0.76, 50, -50, -tierBend)
          : sidewalkAcc.pushVert(...sampleU(nd.x + rx * wHere, nd.z + rz * wHere), -0.76, 50, -50, -tierBend);
        const curSwOut_o = s === SLICES
          ? sidewalkAcc.pushVert(...vO0OutT, -1.00, 50, -50, -tierBend)
          : sidewalkAcc.pushVert(...sampleU(nd.x + rx * WHere, nd.z + rz * WHere), -1.00, 50, -50, -tierBend);
        sidewalkAcc.pushQuadUp(prevSwOut_o, prevSwOut_i, curSwOut_i, curSwOut_o);
        prevSwOut_i = curSwOut_i;
        prevSwOut_o = curSwOut_o;
      }

      // Convex trapezoid on aOut (0 -> tOutA)
      asphAcc.pushTriUp(o0OutA, cVertA, mVertA);
      asphAcc.pushTriUp(o0OutA, mVertA, otOutA_v);
      // Lead-in straight asphalt quad on aOut (tOutA -> aOut.trim)
      if (aOut.trim - tOutA > 0.04) {
        const vOutTrimL = sampleU(aOut.siL[0], aOut.siL[1]);
        const vOutTrimR = sampleU(aOut.siR[0], aOut.siR[1]);
        const oTL = asphAcc.pushVert(...vOutTrimL, 0, 0, 0, 0);
        const oTR = asphAcc.pushVert(...vOutTrimR, 0, 0, 0, 0);
        asphAcc.pushQuadUp(otOutA_v, mVertA, oTR, oTL);
      }

      // --- 2. OUTER SIDEWALK STRAIGHT LEADS (from trim all the way to d = 0) ---
      if (aIn.trim > 0.04) {
        const vInTrimRi = sampleU(aIn.siR[0], aIn.siR[1]);
        const vInTrimRo = sampleU(aIn.soR[0], aIn.soR[1]);
        const sTRi = sidewalkAcc.pushVert(...vInTrimRi, -0.76, 50, -50, -tierBend);
        const sTRo = sidewalkAcc.pushVert(...vInTrimRo, -1.00, 50, -50, -tierBend);
        const s0i  = sidewalkAcc.pushVert(...vO0InA, -0.76, 50, -50, -tierBend);
        const s0o  = sidewalkAcc.pushVert(...vO0InT, -1.00, 50, -50, -tierBend);
        sidewalkAcc.pushQuadUp(sTRo, sTRi, s0i, s0o);
      }
      if (aOut.trim > 0.04) {
        const vOutTrimLi = sampleU(aOut.siL[0], aOut.siL[1]);
        const vOutTrimLo = sampleU(aOut.soL[0], aOut.soL[1]);
        const s0i  = sidewalkAcc.pushVert(...vO0OutA, -0.76, 50, -50, -tierBend);
        const s0o  = sidewalkAcc.pushVert(...vO0OutT, -1.00, 50, -50, -tierBend);
        const sTLi = sidewalkAcc.pushVert(...vOutTrimLi, -0.76, 50, -50, -tierBend);
        const sTLo = sidewalkAcc.pushVert(...vOutTrimLo, -1.00, 50, -50, -tierBend);
        sidewalkAcc.pushQuadUp(s0o, s0i, sTLi, sTLo);
      }

      // --- 3. INNER (CONCAVE) SIDEWALK: straight leads to tInT/tOutT + 2 crisp triangles meeting at exact M_in_total ---
      const swMiterA = sidewalkAcc.pushVert(...vMiterA, +0.76, 50, -50, -tierBend);
      const swMiterT = sidewalkAcc.pushVert(...vMiterT, +1.00, 50, -50, -tierBend);
      const swInT_i  = sidewalkAcc.pushVert(...vItInT,  +0.76, 50, -50, -tierBend);
      const swOutT_i = sidewalkAcc.pushVert(...vItOutT, +0.76, 50, -50, -tierBend);

      if (aIn.trim - tInT > 0.04) {
        const vInTrimLi = sampleU(aIn.siL[0], aIn.siL[1]);
        const vInTrimLo = sampleU(aIn.soL[0], aIn.soL[1]);
        const sTLi = sidewalkAcc.pushVert(...vInTrimLi, +0.76, 50, -50, -tierBend);
        const sTLo = sidewalkAcc.pushVert(...vInTrimLo, +1.00, 50, -50, -tierBend);
        sidewalkAcc.pushQuadUp(sTLi, sTLo, swMiterT, swInT_i);
      }
      sidewalkAcc.pushTriUp(swInT_i, swMiterT, swMiterA);
      sidewalkAcc.pushTriUp(swMiterA, swMiterT, swOutT_i);
      if (aOut.trim - tOutT > 0.04) {
        const vOutTrimRi = sampleU(aOut.siR[0], aOut.siR[1]);
        const vOutTrimRo = sampleU(aOut.soR[0], aOut.soR[1]);
        const sTRi = sidewalkAcc.pushVert(...vOutTrimRi, +0.76, 50, -50, -tierBend);
        const sTRo = sidewalkAcc.pushVert(...vOutTrimRo, +1.00, 50, -50, -tierBend);
        sidewalkAcc.pushQuadUp(swOutT_i, swMiterT, sTRo, sTRi);
      }
    } else {
      // === k >= 3: OUTWARD-FLARED BELLMOUTH INTERSECTION POLYGON ===
      const perimPts = [];

      const pushSidewalkStrip = (ptsIn, ptsOut, tierVal) => {
        let pInIdx = -1, pOutIdx = -1;
        for (let m = 0; m < ptsIn.length; m++) {
          const vI = sampleU(ptsIn[m][0], ptsIn[m][1]);
          const vO = sampleU(ptsOut[m][0], ptsOut[m][1]);
          const cI = sidewalkAcc.pushVert(vI[0], vI[1], vI[2], +0.76, 50.0, -50.0, -tierVal);
          const cO = sidewalkAcc.pushVert(vO[0], vO[1], vO[2], +1.00, 50.0, -50.0, -tierVal);
          if (m > 0) {
            sidewalkAcc.pushQuadUp(pInIdx, pOutIdx, cO, cI);
          }
          pInIdx = cI;
          pOutIdx = cO;
        }
      };

      for (let i = 0; i < k; i++) {
        const cur = sorted[i];
        const nxt = sorted[(i + 1) % k];
        const dAng = wrap2Pi(nxt.ang - cur.ang);
        const cornerTier = Math.max(cur.edge.tier, nxt.edge.tier);

        // 1. Open carriageway portal mouth of `cur` (`siR -> midpoint -> siL`, zero sidewalk!)
        perimPts.push(cur.siR);
        perimPts.push([(cur.siR[0] + cur.siL[0]) * 0.5, (cur.siR[1] + cur.siL[1]) * 0.5]);
        perimPts.push(cur.siL);

        // 2. Exterior corner curb return between `cur.+L` and `nxt.-L`
        const swInPts = [cur.siL];
        const swOutPts = [cur.soL];

        const safeDAng = clamp(dAng, 0.26, MAX_CORNER_FILLET_ANGLE);
        const cosDSafe = Math.cos(safeDAng);
        const numCur = nxt.totalW + cur.totalW * cosDSafe;
        const numNxt = cur.totalW + nxt.totalW * cosDSafe;
        const numInCur = nxt.asphW + cur.asphW * cosDSafe;
        const numInNxt = cur.asphW + nxt.asphW * cosDSafe;

        if (dAng <= MAX_CORNER_FILLET_ANGLE && numCur > 0.15 && numNxt > 0.15 && numInCur > 0.10 && numInNxt > 0.10) {
          const sinD = Math.sin(safeDAng);
          const tanHalf = Math.tan(safeDAng * 0.5);

          const tOutMiter = clamp(numCur / sinD, 0, cur.trim);
          const sOutMiter = clamp(numNxt / sinD, 0, nxt.trim);
          const maxDTan = Math.max(0, Math.min(cur.trim - tOutMiter, nxt.trim - sOutMiter, 7.5 / tanHalf));
          const rOut = maxDTan * tanHalf;

          if (rOut >= 0.10 && maxDTan >= 0.04) {
            const tTan = tOutMiter + maxDTan;
            const sTan = sOutMiter + maxDTan;

            if (cur.trim - tTan > 0.08) {
              const leadSteps = Math.max(1, Math.ceil((cur.trim - tTan) / 6.5));
              for (let ls = 1; ls <= leadSteps; ls++) {
                const dHere = cur.trim - (cur.trim - tTan) * (ls / leadSteps);
                const pLeadIn = [nd.x + cur.ux * dHere + cur.lx * cur.asphW, nd.z + cur.uz * dHere + cur.lz * cur.asphW];
                const pLeadOut = [nd.x + cur.ux * dHere + cur.lx * cur.totalW, nd.z + cur.uz * dHere + cur.lz * cur.totalW];
                swInPts.push(pLeadIn);
                swOutPts.push(pLeadOut);
                perimPts.push(pLeadIn);
              }
            }

            const ox = 0.5 * (
              (nd.x + cur.ux * tTan + cur.lx * (cur.totalW + rOut)) +
              (nd.x + nxt.ux * sTan - nxt.lx * (nxt.totalW + rOut))
            );
            const oz = 0.5 * (
              (nd.z + cur.uz * tTan + cur.lz * (cur.totalW + rOut)) +
              (nd.z + nxt.uz * sTan - nxt.lz * (nxt.totalW + rOut))
            );

            const startPhi = Math.atan2(-cur.lz, -cur.lx);
            const sweepPhi = Math.max(0.03, Math.PI - safeDAng);
            const ARC_SEGS = Math.max(3, Math.min(7, Math.ceil(sweepPhi / 0.28)));

            for (let s = 1; s < ARC_SEGS; s++) {
              const tau = s / ARC_SEGS;
              const phi = startPhi - tau * sweepPhi;
              const cPhi = Math.cos(phi);
              const sPhi = Math.sin(phi);
              const swHere = cur.swW + (nxt.swW - cur.swW) * tau;
              const rInHere = rOut + swHere;
              const pArcIn = [ox + cPhi * rInHere, oz + sPhi * rInHere];
              const pArcOut = [ox + cPhi * rOut, oz + sPhi * rOut];
              swInPts.push(pArcIn);
              swOutPts.push(pArcOut);
              perimPts.push(pArcIn);
            }

            if (nxt.trim - sTan > 0.08) {
              const outSteps = Math.max(1, Math.ceil((nxt.trim - sTan) / 6.5));
              for (let os = 0; os < outSteps; os++) {
                const dHere = sTan + (nxt.trim - sTan) * (os / outSteps);
                const pEndIn = [nd.x + nxt.ux * dHere - nxt.lx * nxt.asphW, nd.z + nxt.uz * dHere - nxt.lz * nxt.asphW];
                const pEndOut = [nd.x + nxt.ux * dHere - nxt.lx * nxt.totalW, nd.z + nxt.uz * dHere - nxt.lz * nxt.totalW];
                swInPts.push(pEndIn);
                swOutPts.push(pEndOut);
                perimPts.push(pEndIn);
              }
            }
          } else {
            const tInM = clamp(numInCur / sinD, 0, cur.trim);
            const sInM = clamp(numInNxt / sinD, 0, nxt.trim);
            const pMiterIn = [
              0.5 * ((nd.x + cur.ux * tInM + cur.lx * cur.asphW) + (nd.x + nxt.ux * sInM - nxt.lx * nxt.asphW)),
              0.5 * ((nd.z + cur.uz * tInM + cur.lz * cur.asphW) + (nd.z + nxt.uz * sInM - nxt.lz * nxt.asphW))
            ];

            const pOutCur0 = [
              nd.x + cur.ux * tOutMiter + cur.lx * cur.totalW,
              nd.z + cur.uz * tOutMiter + cur.lz * cur.totalW
            ];
            const pOutNxt0 = [
              nd.x + nxt.ux * sOutMiter - nxt.lx * nxt.totalW,
              nd.z + nxt.uz * sOutMiter - nxt.lz * nxt.totalW
            ];

            // Ensure strictly monotonic CCW polar sweep around pMiterIn when one arm's trim was clamped short
            let sOutSafe = sOutMiter;
            {
              const uNxtCur = (pOutCur0[0] - nd.x) * nxt.ux + (pOutCur0[1] - nd.z) * nxt.uz;
              const dPerpNxt = -((pOutCur0[0] - nd.x) * nxt.lx + (pOutCur0[1] - nd.z) * nxt.lz);
              if (dPerpNxt > nxt.asphW + 0.05 && dPerpNxt < nxt.totalW - 1e-3 && uNxtCur > sInM) {
                const sRay = sInM + (uNxtCur - sInM) * (nxt.totalW - nxt.asphW) / (dPerpNxt - nxt.asphW);
                sOutSafe = clamp(Math.max(sOutMiter, sRay + 0.12), 0, nxt.trim);
              }
            }
            let tOutSafe = tOutMiter;
            {
              const uCurNxt = (pOutNxt0[0] - nd.x) * cur.ux + (pOutNxt0[1] - nd.z) * cur.uz;
              const dPerpCur = (pOutNxt0[0] - nd.x) * cur.lx + (pOutNxt0[1] - nd.z) * cur.lz;
              if (dPerpCur > cur.asphW + 0.05 && dPerpCur < cur.totalW - 1e-3 && uCurNxt > tInM) {
                const tRay = tInM + (uCurNxt - tInM) * (cur.totalW - cur.asphW) / (dPerpCur - cur.asphW);
                tOutSafe = clamp(Math.max(tOutMiter, tRay + 0.12), 0, cur.trim);
              }
            }

            const tLead = Math.max(tInM, tOutSafe);
            const sLead = Math.max(sInM, sOutSafe);

            if (cur.trim - tLead > 0.12) {
              const leadSteps = Math.max(1, Math.ceil((cur.trim - tLead) / 6.5));
              for (let ls = 1; ls <= leadSteps; ls++) {
                const dHere = cur.trim - (cur.trim - tLead) * (ls / leadSteps);
                const pLeadIn = [nd.x + cur.ux * dHere + cur.lx * cur.asphW, nd.z + cur.uz * dHere + cur.lz * cur.asphW];
                const pLeadOut = [nd.x + cur.ux * dHere + cur.lx * cur.totalW, nd.z + cur.uz * dHere + cur.lz * cur.totalW];
                swInPts.push(pLeadIn);
                swOutPts.push(pLeadOut);
                perimPts.push(pLeadIn);
              }
            }

            const pOutCur = [
              nd.x + cur.ux * tOutSafe + cur.lx * cur.totalW,
              nd.z + cur.uz * tOutSafe + cur.lz * cur.totalW
            ];
            const pOutNxt = [
              nd.x + nxt.ux * sOutSafe - nxt.lx * nxt.totalW,
              nd.z + nxt.uz * sOutSafe - nxt.lz * nxt.totalW
            ];

            if (Math.hypot(pOutCur[0] - pOutNxt[0], pOutCur[1] - pOutNxt[1]) <= 0.08) {
              const pMiterOut = [(pOutCur[0] + pOutNxt[0]) * 0.5, (pOutCur[1] + pOutNxt[1]) * 0.5];
              swInPts.push(pMiterIn);
              swOutPts.push(pMiterOut);
              perimPts.push(pMiterIn);
            } else {
              swInPts.push(pMiterIn);
              swOutPts.push(pOutCur);
              swInPts.push(pMiterIn);
              swOutPts.push(pOutNxt);
              perimPts.push(pMiterIn);
            }

            if (nxt.trim - sLead > 0.12) {
              const outSteps = Math.max(1, Math.ceil((nxt.trim - sLead) / 6.5));
              for (let os = 0; os < outSteps; os++) {
                const dHere = sLead + (nxt.trim - sLead) * (os / outSteps);
                const pEndIn = [nd.x + nxt.ux * dHere - nxt.lx * nxt.asphW, nd.z + nxt.uz * dHere - nxt.lz * nxt.asphW];
                const pEndOut = [nd.x + nxt.ux * dHere - nxt.lx * nxt.totalW, nd.z + nxt.uz * dHere - nxt.lz * nxt.totalW];
                swInPts.push(pEndIn);
                swOutPts.push(pEndOut);
                perimPts.push(pEndIn);
              }
            }
          }
        } else {
          // Wide-angle transition (137.5°..180°), width-step T-junction back, or reflex Y-junction exterior (>180°):
          // Walk straight at exact perpendicular width along cur.+L down to dStop, sweep strictly CCW
          // star-monotonic `stroke-linejoin: round` transition around nd, then walk straight along nxt.-L!
          const alpha = Math.max(0, Math.PI - dAng) * 0.5;
          const dStop = alpha > 1e-4
            ? Math.min(cur.trim * 0.85, nxt.trim * 0.85, Math.max(cur.totalW, nxt.totalW) * Math.tan(alpha) + 0.30)
            : 0.0;

          if (cur.trim - dStop > 0.10) {
            const inSteps = Math.max(1, Math.ceil((cur.trim - dStop) / 6.5));
            for (let ls = 1; ls < inSteps; ls++) {
              const dHere = cur.trim - (cur.trim - dStop) * (ls / inSteps);
              const pIn = [nd.x + cur.ux * dHere + cur.lx * cur.asphW, nd.z + cur.uz * dHere + cur.lz * cur.asphW];
              const pOut = [nd.x + cur.ux * dHere + cur.lx * cur.totalW, nd.z + cur.uz * dHere + cur.lz * cur.totalW];
              swInPts.push(pIn);
              swOutPts.push(pOut);
              perimPts.push(pIn);
            }
          }

          const pStopCurIn  = [nd.x + cur.ux * dStop + cur.lx * cur.asphW,  nd.z + cur.uz * dStop + cur.lz * cur.asphW];
          const pStopNxtIn  = [nd.x + nxt.ux * dStop - nxt.lx * nxt.asphW,  nd.z + nxt.uz * dStop - nxt.lz * nxt.asphW];
          const phiA = Math.atan2(pStopCurIn[1] - nd.z, pStopCurIn[0] - nd.x);
          const phiB = Math.atan2(pStopNxtIn[1] - nd.z, pStopNxtIn[0] - nd.x);
          const rInA = Math.hypot(pStopCurIn[0] - nd.x, pStopCurIn[1] - nd.z);
          const rInB = Math.hypot(pStopNxtIn[0] - nd.x, pStopNxtIn[1] - nd.z);
          let dPhi = ((phiB - phiA + Math.PI * 3) % TWO_PI) - Math.PI;
          if (dAng > Math.PI * 1.35 && dPhi < 0) dPhi += TWO_PI;
          dPhi = Math.max(0, dPhi);

          if (dPhi <= 0.04) {
            const pMidIn = [(pStopCurIn[0] + pStopNxtIn[0]) * 0.5, (pStopCurIn[1] + pStopNxtIn[1]) * 0.5];
            const pStopCurOut = [nd.x + cur.ux * dStop + cur.lx * cur.totalW, nd.z + cur.uz * dStop + cur.lz * cur.totalW];
            const pStopNxtOut = [nd.x + nxt.ux * dStop - nxt.lx * nxt.totalW, nd.z + nxt.uz * dStop - nxt.lz * nxt.totalW];
            const pMidOut = [(pStopCurOut[0] + pStopNxtOut[0]) * 0.5, (pStopCurOut[1] + pStopNxtOut[1]) * 0.5];
            swInPts.push(pMidIn);
            swOutPts.push(pMidOut);
            perimPts.push(pMidIn);
          } else {
            const STEPS = Math.max(3, Math.min(8, Math.ceil(dPhi / 0.25)));
            const flareAmp = dAng > Math.PI + 0.05 ? 0.08 : 0.0;
            for (let s = 0; s <= STEPS; s++) {
              const tau = s / STEPS;
              const phi = phiA + tau * dPhi;
              const cPhi = Math.cos(phi);
              const sPhi = Math.sin(phi);
              const rInBase = rInA + (rInB - rInA) * tau;
              const swMid = cur.swW + (nxt.swW - cur.swW) * tau;
              const rInHere = rInBase * (1.0 + flareAmp * Math.sin(tau * Math.PI));
              const rOutHere = rInHere + swMid;
              const pArcIn = [nd.x + cPhi * rInHere, nd.z + sPhi * rInHere];
              const pArcOut = [nd.x + cPhi * rOutHere, nd.z + sPhi * rOutHere];
              swInPts.push(pArcIn);
              swOutPts.push(pArcOut);
              perimPts.push(pArcIn);
            }
          }

          if (nxt.trim - dStop > 0.10) {
            const outSteps = Math.max(1, Math.ceil((nxt.trim - dStop) / 6.5));
            for (let os = 1; os < outSteps; os++) {
              const dHere = dStop + (nxt.trim - dStop) * (os / outSteps);
              const pIn = [nd.x + nxt.ux * dHere - nxt.lx * nxt.asphW, nd.z + nxt.uz * dHere - nxt.lz * nxt.asphW];
              const pOut = [nd.x + nxt.ux * dHere - nxt.lx * nxt.totalW, nd.z + nxt.uz * dHere - nxt.lz * nxt.totalW];
              swInPts.push(pIn);
              swOutPts.push(pOut);
              perimPts.push(pIn);
            }
          }
        }

        swInPts.push(nxt.siR);
        swOutPts.push(nxt.soR);
        pushSidewalkStrip(swInPts, swOutPts, cornerTier);
      }

      // 3. Emit 2-ring star-monotonic draped central asphalt bellmouth intersection polygon
      const mCount = perimPts.length;
      if (mCount >= 3) {
        const cVert = asphAcc.pushVert(centerU[0], centerU[1], centerU[2], 0.0, 0.0, 0.0, 0.0);
        const midRing = new Int32Array(mCount);
        const outRing = new Int32Array(mCount);
        for (let p = 0; p < mCount; p++) {
          const bp = perimPts[p];
          const mpX = (nd.x + bp[0]) * 0.5;
          const mpZ = (nd.z + bp[1]) * 0.5;
          const vMid = sampleU(mpX, mpZ);
          const vOut = sampleU(bp[0], bp[1]);
          midRing[p] = asphAcc.pushVert(vMid[0], vMid[1], vMid[2], 0.0, 0.0, 0.0, 0.0);
          outRing[p] = asphAcc.pushVert(vOut[0], vOut[1], vOut[2], 0.0, 0.0, 0.0, 0.0);
        }
        for (let p = 0; p < mCount; p++) {
          const q = (p + 1) % mCount;
          asphAcc.pushTriUp(cVert, midRing[p], midRing[q]);
          asphAcc.pushQuadUp(midRing[p], outRing[p], outRing[q], midRing[q]);
        }
      }
    }
  }

  return {
    sidewalkGeo: sidewalkAcc.toGeometry(),
    arterialAsphaltGeo: arterialAcc.toGeometry(),
    localAsphaltGeo: localAcc.toGeometry(),
    graph: { nodes, edges }
  };
}
