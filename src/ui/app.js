import { analyze } from '../core/analyze.js';
import { diffLines, diffStats } from '../core/diff.js';
import { explainResource } from '../core/explain.js';
import { applyFix, fixAll } from '../core/fix.js';
import { MAX_INPUT_BYTES } from '../core/parse.js';
import { SAMPLES, SAMPLES_BY_ID } from '../core/samples.js';
import { decodeShare, encodeShare } from '../core/share.js';
import { h } from './dom.js';
import { renderMap } from './map.js';

const $ = (id) => document.getElementById(id);
const els = {
  yaml: $('yaml'), gutter: $('gutter'), status: $('status'), sample: $('sample'), sampleDesc: $('sample-desc'),
  fileInput: $('file-input'), uploadBtn: $('upload-btn'), shareBtn: $('share-btn'), clearBtn: $('clear-btn'),
  score: $('score'), ringBar: $('ring-bar'), ring: $('ring'), grade: $('grade'), gradeSub: $('grade-sub'), chips: $('chips'),
  fixAll: $('fix-all'), countReview: $('count-review'), countChanges: $('count-changes'),
  panels: { review: $('panel-review'), explain: $('panel-explain'), map: $('panel-map'), changes: $('panel-changes') },
  toast: $('toast'), toastText: $('toast-text'), toastAction: $('toast-action'), announcer: $('announcer'), theme: $('theme-toggle'),
};

const state = { baseline: '', history: [], review: null, timer: null, toastTimer: null };
const RING = 2 * Math.PI * 44;

// ---------------------------------------------------------------- editor --

function updateGutter(errorLines = new Set()) {
  const count = els.yaml.value.split('\n').length;
  const frag = document.createDocumentFragment();
  for (let i = 1; i <= count; i += 1) {
    if (errorLines.has(i)) frag.append(h('span', { class: 'err', title: 'Problem on this line' }, `● ${i}`), '\n');
    else frag.append(`${i}\n`);
  }
  els.gutter.replaceChildren(frag);
  els.gutter.scrollTop = els.yaml.scrollTop;
}

function goToLine(line) {
  const lines = els.yaml.value.split('\n');
  const target = Math.min(Math.max(1, line), lines.length);
  const start = lines.slice(0, target - 1).reduce((n, l) => n + l.length + 1, 0);
  els.yaml.focus();
  els.yaml.setSelectionRange(start, start + lines[target - 1].length);
  const lineHeight = parseFloat(getComputedStyle(els.yaml).lineHeight) || 21;
  els.yaml.scrollTop = Math.max(0, (target - 3) * lineHeight);
}

function setText(text, { baseline = false, record = true } = {}) {
  if (record && els.yaml.value !== text) state.history.push(els.yaml.value);
  if (state.history.length > 50) state.history.shift();
  els.yaml.value = text;
  if (baseline) { state.baseline = text; state.history = []; }
  run();
}

// ---------------------------------------------------------------- review --

function run() {
  const text = els.yaml.value;
  const review = analyze(text);
  state.review = review;
  updateGutter(new Set(review.errors.map((e) => e.line)));
  renderStatus(review);
  renderSummary(review);
  renderReview(review);
  renderExplain(review);
  renderMap(els.panels.map, review.resources, { onSelect: (i) => goToLine(review.resources[i].line) });
  renderChanges();
}

function scheduleRun() {
  clearTimeout(state.timer);
  state.timer = setTimeout(run, 200);
}

function renderStatus(review) {
  const n = review.resources.length;
  const kids = [h('span', {}, `${n} resource${n === 1 ? '' : 's'} found`)];
  if (review.errors.length) {
    kids.push(h('span', { class: 'bad' }, `${review.errors.length} YAML problem${review.errors.length === 1 ? '' : 's'}:`));
    review.errors.slice(0, 3).forEach((e) => kids.push(h('button', { class: 'linkish', type: 'button', onclick: () => goToLine(e.line) }, `line ${e.line}`)));
  }
  els.status.replaceChildren(...kids);
}

function renderSummary(review) {
  const empty = els.yaml.value.trim() === '';
  const value = empty ? 0 : review.score;
  els.score.textContent = empty ? '–' : String(value);
  els.ringBar.setAttribute('stroke-dashoffset', String(RING * (1 - value / 100)));
  const tone = empty ? 'ok' : review.grade.tone;
  els.ring.className = `ring tone-${tone}`;
  els.ringBar.setAttribute('class', `ring-bar tone-${tone}`);
  if (empty) {
    els.grade.textContent = 'Paste a manifest';
    els.gradeSub.textContent = 'Or pick an example. KubeMentor checks it as you type.';
  } else if (review.errors.length) {
    els.grade.textContent = 'Fix the YAML first';
    els.gradeSub.textContent = 'The file has syntax problems, so Kubernetes would reject it.';
  } else {
    els.grade.textContent = review.grade.label;
    els.gradeSub.textContent = review.findings.length === 0
      ? 'No problems found. Read the Explain tab to learn what each part does.'
      : `${review.findings.length} thing${review.findings.length === 1 ? '' : 's'} to look at before you kubectl apply.`;
  }
  const chips = [];
  [['error', 'must fix', '⛔'], ['warning', 'should fix', '⚠️'], ['info', 'tip', '💡']].forEach(([sev, label, icon]) => {
    const n = review.counts[sev];
    if (n) chips.push(h('span', { class: `chip ${sev}` }, h('span', { 'aria-hidden': 'true' }, icon), `${n} ${label}${sev === 'info' && n > 1 ? 's' : ''}`));
  });
  els.chips.replaceChildren(...chips);
  els.fixAll.disabled = review.fixable === 0;
  els.fixAll.textContent = review.fixable ? `✨ Fix ${review.fixable} issue${review.fixable === 1 ? '' : 's'} automatically` : '✨ Nothing to auto-fix';
  els.countReview.textContent = String(review.findings.length + review.errors.length);
  els.announcer.textContent = empty ? '' : `Score ${value} out of 100. ${review.counts.error} must fix, ${review.counts.warning} should fix, ${review.counts.info} tip${review.counts.info === 1 ? '' : 's'}.`;
}

function renderReview(review) {
  const panel = els.panels.review;
  const items = [];
  if (review.errors.length) {
    items.push(h('div', { class: 'parse-errors', role: 'alert' },
      h('strong', {}, 'The YAML could not be read'),
      h('ul', {}, review.errors.map((e) => h('li', {}, h('button', { class: 'res-link', type: 'button', onclick: () => goToLine(e.line) }, `line ${e.line}`), ' ', e.message)))));
  }
  if (!review.findings.length && !review.errors.length) {
    items.push(els.yaml.value.trim() === ''
      ? h('div', { class: 'empty' }, h('div', { class: 'big', 'aria-hidden': 'true' }, '📝'), h('h3', {}, 'Nothing to review yet'), h('p', {}, 'Paste a Deployment, Service, Ingress or any other manifest, open a file, or choose an example above.'))
      : h('div', { class: 'empty' }, h('div', { class: 'big', 'aria-hidden': 'true' }, '🚀'), h('h3', {}, 'Ready to launch'), h('p', {}, 'No problems found. Open the Explain tab to see what every field does.')));
  }
  review.findings.forEach((f) => {
    const sevLabel = { error: 'Must fix', warning: 'Should fix', info: 'Tip' }[f.severity];
    items.push(h('article', { class: `finding ${f.severity}`, 'aria-label': `${sevLabel}: ${f.title}` },
      h('header', {},
        h('span', { class: `sev ${f.severity}` }, sevLabel),
        h('h3', {}, f.title),
        h('button', { class: 'res-link', type: 'button', title: 'Show in editor', onclick: () => goToLine(f.line) }, `${f.resource} · line ${f.line}`)),
      h('p', { class: 'msg' }, f.message),
      h('details', {},
        h('summary', {}, 'Why it matters'),
        h('p', { class: 'why' }, f.why, ' ', h('a', { href: f.docs, target: '_blank', rel: 'noopener noreferrer' }, 'Kubernetes docs ↗'))),
      h('div', { class: 'actions' },
        f.fix ? h('button', { class: 'btn', type: 'button', 'data-fix': f.id, onclick: () => onFix(f) }, `🔧 ${f.fix.label}`) : h('span', { class: 'note' }, 'Needs a human decision: no automatic fix.'),
        f.fix && f.fix.note ? h('span', { class: 'note' }, f.fix.note) : null,
        h('span', { class: 'category' }, f.category))));
  });
  panel.replaceChildren(...items);
}

function renderExplain(review) {
  const panel = els.panels.explain;
  if (!review.resources.length) {
    panel.replaceChildren(h('div', { class: 'empty' }, h('div', { class: 'big', 'aria-hidden': 'true' }, '📖'), h('h3', {}, 'Nothing to explain yet'), h('p', {}, 'Every resource you add gets a plain-English summary and a field-by-field guide.')));
    return;
  }
  panel.replaceChildren(...review.resources.map((r) => {
    const e = explainResource(r.obj);
    return h('article', { class: 'res-card' },
      h('header', {}, h('span', { class: 'kind' }, e.kind), h('h3', {}, e.name),
        e.namespace !== 'default' ? h('span', { class: 'category' }, `namespace ${e.namespace}`) : null,
        h('button', { class: 'res-link', type: 'button', onclick: () => goToLine(r.line) }, `line ${r.line}`)),
      h('p', { class: 'what' }, e.whatIs),
      e.sentences.length ? h('ul', {}, e.sentences.map((t) => h('li', {}, t))) : null,
      e.fields.length ? h('details', {},
        h('summary', {}, `Field by field (${e.fields.length})`),
        h('table', { class: 'fields' },
          h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Field'), h('th', { scope: 'col' }, 'Value'), h('th', { scope: 'col' }, 'What it means'))),
          h('tbody', {}, e.fields.map((f) => h('tr', {}, h('td', {}, h('code', {}, f.path)), h('td', { class: 'val' }, f.value), h('td', {}, f.meaning)))))) : null);
  }));
}

function renderChanges() {
  const panel = els.panels.changes;
  const current = els.yaml.value;
  const diff = diffLines(state.baseline, current);
  const stats = diffStats(diff);
  els.countChanges.textContent = String(stats.add + stats.del);
  if (stats.add + stats.del === 0) {
    panel.replaceChildren(h('div', { class: 'empty' }, h('div', { class: 'big', 'aria-hidden': 'true' }, '🧾'), h('h3', {}, 'No changes yet'),
      h('p', {}, 'When you apply fixes, every changed line shows up here so you can see exactly what KubeMentor did and learn from it.')));
    return;
  }
  panel.replaceChildren(
    h('div', { class: 'diff-head' },
      h('span', { class: 'stats' }, `+${stats.add} added, −${stats.del} removed since you loaded this file. Comments are not kept in fixed output.`),
      h('button', { class: 'btn', type: 'button', onclick: copyYaml }, '📋 Copy YAML'),
      h('button', { class: 'btn', type: 'button', onclick: downloadYaml }, '⬇ Download'),
      h('button', { class: 'btn', type: 'button', onclick: undo, disabled: state.history.length === 0 }, '↶ Undo')),
    h('div', { class: 'diff', role: 'region', 'aria-label': 'Line-by-line changes' },
      diff.map((d) => h('div', { class: d.type }, h('span', { class: 'sr-only' }, d.type === 'add' ? 'added: ' : d.type === 'del' ? 'removed: ' : ''), d.text))),
  );
}

// ---------------------------------------------------------------- actions --

function toast(message, { undoable = false } = {}) {
  clearTimeout(state.toastTimer);
  els.toastText.textContent = message;
  els.toastAction.hidden = !undoable;
  els.toast.hidden = false;
  state.toastTimer = setTimeout(() => { els.toast.hidden = true; }, 5000);
}

function onFix(finding) {
  const result = applyFix(els.yaml.value, finding.id);
  if (!result.applied) { toast(result.reason); return; }
  setText(result.text);
  toast(`Fixed: ${finding.title}`, { undoable: true });
  const next = els.panels.review.querySelector('[data-fix]');
  (next || els.panels.review).focus();
}

function onFixAll() {
  const before = state.review.score;
  const result = fixAll(els.yaml.value);
  if (!result.applied.length) { toast(result.reason || 'Nothing to fix automatically.'); return; }
  setText(result.text);
  toast(`Applied ${result.applied.length} fix${result.applied.length === 1 ? '' : 'es'}: score ${before} → ${state.review.score}`, { undoable: true });
  selectTab('changes');
}

function undo() {
  if (!state.history.length) return;
  setText(state.history.pop(), { record: false });
  toast('Undone');
}

async function copyText(text, okMessage) {
  try {
    await navigator.clipboard.writeText(text);
    toast(okMessage);
  } catch {
    toast('Copy failed: your browser blocked clipboard access.');
  }
}

function copyYaml() { copyText(els.yaml.value, 'YAML copied to clipboard'); }

function downloadYaml() {
  const url = URL.createObjectURL(new Blob([els.yaml.value], { type: 'text/yaml' }));
  const a = h('a', { href: url, download: 'manifest.fixed.yaml' });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function share() {
  const hash = encodeShare(els.yaml.value);
  const url = `${location.origin}${location.pathname}#${hash}`;
  history.replaceState(null, '', `#${hash}`);
  copyText(url, url.length > 8000 ? 'Link copied (it is long: some apps may cut it)' : 'Share link copied. The YAML lives in the link itself, not on a server.');
}

function loadSample(id) {
  const sample = SAMPLES_BY_ID[id];
  if (!sample) return;
  els.sample.value = id;
  els.sampleDesc.textContent = sample.description;
  els.sampleDesc.hidden = false;
  setText(sample.yaml, { baseline: true });
}

function loadFile(file) {
  if (!file) return;
  if (file.size > MAX_INPUT_BYTES) { toast('That file is too large (limit 512 KB).'); return; }
  file.text().then((text) => {
    els.sample.value = '';
    els.sampleDesc.textContent = `Opened ${file.name}. It stays on your computer.`;
    setText(text, { baseline: true });
  });
}

// ---------------------------------------------------------------- tabs ----

const TAB_IDS = ['review', 'explain', 'map', 'changes'];
function selectTab(id, focus = false) {
  TAB_IDS.forEach((t) => {
    const tab = $(`tab-${t}`);
    const on = t === id;
    tab.setAttribute('aria-selected', String(on));
    tab.tabIndex = on ? 0 : -1;
    els.panels[t].hidden = !on;
    if (on && focus) tab.focus();
  });
}

function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  els.theme.textContent = theme === 'dark' ? '☀️ Light' : '🌙 Dark';
  els.theme.setAttribute('aria-pressed', String(theme === 'dark'));
  els.theme.setAttribute('aria-label', theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme');
  try { localStorage.setItem('kubementor-theme', theme); } catch { /* private mode */ }
}

// ---------------------------------------------------------------- init ----

function init() {
  els.sample.append(h('option', { value: '' }, 'Choose an example…'), ...SAMPLES.map((s) => h('option', { value: s.id }, s.title)));
  els.sample.addEventListener('change', () => { if (els.sample.value) loadSample(els.sample.value); });
  els.yaml.addEventListener('input', scheduleRun);
  els.yaml.addEventListener('scroll', () => { els.gutter.scrollTop = els.yaml.scrollTop; });
  els.yaml.addEventListener('keydown', (ev) => {
    if (ev.key === 'Tab' && !ev.shiftKey && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
      // Insert two spaces (YAML forbids tabs). Escape then Tab leaves the editor.
      if (state.escaped) { state.escaped = false; return; }
      ev.preventDefault();
      els.yaml.setRangeText('  ', els.yaml.selectionStart, els.yaml.selectionEnd, 'end');
      scheduleRun();
    }
    state.escaped = ev.key === 'Escape';
  });
  els.yaml.addEventListener('dragover', (ev) => ev.preventDefault());
  els.yaml.addEventListener('drop', (ev) => { ev.preventDefault(); loadFile(ev.dataTransfer.files[0]); });
  els.fileInput.addEventListener('change', () => { loadFile(els.fileInput.files[0]); els.fileInput.value = ''; });
  els.uploadBtn.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); els.fileInput.click(); } });
  els.shareBtn.addEventListener('click', share);
  els.clearBtn.addEventListener('click', () => {
    els.sample.value = '';
    els.sampleDesc.textContent = 'Paste your own manifest. Several documents separated by --- are fine.';
    setText('', { baseline: true });
    els.yaml.focus();
  });
  els.fixAll.addEventListener('click', onFixAll);
  els.toastAction.addEventListener('click', () => { undo(); });
  els.theme.addEventListener('click', () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'));
  TAB_IDS.forEach((t, i) => {
    const tab = $(`tab-${t}`);
    tab.addEventListener('click', () => selectTab(t));
    tab.addEventListener('keydown', (ev) => {
      const delta = { ArrowRight: 1, ArrowLeft: -1 }[ev.key];
      if (delta) { ev.preventDefault(); selectTab(TAB_IDS[(i + delta + TAB_IDS.length) % TAB_IDS.length], true); }
      if (ev.key === 'Home') { ev.preventDefault(); selectTab(TAB_IDS[0], true); }
      if (ev.key === 'End') { ev.preventDefault(); selectTab(TAB_IDS[TAB_IDS.length - 1], true); }
    });
  });

  let theme = null;
  try { theme = localStorage.getItem('kubementor-theme'); } catch { /* ignore */ }
  setTheme(theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));

  const shared = decodeShare(location.hash);
  if (shared !== null) {
    els.sampleDesc.textContent = 'Loaded from a share link. The YAML was in the link itself; nothing was downloaded from a server.';
    setText(shared, { baseline: true });
  } else {
    loadSample(SAMPLES[0].id);
  }
  document.body.dataset.ready = 'true';
}

init();
