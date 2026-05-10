/**
 * One-off capture script for the README hero shot.
 *
 * Loads /today at 1440×900 desktop dark-mode, waits for data to settle
 * (no skeletons, no "stale" badge), and saves the full-page screenshot
 * to `docs/_screenshots/hero/dashboard-full.png`.
 *
 * Run: `cd ui && npx playwright test tests/capture-hero.spec.ts`
 *
 * Re-run any time the dashboard changes — overwrites the existing
 * file. Delete this spec when the screenshot system stabilises (it's a
 * scratch file, not a regression test).
 */
import { test, expect } from '@playwright/test';
import * as fs from 'node:fs';
import * as path from 'node:path';

test('hero — Today hub at desktop width, dark mode, populated', async ({ page }) => {
  // Seed the active runtime so the page hydrates against real data
  // rather than the empty-state placeholder.
  await page.addInitScript(`
    try {
      window.localStorage.setItem(
        'mc:prefs:v1',
        JSON.stringify({ 'runtime.active': { id: 'claude_code' } }),
      );
    } catch (e) {}
  `);

  // 1440×900 — the standard laptop viewport, matching the responsive
  // harness's "desktop" preset and big enough to fit the hero strip
  // + KPI tiles + first row of charts above the fold.
  await page.setViewportSize({ width: 1440, height: 900 });

  await page.goto('http://127.0.0.1:5173/today', { waitUntil: 'domcontentloaded' });

  // Wait for at least one real number to appear in the KPI strip — a
  // sentinel that the data-fetch resolved and the UI is no longer
  // skeleton-only. The KPI tiles render their values inside a
  // `.num.text-3xl` (the hero numeric class), so wait for any non-empty
  // one to appear.
  await page.waitForFunction(
    () => {
      const tiles = document.querySelectorAll('.num.text-3xl, .num.text-2xl');
      return Array.from(tiles).some((t) => {
        const txt = (t.textContent || '').trim();
        return txt.length > 0 && txt !== '—' && txt !== '--';
      });
    },
    { timeout: 15_000 },
  );

  // Settle pass — sparklines + charts finish their initial paint after
  // data resolves. 1.5 s is enough for ResizeObserver-driven recompute
  // + framer fade-in on the cards we kept animated.
  await page.waitForTimeout(1_500);

  // Hide the cursor + any overlays that would distract from the shot.
  await page.evaluate(() => {
    document.body.style.cursor = 'none';
  });

  // ESM has no __dirname; resolve relative to cwd. Playwright runs the
  // spec from `ui/`, so the docs folder is one level up.
  const outDir = path.resolve(process.cwd(), '..', 'docs', '_screenshots', 'hero');
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, 'dashboard-full.png');

  await page.screenshot({
    path: outPath,
    fullPage: true,
  });

  // eslint-disable-next-line no-console
  console.log(`[capture-hero] wrote ${outPath}`);
  expect(fs.existsSync(outPath)).toBe(true);
});
