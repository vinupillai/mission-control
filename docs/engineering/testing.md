---
purpose: the Playwright parity harness — three specs, what they assert, how to extend
canonical_for: end-to-end testing
loads_with: multi-runtime-seam.md (invariants the harness enforces) · coding-rules.md
---

# Playwright harness

Four spec files under `ui/tests/`. Together they enforce the multi-runtime + responsive invariants on every change.

```bash
cd ui && npm test                   # all four specs
cd ui && npm run test:parity        # runtime-parity.spec.ts only
cd ui && npm run test:responsive    # runtime-responsive.spec.ts only
cd ui && npm run test:report        # open the HTML report
```

Uses the user's installed Chrome (`channel: 'chrome'` in `playwright.config.ts`) — the bundled chromium-headless-shell needs macOS 12+; this codebase is macOS-11 compatible.

## `runtime-parity.spec.ts` — top-level surface walk

Iterates `SURFACES × RUNTIMES`. Each visit:
- Seeds localStorage with the target runtime.
- Navigates to the surface URL.
- Screenshots to `test-results/<runtime>/<surface>.png`.
- Asserts:
  - localStorage `runtime.active.id` flipped (the seed actually took).
  - **No React error boundary fallback** ("Something went wrong" / "reload" / "error boundary").
  - **No console errors** (excluding HMR, DevTools, favicon, expected 404 noise).
  - **No `undefined` / `NaN` / `[object Object]`** in rendered DOM text.
  - **No cross-runtime vendor leaks** — every brand label flows through `manifest.vocab`. Once a second runtime ships (Codex is planned), the same assertion catches Claude/Anthropic copy on Codex surfaces and vice versa; System + Onboarding intentionally name multiple runtimes.
- Aggregates findings to `test-results/parity-findings.md`.

To add a surface:

```typescript
// ui/tests/runtime-parity.spec.ts
const SURFACES = [
  // ...
  { name: 'my-new-screen', path: '/my/path?tab=foo' },
];
```

## `runtime-drill-ins.spec.ts` — drill pages + adapter contract

Top-level routes don't exercise per-session pages because their paths are runtime-specific. This spec:

- Resolves a real session id per runtime in `beforeAll` (queries `/api/sessions?runtime=...&limit=1`).
- For each runtime, asserts:
  - `/api/sessions/{id}` returns non-empty `tools` and `tool_count > 0`.
  - `/api/activity/timeline` for that session returns non-zero cells.
  - `/api/sessions/{id}/replay` returns non-empty `events` AND `context_fill` AND `counts.tool_use > 0` — the structural check that catches concept-shaped-in-endpoint regressions.
  - `/session/<id>` and `/replay/<id>` pages render without error boundaries.
  - The role bars on `/replay/<id>` actually carry visible labels.
  - **Adapter manifest contract** — every registered runtime publishes a non-empty `vocab.runtime_brand`, `vocab.agent_pronoun`, `substrate.home`, and at least one capability.
  - **Per-runtime cache by-model** doesn't leak across runtimes (Claude's view stays Anthropic-only; once Codex support ships, Codex's view stays OpenAI-only).
- Aggregates findings to `test-results/drill-in-findings.md`.

## `runtime-persistence.spec.ts` — workspace switch round-trip

Catches the migrate-drop bug where workspace switches silently revert on next reload because `preferences.migrate()` didn't copy a new field.

The earlier specs seed localStorage via `addInitScript` BEFORE the page module loads — they wouldn't catch the bug. This spec does it the user way:

- Lands on `/today` with no localStorage seeding.
- Reads the visible runtime brand from the sidebar.
- Clicks the workspace switcher → picks the OPPOSITE runtime → asserts brand + localStorage flipped.
- **`page.reload()`** — the round-trip the migrate-drop bug failed.
- Asserts the brand AND localStorage still match the chosen runtime.

If `preferences.ts` ever gets a new key without a corresponding `migrate()` clause, this test catches it on the next switcher-driven reload.

## `runtime-responsive.spec.ts` — three-viewport layout sweep

Visits every top-level surface at three viewports — mobile (375×812), tablet (768×1024), desktop (1440×900) — and runs four checks. The dashboard was built desktop-first; this spec is the evidence-gathering pass that tells us which screens break at each width and what kind of breakage it is.

For each surface × viewport (19 × 3 = 57 screens):

- **horizontal-overflow** — `documentElement.scrollWidth > clientWidth` is the smoking gun for "the page horizontally scrolls". Walks the DOM to surface the widest offenders so the report names which components broke containment, deduped by tag+class signature.
- **content-clipped** — content trapped inside an `overflow-x: hidden` parent that's wider than the parent. Covers the failure mode `horizontal-overflow` misses because `AppShell.tsx` carries `overflow-x-hidden` on the main container, suppressing page-level scroll even when interior content would otherwise overflow. Walks every `overflow-x: hidden` element, checks if any direct child's right edge exceeds the parent's, and reports the overflow in pixels. Excludes `overflow-x: auto`/`scroll` containers — those are intentional scroll lanes (the marker strip in Replay, the Charter primitive rows in `DoctrinePrimitives.tsx`).
- **no-sidebar-toggle** (mobile only) — verifies that at 375px width the desktop `<Sidebar>` collapses and a mobile trigger button is visible. Catches custom shells that bypassed shadcn's mobile sheet.
- **error-boundary** / **console-error** — same checks the desktop parity harness applies, repeated at each viewport. Catches components that throw at smaller widths (e.g. a ResizeObserver that divides by zero below a threshold).

Findings collected across the full sweep and written to `test-results/responsive-findings.md` as a markdown report with a per-viewport breakdown grouped by finding kind, a cross-viewport summary table (which surfaces break at which widths), and a "How to read" key explaining each finding type.

Screenshots at `test-results/responsive/<viewport>/<surface>.png` are the gold-standard source of truth for visual review.

## Bug classes the harness catches

| Bug class | Caught by |
|---|---|
| Stale React Query cache after workspace switch | parity (no cross-runtime DOM bleed) |
| Endpoint that 422s/500s on one runtime's data shape | parity (console errors) + drill-ins (status assertions) |
| Component throws on a runtime's sparse data (the shape Codex is expected to land in) | parity (no `undefined`/`NaN`) |
| Vendor copy leaks onto wrong runtime | parity (substring scan) |
| Capability-gated tab whose URL deep-link bypasses gate | parity (URL navigation respects capabilities) |
| Hooks-rule violations behind early returns | parity (re-renders after seeded state) |
| localStorage migration silently drops field | persistence (the canonical bug class) |

## Extending the harness

When you add a new screen:

1. Append to `SURFACES` in `runtime-parity.spec.ts`.
2. If the screen has a deep-link param, add a drill-in case in `runtime-drill-ins.spec.ts`.
3. Run `npx playwright test`. Both runtimes must pass before the screen ships.

When you add a new runtime:

1. Append the new runtime id to `RUNTIMES` in `runtime-parity.spec.ts`.
2. Add it to `RuntimeId` in `lib/api.ts`.
3. Run the harness. The third spec (persistence) doesn't need updating — it picks the OPPOSITE runtime dynamically.

## Local development workflow

Run the harness while developing. Three terminals:

```bash
# Terminal 1 — backend (mc serve --reload to auto-restart on Python edits)
mc serve

# Terminal 2 — Vite dev server (HMR for TSX edits)
cd ui && npm run dev

# Terminal 3 — Playwright runs against the Vite dev server, which proxies to mc serve
cd ui && npx playwright test --reporter=line --workers=1
```

Run a single spec:

```bash
npx playwright test runtime-parity.spec.ts -g "renders today"
```

## Why this matters

The harness has caught real bugs in production before the user did, including:

- A `_sync_once` filter that quietly skipped one runtime's ingest.
- A vendor string that survived a refactor and started showing on the other runtime.
- A capability-gated route whose URL deep-link bypassed the gate.
- A migrate-drop bug that survived months because every other test seeded localStorage in a way that hid it.

It's not a passive safety net — it's the structural defence that makes "every screen renders correctly under any runtime" a true invariant rather than an aspirational goal.

## Pre-existing failure

The `runtime-drill-ins.spec.ts` test "replay page renders without error" for `claude_code` is currently failing on `main` (not introduced by recent changes — verified by git stash). Investigation pending — see the open issue. Doesn't affect the other 68 tests.
