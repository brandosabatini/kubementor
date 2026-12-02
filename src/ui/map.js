import { buildGraph, layoutGraph } from '../core/graph.js';
import { h, s } from './dom.js';

const KIND_COLORS = {
  Ingress: '#8b5cf6', Service: '#3a6df0', HorizontalPodAutoscaler: '#0ea5e9', PodDisruptionBudget: '#0ea5e9',
  Deployment: '#12927b', StatefulSet: '#12927b', DaemonSet: '#12927b', ReplicaSet: '#12927b', Pod: '#12927b',
  Job: '#12927b', CronJob: '#12927b', ConfigMap: '#d97706', Secret: '#db2777', PersistentVolumeClaim: '#64748b',
};

const short = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

export function renderMap(container, resources, { onSelect } = {}) {
  container.replaceChildren();
  if (resources.length === 0) {
    container.append(h('div', { class: 'empty' }, h('div', { class: 'big', 'aria-hidden': 'true' }, '🗺️'), h('h3', {}, 'Nothing to map yet'), h('p', {}, 'Add a Deployment and a Service to see how traffic reaches your Pods.')));
    return;
  }
  const graph = buildGraph(resources);
  const layout = layoutGraph(graph);
  const svg = s('svg', {
    viewBox: `0 0 ${layout.width} ${layout.height}`, role: 'group', preserveAspectRatio: 'xMinYMin meet',
    'aria-labelledby': 'map-title map-desc',
  });
  const broken = graph.edges.filter((e) => e.broken).length;
  svg.append(
    s('title', { id: 'map-title' }, 'Traffic and dependency map'),
    s('desc', { id: 'map-desc' }, `${graph.nodes.length} resources, ${graph.edges.length} connections, ${broken} broken. A text version follows the diagram.`),
  );
  const defs = s('defs');
  defs.append(
    s('marker', { id: 'arrow', viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' }, s('path', { d: 'M0,0 L10,5 L0,10 z', fill: 'var(--accent-2)' })),
    s('marker', { id: 'arrow-broken', viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' }, s('path', { d: 'M0,0 L10,5 L0,10 z', fill: 'var(--error)' })),
  );
  svg.append(defs);
  layout.columns.forEach((c) => svg.append(s('text', { class: 'map-col-title', x: c.x + 2, y: 24 }, c.title)));

  const edgeLayer = s('g');
  const labelLayer = s('g');
  graph.edges.forEach((e) => {
    const a = layout.positions.get(e.from);
    const b = layout.positions.get(e.to);
    if (!a || !b) return;
    const forward = b.x > a.x;
    const x1 = forward ? a.x + a.w : a.x;
    const x2 = forward ? b.x : b.x + b.w;
    const y1 = a.y + a.h / 2;
    const y2 = b.y + b.h / 2;
    const dx = Math.max(30, Math.abs(x2 - x1) / 2);
    const d = forward
      ? `M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2},${y2}`
      : `M${x1},${y1} C${x1 - dx},${y1} ${x2 + dx},${y2} ${x2},${y2}`;
    edgeLayer.append(s('path', { class: `map-edge${e.broken ? ' broken' : ''}`, d, 'marker-end': `url(#${e.broken ? 'arrow-broken' : 'arrow'})` }));
    labelLayer.append(s('text', {
      class: `map-edge-label${e.broken ? ' broken' : ''}`, x: (x1 + x2) / 2, y: (y1 + y2) / 2 - 6, 'text-anchor': 'middle',
    }, e.broken ? `✕ ${e.label}` : e.label));
  });
  svg.append(edgeLayer);

  graph.nodes.forEach((n) => {
    const p = layout.positions.get(n.id);
    const g = s('g', { class: `map-node${n.missing ? ' missing' : ''}`, transform: `translate(${p.x},${p.y})` });
    g.append(
      s('rect', { width: p.w, height: p.h, rx: 10 }),
      s('rect', { class: 'bar', width: 6, height: p.h, rx: 3, fill: n.missing ? 'var(--error)' : (KIND_COLORS[n.kind] || '#64748b') }),
      s('text', { class: 'k', x: 16, y: 21 }, n.missing ? `${n.kind} · missing` : n.kind),
      s('text', { class: 'n', x: 16, y: 41 }, short(n.name, 20)),
      s('title', {}, `${n.kind} ${n.name}${n.missing ? ' (not found)' : ''}`),
    );
    if (!n.missing && onSelect) {
      g.setAttribute('tabindex', '0');
      g.setAttribute('role', 'button');
      g.setAttribute('aria-label', `${n.kind} ${n.name}: show in editor`);
      g.style.cursor = 'pointer';
      const go = () => onSelect(n.resourceIndex);
      g.addEventListener('click', go);
      g.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); go(); } });
    }
    svg.append(g);
  });
  svg.append(labelLayer);

  container.append(
    h('p', { class: 'what' }, broken
      ? `⚠️ ${broken} broken connection${broken === 1 ? '' : 's'}: traffic or configuration will not reach its target. Red dashed lines show where.`
      : 'Every connection resolves: traffic can flow from entry point to Pods.'),
    h('div', { class: 'map-wrap' }, svg),
    h('div', { class: 'legend' },
      h('span', {}, h('i'), 'works'),
      h('span', {}, h('i', { class: 'broken' }), 'broken or missing'),
      h('span', {}, 'Click a box to jump to it in the editor.')),
    h('h3', {}, 'Connections'),
    graph.edges.length === 0
      ? h('p', { class: 'what' }, 'These resources do not refer to each other.')
      : h('ul', { class: 'connections' }, graph.edges.map((e) => {
        const from = graph.nodes.find((n) => n.id === e.from);
        const to = graph.nodes.find((n) => n.id === e.to);
        const note = !e.broken ? '' : to.missing ? (e.optional ? ' (not in this file)' : ' (no match: broken)') : ' (port mismatch: broken)';
        return h('li', { class: e.broken ? 'broken' : '' }, `${from.kind} “${from.name}” ${e.label} → ${to.kind} “${to.name}”${note}`);
      })),
  );
}
