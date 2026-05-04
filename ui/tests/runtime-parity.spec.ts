/**
 * Runtime-parity smoke test.
 *
 * Walks every major surface in the dashboard once per runtime (Claude Code,
 * Codex) and asserts the screen rendered without console errors, without a
 * React error-boundary fallback, and with at least some real content (not a
 * sea of skeletons). Each visit captures a screenshot under
 * `test-results/<runtime>/<route>.png` for side-by-side review.
 *
 * Failure modes this catches:
 *   - Component throws on Codex's sparse data
 *   - Stale React Query cache pollutes the wrong runtime
 *   - An endpoint 500s for one runtime
 *   - A hardcoded vendor literal renders on the wrong runtime
 *   - A capability-gated tab leaks through the URL
 */
import { test, expect, type Page } from '@playwright/test';
import * as fs from 'node:fs';
import * as path from 'node:path';

const RUNTIMES = ['claude_code', 'codex'] as const;
type Runtime = (typeof RUNTIMES)[number];

/** Surfaces walked by the harness. Each is a route the user can land on
 *  directly. Tabs are URL search params (?tab=) — listed inline. */
const SURFACES: Array<{ name: string; path: string }> = [
  { name: 'today',                 path: '/today' },
  { name: 'live-now',              path: '/live?tab=now' },
  { name: 'live-signals',          path: '/live?tab=signals' },
  { name: 'live-decisions',        path: '/live?tab=decisions' },
  { name: 'context-health',        path: '/context?tab=health' },
  { name: 'context-degradation',   path: '/context?tab=degradation' },
  { name: 'context-cache',         path: '/context?tab=cache' },
  { name: 'context-patterns',      path: '/context?tab=patterns' },
  { name: 'harness-overview',      path: '/harness?tab=overview' },
  { name: 'harness-charter',       path: '/harness?tab=charter' },
  { name: 'harness-loop',          path: '/harness?tab=loop' },
  { name: 'harness-tools',         path: '/harness?tab=tools' },
  { name: 'harness-permissions',   path: '/harness?tab=permissions' },
  { name: 'harness-context',       path: '/harness?tab=context' },
  { name: 'harness-extensibility', path: '/harness?tab=extensibility' },
  { name: 'harness-persistence',   path: '/harness?tab=persistence' },
  { name: 'harness-subagents',     path: '/harness?tab=subagents' },
  { name: 'harness-graph',         path: '/harness?tab=graph' },
  { name: 'harness-experiments',   path: '/harness?tab=experiments' },
  { name: 'library-catalogue',     path: '/library?tab=catalogue' },
  { name: 'library-patterns',      path: '/library?tab=patterns' },
  { name: 'library-aggregates',    path: '/library?tab=aggregates' },
  { name: 'library-learnings',     path: '/library?tab=learnings' },
  { name: 'library-notes',         path: '/library?tab=notes' },
  { name: 'library-history',       path: '/library?tab=history' },
  { name: 'library-cohorts',       path: '/library?tab=cohorts' },
  { name: 'cost-detail',           path: '/cost-detail' },
  { name: 'onboarding',            path: '/onboarding' },
  { name: 'actions',               path: '/actions' },
  { name: 'system',                path: '/system' },
];

async function setRuntime(page: Page, runtime: Runtime) {
  // CRITICAL: `lib/preferences.ts` reads localStorage in a module-level
  // IIFE that runs ONCE at import time. Setting localStorage AFTER the
  // page has loaded does nothing — `current` is already initialised with
  // the default. We must seed localStorage via `addInitScript` so it
  // exists BEFORE any module imports `lib/preferences.ts`.
  //
  // Inline the runtime id as a string literal (not a closure arg) — when
  // Playwright serialises the function for the browser, captured args go
  // through JSON; embedding the value directly avoids any roundtrip
  // surprise.
  const blob = JSON.stringify({ 'runtime.active': { id: runtime } });
  await page.addInitScript(`
    try {
      window.localStorage.setItem('mc:prefs:v1', ${JSON.stringify(blob)});
      console.log('[test-init] runtime seeded:', '${runtime}');
    } catch (e) { console.error('test-init: localStorage seed failed', e); }
  `);
}

/** Aggregate findings across surfaces × runtimes. Written to disk after the
 *  full sweep so the user gets one consolidated report instead of N flaky
 *  console messages. */
type Finding = {
  runtime: Runtime;
  surface: string;
  kind: 'console-error' | 'error-boundary' | 'no-content' | 'screenshot-only';
  detail: string;
};
const findings: Finding[] = [];

for (const runtime of RUNTIMES) {
  test.describe(`runtime: ${runtime}`, () => {
    for (const surface of SURFACES) {
      test(`renders ${surface.name}`, async ({ page }) => {
        const consoleErrors: string[] = [];
        page.on('console', (msg) => {
          if (msg.type() === 'error') consoleErrors.push(msg.text().slice(0, 200));
        });
        page.on('pageerror', (err) => {
          consoleErrors.push(`pageerror: ${err.message.slice(0, 200)}`);
        });

        await setRuntime(page, runtime);
        // domcontentloaded, NOT networkidle — the dashboard polls every
        // 5–60s, so networkidle never fires. We only need the React tree
        // hydrated; the post-mount waitForTimeout below absorbs the first
        // real fetch + paint.
        await page.goto(surface.path, { waitUntil: 'domcontentloaded' });
        await page.waitForTimeout(2_500);

        // Verify the runtime actually flipped — if the seed didn't take,
        // fail loudly so we don't silently audit Claude Code data while
        // the test thinks it's on Codex.
        const seenRuntime = await page.evaluate(() => {
          try {
            const raw = window.localStorage.getItem('mc:prefs:v1');
            return raw ? JSON.parse(raw)['runtime.active']?.id : null;
          } catch { return null; }
        });
        expect(seenRuntime, `localStorage.runtime.active.id on ${runtime}/${surface.name}`).toBe(runtime);

        // Screenshot every surface for human review (not just on failure).
        const dir = path.join('test-results', runtime);
        fs.mkdirSync(dir, { recursive: true });
        await page.screenshot({
          path: path.join(dir, `${surface.name}.png`),
          fullPage: true,
        });

        // Detect React error boundary — the project's fallback contains the
        // word "Something went wrong" or a generic Error component.
        const errorBoundary = await page.locator('text=/something went wrong|reload|error boundary/i').count();
        if (errorBoundary > 0) {
          findings.push({
            runtime, surface: surface.name, kind: 'error-boundary',
            detail: 'React error boundary fallback rendered.',
          });
        }

        // Detect console errors that aren't expected. Filter out a few
        // benign categories (404s for runtime-specific deep links, dev-mode
        // warnings, vite HMR noise).
        const realErrors = consoleErrors.filter((e) =>
          !/Failed to load resource.+404|hmr|hot reload|Download the React DevTools|favicon/i.test(e),
        );
        if (realErrors.length > 0) {
          findings.push({
            runtime, surface: surface.name, kind: 'console-error',
            detail: realErrors.slice(0, 3).join(' || '),
          });
        }

        // Sanity check: page should have at least one numeric value or
        // chart segment OR an explicit empty state. If it's all skeletons
        // after settle, the surface is stuck.
        const skeletonCount = await page.locator('[class*="skeleton" i], [data-skeleton]').count();
        const numericCount = await page.locator('.num').count();
        const emptyStateCount = await page.locator('text=/no data|no activity|nothing|empty|not enough|0 sessions/i').count();
        if (skeletonCount > 0 && numericCount === 0 && emptyStateCount === 0) {
          findings.push({
            runtime, surface: surface.name, kind: 'no-content',
            detail: `${skeletonCount} skeletons still showing after settle; no numeric content, no empty state.`,
          });
        }

        // Render-artifact scan: the page text shouldn't contain literal
        // "undefined" / "NaN" / "[object Object]" / "[object …]" — these
        // mean a component reached for a field the data didn't have.
        const bodyText = (await page.locator('body').textContent()) ?? '';
        const artifacts: string[] = [];
        if (/\bundefined\b/.test(bodyText)) artifacts.push('"undefined"');
        if (/\bNaN\b/.test(bodyText)) artifacts.push('"NaN"');
        if (/\[object \w+\]/.test(bodyText)) artifacts.push('"[object …]"');
        if (artifacts.length > 0) {
          findings.push({
            runtime, surface: surface.name, kind: 'console-error',
            detail: `Render artifact in DOM text: ${artifacts.join(', ')}.`,
          });
        }

        // Cross-runtime vocabulary leak: when active runtime is Codex, we
        // should NOT see "Claude" / "Anthropic" / "CLAUDE.md" / "/compact"
        // in user-visible copy. Vice versa for Claude Code: no "OpenAI" /
        // "AGENTS.md" / Codex CLI references.
        //
        // Discovery + System pages are exempt — they intentionally list
        // every detected runtime side-by-side (that's their job), so
        // mentioning the other vendor is correct, not a leak.
        const isMultiRuntimePage = surface.name === 'onboarding' || surface.name === 'system';
        if (!isMultiRuntimePage) {
          const codexShouldNotShow = /(\bClaude\b|\bAnthropic\b|CLAUDE\.md|\/compact)/;
          const claudeShouldNotShow = /(\bOpenAI\b|AGENTS\.md|@openai\/codex)/;
          if (runtime === 'codex' && codexShouldNotShow.test(bodyText)) {
            const m = bodyText.match(codexShouldNotShow);
            findings.push({
              runtime, surface: surface.name, kind: 'console-error',
              detail: `Vendor leak: Claude/Anthropic copy on Codex surface — match: "${m?.[0]}"`,
            });
          }
          if (runtime === 'claude_code' && claudeShouldNotShow.test(bodyText)) {
            const m = bodyText.match(claudeShouldNotShow);
            findings.push({
              runtime, surface: surface.name, kind: 'console-error',
              detail: `Vendor leak: OpenAI/Codex copy on Claude Code surface — match: "${m?.[0]}"`,
            });
          }
        }

        // Hard-fail if we hit an error boundary; everything else collects
        // into the report so the sweep completes.
        expect(errorBoundary, `error boundary rendered on ${runtime}/${surface.name}`).toBe(0);
      });
    }
  });
}

test.afterAll(async () => {
  const reportPath = 'test-results/parity-findings.md';
  fs.mkdirSync('test-results', { recursive: true });
  const lines = ['# Runtime parity findings', ''];
  if (findings.length === 0) {
    lines.push('**No findings.** Both runtimes render every surface cleanly.');
  } else {
    const byRuntime = new Map<string, Finding[]>();
    for (const f of findings) {
      const key = f.runtime;
      if (!byRuntime.has(key)) byRuntime.set(key, []);
      byRuntime.get(key)!.push(f);
    }
    for (const [rt, list] of byRuntime) {
      lines.push(`## ${rt} — ${list.length} findings`);
      lines.push('');
      lines.push('| Surface | Kind | Detail |');
      lines.push('|---|---|---|');
      for (const f of list) {
        lines.push(`| ${f.surface} | ${f.kind} | ${f.detail.replace(/\|/g, '\\|')} |`);
      }
      lines.push('');
    }
  }
  fs.writeFileSync(reportPath, lines.join('\n'));
  console.log(`\nFindings report written to ${reportPath}`);
});
