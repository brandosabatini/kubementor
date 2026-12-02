import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Writable, Readable } from 'node:stream';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { analyze } from '../../src/core/analyze.js';
import { explainCron } from '../../src/core/cron.js';
import { diffLines, diffStats } from '../../src/core/diff.js';
import { annotateFields, describeCpu, explainResource } from '../../src/core/explain.js';
import { applyFix, fixAll } from '../../src/core/fix.js';
import { buildGraph, layoutGraph } from '../../src/core/graph.js';
import { parseManifests } from '../../src/core/parse.js';
import { SAMPLES, SAMPLES_BY_ID } from '../../src/core/samples.js';
import { decodeShare, encodeShare } from '../../src/core/share.js';
import { main } from '../../bin/kubementor.mjs';

const resourcesOf = (text) => parseManifests(text).resources;

// ------------------------------------------------------------- samples ----

test('every sample parses cleanly and the production-ready one scores 100', () => {
  SAMPLES.forEach((s) => assert.equal(analyze(s.yaml).errors.length, 0, s.id));
  assert.equal(analyze(SAMPLES_BY_ID['production-ready'].yaml).score, 100);
  SAMPLES.filter((s) => s.id !== 'production-ready').forEach((s) => assert.ok(analyze(s.yaml).score < 90, `${s.id} should have something to teach`));
});

test('the first-app sample reproduces the classic “it deploys but nothing works” bugs', () => {
  const ids = analyze(SAMPLES_BY_ID['first-app'].yaml).findings.map((f) => f.ruleId);
  ['service-selects-nothing', 'ingress-backend', 'ingress-path-type', 'plaintext-secret-env', 'image-tag'].forEach((id) => assert.ok(ids.includes(id), id));
});

// ----------------------------------------------------------------- fix ----

test('fixAll leaves no auto-fixable findings on any sample and never makes the score worse', () => {
  SAMPLES.forEach((s) => {
    const before = analyze(s.yaml);
    const result = fixAll(s.yaml);
    const after = analyze(result.text);
    assert.equal(after.errors.length, 0, `${s.id}: output must be valid YAML`);
    assert.equal(after.fixable, 0, `${s.id}: still fixable: ${after.findings.filter((f) => f.fix).map((f) => f.ruleId)}`);
    assert.ok(after.score >= before.score, s.id);
  });
});

test('fixAll takes the first-app sample from failing to launch ready', () => {
  const after = analyze(fixAll(SAMPLES_BY_ID['first-app'].yaml).text);
  assert.ok(after.score >= 90, `score ${after.score}`);
  assert.equal(after.counts.error, 0);
  assert.ok(after.findings.some((f) => f.ruleId === 'image-tag'), 'pinning a version needs a human');
});

test('fixAll is idempotent', () => {
  const once = fixAll(SAMPLES_BY_ID['first-app'].yaml).text;
  const twice = fixAll(once);
  assert.equal(twice.applied.length, 0);
  assert.equal(twice.text, once);
});

test('fixes refuse to run on broken YAML and on unknown findings', () => {
  assert.equal(fixAll('a: [').applied.length, 0);
  assert.match(fixAll('a: [').reason, /syntax/);
  assert.equal(applyFix(SAMPLES[0].yaml, 'nope@0:x').applied, false);
  assert.equal(applyFix('a: [', 'x').applied, false);
});

test('fixAll does not mutate its input string semantics (pure)', () => {
  const text = SAMPLES_BY_ID['autoscaling'].yaml;
  const copy = `${text}`;
  fixAll(text);
  assert.equal(text, copy);
});

// --------------------------------------------------------------- graph ----

test('graph connects Ingress → Service → Deployment → ConfigMap for the healthy sample', () => {
  const g = buildGraph(resourcesOf(SAMPLES_BY_ID['production-ready'].yaml));
  const pairs = g.edges.map((e) => `${e.from.split('/')[0]}>${e.to.split('/')[0]}:${e.broken}`);
  assert.deepEqual(pairs.sort(), ['Deployment>ConfigMap:false', 'Ingress>Service:false', 'Service>Deployment:false']);
  assert.ok(g.nodes.every((n) => !n.missing));
});

test('graph shows broken links as ghost nodes', () => {
  const g = buildGraph(resourcesOf(SAMPLES_BY_ID['first-app'].yaml));
  assert.equal(g.edges.filter((e) => e.broken).length, 2);
  assert.ok(g.nodes.some((n) => n.missing && n.name === 'app=frontend'));
  const fixed = buildGraph(resourcesOf(fixAll(SAMPLES_BY_ID['first-app'].yaml).text));
  const required = fixed.edges.filter((e) => !e.optional);
  assert.ok(required.every((e) => !e.broken), 'after fixing, traffic flows end to end');
});

test('graph links an HPA to its target', () => {
  const g = buildGraph(resourcesOf(SAMPLES_BY_ID['autoscaling'].yaml));
  assert.ok(g.edges.some((e) => e.label === 'scales 2–10' && !e.broken));
});

test('layout puts columns left to right with no overlapping nodes', () => {
  const g = buildGraph(resourcesOf(SAMPLES_BY_ID['production-ready'].yaml));
  const l = layoutGraph(g);
  const boxes = [...l.positions.values()];
  boxes.forEach((a, i) => boxes.slice(i + 1).forEach((b) => {
    const overlap = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    assert.ok(!overlap);
  }));
  assert.ok(l.width > 0 && l.height > 0);
  assert.deepEqual(l.columns.map((c) => c.title), ['Entry', 'Routing & scaling', 'Workloads', 'Config & storage']);
});

// ------------------------------------------------------------- explain ----

test('explains a Deployment in plain English', () => {
  const [res] = resourcesOf(SAMPLES_BY_ID['production-ready'].yaml).filter((r) => r.obj.kind === 'Deployment');
  const e = explainResource(res.obj);
  assert.match(e.whatIs, /identical Pods/);
  assert.ok(e.sentences.includes('Keeps 3 Pods running.'));
  assert.ok(e.sentences.some((s) => /listens on port 8080/.test(s) && /256Mi/.test(s)));
  assert.ok(e.fields.some((f) => f.path === 'spec.template.spec.containers[0].image' && f.value === 'nginxinc/nginx-unprivileged:1.27'));
});

test('explains Services, Ingresses, HPAs and CronJobs', () => {
  const all = SAMPLES.flatMap((s) => resourcesOf(s.yaml)).map((r) => explainResource(r.obj));
  const by = (kind) => all.find((e) => e.kind === kind);
  assert.ok(by('Service').sentences.some((s) => s.includes('web.default.svc.cluster.local')));
  assert.ok(by('Ingress').sentences.some((s) => s.startsWith('Requests to shop.example.com/')));
  assert.ok(by('HorizontalPodAutoscaler').sentences[0].includes('between 2 and 10 Pods'));
  assert.ok(by('CronJob').sentences[0].includes('at 02:30 on weekdays'));
  assert.ok(by('Secret').sentences[0].startsWith('Holds 1 key'));
  assert.match(explainResource({ kind: 'Widget', apiVersion: 'x/v1' }).whatIs, /does not explain/);
});

test('field annotations and CPU wording', () => {
  const fields = annotateFields({ apiVersion: 'v1', kind: 'Service', metadata: { name: 's' }, spec: { type: 'NodePort', ports: [{ port: 80, nodePort: 30080 }] } });
  assert.ok(fields.find((f) => f.path === 'spec.ports[0].nodePort'));
  assert.equal(describeCpu('250m'), '250m CPU (0.25 cores)');
  assert.equal(describeCpu('1'), '1 CPU (1 core)');
});

test('cron explanations', () => {
  assert.match(explainCron('*/5 * * * *'), /^Runs every 5 minutes\./);
  assert.match(explainCron('0 * * * *'), /^Runs every hour at minute 0\./);
  assert.match(explainCron('30 2 * * *'), /^Runs at 02:30 every day\./);
  assert.match(explainCron('0 9 * * 1'), /^Runs at 09:00 on Mondays\./);
  assert.match(explainCron('0 0 1 * *'), /on day 1 of the month/);
  assert.match(explainCron('0 0 1 1 *'), /in January/);
  assert.match(explainCron('@daily'), /once a day/);
  assert.equal(explainCron('bogus'), null);
  assert.equal(explainCron('1-5 * * * *'), null);
});

// ---------------------------------------------------------- diff/share ----

test('diffLines finds added and removed lines', () => {
  const d = diffLines('a\nb\nc\n', 'a\nx\nc\nd\n');
  assert.deepEqual(d.map((x) => `${x.type}:${x.text}`), ['same:a', 'del:b', 'add:x', 'same:c', 'add:d']);
  assert.deepEqual(diffStats(d), { add: 2, del: 1 });
  assert.deepEqual(diffStats(diffLines('same', 'same')), { add: 0, del: 0 });
  assert.deepEqual(diffStats(diffLines('a\nb', 'c\nd', { maxCells: 1 })), { add: 2, del: 2 });
});

test('share links round-trip any text, including Unicode, and reject junk', () => {
  const text = `${SAMPLES[0].yaml}# ünïcødé ✓ 漢字\n`;
  const hash = encodeShare(text);
  assert.match(hash, /^m=[A-Za-z0-9_-]+$/, 'URL-safe');
  assert.equal(decodeShare(`#${hash}`), text);
  assert.equal(decodeShare(''), null);
  assert.equal(decodeShare('#other=1'), null);
  assert.equal(decodeShare('#m=%%%'), null);
});

// ----------------------------------------------------------------- CLI ----

function sink() {
  let out = '';
  return { stream: new Writable({ write(c, _e, cb) { out += c; cb(); } }), get text() { return out; } };
}

async function cli(args, stdinText = '') {
  const stdout = sink();
  const stderr = sink();
  const code = await main(args, { stdout: stdout.stream, stderr: stderr.stream, stdin: Readable.from([stdinText]) });
  return { code, out: stdout.text, err: stderr.text };
}

test('CLI: exit codes follow --fail-on', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'km-'));
  const good = join(dir, 'good.yaml');
  const bad = join(dir, 'bad.yaml');
  await writeFile(good, SAMPLES_BY_ID['production-ready'].yaml);
  await writeFile(bad, SAMPLES_BY_ID['first-app'].yaml);
  assert.equal((await cli([good])).code, 0);
  const r = await cli([bad]);
  assert.equal(r.code, 1);
  assert.match(r.out, /24\/100 \(Not ready\)/);
  assert.equal((await cli([bad, '--fail-on', 'never'])).code, 0);
  assert.equal((await cli(['--help'])).code, 0);
  assert.equal((await cli([])).code, 2);
  assert.equal((await cli(['--bogus', good])).code, 2);
  assert.equal((await cli([join(dir, 'missing.yaml')])).code, 2);
  assert.equal((await cli([good, '--fail-on=sometimes'])).code, 2);
});

test('CLI: --json and stdin', async () => {
  const r = await cli(['-', '--json'], SAMPLES_BY_ID['autoscaling'].yaml);
  const [report] = JSON.parse(r.out);
  assert.equal(report.file, '-');
  assert.ok(report.findings.some((f) => f.ruleId === 'hpa-needs-cpu-requests' && f.autoFix));
});

test('CLI: --fix rewrites the file', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'km-'));
  const file = join(dir, 'app.yaml');
  await writeFile(file, SAMPLES_BY_ID['old-tutorial'].yaml);
  const r = await cli([file, '--fix']);
  assert.equal(r.code, 0);
  assert.match(r.out, /100\/100/);
  assert.match(await readFile(file, 'utf8'), /apiVersion: batch\/v1\n/);
});

test('CLI: YAML syntax errors always fail', async () => {
  const r = await cli(['-', '--fail-on', 'never'], 'kind: [');
  assert.equal(r.code, 1);
  assert.match(r.out, /YAML/);
});
