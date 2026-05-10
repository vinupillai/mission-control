---
purpose: the architectural invariants that prevent cross-runtime data leaks
canonical_for: multi-runtime seam, capability gating, parity harness
loads_with: 12-runtime-adapter.md (adapter contract) · 91-playwright-harness.md (the test harness)
---

# Multi-runtime seam

Mission Control is built to support multiple AI coding runtimes side-by-side. Today the working runtime is Claude Code; Codex and Gemini CLI are planned. The architecture below makes runtime-specific failures structurally impossible — provided you stay inside the seam, the same constraints apply when the next adapter ships.

## The 6 non-negotiable invariants

Verified by the Playwright harness. Break one and the harness fails.

### 1. `useRuntimeQuery` is the only data hook

Direct imports of `useQuery` / `useQueries` from `@tanstack/react-query` are forbidden in component files. The wrapper in `ui/src/hooks/useRuntimeQuery.ts` automatically appends the active runtime id to every query key, so React Query maintains per-runtime cache lanes.

Allow-list of three exceptions in `useApi.ts`:
- `useHealth` — runtime-agnostic
- `useRuntimes` — lists every runtime
- `useRuntimeManifest` — keys explicitly on the id the caller passes

Every other hook MUST go through `useRuntimeQuery`.

### 2. All HTTP goes through `api.*`

No `fetch()` calls outside `ui/src/lib/api.ts`. The `get()` / `post()` / `del()` helpers there inject `?runtime=<active>` via `withRuntime()`. A direct `fetch('/api/foo')` bypasses the network-side filter and pollutes data.

`withRuntime()` skips injection when the path matches a `RUNTIME_AGNOSTIC_PREFIXES` entry:
- `/api/runtimes`
- `/api/runtime/manifest`
- `/api/health`
- `/api/sync`
- `/v1/logs` (reserved — OTLP handlers are not currently registered)
- `/v1/metrics` (reserved — OTLP handlers are not currently registered)

Any new agnostic endpoint must be added to this list.

### 3. Components never inspect runtime ids

No `if (runtime === 'claude_code')` outside `runtimes/*.py`. Components branch on `manifest.capabilities` or read text from `manifest.vocab`. Adding a new runtime must not require any leaf-component edit.

### 4. Every endpoint takes `runtime` as a mandatory parameter

`runtime: str = Query(...)` (no default) on every data-reading endpoint server-side. Missing → 422. Each endpoint also filters its SQL via `JOIN sessions s ON s.session_id = … AND s.runtime = ?`.

The agnostic endpoints are listed in `RUNTIME_AGNOSTIC_PREFIXES` (frontend) and have no `runtime` parameter (backend):
- `/api/health`
- `/api/rates` + `/api/rates/refresh`
- `/api/runtimes` + sub-paths under `/api/runtimes/{id}/*`
- `/api/runtime/manifest`
- `/api/sync`
- `/api/decisions/*`
- `/api/actions/*` (POST endpoints — substrate writes carry their own runtime via the request body)
- `/v1/logs` + `/v1/metrics` (OTLP — reserved; handlers not currently registered)
- `/api/harness/practice` (reads `~/dna/*.jsonl`, runtime-agnostic personal logs)
- `/api/patterns/intelligence/refresh` (cache invalidation)

### 5. Concept-shaped algorithms live in the adapter

Different runtimes model the same concept differently. The math goes in `RuntimeAdapter.compute_*` methods. Endpoints become thin orchestrators that call the adapter — never `if cache_concept == 'anthropic'` in an endpoint.

Examples:
- `compute_cache_summary` — Anthropic's `cache_create` + `cache_read` cost split vs OpenAI's implicit cache.
- `compute_amortization_summary` — returns `None` for runtimes without separate `cache_create` cost so the UI hides the AmortizationCard.
- `parse_replay` — different JSONL envelopes per runtime; same universal output taxonomy.

→ `12-runtime-adapter.md`.

### 6. Every chart primitive handles empty/sparse/null gracefully

`<Sparkline>` for `[]`/`[N]`/all-zero. `<Donut>` for `total === 0`. `<HourMatrix>` for missing cells. `<RoleCompositionBar>` filters categories with `tokens === 0`. New primitives: same contract.

## Capability gating

Five-layer protection so a tab that requires a capability the active runtime doesn't have stays hidden:

1. **`lib/routes.ts:tabsByHub`** — every tab declares `requires: RuntimeCapability[]`.
2. **`<TabbedHubShape>` filter** — the hub renders only tabs whose requirements `manifest.capabilities` contains.
3. **Sidebar nav** — same filter.
4. **`<CommandPalette>`** — same filter applied to the ⌘K command list.
5. **Route component redirect** — the route component itself redirects to its hub when its required capability is absent. This protects deep links — sidebar gating alone doesn't catch a direct URL.

Critical: **sidebar gating alone doesn't protect a deep link.** The route component must also redirect.

## Adding a new screen

1. **Author the page component** under `ui/src/components/widgets/` or `ui/src/routes/`. Use `useRuntimeQuery` (NOT `useQuery`). Read every label, path, vocabulary string from `useManifest().manifest.vocab`. Read every install path from `manifest.action_paths`.

2. **Register the route** in `ui/src/lib/routes.ts`. If the screen is concept-specific, set `requires: ['<capability_flag>']`.

3. **If the screen fetches data**, route every endpoint through `api.*` in `lib/api.ts`. Endpoints must accept `runtime: str = Query(...)` server-side (mandatory).

4. **Add the screen to the parity harness** — append a row to `SURFACES` in `ui/tests/runtime-parity.spec.ts`:
   ```typescript
   { name: 'my-new-screen', path: '/my/path?tab=foo' },
   ```

5. **Run the harness:** `cd ui && npx playwright test`. Both runtimes must pass.

## Adding a new runtime

See `12-runtime-adapter.md#adding-a-new-runtime---the-seven-step-recipe`.

## The grep gate

The architectural assertion lives as a CLAUDE.md-documented rg invocation:

```bash
rg -nE '\b(Claude|Anthropic|Codex|OpenAI|~/\.claude|~/\.codex|/compact|CLAUDE\.md|AGENTS\.md)\b' \
   ui/src scripts \
   -g '!runtimes/*.py' -g '!**/manifest.py' \
   -g '!**/SystemPage.tsx' -g '!**/OnboardingPage.tsx' \
   -g '!**/CharterOnboardingCard.tsx' -g '!**/HeroStrip.tsx' -g '!**/TodaysBrief.tsx'
```

Acceptable hits: fallback `??` defaults inside `useManifest()` consumers, comment references to project rules, multi-runtime informational tables in System / Onboarding. Any new hit outside this allow-list is a regression.

## Bug classes the harness catches

Real regressions seen in this codebase that the harness now prevents:

- **Stale React Query cache after workspace switch.** Cause: queryKey forgot to include runtime → `useRuntimeQuery` enforced by harness.
- **Endpoint that 422s/500s on one runtime's data shape.** Cause: hardcoded Claude assumption in SQL → harness asserts both runtimes return non-error.
- **Component throws on a runtime's sparse data** (N=1 sessions, 0 patterns, 0 cache_create_tokens — e.g. the shape Codex is expected to land in). Cause: division by zero / array indexing → harness checks for "no `undefined`/`NaN` in DOM".
- **Vendor copy leaks onto the wrong runtime** (e.g. "Claude" hardcoded on a screen meant to render under any runtime). Cause: hardcoded string instead of `vocab.runtime_brand` → grep gate.
- **Capability-gated tab whose URL deep-link bypasses the gate.** Cause: route component didn't redirect → harness asserts URL navigation respects capabilities.
- **Hooks-rule violations behind early returns.** Cause: `useRuntimeQuery` called after a conditional `return` → harness re-renders catch this.
- **localStorage migration silently drops a field.** Cause: new prefs key added without copy in `migrate()` → `runtime-persistence.spec.ts` catches it on workspace-switch + reload.
- **Activity drill leaks across runtimes.** Cause: endpoint queried `tool_calls` without joining sessions → caught by user-side observation; now structurally prevented by mandatory `runtime` parameter.

## Cross-runtime queries — the SQL pattern

When an endpoint queries `tool_calls` or `session_token_deltas` (which don't carry `runtime`), it MUST join `sessions` and filter:

```sql
SELECT … FROM tool_calls tc
JOIN sessions s ON s.session_id = tc.session_id
WHERE s.runtime = ? AND <other predicates>
```

When an endpoint queries `sessions` directly:

```sql
SELECT … FROM sessions WHERE runtime = ? AND <other predicates>
```

When an endpoint queries `actions_log`:

```sql
SELECT … FROM actions_log WHERE runtime = ?
```

Two helpers exist in `server.py` for the common shapes:

```python
_runtime_clause(alias='s')  # returns ' AND <alias>.runtime = ?'
```

The runtime parameter binds at the end of the WHERE clause params list.
