import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyze, grade, score } from '../../src/core/analyze.js';
import { applyFix } from '../../src/core/fix.js';
import { RULES, imageTag, memoryToBytes } from '../../src/core/rules.js';
import { deployment, ruleIds, toYaml } from './helpers.mjs';

const svc = (selector = { app: 'web' }, ports = [{ port: 80, targetPort: 8080 }]) => ({ apiVersion: 'v1', kind: 'Service', metadata: { name: 'web' }, spec: { selector, ports } });

/** Asserts that `rule` fires on `text` and that applying its fix removes it. */
function assertFixes(text, rule) {
  const finding = analyze(text).findings.find((f) => f.ruleId === rule);
  assert.ok(finding, `${rule} should fire`);
  assert.ok(finding.fix, `${rule} should be auto-fixable`);
  const fixed = applyFix(text, finding.id);
  assert.equal(fixed.applied, true);
  assert.ok(!ruleIds(fixed.text).includes(rule), `${rule} should be gone after the fix`);
  return fixed.text;
}

test('the baseline workload is clean', () => {
  const r = analyze(toYaml(deployment(), svc()));
  assert.deepEqual(r.findings, []);
  assert.equal(r.score, 100);
});

test('every rule has the metadata the UI needs', () => {
  const ids = new Set();
  RULES.forEach((r) => {
    assert.ok(!ids.has(r.id), `duplicate id ${r.id}`);
    ids.add(r.id);
    assert.ok(['error', 'warning', 'info'].includes(r.severity));
    assert.ok(r.title && r.why && r.category, r.id);
    assert.match(r.docs, /^https:\/\/kubernetes\.io\/docs\//);
    if (r.fix) assert.ok(r.fixLabel, `${r.id} needs a fixLabel`);
  });
});

test('imageTag and memoryToBytes', () => {
  assert.equal(imageTag('nginx').kind, 'none');
  assert.equal(imageTag('nginx:latest').kind, 'latest');
  assert.equal(imageTag('registry:5000/team/app').kind, 'none', 'registry port is not a tag');
  assert.equal(imageTag('registry:5000/team/app:1.2').tag, '1.2');
  assert.equal(imageTag('nginx@sha256:abc').kind, 'digest');
  assert.equal(imageTag('').kind, 'missing');
  assert.equal(memoryToBytes('128Mi'), 128 * 2 ** 20);
  assert.equal(memoryToBytes('1G'), 1e9);
  assert.equal(memoryToBytes('lots'), null);
});

test('image-tag flags :latest and untagged images only', () => {
  assert.ok(ruleIds(toYaml(deployment({ image: 'nginx' }))).includes('image-tag'));
  assert.ok(ruleIds(toYaml(deployment({ image: 'nginx:latest' }))).includes('image-tag'));
  assert.ok(!ruleIds(toYaml(deployment({ image: 'nginx@sha256:0123' }))).includes('image-tag'));
});

test('missing-image is an error', () => {
  assert.ok(ruleIds(toYaml(deployment({ image: undefined }))).includes('missing-image'));
});

test('missing-requests and missing-memory-limit are fixed with sane values', () => {
  const text = toYaml(deployment({ resources: { requests: { memory: '1Gi' } } }));
  let fixed = assertFixes(text, 'missing-requests');
  fixed = assertFixes(fixed, 'missing-memory-limit');
  assert.match(fixed, /memory: 2048Mi/, 'limit is above the request (twice the request)');
  assert.match(fixed, /cpu: 100m/);
});

test('probes: fixed with a TCP probe on the container port; not required for Jobs', () => {
  const text = toYaml(deployment({ readinessProbe: undefined, livenessProbe: undefined }));
  let fixed = assertFixes(text, 'missing-readiness-probe');
  fixed = assertFixes(fixed, 'missing-liveness-probe');
  assert.match(fixed, /port: 8080/);
  const job = { apiVersion: 'batch/v1', kind: 'Job', metadata: { name: 'j' }, spec: { template: { spec: { containers: [{ name: 'j', image: 'busybox:1.36' }] } } } };
  assert.ok(!ruleIds(toYaml(job)).includes('missing-readiness-probe'));
  const noPort = analyze(toYaml(deployment({ ports: undefined, readinessProbe: undefined }))).findings.find((f) => f.ruleId === 'missing-readiness-probe');
  assert.equal(noPort.fix, null, 'no port means no safe automatic probe');
});

test('plaintext-secret-env moves the value to a secretKeyRef', () => {
  const text = toYaml(deployment({ env: [{ name: 'LOG_LEVEL', value: 'info' }, { name: 'API_KEY', value: 'abc' }] }));
  const ids = ruleIds(text).filter((id) => id === 'plaintext-secret-env');
  assert.equal(ids.length, 1, 'LOG_LEVEL is not a secret');
  const fixed = assertFixes(text, 'plaintext-secret-env');
  assert.match(fixed, /secretKeyRef:\n\s+name: web-secrets\n\s+key: api-key/);
  assert.doesNotMatch(fixed, /abc/);
});

test('security rules: privileged, hostNetwork, hostPath, runAsNonRoot, privilege escalation', () => {
  const d = deployment({ securityContext: { privileged: true } });
  d.spec.template.spec.hostNetwork = true;
  d.spec.template.spec.volumes = [{ name: 'root', hostPath: { path: '/' } }];
  delete d.spec.template.spec.securityContext;
  const text = toYaml(d);
  const ids = ruleIds(text);
  ['privileged', 'host-network', 'host-path', 'run-as-root', 'privilege-escalation'].forEach((id) => assert.ok(ids.includes(id), id));
  ['privileged', 'host-network', 'run-as-root', 'privilege-escalation'].forEach((id) => assertFixes(text, id));
});

test('selector rules: missing selector and selector/label mismatch', () => {
  const noSel = deployment();
  delete noSel.spec.selector;
  const fixed = assertFixes(toYaml(noSel), 'missing-selector');
  assert.match(fixed, /matchLabels:\n\s+app: web/);
  const mismatch = deployment();
  mismatch.spec.selector.matchLabels = { app: 'api' };
  assertFixes(toYaml(mismatch, svc({ app: 'api' })), 'selector-label-mismatch');
});

test('deprecated APIs are upgraded, and apps/v1 gets the now-required selector', () => {
  const old = deployment();
  old.apiVersion = 'extensions/v1beta1';
  delete old.spec.selector;
  const fixed = assertFixes(toYaml(old), 'deprecated-api');
  assert.match(fixed, /apiVersion: apps\/v1/);
  assert.ok(!ruleIds(fixed).includes('missing-selector'));
  const ing = { apiVersion: 'extensions/v1beta1', kind: 'Ingress', metadata: { name: 'i' }, spec: { backend: { serviceName: 'web', servicePort: 80 } } };
  const f = analyze(toYaml(ing)).findings.find((x) => x.ruleId === 'deprecated-api');
  assert.equal(f.fix, null, 'Ingress schema changed: no blind auto-fix');
});

test('service-selects-nothing suggests the closest workload', () => {
  const text = toYaml(deployment(), svc({ app: 'frontend' }));
  const f = analyze(text).findings.find((x) => x.ruleId === 'service-selects-nothing');
  assert.match(f.message, /app=frontend/);
  assert.match(f.message, /app=web/);
  assertFixes(text, 'service-selects-nothing');
  assert.ok(!ruleIds(toYaml(svc({ app: 'x' }))).includes('service-selects-nothing'), 'no workloads in file: cannot judge');
});

test('service-target-port: numeric and named ports', () => {
  const text = toYaml(deployment(), svc({ app: 'web' }, [{ port: 80, targetPort: 9090 }]));
  const fixed = assertFixes(text, 'service-target-port');
  assert.match(fixed, /targetPort: 8080/);
  const named = analyze(toYaml(deployment(), svc({ app: 'web' }, [{ port: 80, targetPort: 'http' }]))).findings.find((x) => x.ruleId === 'service-target-port');
  assert.equal(named.severity, 'error', 'an unknown named port is always broken');
  const defaulted = toYaml(deployment(), svc({ app: 'web' }, [{ port: 8080 }]));
  assert.ok(!ruleIds(defaulted).includes('service-target-port'), 'targetPort defaults to port');
});

test('ingress rules: pathType, wrong port, missing service', () => {
  const ing = (port, name = 'web') => ({
    apiVersion: 'networking.k8s.io/v1', kind: 'Ingress', metadata: { name: 'i' },
    spec: { rules: [{ http: { paths: [{ path: '/', backend: { service: { name, port: { number: port } } } }] } }] },
  });
  const text = toYaml(deployment(), svc(), ing(8080));
  const fixed = assertFixes(text, 'ingress-path-type');
  assert.match(fixed, /- path: \/\n\s+pathType: Prefix/, 'pathType is placed right after path');
  assertFixes(text, 'ingress-backend');
  const missing = analyze(toYaml(ing(80, 'nope'))).findings.find((x) => x.ruleId === 'ingress-backend');
  assert.equal(missing.severity, 'warning');
});

test('HPA rules: target missing, CPU requests required, single replica suppressed', () => {
  const hpa = (name = 'web') => ({ apiVersion: 'autoscaling/v2', kind: 'HorizontalPodAutoscaler', metadata: { name: 'h' }, spec: { scaleTargetRef: { apiVersion: 'apps/v1', kind: 'Deployment', name }, minReplicas: 2, maxReplicas: 5 } });
  assert.ok(ruleIds(toYaml(hpa('ghost'))).includes('hpa-target-missing'));
  const d = deployment({ resources: { limits: { memory: '256Mi' } } });
  d.spec.replicas = 1;
  const text = toYaml(d, hpa());
  assert.ok(!ruleIds(text).includes('single-replica'), 'HPA owns the replica count');
  const fixed = assertFixes(text, 'hpa-needs-cpu-requests');
  assert.match(fixed, /cpu: 100m/);
});

test('Secret rules: invalid base64 and secrets in files', () => {
  const secret = { apiVersion: 'v1', kind: 'Secret', metadata: { name: 's' }, data: { good: 'aGVsbG8=', bad: 'not base64!' } };
  const fixed = assertFixes(toYaml(secret), 'invalid-base64-secret');
  assert.match(fixed, /stringData:\n\s+bad: not base64!/);
  assert.match(fixed, /good: aGVsbG8=/);
  assert.ok(ruleIds(toYaml(secret)).includes('secret-in-git'));
});

test('missing-reference notes ConfigMaps, Secrets and PVCs not in the file', () => {
  const d = deployment({ envFrom: [{ configMapRef: { name: 'cfg' } }] });
  d.spec.template.spec.volumes = [{ name: 'data', persistentVolumeClaim: { claimName: 'pvc' } }];
  const found = analyze(toYaml(d)).findings.filter((f) => f.ruleId === 'missing-reference');
  assert.equal(found.length, 2);
  assert.notEqual(found[0].id, found[1].id, 'finding ids are unique');
  const cm = { apiVersion: 'v1', kind: 'ConfigMap', metadata: { name: 'cfg' } };
  assert.equal(analyze(toYaml(d, cm)).findings.filter((f) => f.ruleId === 'missing-reference').length, 1);
});

test('missing-name', () => {
  assert.ok(ruleIds('apiVersion: v1\nkind: ConfigMap\nmetadata: {}\n').includes('missing-name'));
  assert.ok(!ruleIds('apiVersion: v1\nkind: ConfigMap\nmetadata: {generateName: x-}\n').includes('missing-name'));
});

test('findings point at the exact line', () => {
  const text = [
    'apiVersion: apps/v1', 'kind: Deployment', 'metadata:', '  name: web', 'spec:', '  replicas: 2', '  selector:', '    matchLabels: {app: web}',
    '  template:', '    metadata:', '      labels: {app: web}', '    spec:', '      securityContext: {runAsNonRoot: true}', '      containers:',
    '        - name: web', '          image: nginx:latest',
  ].join('\n');
  const f = analyze(text).findings.find((x) => x.ruleId === 'image-tag');
  assert.equal(f.line, 16);
});

test('score and grade', () => {
  assert.equal(score([]), 100);
  assert.equal(score([{ severity: 'error' }, { severity: 'warning' }, { severity: 'info' }]), 82);
  assert.equal(score(Array(20).fill({ severity: 'error' })), 0);
  assert.equal(score([], [{ message: 'x' }]), 0, 'unreadable YAML scores 0');
  assert.equal(grade(95).label, 'Launch ready');
  assert.equal(grade(75).label, 'Almost there');
  assert.equal(grade(50).label, 'Needs work');
  assert.equal(grade(10).label, 'Not ready');
});

test('weird input never crashes the analyzer', () => {
  const inputs = [
    'apiVersion: apps/v1\nkind: Deployment\nmetadata: {name: x}\nspec: null\n',
    'apiVersion: apps/v1\nkind: Deployment\nmetadata: {name: x}\nspec: {template: {spec: {containers: "oops"}}}\n',
    'apiVersion: v1\nkind: Service\nmetadata: {name: s}\nspec: {selector: [1, 2], ports: "x"}\n',
    'apiVersion: networking.k8s.io/v1\nkind: Ingress\nmetadata: {name: i}\nspec: {rules: [null, {http: {paths: [null, {}]}}]}\n',
    'apiVersion: autoscaling/v2\nkind: HorizontalPodAutoscaler\nmetadata: {name: h}\nspec: {}\n',
    'apiVersion: v1\nkind: Pod\nmetadata: {name: p}\nspec: {containers: [null, 3, {name: c, image: "busybox:1", env: [null, {name: TOKEN}]}]}\n',
    'apiVersion: batch/v1\nkind: CronJob\nmetadata: {name: c}\nspec: {jobTemplate: {}}\n',
  ];
  inputs.forEach((text) => assert.doesNotThrow(() => analyze(text), text));
});
