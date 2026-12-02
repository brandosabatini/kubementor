import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseManifests, splitDocuments, stringifyManifests } from '../../src/core/parse.js';
import { locatePath } from '../../src/core/locate.js';

test('splits multi-document YAML and remembers start lines', () => {
  const docs = splitDocuments('a: 1\n---\nb: 2\n--- # comment\n\nc: 3\n');
  assert.deepEqual(docs.map((d) => d.startLine), [1, 3, 5]);
});

test('ignores empty and comment-only documents', () => {
  const { resources, errors } = parseManifests('---\n# only a comment\n---\n\n---\napiVersion: v1\nkind: ConfigMap\nmetadata: {name: x}\n');
  assert.equal(errors.length, 0);
  assert.equal(resources.length, 1);
});

test('reports YAML syntax errors with the editor line and keeps other documents', () => {
  const text = 'apiVersion: v1\nkind: ConfigMap\nmetadata: {name: ok}\n---\napiVersion: v1\nkind: Service\nmetadata:\n  name: [broken\n';
  const { resources, errors } = parseManifests(text);
  assert.equal(resources.length, 1);
  assert.equal(errors.length, 1);
  assert.ok(errors[0].line >= 5 && errors[0].line <= 9, `line was ${errors[0].line}`);
  assert.match(errors[0].message, /YAML syntax error/);
});

test('requires apiVersion and kind', () => {
  const { errors } = parseManifests('kind: Pod\nmetadata: {name: x}\n');
  assert.match(errors[0].message, /apiVersion/);
  const second = parseManifests('- a\n- b\n');
  assert.match(second.errors[0].message, /not a Kubernetes object/);
});

test('flattens kind: List', () => {
  const { resources } = parseManifests(JSON.stringify({ apiVersion: 'v1', kind: 'List', items: [{ apiVersion: 'v1', kind: 'ConfigMap', metadata: { name: 'a' } }, { apiVersion: 'v1', kind: 'Secret', metadata: { name: 'b' } }] }));
  assert.deepEqual(resources.map((r) => r.obj.kind), ['ConfigMap', 'Secret']);
});

test('handles Windows line endings', () => {
  const { resources, errors } = parseManifests('apiVersion: v1\r\nkind: ConfigMap\r\nmetadata:\r\n  name: x\r\n');
  assert.equal(errors.length, 0);
  assert.equal(resources[0].obj.metadata.name, 'x');
});

test('rejects oversized and non-string input without throwing', () => {
  assert.match(parseManifests('a'.repeat(600 * 1024)).errors[0].message, /larger/);
  assert.match(parseManifests(null).errors[0].message, /text/);
});

test('round-trips through stringifyManifests', () => {
  const objs = [{ apiVersion: 'v1', kind: 'ConfigMap', metadata: { name: 'a' }, data: { port: '80' } }];
  const again = parseManifests(stringifyManifests(objs)).resources.map((r) => r.obj);
  assert.deepEqual(again, objs);
});

test('locatePath finds nested keys and list items', () => {
  const lines = [
    'apiVersion: apps/v1', 'kind: Deployment', 'spec:', '  template:', '    spec:', '      containers:',
    '        - name: a', '          image: x', '        - name: b', '          env:', '            - name: TOKEN', '              value: t',
  ];
  assert.equal(locatePath(lines, ['spec', 'template', 'spec', 'containers', 1, 'env', 0]), 10);
  assert.equal(locatePath(lines, ['spec', 'template', 'spec', 'containers', 0, 'image']), 7);
  assert.equal(locatePath(lines, ['spec', 'template', 'spec', 'containers', 1, 'readinessProbe']), 8, 'falls back to deepest existing line');
  assert.equal(locatePath(['# c', 'kind: X'], []), 1, 'skips leading comments');
});

test('locatePath supports lists at the same indent as their key', () => {
  const lines = ['spec:', '  ports:', '  - port: 80', '  - port: 81', '    targetPort: 9000', '  selector:', '    app: x'];
  assert.equal(locatePath(lines, ['spec', 'ports', 1, 'targetPort']), 4);
  assert.equal(locatePath(lines, ['spec', 'selector']), 5);
});
