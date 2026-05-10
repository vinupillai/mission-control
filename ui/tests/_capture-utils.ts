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

/** Smooth-scroll the page from top to bottom over `durationMs`.
 *
 *  Three things matter for a flicker-free recording:
 *
 *  1. **Fixed step rate matching the video FPS.** Playwright records
 *     WebM at 25 fps. If we update scroll position via `requestAnimationFrame`
 *     (which fires at 60 Hz), the recorder samples 25 of every 60
 *     scroll states — and adjacent samples may land on the SAME
 *     scroll position (rendering identical frames) or skip frames
 *     (creating a jump). That alternation is what reads as flicker.
 *     Fix: drive scroll at exactly the recording FPS (30 Hz here for a
 *     small headroom).
 *
 *  2. **Integer pixel positions.** `scrollTo(0, 1234.567)` triggers
 *     subpixel rendering — the browser composites at the nearest
 *     integer but each rAF can land on a different rounding decision,
 *     so consecutive frames may be visually identical or jitter by 1
 *     pixel. Round to integer before scrolling.
 *
 *  3. **Plain scrollTo, not `{ behavior }`.** The `behavior: 'instant'`
 *     option on `scrollTo({ top })` adds redundant work; the
 *     two-argument numeric form `scrollTo(0, y)` is the lowest-level
 *     scroll primitive and skips any browser-side smoothing logic
 *     that could fight the manual interpolation. */
export async function smoothScrollToBottom(page: Page, durationMs = 20_000) {
  await page.evaluate(async (totalMs) => {
    return new Promise<void>((resolve) => {
      const FPS = 30;
      const stepMs = 1000 / FPS;
      const startY = 0;
      const endY = Math.max(
        0,
        document.documentElement.scrollHeight - window.innerHeight,
      );
      const startedAt = performance.now();

      const id = window.setInterval(() => {
        const elapsed = performance.now() - startedAt;
        const t = Math.min(1, elapsed / totalMs);
        // Ease-in-out cubic — accelerate from rest, cruise, decelerate.
        const eased = t < 0.5
          ? 4 * t * t * t
          : 1 - Math.pow(-2 * t + 2, 3) / 2;
        // Integer pixel — avoids subpixel jitter the recorder can
        // sample as flicker.
        const top = Math.round(startY + (endY - startY) * eased);
        // Two-arg form is the lowest-level scroll primitive: no
        // behavior negotiation, no animation queue, just write the
        // scroll offset.
        window.scrollTo(0, top);
        if (t >= 1) {
          window.clearInterval(id);
          resolve();
        }
      }, stepMs);
    });
  }, durationMs);
}

/** Full scroll-video capture flow — navigate, wait for ready, smooth
 *  scroll top→bottom, hold the bottom, snap back to top, finalise the
 *  WebM. The page MUST be created from a context configured with
 *  `recordVideo` (i.e. `test.use({ video: { mode: 'on', size: ... } })`
 *  in the spec) — otherwise `page.video()` returns `undefined` and
 *  the function throws.
 *
 *  The scroll duration scales with the page's intrinsic length: 1
 *  second per ~250 px of below-the-fold content, clamped to
 *  [12 s, 30 s]. So a 3000 px page scrolls in ~12 s, a 6000 px page
 *  in ~24 s — short pages don't drag, long pages still get a frame
 *  per section. */
export async function captureScroll(
  page: Page,
  opts: {
    /** Surface URL relative to the dev server. */
    url: string;
    /** Output WebM path RELATIVE to `docs/_screenshots/`. */
    outRelative: string;
    runtimeId?: string;
    maxPlaceholders?: number;
    /** Override the auto-derived scroll duration. */
    scrollMs?: number;
    /** Extra ms to hold the bottom before the loop snap. Default
     *  1500 — enough for the eye to register the last section. */
    holdBottomMs?: number;
  },
): Promise<string> {
  await seedActiveRuntime(page, opts.runtimeId);
  await page.goto(`http://127.0.0.1:5173${opts.url}`, {
    waitUntil: 'domcontentloaded',
  });
  await waitForSurfaceReady(page, { maxPlaceholders: opts.maxPlaceholders ?? 0 });

  // Hide cursor; it would otherwise stamp a notch on every frame.
  await page.evaluate(() => { document.body.style.cursor = 'none'; });

  // Auto-derive scroll duration from the page's height. Slower for
  // longer surfaces so the per-section dwell time stays roughly
  // constant. A standard hub page (~3 viewports tall) lands at ~16 s.
  let scrollMs = opts.scrollMs;
  if (scrollMs == null) {
    const overflowPx = await page.evaluate(() => {
      return Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    });
    // ~250 px per second — gives a reader time to scan each row.
    const auto = Math.round(overflowPx / 250 * 1000);
    scrollMs = Math.max(12_000, Math.min(30_000, auto));
  }

  // Some hubs canonicalise the URL after first paint (e.g. drop a
  // default `?tab=` query, or redirect a deep-link to its parent).
  // That destroys the JS execution context mid-evaluate. Catch the
  // rejection so the recording still gets finalised — we'll capture
  // whatever scrolling happened up to the navigation, plus the
  // landing page after.
  try {
    await smoothScrollToBottom(page, scrollMs);
  } catch (e) {
    // eslint-disable-next-line no-console
    console.warn(`[capture-scroll] scroll interrupted (likely navigation): ${(e as Error).message}`);
    // Re-run readiness in case a navigation happened.
    await waitForSurfaceReady(page, { maxPlaceholders: opts.maxPlaceholders ?? 0 });
    // Try the rest of the scroll on the new context.
    try {
      await smoothScrollToBottom(page, Math.min(scrollMs, 8_000));
    } catch {
      // Give up gracefully; the recording will hold the current state.
    }
  }

  // Hold the bottom so the last section gets its full beat before
  // the loop point.
  await page.waitForTimeout(opts.holdBottomMs ?? 1_500);

  // Snap back to top so the loop is seamless. Wrap in try/catch
  // because a stale execution context here would otherwise kill the
  // recording finalisation.
  try {
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(300);
  } catch {
    // Recording still gets finalised below; the loop point may flicker.
  }

  // Finalise the WebM — Playwright closes the file when the page
  // closes. We then copy it to the canonical docs path.
  const videoHandle = page.video();
  if (!videoHandle) {
    throw new Error(
      'No video recorded. Add `test.use({ video: { mode: "on", size: { width, height } } })` to the spec.',
    );
  }
  const recordedPathPromise = videoHandle.path();
  await page.close();
  const recordedPath = await recordedPathPromise;

  const outAbs = path.resolve(
    process.cwd(),
    '..',
    'docs',
    '_screenshots',
    opts.outRelative,
  );
  fs.mkdirSync(path.dirname(outAbs), { recursive: true });
  fs.copyFileSync(recordedPath, outAbs);
  // eslint-disable-next-line no-console
  console.log(`[capture-scroll] ${opts.url} → ${path.relative(process.cwd(), outAbs)}`);
  return outAbs;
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
