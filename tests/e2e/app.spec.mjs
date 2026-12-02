import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { encodeShare } from '../../src/core/share.js';

const ready = async (page, url = '/') => {
  const problems = [];
  page.on('pageerror', (e) => problems.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
  await page.goto(url);
  await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
  return problems;
};

test('loads the first example and reviews it', async ({ page }) => {
  const problems = await ready(page);
  await expect(page.locator('#score')).toHaveText('24');
  await expect(page.locator('#grade')).toHaveText('Not ready');
  await expect(page.locator('#chips')).toContainText('4 must fix');
  await expect(page.locator('#panel-review .finding')).toHaveCount(12);
  await expect(page.locator('#panel-review .finding').first()).toContainText('Password in plain text');
  expect(problems).toEqual([]);
});

test('“Why it matters” teaches and links to the docs', async ({ page }) => {
  await ready(page);
  const first = page.locator('#panel-review .finding').first();
  await first.getByText('Why it matters').click();
  await expect(first.locator('.why')).toContainText('Git history');
  await expect(first.locator('.why a')).toHaveAttribute('href', /kubernetes\.io\/docs/);
});

test('a single fix updates the editor and can be undone', async ({ page }) => {
  await ready(page);
  const before = await page.locator('#yaml').inputValue();
  await page.getByRole('button', { name: /Point selector at the matching Pods/ }).click();
  await expect(page.locator('#yaml')).not.toHaveValue(before);
  await expect(page.locator('#toast')).toContainText('Fixed: Service routes to no Pods');
  await expect(page.locator('#panel-review')).not.toContainText('Service routes to no Pods');
  // Fixing the selector reveals the next layer of the bug: the wrong targetPort.
  await expect(page.locator('#panel-review')).toContainText('Service targetPort is not a container port');
  await page.locator('#toast-action').click();
  await expect(page.locator('#yaml')).toHaveValue(before);
});

test('“Fix automatically” takes the app from 24 to launch ready and shows the diff', async ({ page }) => {
  await ready(page);
  await page.locator('#fix-all').click();
  await expect(page.locator('#score')).toHaveText('94');
  await expect(page.locator('#grade')).toHaveText('Launch ready');
  await expect(page.locator('#tab-changes')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#panel-changes .diff .add').first()).toBeVisible();
  await expect(page.locator('#panel-changes')).toContainText('secretKeyRef');
  await expect(page.locator('#fix-all')).toBeDisabled();
  await expect(page.locator('#yaml')).not.toHaveValue(/hunter2/);
});

test('the traffic map shows broken links, then heals after fixing', async ({ page }) => {
  await ready(page);
  await page.locator('#tab-map').click();
  await expect(page.locator('#panel-map')).toContainText('2 broken connections');
  await expect(page.locator('#panel-map .map-node.missing')).toHaveCount(1);
  await expect(page.locator('#panel-map .map-edge.broken')).toHaveCount(2);
  await page.locator('#fix-all').click();
  await page.locator('#tab-map').click();
  await expect(page.locator('#panel-map')).toContainText('Service “web” selects → Deployment “web”');
  await expect(page.locator('#panel-map .connections')).toContainText('Ingress “web” port 80 → Service “web”');
});

test('clicking a map node or a finding jumps to the line in the editor', async ({ page }) => {
  await ready(page);
  await page.locator('#tab-map').click();
  await page.getByRole('button', { name: 'Service web: show in editor' }).click();
  const selected = await page.locator('#yaml').evaluate((el) => el.value.slice(el.selectionStart, el.selectionEnd));
  expect(selected).toBe('apiVersion: v1');
  await page.locator('#tab-review').click();
  await page.locator('#panel-review .finding').first().locator('.res-link').click();
  const line = await page.locator('#yaml').evaluate((el) => el.value.slice(el.selectionStart, el.selectionEnd));
  expect(line.trim()).toBe('- name: DB_PASSWORD');
});

test('explain tab describes every resource', async ({ page }) => {
  await ready(page);
  await page.locator('#tab-explain').click();
  await expect(page.locator('#panel-explain .res-card')).toHaveCount(3);
  await expect(page.locator('#panel-explain')).toContainText('A Service gives a group of Pods one stable name');
  await page.locator('#panel-explain .res-card').first().getByText(/Field by field/).click();
  await expect(page.locator('#panel-explain table.fields').first()).toContainText('spec.selector.matchLabels');
});

test('every example loads and the production-ready one scores 100', async ({ page }) => {
  await ready(page);
  const options = await page.locator('#sample option').evaluateAll((os) => os.map((o) => o.value).filter(Boolean));
  expect(options).toHaveLength(5);
  for (const id of options) {
    await page.locator('#sample').selectOption(id);
    await expect(page.locator('#score')).not.toHaveText('–');
  }
  await page.locator('#sample').selectOption('production-ready');
  await expect(page.locator('#score')).toHaveText('100');
  await expect(page.locator('#panel-review')).toContainText('Ready to launch');
});

test('typing re-analyzes and YAML errors point at their line', async ({ page }) => {
  await ready(page);
  await page.locator('#clear-btn').click();
  await expect(page.locator('#score')).toHaveText('–');
  await page.locator('#yaml').fill('apiVersion: v1\nkind: Service\nmetadata:\n  name: [oops\n');
  await expect(page.locator('#grade')).toHaveText('Fix the YAML first');
  await expect(page.locator('#panel-review .parse-errors')).toContainText('YAML syntax error');
  await expect(page.locator('#gutter .err')).toHaveCount(1);
});

test('Tab inserts spaces in the editor', async ({ page }) => {
  await ready(page);
  await page.locator('#clear-btn').click();
  await page.locator('#yaml').press('Tab');
  await expect(page.locator('#yaml')).toHaveValue('  ');
});

test('opening a file loads it locally', async ({ page }) => {
  await ready(page);
  await page.locator('#file-input').setInputFiles({ name: 'mine.yaml', mimeType: 'text/yaml', buffer: Buffer.from('apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: mine\ndata:\n  a: b\n') });
  await expect(page.locator('#sample-desc')).toContainText('Opened mine.yaml');
  await expect(page.locator('#score')).toHaveText('100');
});

test('share links restore the manifest from the URL fragment', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await ready(page);
  await page.locator('#sample').selectOption('autoscaling');
  await page.locator('#share-btn').click();
  await expect(page.locator('#toast')).toContainText('Share link copied');
  const url = await page.evaluate(() => navigator.clipboard.readText());
  expect(url).toContain('#m=');
  const other = await context.newPage();
  await ready(other, url.replace(/^https?:\/\/[^/]+/, ''));
  await expect(other.locator('#yaml')).toHaveValue(/HorizontalPodAutoscaler/);
  await expect(other.locator('#sample-desc')).toContainText('share link');
});

test('a malicious share link cannot inject HTML', async ({ page }) => {
  const evil = 'apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: "<img src=x onerror=window.__pwned=1>"\n';
  await ready(page, `/#${encodeShare(evil)}`);
  await page.locator('#tab-explain').click();
  await expect(page.locator('#panel-explain h3').first()).toHaveText('<img src=x onerror=window.__pwned=1>');
  expect(await page.locator('#panel-explain img').count()).toBe(0);
  expect(await page.evaluate(() => window.__pwned)).toBeUndefined();
});

test('tabs work with the keyboard', async ({ page }) => {
  await ready(page);
  await page.locator('#tab-review').focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#tab-explain')).toBeFocused();
  await expect(page.locator('#panel-explain')).toBeVisible();
  await page.keyboard.press('End');
  await expect(page.locator('#tab-changes')).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#tab-review')).toHaveAttribute('aria-selected', 'true');
});

test('theme toggle persists', async ({ page }) => {
  await ready(page);
  const initial = await page.locator('html').getAttribute('data-theme');
  await page.locator('#theme-toggle').click();
  const flipped = initial === 'dark' ? 'light' : 'dark';
  await expect(page.locator('html')).toHaveAttribute('data-theme', flipped);
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', flipped);
});

test('makes no network requests beyond its own static files', async ({ page }) => {
  const external = [];
  page.on('request', (r) => { if (!r.url().startsWith('http://127.0.0.1')) external.push(r.url()); });
  await ready(page);
  await page.locator('#fix-all').click();
  await page.locator('#tab-map').click();
  expect(external).toEqual([]);
});

for (const theme of ['light', 'dark']) {
  test(`has no serious accessibility violations (${theme} theme)`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme });
    await ready(page);
    for (const tab of ['review', 'explain', 'map', 'changes']) {
      await page.locator(`#tab-${tab}`).click();
      if (tab === 'review') await page.locator('#panel-review details').first().locator('summary').click();
      const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
      const serious = results.violations.filter((v) => ['serious', 'critical'].includes(v.impact));
      expect(serious.map((v) => `${tab}: ${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`)).toEqual([]);
    }
  });
}
