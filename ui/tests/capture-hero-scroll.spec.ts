/**
 * Hero scroll-through video — proof of concept.
 *
 * Records a 1440×900 viewport scroll-through of the Today hub and
 * saves the WebM video to `docs/_screenshots/hero/dashboard-scroll.webm`.
 * The page renders at the user's actual viewport size (no full-page
 * capture), then a programmatic smooth-scroll walks top → bottom over
 * ~10 seconds, so each section enters and leaves the visible window
 * the way a real user would see it.
 *
 * GitHub renders WebM inline via `<video>` tag — embed in README with:
 *
 *   <video src="docs/_screenshots/hero/dashboard-scroll.webm"
 *          autoplay muted loop playsinline></video>
 *
 * If WebM proves unwieldy or has compat issues we can convert to MP4
 * (`ffmpeg -i in.webm -c:v libx264 out.mp4`) or GIF
 * (`ffmpeg -i in.webm -vf "fps=12,scale=1280:-1" out.gif`).
 *
 * Run: `cd ui && npx playwright test tests/capture-hero-scroll.spec.ts`
 */
import { test } from '@playwright/test';
import { seedActiveRuntime, waitForSurfaceReady } from './_capture-utils';
import * as fs from 'node:fs';
import * as path from 'node:path';

// Video recording must be configured at context creation time, so
// override Playwright's default context for this test.
test.use({
  viewport: { width: 1440, height: 900 },
  video: {
    mode: 'on',
    size: { width: 1440, height: 900 },
  },
});

test('hero scroll — Today hub viewport-sized scroll-through', async ({ page }, testInfo) => {
  await seedActiveRuntime(page, 'claude_code');
  await page.goto('http://127.0.0.1:5173/today', { waitUntil: 'domcontentloaded' });
  await waitForSurfaceReady(page, { maxPlaceholders: 0 });

  // Hide the cursor for the recording — otherwise it can stamp a
  // notch on every frame.
  await page.evaluate(() => { document.body.style.cursor = 'none'; });

  // Smooth scroll top → bottom over ~10 seconds. The page is ~3000 px
  // tall at 1440×900 width with the populated Today hub, so 10 s gives
  // every section ~2 s in the viewport — enough for the eye to
  // register without lingering. requestAnimationFrame keeps the
  // scroll perfectly smooth (no jank from setTimeout granularity).
  await page.evaluate(async () => {
    return new Promise<void>((resolve) => {
      const totalScrollMs = 10_000;
      const startedAt = performance.now();
      const startY = 0;
      const endY = Math.max(
        0,
        document.documentElement.scrollHeight - window.innerHeight,
      );

      function tick(now: number) {
        const t = Math.min(1, (now - startedAt) / totalScrollMs);
        // Smooth ease-in-out so the scroll accelerates from rest, holds
        // a steady cruise speed, and decelerates at the end. A constant
        // speed feels mechanical; pure-ease-in-out feels organic.
        const eased = t < 0.5
          ? 2 * t * t
          : 1 - Math.pow(-2 * t + 2, 2) / 2;
        window.scrollTo({ top: startY + (endY - startY) * eased, behavior: 'instant' });
        if (t < 1) {
          requestAnimationFrame(tick);
        } else {
          resolve();
        }
      }
      requestAnimationFrame(tick);
    });
  });

  // Hold the bottom for 1 s so the last section gets its full beat
  // before the loop point.
  await page.waitForTimeout(1_000);

  // Scroll back to the top so the loop is seamless.
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  await page.waitForTimeout(300);

  // Finalise the recording. Playwright finalises the WebM when the
  // page closes, so we close it explicitly here, then move the video
  // into our canonical docs/_screenshots/ tree.
  const videoPromise = page.video()?.path();
  await page.close();

  if (!videoPromise) {
    throw new Error('No video was recorded. Check `test.use({ video })`.');
  }

  const recordedPath = await videoPromise;
  const outAbs = path.resolve(
    process.cwd(),
    '..',
    'docs',
    '_screenshots',
    'hero',
    'dashboard-scroll.webm',
  );
  fs.mkdirSync(path.dirname(outAbs), { recursive: true });
  // Move from the test-results temp dir into docs/_screenshots/.
  fs.copyFileSync(recordedPath, outAbs);

  // eslint-disable-next-line no-console
  console.log(`[capture-hero-scroll] wrote ${outAbs}`);
  // Test info attaches the original recording for the Playwright HTML
  // report; not strictly necessary but useful for debugging.
  await testInfo.attach('hero-scroll', { path: outAbs, contentType: 'video/webm' });
});
