---
purpose: the RuntimeAdapter contract and how to add a new runtime
canonical_for: adapter authoring
loads_with: runtime-lifecycle.md (user-state layer) · ingest-pipeline.md (parse + write) · multi-runtime-seam.md (UI invariants)
---

# Runtime adapter contract

A runtime adapter is a single file under `scripts/runtimes/`. Each adapter is a subclass of `RuntimeAdapter` (declared in `base.py`) that knows how to detect, parse, and cost-account one specific AI coding runtime.

Adding a new runtime = authoring one new adapter file + one line in `registry.py`. The rest of the system reads everything off the manifest the adapter returns.

## Where adapters live

```
scripts/runtimes/
├── base.py        # RuntimeAdapter (ABC) + RuntimeMetadata dataclass
├── manifest.py    # RuntimeManifest, RuntimeVocab, RuntimeSubstrate, etc.
├── registry.py    # process-wide _RuntimeRegistry singleton
├── claude_code.py # adapter for Claude Code
├── codex.py       # scaffolded; full Codex adapter is a planned wave
└── rates.py       # rate-card cache + cost calc (shared)
```

Adapters self-register at module import time. `registry.py:REGISTRY.register(ClaudeCodeAdapter())` is called once; from then on the rest of the system pulls the adapter via `REGISTRY.get(id)` or iterates `REGISTRY.snapshot(conn)`.

## The contract (`base.py:RuntimeAdapter`)

| Method | Required | Purpose |
|---|---|---|
| `id` (property) | yes | Stable id persisted in `sessions.runtime` (e.g. `"claude_code"`). NEVER rename once shipped. |
| `label` (property) | yes | Human-readable name for the workspace switcher. |
| `detect()` | yes | `(present, version, last_activity_iso)`. Cheap (≤ a few stat calls). |
| `capabilities(version)` | yes | `frozenset[str]` drawn from the canonical capability set. |
| `manifest()` | yes | The full seam — vocab, substrate, action paths, models, primitives. |
| `peek_substrate()` | optional | Pre-ingest stat sweep — drives the Discovery card preview. Default uses `manifest.substrate.session_log_glob` (works when the glob is a literal pattern). |
| `ingest(conn, force)` | optional | Parse + write rows. Default is a no-op (so adapters can be registered before their ingest path is implemented). |
| `parse_replay(file_path, max_events)` | optional | Concept-shaped: returns `{events, context_fill, truncated}` for the Replay page. Default returns empty. |
| `compute_cost(model, …)` | optional | Routes through `rates.compute_cost()`. Default returns 0. |
| `rates_for(model)` | optional | Per-million-token rates as `(input, cache_read, cache_create)`. Default = Sonnet-tier fallback. |
| `rate_record(model)` | optional | Full `ModelRate` row including output rate + context window. Default returns `None`. |
| `peek_session_state(file_path, model)` | optional | Live tail-scan of the in-flight session for the Now Pulse. Default returns `{current_input_tokens: None, max_context_tokens: 0}`. |
| `compute_cache_summary(totals, rates)` | optional | Cache-leak summary; concept-shaped. Default = Anthropic-style. |
| `compute_amortization_summary(totals, rates)` | optional | Cache-payback ratio; returns `None` when the runtime has no separate cache_create cost. Default = Anthropic-style. |

## The manifest (`manifest.py:RuntimeManifest`)

The single contract between the adapter and the rest of the system. Components read every label, path, and capability gate off this — never inspect runtime ids directly.

### Vocab (`RuntimeVocab`)

Every brand/file/command label that varies per runtime. Components read from `manifest.vocab.<field>`:

The Codex column below shows the planned second adapter — useful for understanding the contract; the working runtime today is Claude Code.

| Field | Example (Claude Code) | Example (Codex — *planned*) |
|---|---|---|
| `runtime_brand` | `"Claude Code"` | `"Codex"` |
| `agent_pronoun` | `"agent"` | `"agent"` |
| `vendor_name` | `"Anthropic"` | `"OpenAI"` |
| `package_name` | `"@anthropic-ai/claude-code"` | `"@openai/codex"` |
| `dispatcher_cli` | `"claude"` | `"codex"` |
| `memory_file` | `"CLAUDE.md"` | `"AGENTS.md"` |
| `settings_file` | `"settings.json"` | `"config.toml"` |
| `skill_catalogue_label` | `"Skills"` | `"Skills"` |
| `cache_vendor_label` | `"Anthropic prompt cache"` | `"OpenAI implicit cache"` |
| `rates_attribution` | `"Anthropic published rates"` | `"OpenAI published rates"` |
| `reset_command` | `"/clear"` | `"/reset"` |
| `empty_session_hint` | `"Run `claude` to start one."` | `"Run `codex` to start one."` |

### Substrate (`RuntimeSubstrate`)

| Field | Purpose |
|---|---|
| `home` | Substrate root (`~/.claude` for Claude Code; `~/.codex` planned for Codex) |
| `session_log_glob` | Documentation-style glob template for the Discovery preview (often overridden by `peek_substrate`) |
| `settings_path` | Absolute path to the runtime's settings file |
| `allowed_write_roots` | List of directory roots `_validate_action_path()` permits closing-loop writes under |

### Action paths (`RuntimeActionPaths`)

Per `action_kind`, a resolved write path or `null`. `null` = the action doesn't apply to this runtime; the UI hides the install affordance.

| Action | Claude Code | Codex *(planned)* |
|---|---|---|
| `create_skill` | `~/.claude/skills/{slug}/SKILL.md` | `~/.codex/prompts/{slug}.md` |
| `add_hook` | `~/.claude/settings.json` | `~/.codex/config.toml` |
| `create_agent` | `~/.claude/agents/{slug}.md` | `null` (Codex uses goals) |
| `create_command` | `~/.claude/commands/{slug}.md` | `null` |
| `append_memory_global` | `~/.claude/CLAUDE.md` | `~/.codex/AGENTS.md` |
| `append_memory_project` | `<repo>/CLAUDE.md` | `<repo>/AGENTS.md` |
| `enrich_memory` | `~/.claude/projects/-Users-…/memory/{id}.md` | `null` |

### Capabilities

`frozenset[str]` from `EXTENDED_CAPABILITIES` in `manifest.py`. Tabs and components gate on these. Common ones:

- **Universal:** `sessions`, `permissions`, `mcp`
- **Anthropic-specific:** `subagents`, `subagents_anthropic_style`, `prompt_cache_anthropic`, `extended_thinking`, `telemetry_otlp`, `skills_anthropic_style`
- **Codex-specific:** `goals`, `goals_codex_style`, `plugins`, `skills_codex_style`

Tabs declare `requires: ['<flag>']` in `lib/routes.ts`. Components check `manifest.capabilities.has(<flag>)`.

### Models

The runtime's model list with rates from the cache. Drives cost calc and the model-selection chips in cockpit panels.

### Primitives

Filtered-by-capability YAML primitives that drive the Charter doctrine matrix. Each primitive declares its applicable runtimes; the manifest filters to ones that match this runtime's capability set.

## Adding a new runtime — the seven-step recipe

### 1. Author one new adapter file

`scripts/runtimes/<runtime>.py`. Subclass `RuntimeAdapter`. Implement `id`, `label`, `detect()`, `capabilities()`, `manifest()`, plus any concept-specific overrides.

### 2. Register

```python
# scripts/runtimes/registry.py
from .gemini_cli import GeminiCliAdapter
REGISTRY.register(GeminiCliAdapter())
```

### 3. Add the runtime id to the type union

```typescript
// ui/src/lib/api.ts
export type RuntimeId = 'claude_code' | 'codex' | 'gemini_cli';
```

### 4. Extend the substrate-write allowlist

Add the new substrate root to `_validate_action_path()` in `server.py` so closing-loop actions can write to it.

### 5. Add to the parity harness

```typescript
// ui/tests/runtime-parity.spec.ts
const RUNTIMES = ['claude_code', 'codex', 'gemini_cli'] as const;
```

### 6. If the runtime models a concept the existing flags don't cover

Add a new capability flag to `EXTENDED_CAPABILITIES` (Python) and `RuntimeCapability` (TypeScript). Existing tabs that gate on old flags don't change. New tabs that should appear only on the new runtime declare `requires: ['<new_flag>']`.

### 7. Run the harness

```bash
cd ui && npx playwright test
```

All three specs must pass — top-level surface walk, drill-ins, and persistence. The harness will tell you if a tab leaked, a vocab string was hardcoded, or an endpoint forgot to filter by runtime.

## Concept-shaped algorithms

Some math differs across runtimes. Don't write `if cache_concept == 'anthropic'` in an endpoint — add a method to the adapter.

| Concept | Anthropic implementation | OpenAI implementation |
|---|---|---|
| Cache decomposition | `cache_create` (premium write) + `cache_read` (cheap read) | Implicit cache; only `cached_input_tokens` exposed |
| Cache amortization | Payback ratio = `read_savings / create_invested` | Returns `None` (no separate create cost) |
| Tool call shape | `tool_use` blocks in assistant messages | `function_call` records with `call_id` |
| Session log envelope | Per-line typed records | `session_meta` + `turn_context` + `event_msg` + `response_item` records |
| Live token state | Latest assistant `usage` block | Latest `event_msg.token_count.info.last_token_usage` |

The endpoint asks the adapter; the adapter knows.

## Where things end up

| Adapter method | Surfaced in |
|---|---|
| `detect()` | `/api/runtimes` → workspace switcher, Discovery cards |
| `manifest()` | `/api/runtime/manifest?id=…` → every label, path, capability gate in the UI |
| `peek_substrate()` | `/api/runtimes/{id}/preview` → Discovery card "X session files found" |
| `ingest()` | 120-s lifespan loop and `/api/sync` → writes to `sessions`, `tool_calls`, `session_token_deltas` |
| `parse_replay()` | `/api/sessions/{id}/replay` → the Replay page |
| `compute_cost()` | Per-row in `sessions.cost_usd` and `session_token_deltas.cost_usd` |
| `rates_for()` | Cache-leak attribution endpoints |
| `peek_session_state()` | `/api/sessions/live` → Now Pulse cockpit |
| `compute_cache_summary()` | `/api/cache/insights` → Cache tab |
| `compute_amortization_summary()` | `/api/cache/insights` → AmortizationCard |
