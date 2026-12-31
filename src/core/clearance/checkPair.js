/**
 * Exact 2D+vertical part-pair clearance checker (pure meters, zero scene dependencies).
 *
 * Separates:
 *   - solid_overlap: horizontal & vertical solid intersection
 *   - setback_violation: disjoint/touching horizontally but closer than rule.minHorizontalGapM
 *   - vertical_clearance_violation: horizontally overlapping, vertically stacked with gap < rule.minVerticalClearanceM
 *   - vertical_separated: vertically separated with sufficient vertical clearance
 *   - allowed_connection: explicit partId-to-partId connection inside a declared connection zone
 *   - touch_allowed: exact boundary contact when rule.allowTouch && minHorizontalGapM === 0
 *   - clear: satisfies all horizontal & vertical rules
 *   - rule_undefined: rule missing -> status: 'review_required' (never silently allowed)
 */

import {
  createBuildingFootprint,
  createStationFootprint,
  obbSatDepthM,
  obbToObbMinDistM,
  worldToFootprintLocal
} from '../spatial/index.js';
import { DEFAULT_TOLERANCE_M, resolveClearanceRule, canonicalPairRuleKey } from './rules.js';

function ensureFootprint(part) {
  if (!part) throw new TypeError('Part must be an object');
  if (part.footprint && part.footprint.corners && part.footprint.widthAxis) {
    return part.footprint;
  }
  const src = part.footprint || part;
  if (src.kind === 'station' || part.kind === 'terminal' || part.kind === 'canopy') {
    return createStationFootprint({
      x: src.x,
      z: src.z,
      w: src.w,
      d: src.d,
      angle: src.angle || 0,
      padM: src.padM || 0
    });
  }
  return createBuildingFootprint({
    x: src.x,
    z: src.z,
    w: src.w,
    d: src.d,
    angle: src.angle || 0
  });
}

function isPointInsideFootprint(fp, px, pz, tol = 1e-6) {
  const { localW, localD } = worldToFootprintLocal(fp, px, pz);
  return Math.abs(localW) <= fp.halfW + tol && Math.abs(localD) <= fp.halfD + tol;
}

/**
 * Checks whether two convex 4-gons' intersection lies inside a declared connection zone footprint.
 * Uses Sutherland-Hodgman clipping to find the exact overlap vertices and verifies all lie in zone.
 */
function clipPolyHalfPlane(poly, ax, az, bx, bz, eps = 1e-9) {
  const out = [];
  const ex = bx - ax;
  const ez = bz - az;
  const inside = (p) => ex * (p[1] - az) - ez * (p[0] - ax) >= -eps;
  for (let i = 0; i < poly.length; i++) {
    const cur = poly[i];
    const prv = poly[(i + poly.length - 1) % poly.length];
    const curIn = inside(cur);
    const prvIn = inside(prv);
    if (curIn !== prvIn) {
      const dx = cur[0] - prv[0];
      const dz = cur[1] - prv[1];
      const denom = ex * dz - ez * dx;
      const t = Math.abs(denom) > 1e-12 ? ((ax - prv[0]) * ez - (az - prv[1]) * ex) / (-denom) : 0.5;
      out.push([prv[0] + dx * t, prv[1] + dz * t]);
    }
    if (curIn) out.push(cur);
  }
  return out;
}

function computeIntersectionVertices(fpA, fpB) {
  let res = fpA.corners;
  const clipB = fpB.corners;
  for (let i = 0; i < clipB.length && res.length >= 3; i++) {
    const a = clipB[i];
    const b = clipB[(i + 1) % clipB.length];
    res = clipPolyHalfPlane(res, a[0], a[1], b[0], b[1]);
  }
  return res;
}

function findMatchingConnection(partA, partB, fpA, fpB, satDepthM, tol) {
  const idA = partA.partId ?? partA.id;
  const idB = partB.partId ?? partB.id;
  if (!idA || !idB) return null;

  const checkDir = (owner, targetId) => {
    const conns = owner.connections;
    if (!Array.isArray(conns)) return null;
    for (let i = 0; i < conns.length; i++) {
      const c = conns[i];
      if (!c || c.targetPartId !== targetId) continue;
      if (Number.isFinite(c.maxOverlapM) && satDepthM > c.maxOverlapM + tol) continue;
      if (c.zone) {
        const zoneFp = c.zone.corners ? c.zone : createStationFootprint(c.zone);
        const interVerts = computeIntersectionVertices(fpA, fpB);
        if (interVerts.length === 0) {
          // Touching edge: check midpoint of closest vertices or verify both touch zone
          const zoneHitA = obbSatDepthM(fpA, zoneFp) >= -tol;
          const zoneHitB = obbSatDepthM(fpB, zoneFp) >= -tol;
          if (!zoneHitA || !zoneHitB) continue;
        } else {
          const allInside = interVerts.every(pt => isPointInsideFootprint(zoneFp, pt[0], pt[1], tol + 1e-4));
          if (!allInside) continue;
        }
      }
      return {
        declaredBy: owner.partId ?? owner.id,
        targetPartId: targetId,
        type: c.type || 'join',
        zoneChecked: Boolean(c.zone)
      };
    }
    return null;
  };

  return checkDir(partA, idB) || checkDir(partB, idA);
}

function evaluateVertical(vA, vB) {
  if (!vA || !vB) return null;
  if (
    !Number.isFinite(vA.bottomM) ||
    !Number.isFinite(vA.topM) ||
    !Number.isFinite(vB.bottomM) ||
    !Number.isFinite(vB.topM)
  ) {
    return null;
  }
  const overlapM = Math.min(vA.topM, vB.topM) - Math.max(vA.bottomM, vB.bottomM);
  return {
    overlapM,
    gapM: -overlapM
  };
}

export function checkPartPairClearance(partA, partB, options = {}) {
  const pair = {
    a: { id: partA?.id ?? null, partId: partA?.partId ?? null, ownerId: partA?.ownerId ?? null, kind: partA?.kind ?? null },
    b: { id: partB?.id ?? null, partId: partB?.partId ?? null, ownerId: partB?.ownerId ?? null, kind: partB?.kind ?? null }
  };

  const rule = resolveClearanceRule(partA, partB, options);
  const requestedRuleId = options.ruleId || canonicalPairRuleKey(partA?.kind, partB?.kind) || 'unknown';

  if (!rule) {
    return {
      pair,
      ruleId: requestedRuleId,
      status: 'review_required',
      conflictType: 'rule_undefined',
      actualGapM: null,
      requiredGapM: null,
      penetrationDepthM: null,
      verticalGapM: null,
      requiredVerticalClearanceM: null,
      connectionException: null,
      reason: `No clearance rule defined for "${requestedRuleId}"`
    };
  }

  const tol = Number.isFinite(rule.toleranceM) ? rule.toleranceM : DEFAULT_TOLERANCE_M;
  const minHoriz = Number.isFinite(rule.minHorizontalGapM) ? rule.minHorizontalGapM : 0;
  const minVert = Number.isFinite(rule.minVerticalClearanceM) ? rule.minVerticalClearanceM : 0;
  const allowTouch = Boolean(rule.allowTouch);

  const fpA = ensureFootprint(partA);
  const fpB = ensureFootprint(partB);

  const satDepthM = obbSatDepthM(fpA, fpB);
  const isHorizOverlap = satDepthM > tol;
  const isHorizTouch = !isHorizOverlap && Math.abs(satDepthM) <= tol;
  const edgeGapM = satDepthM >= 0 ? 0 : obbToObbMinDistM(fpA, fpB);
  const signedHorizGapM = isHorizOverlap ? -satDepthM : edgeGapM;

  const vert = evaluateVertical(partA.vertical, partB.vertical);

  // 1. Check vertical separation when both parts have finite elevation bounds
  if (vert && vert.gapM > tol) {
    // Vertically disjoint; if horizontally clear too, trivially clear
    if (!isHorizOverlap && !isHorizTouch && edgeGapM + tol >= minHoriz) {
      return {
        pair,
        ruleId: rule.ruleId,
        status: 'allow',
        conflictType: 'clear',
        actualGapM: edgeGapM,
        requiredGapM: minHoriz,
        penetrationDepthM: 0,
        verticalGapM: vert.gapM,
        requiredVerticalClearanceM: minVert,
        connectionException: null,
        reason: 'Clear horizontally and vertically'
      };
    }
    // Vertically stacked over overlapping/close horizontal footprints
    if (vert.gapM + tol >= minVert) {
      return {
        pair,
        ruleId: rule.ruleId,
        status: 'allow',
        conflictType: 'vertical_separated',
        actualGapM: signedHorizGapM,
        requiredGapM: minHoriz,
        penetrationDepthM: isHorizOverlap ? satDepthM : 0,
        verticalGapM: vert.gapM,
        requiredVerticalClearanceM: minVert,
        connectionException: null,
        reason: `Vertically separated by ${vert.gapM.toFixed(3)}m >= ${minVert.toFixed(3)}m`
      };
    }
    return {
      pair,
      ruleId: rule.ruleId,
      status: 'reject',
      conflictType: 'vertical_clearance_violation',
      actualGapM: signedHorizGapM,
      requiredGapM: minHoriz,
      penetrationDepthM: isHorizOverlap ? satDepthM : 0,
      verticalGapM: vert.gapM,
      requiredVerticalClearanceM: minVert,
      connectionException: null,
      reason: `Vertical clearance ${vert.gapM.toFixed(3)}m < required ${minVert.toFixed(3)}m`
    };
  }

  // 2. Vertically overlapping (or 2D-only): check explicit part-level connection exception
  if (isHorizOverlap || isHorizTouch) {
    const conn = findMatchingConnection(partA, partB, fpA, fpB, Math.max(0, satDepthM), tol);
    if (conn) {
      return {
        pair,
        ruleId: rule.ruleId,
        status: 'allow',
        conflictType: 'allowed_connection',
        actualGapM: signedHorizGapM,
        requiredGapM: minHoriz,
        penetrationDepthM: isHorizOverlap ? satDepthM : 0,
        verticalGapM: vert ? vert.gapM : null,
        requiredVerticalClearanceM: minVert,
        connectionException: conn,
        reason: `Allowed declared part connection (${conn.type}) between ${conn.declaredBy} and ${conn.targetPartId}`
      };
    }
  }

  // 3. Solid overlap
  if (isHorizOverlap) {
    return {
      pair,
      ruleId: rule.ruleId,
      status: 'reject',
      conflictType: 'solid_overlap',
      actualGapM: -satDepthM,
      requiredGapM: minHoriz,
      penetrationDepthM: satDepthM,
      verticalGapM: vert ? vert.gapM : null,
      requiredVerticalClearanceM: minVert,
      connectionException: null,
      reason: `Solid footprint overlap of ${satDepthM.toFixed(4)}m`
    };
  }

  // 4. Exact edge/corner contact
  if (isHorizTouch) {
    if (allowTouch && minHoriz <= tol) {
      return {
        pair,
        ruleId: rule.ruleId,
        status: 'allow',
        conflictType: 'touch_allowed',
        actualGapM: 0,
        requiredGapM: minHoriz,
        penetrationDepthM: 0,
        verticalGapM: vert ? vert.gapM : null,
        requiredVerticalClearanceM: minVert,
        connectionException: null,
        reason: 'Boundary contact permitted by rule'
      };
    }
    return {
      pair,
      ruleId: rule.ruleId,
      status: 'reject',
      conflictType: 'setback_violation',
      actualGapM: 0,
      requiredGapM: minHoriz,
      penetrationDepthM: 0,
      verticalGapM: vert ? vert.gapM : null,
      requiredVerticalClearanceM: minVert,
      connectionException: null,
      reason: `Boundary contact violates required setback ${minHoriz.toFixed(3)}m`
    };
  }

  // 5. Disjoint horizontally: verify setback
  if (edgeGapM + tol < minHoriz) {
    return {
      pair,
      ruleId: rule.ruleId,
      status: 'reject',
      conflictType: 'setback_violation',
      actualGapM: edgeGapM,
      requiredGapM: minHoriz,
      penetrationDepthM: 0,
      verticalGapM: vert ? vert.gapM : null,
      requiredVerticalClearanceM: minVert,
      connectionException: null,
      reason: `Horizontal gap ${edgeGapM.toFixed(3)}m < required setback ${minHoriz.toFixed(3)}m`
    };
  }

  return {
    pair,
    ruleId: rule.ruleId,
    status: 'allow',
    conflictType: 'clear',
    actualGapM: edgeGapM,
    requiredGapM: minHoriz,
    penetrationDepthM: 0,
    verticalGapM: vert ? vert.gapM : null,
    requiredVerticalClearanceM: minVert,
    connectionException: null,
    reason: `Horizontal gap ${edgeGapM.toFixed(3)}m >= required ${minHoriz.toFixed(3)}m`
  };
}
