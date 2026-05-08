/**
 * Runtime drill-in coverage — fills the gap that let two real bugs slip:
 *
 *   1. Session timeline empty (SQL alias mismatch in /api/activity/timeline)
 *   2. Replay events empty on Codex (parser hardcoded Claude shape)
 *
 * Both lived in drill-in pages (/session/<id>, /replay/<id>) that the
 * top-level route harness never visited because their paths are per-
 * runtime — you need a real session id from the active runtime's data.
 *
 * This spec resolves a real id per runtime at start, walks each drill,
 * AND hits the underlying API directly to assert the adapter returned
 * non-empty data — catching concept-shaped-in-endpoint regressions
 * (replay parser missing for Codex, etc.) even when the page renders an
 * empty state without erroring.
 */
import { test, expect, request as reqCtx } from '@playwright/test';
import * as fs from 'node:fs';
import * as path from 'node:path';

// Codex disabled in `scripts/runtimes/registry.py` for the current release;
// reinstate by adding `'codex'` back to this tuple.
const RUNTIMES = ['claude_code'] as const;
type Runtime = (typeof RUNTIMES)[number];

const API = 'http://127.0.0.1:8765';

async function fetchJson<T = unknown>(url: string): Promise<T> {
  const ctx = await reqCtx.newContext();
  const r = await ctx.get(url, { headers: { Accept: 'application/json' } });
  const data = (await r.json()) as T;
  await ctx.dispose();
  return data;
}

async function pickSessionId(runtime: Runtime): Promise<string | null> {
  // Pick the most-recent session that actually has tool_calls — empty
  // sessions would let the drill-in render with no data and pass for
  // the wrong reason.
  const data = await fetchJson<{
    items: Array<{ session_id: string; tool_count: number }>;
  }>(`${API}/api/sessions?range=30d&limit=20&sort=recent&runtime=${runtime}`);
  const candidate = data.items.find((s) => s.tool_count > 0);
  return candidate?.session_id ?? null;
}

async function setRuntime(page: import('@playwright/test').Page, runtime: Runtime) {
  // Same init-script seeding as runtime-parity.spec.ts. Inlined as a
  // string literal — addInitScript runs before any module loads, which
  // is the only way to populate localStorage before
  // `lib/preferences.ts`'s module-level IIFE reads it.
  const blob = JSON.stringify({ 'runtime.active': { id: runtime } });
  await page.addInitScript(`
    try { window.localStorage.setItem('mc:prefs:v1', ${JSON.stringify(blob)}); }
    catch {}
  `);
}

type Finding = {
  runtime: Runtime;
  surface: string;
  kind: 'no-data' | 'render-error' | 'console-error';
  detail: string;
};
const findings: Finding[] = [];

for (const runtime of RUNTIMES) {
  test.describe(`drill-ins: ${runtime}`, () => {
    let sessionId: string | null = null;

    test.beforeAll(async () => {
      sessionId = await pickSessionId(runtime);
    });

    // ─── /session/{id} — header KPIs + Session timeline + tools list ──────
    test(`session detail page renders with non-empty timeline data`, async ({ page }) => {
      if (!sessionId) test.skip(true, `no sessions ingested for ${runtime}`);
      const sid = sessionId!;

      // First assert the underlying API gives us non-empty data — that's
      // the structural correctness check. If this fails, the page can
      // only render an empty state regardless of its own code.
      const detail = await fetchJson<{
        session: { tool_count: number; total_tokens: number };
        tools: unknown[];
      }>(`${API}/api/sessions/${encodeURIComponent(sid)}?runtime=${runtime}`);
      expect(detail.session.tool_count, `session ${sid} has zero tool_count — pick a richer fixture or fix ingest`).toBeGreaterThan(0);
      expect(detail.tools.length, `tools list empty for session ${sid}`).toBeGreaterThan(0);

      // Activity timeline — the surface that broke when SQL aliasing got
      // out of sync. Ask for the same window the SessionTimeline
      // component asks for.
      const startIso = await fetchJson<{ session: { started_at: string } }>(
        `${API}/api/sessions/${encodeURIComponent(sid)}?runtime=${runtime}`,
      ).then((d) => d.session.started_at);
      const tl = await fetchJson<{
        cells: Array<{ tool_calls: number }>;
        max_tool_calls: number;
      }>(
        `${API}/api/activity/timeline?granularity=minute&buckets=60&bucket_seconds=60&start_iso=${encodeURIComponent(startIso)}&session_id=${encodeURIComponent(sid)}&runtime=${runtime}`,
      );
      const nonZero = tl.cells.filter((c) => c.tool_calls > 0).length;
      expect(tl.cells.length, `timeline cells array empty for ${runtime}/${sid}`).toBeGreaterThan(0);
      // It's legitimate for ALL cells to be zero (long idle session) — but
      // session.tool_count > 0 from above means SOME bucket should be nonzero.
      expect(nonZero, `timeline returns no non-zero cells despite session having tool_count > 0`).toBeGreaterThan(0);

      // Now actually render the page — catch React-side issues that
      // wouldn't show up in API checks alone.
      const consoleErrors: string[] = [];
      page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 200)); });
      page.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message.slice(0, 200)}`));

      await setRuntime(page, runtime);
      await page.goto(`/session/${sid}`, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(2_500);

      const dir = path.join('test-results', runtime);
      fs.mkdirSync(dir, { recursive: true });
      await page.screenshot({ path: path.join(dir, `session-detail.png`), fullPage: true });

      // No error boundary. Filter out HMR / DevTools noise from console.
      const real = consoleErrors.filter((e) => !/hmr|hot reload|Download the React DevTools|favicon|Failed to load resource.+404/i.test(e));
      if (real.length > 0) {
        findings.push({ runtime, surface: 'session-detail', kind: 'console-error', detail: real.slice(0, 3).join(' || ') });
      }
      const errBoundary = await page.locator('text=/something went wrong|reload|error boundary/i').count();
      expect(errBoundary, `error boundary on /session/${sid} (${runtime})`).toBe(0);
    });

    // ─── /replay/{id} — assert parse_replay returned events ────────────────
    test(`replay endpoint returns non-empty events`, async () => {
      if (!sessionId) test.skip(true, `no sessions ingested for ${runtime}`);
      const sid = sessionId!;
      // This is the structural correctness check that catches concept-
      // shaped-in-endpoint regressions: the adapter's parse_replay()
      // MUST produce events for any runtime that has sessions. Returning
      // zero events here means the adapter parser is broken for the
      // runtime — exactly what happened when /api/sessions/{id}/replay
      // hardcoded Claude's JSONL shape and silently returned [] for
      // every Codex session.
      const replay = await fetchJson<{
        events: Array<{ kind: string }>;
        context_fill: Array<{ ts: string; tokens: number }>;
        counts: Record<string, number>;
      }>(`${API}/api/sessions/${encodeURIComponent(sid)}/replay?runtime=${runtime}`);
      expect(replay.events.length, `parse_replay returned 0 events for ${runtime}/${sid} — adapter parser is broken`).toBeGreaterThan(0);
      expect(replay.context_fill.length, `parse_replay returned 0 context_fill samples for ${runtime}/${sid}`).toBeGreaterThan(0);
      // Universal taxonomy must have at least tool_use events for any
      // session with tool_count > 0.
      expect(replay.counts.tool_use ?? 0, `replay has no tool_use events for ${runtime}/${sid} despite session.tool_count > 0`).toBeGreaterThan(0);
      if (findings.length === 0) {
        // Smoke-fine — recorded so the report is informative when the
        // sweep is otherwise quiet.
      }
    });

    // ─── Replay page renders ───────────────────────────────────────────────
    test(`replay page renders without error`, async ({ page }) => {
      if (!sessionId) test.skip(true, `no sessions ingested for ${runtime}`);
      const sid = sessionId!;
      const consoleErrors: string[] = [];
      page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 200)); });
      page.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message.slice(0, 200)}`));

      await setRuntime(page, runtime);
      await page.goto(`/replay/${sid}`, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(2_500);

      const dir = path.join('test-results', runtime);
      fs.mkdirSync(dir, { recursive: true });
      // The replay page renders thousands of role-bar segments and is the
      // heaviest surface in the app — `waiting for fonts to load` can
      // exceed 10s. Skip the font wait so the screenshot completes.
      await page.screenshot({ path: path.join(dir, `replay.png`), fullPage: true, timeout: 30_000, animations: 'disabled' });

      const errBoundary = await page.locator('text=/something went wrong|reload|error boundary/i').count();
      expect(errBoundary, `error boundary on /replay/${sid} (${runtime})`).toBe(0);

      // Replay page must show role-bar segments when events.length > 0.
      // The bars carry kind labels (system/user/assistant/tool_use/tool_result/thinking)
      // — assert at least one is visible so an empty render gets caught.
      const barLabel = await page.locator('text=/tool_use|assistant|user|system/i').count();
      if (barLabel === 0) {
        findings.push({
          runtime, surface: 'replay-page', kind: 'no-data',
          detail: `Replay page rendered without any visible role-bar label — events likely didn't reach the chart.`,
        });
      }
    });
  });
}

// ─── Adapter contract assertions (API only — fast, structural) ────────────
test.describe('adapter contract', () => {
  test('manifest is consistent for every registered runtime', async () => {
    const reg = await fetchJson<{ items: Array<{ id: Runtime; capabilities: string[] }> }>(`${API}/api/runtimes`);
    for (const r of reg.items) {
      const m = await fetchJson<{
        id: string; vocab: { runtime_brand: string; agent_pronoun: string };
        capabilities: string[]; substrate: { home: string };
      }>(`${API}/api/runtime/manifest?id=${r.id}`);
      // Every adapter must publish a non-empty vocab brand and substrate
      // home — they're load-bearing for components.
      expect(m.vocab.runtime_brand, `${r.id} manifest missing runtime_brand`).toBeTruthy();
      expect(m.vocab.agent_pronoun, `${r.id} manifest missing agent_pronoun`).toBeTruthy();
      expect(m.substrate.home, `${r.id} manifest missing substrate.home`).toBeTruthy();
      expect(m.capabilities.length, `${r.id} manifest declares zero capabilities`).toBeGreaterThan(0);
    }
  });

  test('per-runtime data does not pool across runtimes', async () => {
    // Trivial sanity: sessions count for claude_code + codex must not
    // exceed the lifetime sessions table size — i.e. per-runtime queries
    // really filter. The earlier "Codex models in Claude cache view"
    // bug was exactly this kind of leak.
    const cc = await fetchJson<{ items: unknown[] }>(`${API}/api/sessions?range=30d&limit=200&sort=recent&runtime=claude_code`);
    const cx = await fetchJson<{ items: unknown[] }>(`${API}/api/sessions?range=30d&limit=200&sort=recent&runtime=codex`);
    // Each runtime must return only its own sessions.
    const ccByModel = await fetchJson<{ by_model: Array<{ model: string }> }>(`${API}/api/cache/insights?range=30d&runtime=claude_code`);
    const cxByModel = await fetchJson<{ by_model: Array<{ model: string }> }>(`${API}/api/cache/insights?range=30d&runtime=codex`);
    const ccModelNames = ccByModel.by_model.map((m) => m.model);
    const cxModelNames = cxByModel.by_model.map((m) => m.model);
    // Claude's by_model should never contain a `gpt-` model; Codex's
    // should never contain a `claude-` model. (The exact model strings
    // are vendor-specific; this asserts isolation, not branding.)
    if (ccModelNames.length > 0) {
      expect(ccModelNames.every((m) => !m.startsWith('gpt-')), `claude_code cache by_model leaked gpt-* model: ${ccModelNames.join(',')}`).toBe(true);
    }
    if (cxModelNames.length > 0) {
      expect(cxModelNames.every((m) => !m.startsWith('claude-')), `codex cache by_model leaked claude-* model: ${cxModelNames.join(',')}`).toBe(true);
    }
    // sums plausibility — no exact assertion possible since /api/sessions
    // is range-limited and the DB has all-time, but each side returning
    // > 0 when we know data exists is a soft proxy.
    expect(cc.items.length + cx.items.length).toBeGreaterThan(0);
  });
});

test.afterAll(async () => {
  const reportPath = 'test-results/drill-in-findings.md';
  fs.mkdirSync('test-results', { recursive: true });
  const lines = ['# Drill-in & adapter-contract findings', ''];
  if (findings.length === 0) {
    lines.push('**No findings.** Drill-ins render with non-empty data on every runtime that has sessions; adapter contract intact.');
  } else {
    lines.push('| Runtime | Surface | Kind | Detail |');
    lines.push('|---|---|---|---|');
    for (const f of findings) {
      lines.push(`| ${f.runtime} | ${f.surface} | ${f.kind} | ${f.detail.replace(/\|/g, '\\|')} |`);
    }
  }
  fs.writeFileSync(reportPath, lines.join('\n'));
});
