/**
 * Hub scroll-through videos — Tier 1 documentation.
 *
 * One WebM per top-level hub, viewport-sized at 1440×900, smooth
 * scroll top → bottom. Replaces ~30 of the per-card detail stills
 * that the original tracker called for: a viewport-sized scroll
 * shows every section in context as the reader sees it, and the
 * doc text already explains each panel — the pictures don't have
 * to be cards, they can be the actual page in motion.
 *
 * Output:
 *   docs/_screenshots/today/scroll.webm
 *   docs/_screenshots/live/scroll.webm
 *   docs/_screenshots/context/scroll.webm
 *   docs/_screenshots/harness/scroll.webm
 *   docs/_screenshots/library/scroll.webm
 *
 * Run: `cd ui && npx playwright test tests/capture-hub-scrolls.spec.ts`
 *
 * Each test gets ~30–60 s; expect ~5 minutes total.
 */
import { test } from '@playwright/test';
import { captureScroll } from './_capture-utils';

test.use({
  viewport: { width: 1440, height: 900 },
  video: { mode: 'on', size: { width: 1440, height: 900 } },
});

// 90 s — the auto-derived scroll runs up to 30 s, plus ready-waits +
// hold + finalisation. Default 30 s timeout fires mid-scroll for the
// longer surfaces.
test.setTimeout(120_000);

const HUBS: Array<{ name: string; url: string; out: string }> = [
  { name: 'today',   url: '/today',                   out: 'today/scroll.webm' },
  { name: 'live',    url: '/live?tab=now',            out: 'live/scroll.webm' },
  { name: 'context', url: '/context?tab=health',      out: 'context/scroll.webm' },
  { name: 'harness', url: '/harness?tab=overview',    out: 'harness/scroll.webm' },
  { name: 'library', url: '/library?tab=patterns',    out: 'library/scroll.webm' },
];

for (const hub of HUBS) {
  test(`hub scroll — ${hub.name} (${hub.url})`, async ({ page }) => {
    await captureScroll(page, {
      url: hub.url,
      outRelative: hub.out,
      // Hubs may legitimately have nothing to show on some panels
      // (no live session, no patterns yet) — those render their own
      // empty-state copy which doesn't trip the placeholder counter.
      // Allow up to 1 placeholder so a hub with one quiet card still
      // captures cleanly.
      maxPlaceholders: 1,
    });
  });
}
