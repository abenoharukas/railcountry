/**
 * Declarative spatial clearance rules for part pairs (pure meters, zero scene dependencies).
 * Unknown pairs/rules return null so callers report `review_required` instead of silently allowing.
 */

export const DEFAULT_TOLERANCE_M = 0.001; // 1 mm planning tolerance

export const DEFAULT_CLEARANCE_RULES = Object.freeze({
  'building:building': Object.freeze({
    ruleId: 'building:building',
    minHorizontalGapM: 2.0,
    minVerticalClearanceM: 0.0,
    allowTouch: false,
    toleranceM: DEFAULT_TOLERANCE_M
  }),
  'building:rowhouse': Object.freeze({
    ruleId: 'building:rowhouse',
    minHorizontalGapM: 0.0,
    minVerticalClearanceM: 0.0,
    allowTouch: true,
    toleranceM: DEFAULT_TOLERANCE_M
  }),
  'building:terminal': Object.freeze({
    ruleId: 'building:terminal',
    minHorizontalGapM: 3.5,
    minVerticalClearanceM: 0.0,
    allowTouch: false,
    toleranceM: DEFAULT_TOLERANCE_M
  }),
  'building:canopy': Object.freeze({
    ruleId: 'building:canopy',
    minHorizontalGapM: 2.0,
    minVerticalClearanceM: 3.0,
    allowTouch: false,
    toleranceM: DEFAULT_TOLERANCE_M
  }),
  'canopy:terminal': Object.freeze({
    ruleId: 'canopy:terminal',
    minHorizontalGapM: 1.5,
    minVerticalClearanceM: 0.0,
    allowTouch: false,
    toleranceM: DEFAULT_TOLERANCE_M
  }),
  'canopy:canopy': Object.freeze({
    ruleId: 'canopy:canopy',
    minHorizontalGapM: 0.0,
    minVerticalClearanceM: 0.0,
    allowTouch: true,
    toleranceM: DEFAULT_TOLERANCE_M
  }),
  'column:road': Object.freeze({
    ruleId: 'column:road',
    minHorizontalGapM: 0.5,
    minVerticalClearanceM: 4.5,
    allowTouch: false,
    toleranceM: DEFAULT_TOLERANCE_M
  }),
  'beam:road': Object.freeze({
    ruleId: 'beam:road',
    minHorizontalGapM: 0.0,
    minVerticalClearanceM: 4.5,
    allowTouch: false,
    toleranceM: DEFAULT_TOLERANCE_M
  }),
  'building:track': Object.freeze({
    ruleId: 'building:track',
    minHorizontalGapM: 4.5,
    minVerticalClearanceM: 4.0,
    allowTouch: false,
    toleranceM: DEFAULT_TOLERANCE_M
  }),
  'track:track': Object.freeze({
    ruleId: 'track:track',
    minHorizontalGapM: 0.0,
    minVerticalClearanceM: 6.4,
    allowTouch: false,
    toleranceM: DEFAULT_TOLERANCE_M
  })
});

export function canonicalPairRuleKey(kindA, kindB) {
  if (!kindA || !kindB) return null;
  return kindA <= kindB ? `${kindA}:${kindB}` : `${kindB}:${kindA}`;
}

export function resolveClearanceRule(partA, partB, options = {}) {
  const { rule, ruleId, rules = DEFAULT_CLEARANCE_RULES } = options;
  if (rule && typeof rule === 'object') return rule;
  if (ruleId) return rules[ruleId] || null;
  const key = canonicalPairRuleKey(partA?.kind, partB?.kind);
  if (!key) return null;
  return rules[key] || null;
}
