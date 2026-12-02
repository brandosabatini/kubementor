import { test, expect } from '@playwright/test';

test('works on a phone: stacked layout, no sideways scrolling, fixes apply', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  const editor = await page.locator('.editor').boundingBox();
  const results = await page.locator('#results').boundingBox();
  expect(results.y).toBeGreaterThan(editor.y);
  await page.locator('#fix-all').click();
  await expect(page.locator('#score')).toHaveText('94');
});
