/**
 * Per-surface viewport-chunk captures.
 *
 * Each surface is split into N non-overlapping viewport-tall stills
 * (`01.png`, `02.png`, ...). Reads top-to-bottom the same way the
 * user scrolls the live surface — no full-page squashed shots, no
 * repeated content between stills.
 *
 * Run a single capture: `npx playwright test capture-stills.spec.ts -g today`
 * Run all: `npx playwright test capture-stills.spec.ts`
 *
 * Output: `docs/_screenshots/<outDir>/<NN>.png` per shot.
 */
import { test } from '@playwright/test';
import { captureViewportChunks } from './_capture-utils';

test.describe.configure({ mode: 'serial', timeout: 120_000 });

// ─── Hero ───────────────────────────────────────────────────────────

test('hero', async ({ page }) => {
  // README flagship — same /today URL, separate output dir so the
  // README's chunk references stay decoupled from the in-doc Today
  // hub stills (different cropping intent in the future is possible
  // without re-touching the README).
  await captureViewportChunks(page, {
    url: '/today',
    outDir: 'hero',
    maxPlaceholders: 0,
  });
});

// ─── Hub overviews ──────────────────────────────────────────────────

test('today', async ({ page }) => {
  await captureViewportChunks(page, {
    url: '/today',
    outDir: 'today',
    maxPlaceholders: 0,
  });
});

test('live', async ({ page }) => {
  await captureViewportChunks(page, {
    url: '/live?tab=now',
    outDir: 'live',
    maxPlaceholders: 1,
  });
});

test('context.health', async ({ page }) => {
  await captureViewportChunks(page, {
    url: '/context?tab=health',
    outDir: 'context/health',
    maxPlaceholders: 1,
  });
});

test('context.degradation', async ({ page }) => {
  await captureViewportChunks(page, {
    url: '/context?tab=degradation',
    outDir: 'context/degradation',
    maxPlaceholders: 1,
  });
});

test('context.cache', async ({ page }) => {
  await captureViewportChunks(page, {
    url: '/context?tab=cache',
    outDir: 'context/cache',
    maxPlaceholders: 1,
  });
});

test('harness.overview', async ({ page }) => {
  await captureViewportChunks(page, {
    url: '/harness?tab=overview',
    outDir: 'harness/overview',
    maxPlaceholders: 1,
  });
});

test('harness.charter', async ({ page }) => {
  await captureViewportChunks(page, {
    url: '/harness?tab=charter',
    outDir: 'harness/charter',
    maxPlaceholders: 1,
  });
});

test('harness.loop', async ({ page }) => {
  await captureViewportChunks(page, {
    url: '/harness?tab=loop',
    outDir: 'harness/loop',
    maxPlaceholders: 1,
  });
});

test('harness.tools', async ({ page }) => {
  await captureViewportChunks(page, {
    url: '/harness?tab=tools',
    outDir: 'harness/tools',
    maxPlaceholders: 1,
  });
});

test('harness.mcp', async ({ page }) => {
  await captureViewportChunks(page, {
    url: '/harness?tab=mcp',
    outDir: 'harness/mcp',
    maxPlaceholders: 1,
  });
});

test('harness.skills', async ({ page }) => {
  await captureViewportChunks(page, {
    url: '/harness?tab=skills',
    outDir: 'harness/skills',
    maxPlaceholders: 1,
  });
});

test('harness.subagents', async ({ page }) => {
  await captureViewportChunks(page, {
    url: '/harness?tab=subagents',
    outDir: 'harness/subagents',
    maxPlaceholders: 1,
  });
});

test('library.patterns', async ({ page }) => {
  await captureViewportChunks(page, {
    url: '/library?tab=patterns',
    outDir: 'library/patterns',
    maxPlaceholders: 1,
  });
});

test('library.history', async ({ page }) => {
  await captureViewportChunks(page, {
    url: '/library?tab=history',
    outDir: 'library/history',
    maxPlaceholders: 1,
  });
});

test('library.outcomes', async ({ page }) => {
  await captureViewportChunks(page, {
    url: '/library?tab=catalogue',
    outDir: 'library/outcomes',
    maxPlaceholders: 1,
  });
});

// ─── System surfaces ────────────────────────────────────────────────

test('system.system-page', async ({ page }) => {
  await captureViewportChunks(page, {
    url: '/system',
    outDir: 'system/system-page',
    maxPlaceholders: 1,
  });
});

test('system.account', async ({ page }) => {
  await captureViewportChunks(page, {
    url: '/account',
    outDir: 'system/account',
    maxPlaceholders: 1,
  });
});

test('system.settings', async ({ page }) => {
  await captureViewportChunks(page, {
    url: '/settings',
    outDir: 'system/settings',
    maxPlaceholders: 1,
  });
});

test('lifecycle.onboarding', async ({ page }) => {
  await captureViewportChunks(page, {
    url: '/onboarding',
    outDir: 'lifecycle/onboarding',
    maxPlaceholders: 1,
  });
});

test('actions.audit', async ({ page }) => {
  await captureViewportChunks(page, {
    url: '/actions',
    outDir: 'actions/audit',
    maxPlaceholders: 1,
  });
});

test('cost.detail', async ({ page }) => {
  await captureViewportChunks(page, {
    url: '/cost-detail',
    outDir: 'drills/cost-detail',
    maxPlaceholders: 1,
  });
});

test('rates', async ({ page }) => {
  await captureViewportChunks(page, {
    url: '/rates',
    outDir: 'rates/page',
    maxPlaceholders: 1,
  });
});

test('engineer-360', async ({ page }) => {
  await captureViewportChunks(page, {
    url: '/engineer-360',
    outDir: 'engineer-360/hub',
    maxPlaceholders: 2,
  });
});
