/**
 * Capture utilities — shared infrastructure for documentation
 * screenshots.
 *
 * The dashboard fans out across ~12+ React Query hooks per surface.
 * Each resolves on its own cadence: most under 500 ms, but a few
 * (Activity timeline, Live session, Patterns intelligence) routinely
 * land 1–3 s after first paint. A naive "domcontentloaded + 2 s"
 * captures half the surface mid-fetch, leaving skeletons and text
 * placeholders ("warming up…", "no data", "loading…") in the shot.
 *
 * This module exports a single `waitForSurfaceReady` helper that:
 *   1. Waits for `networkidle` (no fetches in flight for 500 ms).
 *   2. Polls a composite readiness signal (skeletons + text
 *      placeholders + `aria-label="no data"` Sparkline placeholders +
 *      Loader2 spinners) until that signal has been stable at a low
 *      count for a sustained 2 s window.
 *   3. Adds a final 800 ms settle for Framer Motion fade-ins and
 *      ResizeObserver-driven Sparkline geometry recompute.
 *
 * Use `captureSurface()` for the full capture flow (navigate +
 * wait + screenshot + verify). Direct screenshots that bypass the
 * helper risk catching stranded placeholders.
 */
import { type Page, expect } from '@playwright/test';
import * as fs from 'node:fs';
import * as path from 'node:path';

/** Inline localStorage seed so the active runtime is set BEFORE any
 *  module imports `lib/preferences.ts`. Pattern stolen from the
 *  parity / responsive harnesses. */
export async function seedActiveRuntime(page: Page, runtimeId = 'claude_code') {
  const blob = JSON.stringify({ 'runtime.active': { id: runtimeId } });
  await page.addInitScript(`
    try {
      window.localStorage.setItem('mc:prefs:v1', ${JSON.stringify(blob)});
    } catch (e) {}
  `);
}

/** Wait until the surface is visually settled. Polls a composite
 *  readiness signal at 500 ms; only proceeds when stable for 2 s. */
export async function waitForSurfaceReady(
  page: Page,
  opts: {
    /** Cap on the wait. Bail (succeed loudly) at this point even if
     *  the signal hasn't fully stabilised. Default 30 s. */
    timeoutMs?: number;
    /** Maximum acceptable count of placeholder elements at the steady
     *  state. Some surfaces legitimately render "no data" placeholders
     *  (e.g. an empty Patterns card). Tune per-surface; default 1. */
    maxPlaceholders?: number;
    /** Final settle pass after the readiness signal stabilises.
     *  Covers Framer Motion fade-ins + Sparkline ResizeObserver
     *  geometry recompute. Default 800 ms. */
    settleMs?: number;
  } = {},
) {
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const maxPlaceholders = opts.maxPlaceholders ?? 1;
  const settleMs = opts.settleMs ?? 800;

  // Step 1 — wait for the initial fetches to complete. networkidle
  // means 500 ms with zero in-flight requests. SSE connections stay
  // open, so this is "no other HTTP fetches in flight", which is
  // what we want.
  try {
    await page.waitForLoadState('networkidle', { timeout: 10_000 });
  } catch {
    // networkidle can hang when SSE keepalives count as in-flight on
    // some browsers — fall through to the readiness poll.
  }

  // Step 2 — composite readiness signal. Counts every kind of "I'm
  // not done loading" indicator:
  //   - shadcn `<Skeleton>` (class*="skeleton")
  //   - explicit data-skeleton attr
  //   - Lucide Loader2 in spin animation
  //   - Sparkline empty state (div with aria-label="no data")
  //   - Text placeholders rendered by chart components when their
  //     data isn't ready yet (LiveCostLine "warming up…", generic
  //     "loading…", "connecting…")
  await page.waitForFunction(
    (max) => {
      const skel = document.querySelectorAll(
        '[class*="skeleton"], [data-skeleton], svg.lucide-loader-2.animate-spin, [aria-label="no data"]',
      ).length;

      // Text-based placeholders. Match against the body's textContent
      // so we catch them anywhere on the page. Case-insensitive.
      const txt = document.body.textContent || '';
      const textPlaceholders = (
        (txt.match(/warming up…/gi) || []).length +
        (txt.match(/loading…/gi) || []).length +
        (txt.match(/connecting…/gi) || []).length +
        (txt.match(/syncing…/gi) || []).length
      );

      const total = skel + textPlaceholders;

      // Stable-for-2s detector. Stash the count + first-seen-at on
      // window across polls; only return true when the count has held
      // at or below `max` for ≥ 2 s.
      const w = window as unknown as Record<string, unknown>;
      const prev = (w.__captureSettleCount as number | undefined) ?? -1;
      const prevAt = (w.__captureSettleAt as number | undefined) ?? 0;
      const now = Date.now();
      if (total !== prev) {
        w.__captureSettleCount = total;
        w.__captureSettleAt = now;
        return false;
      }
      return total <= max && (now - prevAt) >= 2_000;
    },
    maxPlaceholders,
    { timeout: timeoutMs, polling: 500 },
  );

  // Step 3 — final settle for animation + ResizeObserver-driven
  // chart paints.
  await page.waitForTimeout(settleMs);
}

/** Viewport-chunk capture — split a long page into non-overlapping
 *  viewport-tall stills. For a page taller than the viewport, this
 *  produces N stills numbered `01.png`, `02.png`, ... where N =
 *  ceil(scrollHeight / viewportHeight). Each still shows exactly one
 *  viewport's worth of content; no two stills share content. The
 *  user reads the page top-to-bottom by scrolling through the
 *  numbered files, the same way they'd scroll the live surface.
 *
 *  Output paths are `<outDir>/01.png`, `<outDir>/02.png`, etc. The
 *  caller passes a directory rather than a file path. */
export async function captureViewportChunks(
  page: Page,
  opts: {
    url: string;
    /** Output directory RELATIVE to `docs/_screenshots/`. The chunks
     *  land inside as `01.png`, `02.png`, ... — no extension on the
     *  dir itself (e.g. pass `'today'` not `'today/'`). */
    outDir: string;
    width?: number;
    height?: number;
    runtimeId?: string;
    maxPlaceholders?: number;
  },
): Promise<string[]> {
  const width = opts.width ?? 1440;
  const height = opts.height ?? 900;

  await seedActiveRuntime(page, opts.runtimeId);
  await page.setViewportSize({ width, height });
  await page.goto(`http://127.0.0.1:5173${opts.url}`, {
    waitUntil: 'domcontentloaded',
  });
  await waitForSurfaceReady(page, { maxPlaceholders: opts.maxPlaceholders ?? 0 });
  // Hide cursor + freeze animations for clean stills.
  await page.evaluate(() => {
    document.body.style.cursor = 'none';
    const style = document.createElement('style');
    style.textContent = `
      *, *::before, *::after {
        animation-duration: 0.001ms !important;
        animation-delay: 0ms !important;
        animation-iteration-count: 1 !important;
        transition-duration: 0.001ms !important;
        transition-delay: 0ms !important;
      }
    `;
    document.head.appendChild(style);
  });
  await page.waitForTimeout(200);

  const totalH = await page.evaluate(
    () => document.documentElement.scrollHeight,
  );
  const chunkCount = Math.max(1, Math.ceil(totalH / height));

  const outDirAbs = path.resolve(
    process.cwd(),
    '..',
    'docs',
    '_screenshots',
    opts.outDir,
  );
  fs.mkdirSync(outDirAbs, { recursive: true });

  const written: string[] = [];
  for (let i = 0; i < chunkCount; i++) {
    const targetY = i * height;
    await page.evaluate((y) => window.scrollTo(0, y), targetY);

    // Re-run the readiness wait at every chunk position. Components
    // below the fold are often lazy-mounted (IntersectionObserver-
    // driven Sparkline geometry, Activity timeline bars, ranked-bar
    // animations). A naive 400 ms settle catches them mid-paint with
    // skeletons or warming-up text. The full readiness signal —
    // skeletons + text placeholders + Sparkline empty-state +
    // Loader2 + 2 s stable window — handles every loading state at
    // each scroll position the same way it handled the initial
    // landing.
    await waitForSurfaceReady(page, {
      maxPlaceholders: opts.maxPlaceholders ?? 0,
      // No need for the full 30 s timeout per chunk — by this point
      // the network is warm and lazy mounts resolve quickly.
      timeoutMs: 12_000,
      // Animations are already pinned via the CSS rule above; can
      // skip the framer-motion settle.
      settleMs: 200,
    });

    const filename = `${String(i + 1).padStart(2, '0')}.png`;
    const outPath = path.join(outDirAbs, filename);
    await page.screenshot({ path: outPath, fullPage: false });
    written.push(outPath);
    // eslint-disable-next-line no-console
    console.log(`[capture-chunk] ${opts.url} #${i + 1}/${chunkCount} → ${path.relative(process.cwd(), outPath)}`);
  }
  return written;
}

/** Full capture flow — seed runtime, set viewport, navigate, wait,
 *  screenshot, verify. Returns the absolute path the file was
 *  written to. */
export async function captureSurface(
  page: Page,
  opts: {
    /** Surface URL relative to the dev server (e.g. `/today`). */
    url: string;
    /** Output PNG path RELATIVE to the repo's `docs/_screenshots/`
     *  folder (e.g. `today/full.png`). */
    outRelative: string;
    /** Viewport. Defaults to the canonical 1440×900 desktop. */
    width?: number;
    height?: number;
    /** Active runtime id. Default `claude_code`. */
    runtimeId?: string;
    /** Pass-through to `waitForSurfaceReady`. */
    maxPlaceholders?: number;
    /** Full-page screenshot (default true). When false, snaps the
     *  current viewport only — useful for "above the fold" hero
     *  shots. */
    fullPage?: boolean;
    /** Optional: extra steps after readiness, before the snapshot
     *  (e.g. open a tooltip, expand a card, scroll into view). */
    afterReady?: (page: Page) => Promise<void>;
  },
): Promise<string> {
  const width = opts.width ?? 1440;
  const height = opts.height ?? 900;
  const fullPage = opts.fullPage ?? true;

  await seedActiveRuntime(page, opts.runtimeId);
  await page.setViewportSize({ width, height });
  await page.goto(`http://127.0.0.1:5173${opts.url}`, {
    waitUntil: 'domcontentloaded',
  });

  await waitForSurfaceReady(page, { maxPlaceholders: opts.maxPlaceholders });

  if (opts.afterReady) {
    await opts.afterReady(page);
    // After custom interaction, settle once more — opening a sheet or
    // tooltip kicks off its own fetches / animations.
    await waitForSurfaceReady(page, { maxPlaceholders: opts.maxPlaceholders });
  }

  // Hide the cursor; otherwise it can stamp a notch on the shot.
  await page.evaluate(() => { document.body.style.cursor = 'none'; });

  // Resolve the output path RELATIVE to the repo's docs dir. cwd is
  // the `ui/` folder when Playwright runs the spec.
  const outAbs = path.resolve(
    process.cwd(),
    '..',
    'docs',
    '_screenshots',
    opts.outRelative,
  );
  fs.mkdirSync(path.dirname(outAbs), { recursive: true });

  await page.screenshot({ path: outAbs, fullPage });
  expect(fs.existsSync(outAbs), `screenshot file at ${outAbs}`).toBe(true);

  // eslint-disable-next-line no-console
  console.log(`[capture] ${opts.url} → ${path.relative(process.cwd(), outAbs)}`);
  return outAbs;
}
