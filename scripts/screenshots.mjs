// Regenerates every image in docs/screenshots from the real app.
// Usage: npm run screenshots   (set CHROME_PATH to use a system Chrome)
import { mkdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { chromium } from '@playwright/test';
import { startServer } from './serve.mjs';

const OUT = 'docs/screenshots';
const server = await startServer(4190);
const base = 'http://127.0.0.1:4190';
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });
await mkdir(OUT, { recursive: true });

async function open(opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: 'light', bypassCSP: true, ...opts });
  const page = await ctx.newPage();
  await page.goto(base);
  await page.waitForSelector('body[data-ready="true"]');
  await page.addStyleTag({ content: '*{caret-color:transparent!important}' });
  return page;
}
const shot = (page, name) => page.screenshot({ path: `${OUT}/${name}.png` });

// 1. The review of a typical first deployment.
let page = await open();
await page.locator('#panel-review .finding').nth(1).locator('summary').click();
await shot(page, '01-review');

// 2. Traffic map with broken links.
await page.locator('#tab-map').click();
await shot(page, '02-traffic-map-broken');

// 3. One click: fix everything, see the diff.
await page.locator('#fix-all').click();
await page.waitForTimeout(700);
await shot(page, '03-fix-all-diff');

// 4. Healed map.
await page.locator('#tab-map').click();
await page.waitForTimeout(100);
await shot(page, '04-traffic-map-fixed');

// 5. Explain tab with field-by-field table open.
await page.locator('#tab-explain').click();
await page.locator('#panel-explain details').first().locator('summary').click();
await shot(page, '05-explain');
await page.context().close();

// 6. Autoscaler gotcha in dark mode.
page = await open({ colorScheme: 'dark' });
await page.locator('#sample').selectOption('autoscaling');
await page.locator('#panel-review .finding').first().locator('summary').click();
await shot(page, '06-dark-autoscaler');
await page.context().close();

// 7. Phone.
page = await open({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
await page.evaluate(() => window.scrollTo(0, document.getElementById('results').offsetTop - 8));
await shot(page, '07-mobile');
await page.context().close();

// 8. CLI output rendered as a terminal.
const cli = spawnSync(process.execPath, ['bin/kubementor.mjs', 'examples/first-app.yaml', 'examples/production-ready.yaml'], { encoding: 'utf8' }).stdout.replace(/^\n/, '');
const ctx = await browser.newContext({ viewport: { width: 1440, height: 560 }, deviceScaleFactor: 2 });
page = await ctx.newPage();
await page.setContent('<body style="margin:0;background:#0b1120;padding:28px;font:14.5px/1.6 ui-monospace,Menlo,Consolas,monospace;color:#dfe7f7"><div style="color:#7ee2c8">$ npx kubementor examples/first-app.yaml examples/production-ready.yaml</div><pre id="o" style="margin:0;white-space:pre-wrap"></pre><div style="color:#7ee2c8">$ echo $?  <span style="color:#ff8a94">1</span>  <span style="color:#93a0bd"># fails the CI job until the must-fix items are fixed</span></div></body>');
await page.locator('#o').evaluate((el, text) => { el.textContent = text; }, cli);
await shot(page, '08-cli');
await ctx.close();

// 9. Devpost thumbnail / cover (3:2).
page = await (await browser.newContext({ viewport: { width: 1200, height: 800 }, deviceScaleFactor: 1.5 })).newPage();
await page.goto(`${base}/docs/cover.html`);
await page.waitForLoadState('networkidle');
await shot(page, '00-cover');

await browser.close();
server.close();
console.log('Screenshots written to', OUT);
