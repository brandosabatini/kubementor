#!/usr/bin/env node
// KubeMentor command line: review manifests in a terminal or CI pipeline.
//   kubementor deploy.yaml [more.yaml ...] [--fix] [--json] [--fail-on error|warning|info|never]
import { readFile, writeFile } from 'node:fs/promises';
import { analyze } from '../src/core/analyze.js';
import { fixAll } from '../src/core/fix.js';

const HELP = `KubeMentor: Kubernetes YAML review for humans

Usage: kubementor <file.yaml|-> [...] [options]

Options:
  --fix              Apply every automatic fix and write the files back
  --json             Print machine-readable results
  --fail-on <level>  Exit 1 if a finding at this level or worse exists
                     (error | warning | info | never). Default: error
  -h, --help         Show this help
`;

const ORDER = { error: 0, warning: 1, info: 2 };
const ICON = { error: '✖ must fix  ', warning: '▲ should fix', info: '• tip       ' };

export async function main(argv, io = { stdout: process.stdout, stderr: process.stderr, stdin: process.stdin }) {
  const files = [];
  let fix = false;
  let json = false;
  let failOn = 'error';
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '-h' || a === '--help') { io.stdout.write(HELP); return 0; }
    else if (a === '--fix') fix = true;
    else if (a === '--json') json = true;
    else if (a === '--fail-on') failOn = argv[++i];
    else if (a.startsWith('--fail-on=')) failOn = a.slice(10);
    else if (a.startsWith('-') && a !== '-') { io.stderr.write(`Unknown option ${a}\n\n${HELP}`); return 2; }
    else files.push(a);
  }
  if (!['error', 'warning', 'info', 'never'].includes(failOn)) { io.stderr.write(`--fail-on must be error, warning, info or never\n`); return 2; }
  if (files.length === 0) { io.stderr.write(HELP); return 2; }

  const results = [];
  for (const file of files) {
    let text;
    try {
      text = file === '-' ? await readStdin(io.stdin) : await readFile(file, 'utf8');
    } catch (err) {
      io.stderr.write(`Cannot read ${file}: ${err.message}\n`);
      return 2;
    }
    let applied = [];
    if (fix && file !== '-') {
      const fixed = fixAll(text);
      applied = fixed.applied;
      if (applied.length) { await writeFile(file, fixed.text); text = fixed.text; }
    }
    results.push({ file, applied: applied.length, review: analyze(text) });
  }

  if (json) {
    io.stdout.write(`${JSON.stringify(results.map(({ file, applied, review }) => ({
      file, score: review.score, grade: review.grade.label, fixesApplied: applied, counts: review.counts,
      syntaxErrors: review.errors,
      findings: review.findings.map(({ ruleId, severity, title, message, resource, line, path, fix: f }) => ({ ruleId, severity, title, message, resource, line, path, autoFix: f ? f.label : null })),
    })), null, 2)}\n`);
  } else {
    results.forEach(({ file, applied, review }) => {
      io.stdout.write(`\n${file}: ${review.score}/100 (${review.grade.label})${applied ? `, ${applied} fixes applied` : ''}\n`);
      review.errors.forEach((e) => io.stdout.write(`  ✖ YAML        line ${e.line}: ${e.message}\n`));
      review.findings.forEach((f) => io.stdout.write(`  ${ICON[f.severity]}  ${f.resource} (line ${f.line}): ${f.message}${f.fix ? `  [auto-fix: ${f.fix.label}]` : ''}\n`));
      if (!review.errors.length && !review.findings.length) io.stdout.write('  ✔ No problems found.\n');
    });
    io.stdout.write('\n');
  }

  if (results.some((r) => r.review.errors.length)) return 1;
  if (failOn === 'never') return 0;
  const worst = results.flatMap((r) => r.review.findings).some((f) => ORDER[f.severity] <= ORDER[failOn]);
  return worst ? 1 : 0;
}

function readStdin(stdin) {
  return new Promise((ok, fail) => {
    let data = '';
    stdin.setEncoding('utf8');
    stdin.on('data', (c) => { data += c; });
    stdin.on('end', () => ok(data));
    stdin.on('error', fail);
  });
}

import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const isMain = process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
if (isMain) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}
