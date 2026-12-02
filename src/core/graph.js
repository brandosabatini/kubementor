import {
  WORKLOAD_KINDS, containersOf, formatLabels, get, isObject, nameOf, namespaceOf, podLabels, podSpec, selectorMatches,
} from './k8s.js';
import { ingressBackends } from './rules.js';

const COLUMN = {
  Ingress: 0,
  Service: 1,
  HorizontalPodAutoscaler: 1,
  PodDisruptionBudget: 1,
  ConfigMap: 3,
  Secret: 3,
  PersistentVolumeClaim: 3,
};

export const COLUMN_TITLES = ['Entry', 'Routing & scaling', 'Workloads', 'Config & storage'];

function columnOf(kind) {
  if (kind in COLUMN) return COLUMN[kind];
  return WORKLOAD_KINDS.has(kind) ? 2 : 3;
}

const keyOf = (kind, ns, name) => `${kind}/${ns}/${name}`;

/**
 * Builds a dependency graph showing how traffic and configuration flow
 * between the resources in the file. Missing targets become "ghost" nodes so
 * broken links are visible, not silently dropped.
 */
export function buildGraph(resources) {
  const nodes = new Map();
  const edges = [];
  resources.forEach((r) => {
    const id = keyOf(r.obj.kind, namespaceOf(r.obj), nameOf(r.obj));
    if (!nodes.has(id)) {
      nodes.set(id, { id, kind: r.obj.kind, name: nameOf(r.obj), column: columnOf(r.obj.kind), missing: false, resourceIndex: r.index });
    }
  });
  const ghost = (kind, ns, name, column = columnOf(kind)) => {
    const id = `ghost:${keyOf(kind, ns, name)}`;
    if (!nodes.has(id)) nodes.set(id, { id, kind, name, column, missing: true, resourceIndex: null });
    return id;
  };
  const workloads = resources.filter((r) => WORKLOAD_KINDS.has(r.obj.kind));

  resources.forEach((r) => {
    const o = r.obj;
    const ns = namespaceOf(o);
    const from = keyOf(o.kind, ns, nameOf(o));

    if (o.kind === 'Ingress') {
      ingressBackends(o).forEach((b) => {
        const svc = resources.find((x) => x.obj.kind === 'Service' && nameOf(x.obj) === b.service && namespaceOf(x.obj) === ns);
        const port = b.portName || b.portNumber;
        if (!svc) {
          edges.push({ from, to: ghost('Service', ns, b.service), label: `port ${port}`, broken: true });
          return;
        }
        const ports = (get(svc.obj, ['spec', 'ports'], []) || []).filter(isObject);
        const ok = ports.length === 0 || ports.some((p) => (b.portName ? p.name === b.portName : Number(p.port) === Number(b.portNumber)));
        edges.push({ from, to: keyOf('Service', ns, b.service), label: `port ${port}`, broken: !ok });
      });
    }

    if (o.kind === 'Service' || o.kind === 'PodDisruptionBudget') {
      const selector = o.kind === 'Service' ? get(o, ['spec', 'selector']) : get(o, ['spec', 'selector', 'matchLabels']);
      if (isObject(selector) && Object.keys(selector).length > 0) {
        const matched = workloads.filter((w) => namespaceOf(w.obj) === ns && selectorMatches(selector, podLabels(w.obj)));
        matched.forEach((w) => edges.push({ from, to: keyOf(w.obj.kind, ns, nameOf(w.obj)), label: 'selects', broken: false }));
        if (matched.length === 0) {
          edges.push({ from, to: ghost('Pods', ns, formatLabels(selector), 2), label: 'selects', broken: true });
        }
      }
    }

    if (o.kind === 'HorizontalPodAutoscaler') {
      const ref = get(o, ['spec', 'scaleTargetRef'], {}) || {};
      const target = resources.find((x) => x.obj.kind === ref.kind && nameOf(x.obj) === ref.name && namespaceOf(x.obj) === ns);
      const to = target ? keyOf(ref.kind, ns, ref.name) : ghost(ref.kind || 'Workload', ns, ref.name || '?', 2);
      const min = get(o, ['spec', 'minReplicas'], 1);
      const max = get(o, ['spec', 'maxReplicas'], '?');
      edges.push({ from, to, label: `scales ${min}–${max}`, broken: !target });
    }

    if (WORKLOAD_KINDS.has(o.kind)) {
      const refs = new Map();
      const add = (kind, name, label) => { if (name && !refs.has(`${kind}/${name}`)) refs.set(`${kind}/${name}`, { kind, name, label }); };
      containersOf(o, { includeInit: true }).forEach(({ container }) => {
        (Array.isArray(container.env) ? container.env : []).forEach((e) => {
          add('ConfigMap', get(e, ['valueFrom', 'configMapKeyRef', 'name']), 'env');
          add('Secret', get(e, ['valueFrom', 'secretKeyRef', 'name']), 'env');
        });
        (Array.isArray(container.envFrom) ? container.envFrom : []).forEach((e) => {
          add('ConfigMap', get(e, ['configMapRef', 'name']), 'envFrom');
          add('Secret', get(e, ['secretRef', 'name']), 'envFrom');
        });
      });
      const spec = podSpec(o) || {};
      (Array.isArray(spec.volumes) ? spec.volumes : []).forEach((v) => {
        add('ConfigMap', get(v, ['configMap', 'name']), 'mounts');
        add('Secret', get(v, ['secret', 'secretName']), 'mounts');
        add('PersistentVolumeClaim', get(v, ['persistentVolumeClaim', 'claimName']), 'mounts');
      });
      refs.forEach(({ kind, name, label }) => {
        const exists = resources.some((x) => x.obj.kind === kind && nameOf(x.obj) === name && namespaceOf(x.obj) === ns);
        edges.push({ from, to: exists ? keyOf(kind, ns, name) : ghost(kind, ns, name), label, broken: !exists, optional: true });
      });
    }
  });

  return { nodes: [...nodes.values()], edges };
}

/** Deterministic column layout. Returns node positions and the canvas size. */
export function layoutGraph(graph, { nodeWidth = 190, nodeHeight = 56, colGap = 96, rowGap = 26, top = 44, left = 16 } = {}) {
  const columns = [[], [], [], []];
  graph.nodes.forEach((n) => columns[n.column].push(n));
  const used = columns.map((c, i) => (c.length ? i : -1)).filter((i) => i >= 0);
  const xOf = new Map(used.map((col, i) => [col, left + i * (nodeWidth + colGap)]));
  const rows = Math.max(1, ...columns.map((c) => c.length));
  const height = top + rows * (nodeHeight + rowGap);
  const positions = new Map();
  columns.forEach((col, ci) => {
    const offset = ((rows - col.length) * (nodeHeight + rowGap)) / 2;
    col.forEach((n, ri) => positions.set(n.id, { x: xOf.get(ci), y: top + offset + ri * (nodeHeight + rowGap), w: nodeWidth, h: nodeHeight }));
  });
  const width = left * 2 + Math.max(1, used.length) * nodeWidth + Math.max(0, used.length - 1) * colGap;
  return { positions, width, height, columns: used.map((ci) => ({ title: COLUMN_TITLES[ci], x: xOf.get(ci) })) };
}
