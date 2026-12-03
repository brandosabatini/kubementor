import { test, expect } from '@playwright/test';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

// The single-file build must work when opened straight from disk.
test('dist/kubementor.html works offline from a file:// URL', async ({ page }) => {
  const problems = [];
  page.on('pageerror', (e) => problems.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
  const requests = [];
  page.on('request', (r) => { if (!r.url().startsWith('file:') && !r.url().startsWith('data:')) requests.push(r.url()); });
  await page.goto(pathToFileURL(resolve('dist/kubementor.html')).href);
  await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
  await expect(page.locator('#score')).toHaveText('24');
  await page.locator('#fix-all').click();
  await expect(page.locator('#score')).toHaveText('94');
  await page.locator('#tab-map').click();
  await expect(page.locator('#panel-map .map-node')).toHaveCount(4); // 3 resources + the Secret the fix asks you to create
  await expect(page.locator('.brand img')).toHaveJSProperty('complete', true);
  expect(await page.locator('.brand img').evaluate((img) => img.naturalWidth)).toBeGreaterThan(0);
  expect(problems).toEqual([]);
  expect(requests).toEqual([]);
});
