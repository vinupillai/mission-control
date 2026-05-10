/**
 * Mobile audit — capture key surfaces at 375x812 for visual review of
 * sparkline geometry, card-title wrapping, and overall responsive
 * layout. Outputs to docs/_screenshots/_mobile-audit/<surface>.png.
 */
import { test } from '@playwright/test';
import { captureSurface } from './_capture-utils';

test('mobile today', async ({ page }) => {
  await captureSurface(page, { url: '/today', outRelative: '_mobile-audit/today.png', width: 375, height: 812, fullPage: true, maxPlaceholders: 1 });
});
test('mobile live', async ({ page }) => {
  await captureSurface(page, { url: '/live?tab=now', outRelative: '_mobile-audit/live.png', width: 375, height: 812, fullPage: true, maxPlaceholders: 1 });
});
test('mobile context-health', async ({ page }) => {
  await captureSurface(page, { url: '/context?tab=health', outRelative: '_mobile-audit/context-health.png', width: 375, height: 812, fullPage: true, maxPlaceholders: 1 });
});
test('mobile context-cache', async ({ page }) => {
  await captureSurface(page, { url: '/context?tab=cache', outRelative: '_mobile-audit/context-cache.png', width: 375, height: 812, fullPage: true, maxPlaceholders: 1 });
});
test('mobile cost-detail', async ({ page }) => {
  await captureSurface(page, { url: '/cost-detail', outRelative: '_mobile-audit/cost-detail.png', width: 375, height: 812, fullPage: true, maxPlaceholders: 1 });
});
test('mobile harness-charter', async ({ page }) => {
  await captureSurface(page, { url: '/harness?tab=charter', outRelative: '_mobile-audit/harness-charter.png', width: 375, height: 812, fullPage: true, maxPlaceholders: 1 });
});
test('mobile library-history', async ({ page }) => {
  await captureSurface(page, { url: '/library?tab=history', outRelative: '_mobile-audit/library-history.png', width: 375, height: 812, fullPage: true, maxPlaceholders: 1 });
});
