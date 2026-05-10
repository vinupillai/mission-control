/**
 * Hero capture — README flagship shot.
 *
 * Loads `/today` at 1440×900 dark-mode populated and saves the
 * full-page screenshot to `docs/_screenshots/hero/dashboard-full.png`.
 *
 * The readiness-wait + capture flow lives in `_capture-utils.ts`; see
 * that file for the composite "page is settled" signal that combines
 * networkidle + skeleton count + text-placeholder count.
 *
 * Run: `cd ui && npx playwright test tests/capture-hero.spec.ts`
 *
 * Re-run any time the dashboard changes — overwrites the file.
 */
import { test } from '@playwright/test';
import { captureSurface } from './_capture-utils';

test('hero — Today hub at desktop width, dark mode, populated', async ({ page }) => {
  await captureSurface(page, {
    url: '/today',
    outRelative: 'hero/dashboard-full.png',
    width: 1440,
    height: 900,
    fullPage: true,
    // The hero shot must look polished — zero placeholders allowed.
    // If a card legitimately has nothing to show (e.g. no live
    // session), it falls back to its empty state which won't trigger
    // the placeholder counter.
    maxPlaceholders: 0,
  });
});
