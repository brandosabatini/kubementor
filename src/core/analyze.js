import { RULES, RULES_BY_ID, containerInfos } from './rules.js';
import { nameOf, pathToString } from './k8s.js';
import { parseManifests } from './parse.js';

export const SEVERITY_ORDER = { error: 0, warning: 1, info: 2 };
export const SEVERITY_WEIGHT = { error: 12, warning: 5, info: 1 };

export function resourceLabel(obj) {
  return `${obj.kind}/${nameOf(obj)}`;
}

/** Runs every rule against already-parsed resources. Pure: does not mutate input. */
export function runRules(resources) {
  const ctx = { resources };
  const findings = [];
  for (const res of resources) {
    for (const rule of RULES) {
      let raw = [];
      try {
        if (rule.scope === 'container') {
          raw = containerInfos(res.obj)
            .filter((info) => rule.includeInit || !info.init)
            .flatMap((info) => rule.check(info.container, res, ctx, info));
        } else {
          raw = rule.check(res, ctx);
        }
      } catch (err) {
        // A rule must never take the whole review down on unexpected input.
        raw = [];
      }
      raw.forEach((f) => {
        const pathStr = pathToString(f.path || []);
        findings.push({
          id: `${rule.id}@${res.index}:${f.id || pathStr}`,
          ruleId: rule.id,
          severity: f.severity || rule.severity,
          category: rule.category,
          title: f.title || rule.title,
          message: f.message,
          why: rule.why,
          docs: rule.docs,
          resourceIndex: res.index,
          resource: resourceLabel(res.obj),
          line: res.lineOf ? res.lineOf(f.path || []) : res.line,
          path: pathStr,
          data: f.data,
          fix: rule.fix && f.fixable !== false
            ? { label: rule.fixLabel, note: rule.fixNote ? rule.fixNote(f.data || {}) : null }
            : null,
        });
      });
    }
  }
  findings.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || a.resourceIndex - b.resourceIndex);
  return findings;
}

export function score(findings, parseErrors = []) {
  if (parseErrors.length > 0) return 0;
  const penalty = findings.reduce((sum, f) => sum + SEVERITY_WEIGHT[f.severity], 0);
  return Math.max(0, 100 - penalty);
}

export function grade(value) {
  if (value >= 90) return { label: 'Launch ready', tone: 'good' };
  if (value >= 70) return { label: 'Almost there', tone: 'ok' };
  if (value >= 40) return { label: 'Needs work', tone: 'warn' };
  return { label: 'Not ready', tone: 'bad' };
}

/** Full pipeline: text in, review out. */
export function analyze(text) {
  const { resources, errors } = parseManifests(text);
  const findings = runRules(resources);
  const counts = { error: 0, warning: 0, info: 0 };
  findings.forEach((f) => { counts[f.severity] += 1; });
  const value = score(findings, errors);
  return {
    resources,
    errors,
    findings,
    counts,
    fixable: findings.filter((f) => f.fix).length,
    score: value,
    grade: grade(value),
  };
}

export { RULES, RULES_BY_ID };
