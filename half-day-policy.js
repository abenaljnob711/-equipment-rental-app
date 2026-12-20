'use strict';

function isFractionalDuration(duration, halfDayAdjustment = 0) {
  const value = Number(duration ?? 1);
  const adjustment = Number(halfDayAdjustment) || 0;
  return Number.isFinite(value) && (Math.abs(value - Math.round(value)) > 0.000001 || adjustment !== 0);
}

function evaluateHalfDayPolicy(rules, itemId, duration, halfDayAdjustment = 0) {
  const requested = isFractionalDuration(duration, halfDayAdjustment);
  const policyMap = rules?.inventoryHalfDayByItem || {};
  const hasExplicitPolicy = Object.prototype.hasOwnProperty.call(policyMap, String(itemId));
  // Legacy equipment with no saved policy preserves its pre-feature behavior (half-day remains available).
  // New equipment must have an explicit manager choice before it is created.
  const allowed = hasExplicitPolicy ? policyMap[String(itemId)] === true : true;
  return {
    requested,
    policyDefined: hasExplicitPolicy,
    allowed,
    accepted: !requested || allowed
  };
}

module.exports = { isFractionalDuration, evaluateHalfDayPolicy };
