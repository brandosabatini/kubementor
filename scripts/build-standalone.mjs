// Builds dist/kubementor.html: the whole app in ONE file that works offline
// when opened straight from disk (double-click). No server, no install.
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const bundle = await build({
  entryPoints: ['src/ui/app.js'], bundle: true, format: 'iife', minify: true, write: false, legalComments: 'inline', target: 'es2020',
});
const js = bundle.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
const css = await readFile('assets/styles.css', 'utf8');
const logo = `data:image/svg+xml;base64,${Buffer.from(await readFile('assets/logo.svg')).toString('base64')}`;
const hash = (s) => `'sha256-${createHash('sha256').update(s).digest('base64')}'`;

let html = await readFile('index.html', 'utf8');
html = html
  .replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src ${hash(js)}; style-src ${hash(css)}; img-src data:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'" />`)
  .replace('<link rel="icon" href="assets/favicon.svg" type="image/svg+xml" />', `<link rel="icon" href="${logo}" type="image/svg+xml" />`)
  .replace('<link rel="stylesheet" href="assets/styles.css" />', () => `<style>${css}</style>`)
  .replace('<script type="module" src="src/ui/app.js"></script>', '')
  .replace('src="assets/logo.svg"', `src="${logo}"`)
  .replace('href="./"', 'href="#"')
  .replace('</body>', () => `<script>${js}</script>\n</body>`);

await mkdir('dist', { recursive: true });
await writeFile('dist/kubementor.html', html);
console.log(`dist/kubementor.html written (${(html.length / 1024).toFixed(0)} KB)`);
