/**
 * Hero scroll-through video — README flagship.
 *
 * Records a 1440×900 viewport scroll-through of the Today hub and
 * saves the WebM video to `docs/_screenshots/hero/dashboard-scroll.webm`.
 * GitHub renders WebM inline via `<video>` in the README.
 *
 * Run: `cd ui && npx playwright test tests/capture-hero-scroll.spec.ts`
 */
import { test } from '@playwright/test';
import { captureScroll } from './_capture-utils';

test.use({
  viewport: { width: 1440, height: 900 },
  video: { mode: 'on', size: { width: 1440, height: 900 } },
});

// 120 s — covers up-to-30 s scroll + ready-waits + finalisation.
test.setTimeout(120_000);

test('hero scroll — Today hub viewport-sized scroll-through', async ({ page }) => {
  await captureScroll(page, {
    url: '/today',
    outRelative: 'hero/dashboard-scroll.webm',
  });
});
