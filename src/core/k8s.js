// Small helpers for reading Kubernetes objects safely.

export const WORKLOAD_KINDS = new Set([
  'Deployment', 'StatefulSet', 'DaemonSet', 'ReplicaSet', 'Job', 'CronJob', 'Pod',
]);

/** Workloads that are expected to run forever (and therefore need probes). */
export const LONG_RUNNING_KINDS = new Set(['Deployment', 'StatefulSet', 'DaemonSet', 'ReplicaSet', 'Pod']);

export function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function get(obj, path, fallback = undefined) {
  let cur = obj;
  for (const key of path) {
    if (cur === null || cur === undefined) return fallback;
    cur = cur[key];
  }
  return cur === undefined ? fallback : cur;
}

/** Ensures every object along `path` exists and returns the last one. */
export function ensure(obj, path) {
  let cur = obj;
  for (const key of path) {
    if (!isObject(cur[key])) cur[key] = {};
    cur = cur[key];
  }
  return cur;
}

export function namespaceOf(obj) {
  return get(obj, ['metadata', 'namespace']) || 'default';
}

export function nameOf(obj) {
  return get(obj, ['metadata', 'name']) || '(unnamed)';
}

/** Path (array of keys) from the object root to the pod template. */
export function podTemplatePath(kind) {
  if (kind === 'Pod') return [];
  if (kind === 'CronJob') return ['spec', 'jobTemplate', 'spec', 'template'];
  if (WORKLOAD_KINDS.has(kind)) return ['spec', 'template'];
  return null;
}

export function podSpecPath(kind) {
  const t = podTemplatePath(kind);
  return t === null ? null : [...t, 'spec'];
}

export function podSpec(obj) {
  const p = podSpecPath(obj && obj.kind);
  if (!p) return null;
  const spec = get(obj, p);
  return isObject(spec) ? spec : null;
}

export function podLabels(obj) {
  const t = podTemplatePath(obj && obj.kind);
  if (!t) return {};
  const labels = get(obj, [...t, 'metadata', 'labels']);
  return isObject(labels) ? labels : {};
}

export function containersOf(obj, { includeInit = false } = {}) {
  const spec = podSpec(obj);
  if (!spec) return [];
  const list = [];
  const add = (arr, init) => {
    if (!Array.isArray(arr)) return;
    arr.forEach((c, i) => { if (isObject(c)) list.push({ container: c, index: i, init }); });
  };
  add(spec.containers, false);
  if (includeInit) add(spec.initContainers, true);
  return list;
}

export function containerPath(kind, index, init = false) {
  return [...podSpecPath(kind), init ? 'initContainers' : 'containers', index];
}

/** True when every key/value of `selector` is present in `labels`. Empty selectors match nothing. */
export function selectorMatches(selector, labels) {
  if (!isObject(selector)) return false;
  const entries = Object.entries(selector);
  if (entries.length === 0) return false;
  return entries.every(([k, v]) => isObject(labels) && String(labels[k]) === String(v));
}

export function formatLabels(labels) {
  if (!isObject(labels) || Object.keys(labels).length === 0) return '(none)';
  return Object.entries(labels).map(([k, v]) => `${k}=${v}`).join(', ');
}

export function pathToString(path) {
  return path.reduce((acc, key) => (typeof key === 'number' ? `${acc}[${key}]` : acc ? `${acc}.${key}` : String(key)), '');
}
