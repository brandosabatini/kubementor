import { RULES_BY_ID, runRules } from './analyze.js';
import { parseManifests, stringifyManifests } from './parse.js';

function applyToParsed(resources, finding) {
  const rule = RULES_BY_ID[finding.ruleId];
  const res = resources[finding.resourceIndex];
  if (!rule || !rule.fix || !res) return false;
  rule.fix(res.obj, finding.data || {}, { resources });
  return true;
}

/**
 * Applies the fix for a single finding. Works on a fresh parse of `text` so
 * the caller's objects are never mutated. Note: comments are not preserved.
 */
export function applyFix(text, findingId) {
  const { resources, errors } = parseManifests(text);
  if (errors.length > 0) return { text, applied: false, reason: 'Fix the YAML syntax errors first.' };
  const finding = runRules(resources).find((f) => f.id === findingId);
  if (!finding || !finding.fix) return { text, applied: false, reason: 'This finding has no automatic fix.' };
  applyToParsed(resources, finding);
  return { text: stringifyManifests(resources.map((r) => r.obj)), applied: true, finding };
}

/** Applies every available automatic fix, re-checking until nothing more can be fixed. */
export function fixAll(text, { maxPasses = 6 } = {}) {
  const { resources, errors } = parseManifests(text);
  if (errors.length > 0) return { text, applied: [], reason: 'Fix the YAML syntax errors first.' };
  const applied = [];
  for (let pass = 0; pass < maxPasses; pass += 1) {
    const fixable = runRules(resources).filter((f) => f.fix);
    if (fixable.length === 0) break;
    fixable.forEach((f) => { if (applyToParsed(resources, f)) applied.push(f); });
  }
  if (applied.length === 0) return { text, applied };
  return { text: stringifyManifests(resources.map((r) => r.obj)), applied };
}
