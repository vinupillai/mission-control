/**
 * Runtime-responsive harness.
 *
 * Visits every top-level surface at three viewports (mobile / tablet /
 * desktop) and produces a consolidated findings report. The dashboard
 * was built desktop-first; this spec is the evidence-gathering pass
 * that tells us which screens break at each width and what kind of
 * breakage it is, so the responsiveness work has data to act on
 * instead of guesswork.
 *
 * What this spec catches:
 *   - **horizontal-overflow** — the document body is wider than the
 *     viewport, forcing a horizontal scrollbar on the whole page.
 *     Catches grids that didn't get a mobile breakpoint, fixed-width
 *     pixel sizes that exceed mobile widths, charts that didn't
 *     receive a responsive container.
 *   - **no-sidebar-toggle** (mobile only) — the desktop sidebar should
 *     hide and a trigger button should appear so the user can still
 *     navigate. shadcn's `<Sidebar>` does this automatically; if it
 *     fails on a surface, that surface customised the shell wrong.
 *   - **error-boundary** / **console-error** — the same checks the
 *     desktop parity harness applies, repeated at each viewport.
 *     Catches components that throw on a smaller viewport (e.g. a
 *     ResizeObserver that divides by 0 when width is below a threshold).
 *
 * Out of scope (deliberately):
 *   - Tap-target sizes, font-size legibility, contrast — these are
 *     manual-review concerns. Automate them only when there's evidence
 *     of repeat regression.
 *   - Drill pages (`/session/$id`, `/replay/$id`, etc.) — they need a
 *     real session id resolved at runtime; the existing
 *     `runtime-drill-ins.spec.ts` already exercises them at desktop
 *     width and can be extended viewport-wise once the top-level pass
 *     is green.
 *
 * Output: `test-results/responsive-findings.md`. Read this, prioritise
 * the fixes, then act.
 */
import { test, expect, type Page } from '@playwright/test';
import * as fs from 'node:fs';
import * as path from 'node:path';

const VIEWPORTS = [
  { name: 'mobile',  width: 375,  height: 812  }, // iPhone X
  { name: 'tablet',  width: 768,  height: 1024 }, // iPad portrait
  { name: 'desktop', width: 1440, height: 900  }, // standard laptop
] as const;
type ViewportName = (typeof VIEWPORTS)[number]['name'];

const SURFACES: Array<{ name: string; path: string }> = [
  { name: 'today',                 path: '/today' },
  { name: 'live-now',              path: '/live?tab=now' },
  { name: 'context-health',        path: '/context?tab=health' },
  { name: 'context-degradation',   path: '/context?tab=degradation' },
  { name: 'context-cache',         path: '/context?tab=cache' },
  { name: 'harness-overview',      path: '/harness?tab=overview' },
  { name: 'harness-charter',       path: '/harness?tab=charter' },
  { name: 'harness-loop',          path: '/harness?tab=loop' },
  { name: 'harness-tools',         path: '/harness?tab=tools' },
  { name: 'harness-mcp',           path: '/harness?tab=mcp' },
  { name: 'harness-skills',        path: '/harness?tab=skills' },
  { name: 'harness-subagents',     path: '/harness?tab=subagents' },
  { name: 'library-patterns',      path: '/library?tab=patterns' },
  { name: 'library-history',       path: '/library?tab=history' },
  { name: 'library-catalogue',     path: '/library?tab=catalogue' },
  { name: 'cost-detail',           path: '/cost-detail' },
  { name: 'onboarding',            path: '/onboarding' },
  { name: 'actions',               path: '/actions' },
  { name: 'system',                path: '/system' },
];

async function seedRuntime(page: Page) {
  // Same seed pattern as runtime-parity.spec.ts — addInitScript runs
  // before any module import so `lib/preferences.ts`'s module-level
  // localStorage read sees the value.
  const blob = JSON.stringify({ 'runtime.active': { id: 'claude_code' } });
  await page.addInitScript(`
    try {
      window.localStorage.setItem('mc:prefs:v1', ${JSON.stringify(blob)});
    } catch (e) { console.error('responsive-seed: localStorage seed failed', e); }
  `);
}

type FindingKind =
  | 'horizontal-overflow'
  | 'content-clipped'
  | 'no-sidebar-toggle'
  | 'error-boundary'
  | 'console-error';

type Finding = {
  viewport: ViewportName;
  surface: string;
  kind: FindingKind;
  detail: string;
};

const findings: Finding[] = [];

for (const vp of VIEWPORTS) {
  test.describe(`viewport: ${vp.name} (${vp.width}×${vp.height})`, () => {
    for (const surface of SURFACES) {
      test(`renders ${surface.name}`, async ({ page }) => {
        const consoleErrors: string[] = [];
        page.on('console', (msg) => {
          if (msg.type() === 'error') consoleErrors.push(msg.text().slice(0, 200));
        });
        page.on('pageerror', (err) => {
          consoleErrors.push(`pageerror: ${err.message.slice(0, 200)}`);
        });

        // Set viewport BEFORE navigation so the first paint happens at
        // the target width — otherwise the React tree mounts at the
        // default 1280×720 and we miss responsive behaviour that runs
        // at mount.
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await seedRuntime(page);
        await page.goto(surface.path, { waitUntil: 'domcontentloaded' });
        await page.waitForTimeout(2_500);

        const dir = path.join('test-results', 'responsive', vp.name);
        fs.mkdirSync(dir, { recursive: true });
        await page.screenshot({
          path: path.join(dir, `${surface.name}.png`),
          fullPage: true,
        });

        // ─── Horizontal overflow ─────────────────────────────────────
        // The document.documentElement.scrollWidth > clientWidth is the
        // smoking gun for "the page horizontally scrolls" — the most
        // common mobile-responsiveness failure. When that's true, walk
        // the DOM to surface the offenders so the report tells us which
        // components to fix.
        const overflowReport = await page.evaluate(() => {
          const docEl = document.documentElement;
          const overflowPx = docEl.scrollWidth - docEl.clientWidth;
          if (overflowPx <= 1) return { overflowPx: 0, offenders: [] as Array<{ tag: string; cls: string; right: number }> };
          const vw = docEl.clientWidth;
          const offenders: Array<{ tag: string; cls: string; right: number }> = [];
          // Walk the body. Skip <html>, <body>, and elements that have
          // their own horizontal scroll (intentional, e.g. event-marker
          // strip, code blocks) — those are scroll containers, not
          // page-level overflow.
          const seen = new Set<Element>();
          document.body.querySelectorAll('*').forEach((el) => {
            if (seen.has(el)) return;
            const cs = window.getComputedStyle(el);
            const isScrollContainer = cs.overflowX === 'auto' || cs.overflowX === 'scroll';
            if (isScrollContainer) {
              // Skip its descendants too — anything inside an intended
              // horizontal-scroll region isn't a page-overflow bug.
              el.querySelectorAll('*').forEach((d) => seen.add(d));
              return;
            }
            const rect = el.getBoundingClientRect();
            if (rect.right > vw + 1) {
              offenders.push({
                tag: el.tagName.toLowerCase(),
                cls: (el.getAttribute('class') || '').slice(0, 100),
                right: Math.round(rect.right),
              });
            }
          });
          // Dedupe by class signature, keep the worst offender per signature.
          const bySig = new Map<string, { tag: string; cls: string; right: number }>();
          offenders.forEach((o) => {
            const key = `${o.tag}|${o.cls}`;
            const cur = bySig.get(key);
            if (!cur || o.right > cur.right) bySig.set(key, o);
          });
          return {
            overflowPx,
            offenders: Array.from(bySig.values()).sort((a, b) => b.right - a.right).slice(0, 5),
          };
        });

        if (overflowReport.overflowPx > 1) {
          const top = overflowReport.offenders
            .map((o) => `<${o.tag} class="${o.cls.slice(0, 60)}" right=${o.right}px>`)
            .join('; ');
          findings.push({
            viewport: vp.name, surface: surface.name,
            kind: 'horizontal-overflow',
            detail: `Page is ${overflowReport.overflowPx}px wider than viewport. Worst offenders: ${top || '(none)'}`,
          });
        }

        // ─── Content-clipped detection ───────────────────────────────
        // The main shell has `overflow-x-hidden` to suppress page-level
        // scroll. That defeats the previous check when content overflows
        // INSIDE that container — the user sees clipped content with no
        // way to scroll to it. Walk every `overflow-x: hidden` parent
        // (NOT auto/scroll, which are intentional scrollers) and check
        // for children whose right edge exceeds the parent's. Common on
        // multi-column primitive grids that didn't get `grid-cols-1
        // md:grid-cols-N` mobile breakpoints.
        const clipReport = await page.evaluate(() => {
          const offenders: Array<{ tag: string; cls: string; childTag: string; childCls: string; overflowPx: number }> = [];
          document.body.querySelectorAll('*').forEach((parent) => {
            const cs = window.getComputedStyle(parent);
            if (cs.overflowX !== 'hidden') return;
            // Skip `truncate`-style elements — Tailwind's `truncate` sets
            // `text-overflow: ellipsis` + `white-space: nowrap` +
            // `overflow: hidden`. The clip is intentional (the ellipsis
            // tells the user the text was abbreviated). It would otherwise
            // produce a flood of false positives on every name column.
            if (cs.textOverflow === 'ellipsis') return;
            if (parent.scrollWidth <= parent.clientWidth + 1) return;
            // Find the offending child
            const parentRight = parent.getBoundingClientRect().right;
            let worst: { el: Element; right: number } | null = null;
            Array.from(parent.children).forEach((child) => {
              const r = child.getBoundingClientRect().right;
              if (r > parentRight + 1) {
                if (!worst || r > worst.right) worst = { el: child, right: r };
              }
            });
            if (worst) {
              offenders.push({
                tag: parent.tagName.toLowerCase(),
                cls: (parent.getAttribute('class') || '').slice(0, 80),
                childTag: (worst as { el: Element; right: number }).el.tagName.toLowerCase(),
                childCls: ((worst as { el: Element; right: number }).el.getAttribute('class') || '').slice(0, 80),
                overflowPx: Math.round((worst as { el: Element; right: number }).right - parentRight),
              });
            }
          });
          // Dedupe by parent class signature; keep biggest overflow per signature.
          const bySig = new Map<string, typeof offenders[number]>();
          offenders.forEach((o) => {
            const key = `${o.tag}|${o.cls}`;
            const cur = bySig.get(key);
            if (!cur || o.overflowPx > cur.overflowPx) bySig.set(key, o);
          });
          return Array.from(bySig.values()).sort((a, b) => b.overflowPx - a.overflowPx).slice(0, 5);
        });
        if (clipReport.length > 0) {
          const top = clipReport
            .map((o) => `<${o.tag} class="${o.cls.slice(0, 50)}"> clips child <${o.childTag}> by ${o.overflowPx}px`)
            .join('; ');
          findings.push({
            viewport: vp.name, surface: surface.name,
            kind: 'content-clipped',
            detail: `${clipReport.length} clip point(s). Worst: ${top}`,
          });
        }

        // ─── Mobile sidebar accessibility ────────────────────────────
        // shadcn `<Sidebar>` carries `md:flex` on the desktop variant
        // and exposes a `<SidebarTrigger>` for mobile. If the desktop
        // sidebar is rendering at mobile width, OR the trigger is
        // missing, the user has no way to navigate.
        if (vp.name === 'mobile') {
          const desktopSidebarVisible = await page.locator(
            '[data-slot="sidebar"]:visible, [data-sidebar="sidebar"]:visible',
          ).count();
          const triggerVisible = await page.locator(
            '[data-slot="sidebar-trigger"]:visible, [data-sidebar="trigger"]:visible, button[aria-label*="menu" i]:visible',
          ).count();
          if (desktopSidebarVisible > 0 && triggerVisible === 0) {
            findings.push({
              viewport: vp.name, surface: surface.name,
              kind: 'no-sidebar-toggle',
              detail: `Desktop sidebar visible at mobile width and no trigger button found — user can't collapse to navigate.`,
            });
          } else if (desktopSidebarVisible === 0 && triggerVisible === 0) {
            findings.push({
              viewport: vp.name, surface: surface.name,
              kind: 'no-sidebar-toggle',
              detail: `Neither desktop sidebar nor mobile trigger is visible — navigation may be broken.`,
            });
          }
        }

        // ─── Error boundary ──────────────────────────────────────────
        const errorBoundary = await page.locator(
          'text=/something went wrong|reload|error boundary/i',
        ).count();
        if (errorBoundary > 0) {
          findings.push({
            viewport: vp.name, surface: surface.name,
            kind: 'error-boundary',
            detail: 'React error boundary fallback rendered.',
          });
        }

        // ─── Console errors ──────────────────────────────────────────
        const realErrors = consoleErrors.filter((e) =>
          !/Failed to load resource.+404|hmr|hot reload|Download the React DevTools|favicon/i.test(e),
        );
        if (realErrors.length > 0) {
          findings.push({
            viewport: vp.name, surface: surface.name,
            kind: 'console-error',
            detail: realErrors.slice(0, 3).join(' || '),
          });
        }

        // Page must at least load. Soft assertion — a hard failure here
        // would abort the whole sweep. We want the full audit data even
        // if one surface throws.
        expect.soft(errorBoundary, `${vp.name}/${surface.name}: error boundary rendered`).toBe(0);
      });
    }
  });
}

test.afterAll(async () => {
  const out: string[] = [];
  out.push('# Responsive parity findings');
  out.push('');
  out.push(`_Generated: ${new Date().toISOString()}_`);
  out.push('');
  out.push(`Surfaces × viewports: **${SURFACES.length} × ${VIEWPORTS.length} = ${SURFACES.length * VIEWPORTS.length} screens**.`);
  out.push(`Total findings: **${findings.length}**.`);
  out.push('');

  if (findings.length === 0) {
    out.push('All surfaces render cleanly at mobile, tablet, and desktop widths. ✓');
  } else {
    // Per-viewport summary with per-kind breakdown
    for (const vp of VIEWPORTS) {
      const vpFindings = findings.filter((f) => f.viewport === vp.name);
      out.push(`## ${vp.name} — ${vp.width}×${vp.height}`);
      out.push('');
      if (vpFindings.length === 0) {
        out.push('_No findings — clean._');
        out.push('');
        continue;
      }
      const byKind = new Map<FindingKind, Finding[]>();
      vpFindings.forEach((f) => {
        if (!byKind.has(f.kind)) byKind.set(f.kind, []);
        byKind.get(f.kind)!.push(f);
      });
      const kindOrder: FindingKind[] = [
        'horizontal-overflow',
        'content-clipped',
        'no-sidebar-toggle',
        'error-boundary',
        'console-error',
      ];
      for (const kind of kindOrder) {
        const items = byKind.get(kind);
        if (!items || items.length === 0) continue;
        out.push(`### ${kind} (${items.length})`);
        out.push('');
        for (const it of items) {
          out.push(`- **${it.surface}** — ${it.detail}`);
        }
        out.push('');
      }
    }

    // Cross-viewport summary table — which surfaces break at multiple
    // widths? Surfaces broken at all three are top priority; surfaces
    // broken only at mobile are tier 2.
    out.push('## Cross-viewport summary');
    out.push('');
    out.push('| Surface | Mobile | Tablet | Desktop |');
    out.push('| :--- | :---: | :---: | :---: |');
    for (const surface of SURFACES) {
      const mob = findings.some((f) => f.viewport === 'mobile' && f.surface === surface.name);
      const tab = findings.some((f) => f.viewport === 'tablet' && f.surface === surface.name);
      const desk = findings.some((f) => f.viewport === 'desktop' && f.surface === surface.name);
      const cell = (b: boolean) => (b ? '✗' : '·');
      out.push(`| ${surface.name} | ${cell(mob)} | ${cell(tab)} | ${cell(desk)} |`);
    }
    out.push('');
  }

  out.push('## How to read this');
  out.push('');
  out.push('- `horizontal-overflow` — the page itself horizontally scrolls. The user sees a horizontal scrollbar on the whole document. Top fix priority. The "offenders" list names the widest elements that pushed past the viewport.');
  out.push('- `content-clipped` — content inside an `overflow-x: hidden` parent is wider than the parent. The page does NOT scroll, but the user sees content cut off with no way to reach it. Common cause: a multi-column grid (`grid-cols-3`) without a mobile breakpoint. Fix is usually `grid-cols-1 sm:grid-cols-2 md:grid-cols-3`.');
  out.push('- `no-sidebar-toggle` (mobile only) — the user has no way to open the navigation. Hard-blocker for that screen at mobile width.');
  out.push('- `error-boundary` / `console-error` — JavaScript-level failures specific to this viewport. Often a div-by-zero or a ResizeObserver assumption that breaks below a threshold.');
  out.push('');
  out.push('Screenshots are at `test-results/responsive/<viewport>/<surface>.png`. Open them side-by-side with this report.');

  fs.mkdirSync('test-results', { recursive: true });
  fs.writeFileSync(
    path.join('test-results', 'responsive-findings.md'),
    out.join('\n'),
  );
  // eslint-disable-next-line no-console
  console.log(`\n[responsive] ${findings.length} findings written to test-results/responsive-findings.md`);
});
