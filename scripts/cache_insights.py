"""Cache Insights — per-project LLM-synthesised cache-discipline plan.

Where Engineer 360° reads months of prompts to produce a magazine-style
report, Cache Insights reads ONE project's session pattern + a small
sample of prompts and produces 3-5 personalised cache-discipline
recipes. The recipes look at what THIS engineer is actually doing in
this project — not what the rule taxonomy says about reuse-share
thresholds — so two C-grade projects with different patterns get
genuinely different advice.

Architecture
============
Built on `llm_kit.run_stage()` so it inherits prompt caching, tool-use
schema enforcement, model-preset selection (premium / balanced /
economy), per-(model, effort) timeouts, and clean error mapping. One
stage; no map-reduce needed since the corpus is one project (typically
~10-50 sessions).

Persistence
===========
`cache_insights_reports` table: one row per (runtime, project,
generated_at). Latest row served on read; UI checks the freshness
indicator. No automatic regeneration; user clicks "Generate" to
refresh.

Cost
====
Balanced (Sonnet, high effort): ~$0.05–0.20 per project.
Premium (Opus, high effort):    ~$0.30–1.00 per project.
Economy (Haiku, medium):        ~$0.01–0.05 per project.

Numbers depend on session count + prompt density.
"""
from __future__ import annotations

import json
from datetime import datetime
from pathlib import Path
from typing import Any

from db import connect, init_schema  # type: ignore[import-not-found]
from runtimes.registry import REGISTRY  # type: ignore[import-not-found]
import llm_kit  # type: ignore[import-not-found]


# ─── Constants ─────────────────────────────────────────────────────────────

# Per-project corpus is much smaller than Engineer 360's. Aggressive
# trimming so the LLM sees the highest-signal slice.
MAX_SESSIONS_IN_CORPUS = 20    # most-recent sessions for this project
PROMPTS_PER_SESSION    = 4     # head: 2, tail: 2
PER_PROMPT_CAP         = 300   # chars
MIN_PROMPT_CHARS       = 20

# How long a generated report stays "fresh". The UI shows the
# generated-at timestamp; user can force regeneration.
FRESHNESS_HOURS = 24


# ─── Schema ────────────────────────────────────────────────────────────────

# The model emits this structure. Each recipe is a fully-formed
# insight grounded in this project's data — diagnosis pulls real
# percentages/counts, evidence cites session ids, actions are CLI-level.

CACHE_INSIGHTS_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "executive_summary": {
            "type": "string",
            "minLength": 40,
            "maxLength": 500,
            "description": "Two-sentence summary of WHY this project is at its current grade. References specific behaviours, not generic categories.",
        },
        "recipes": {
            "type": "array",
            "minItems": 1,
            "maxItems": 5,
            "items": {
                "type": "object",
                "properties": {
                    "label":     {"type": "string", "maxLength": 100},
                    "diagnosis": {"type": "string", "maxLength": 320},
                    "why":       {"type": "string", "maxLength": 320},
                    "evidence":  {
                        "type": "array",
                        "minItems": 0, "maxItems": 5,
                        "items": {"type": "string", "maxLength": 320},
                        "description": "Concrete callouts pulled from this project's data — session ids, dates, counts, dollar figures, observed prompt patterns. NEVER generic.",
                    },
                    "actions":   {
                        "type": "array",
                        "minItems": 1, "maxItems": 5,
                        "items": {"type": "string", "maxLength": 280},
                        "description": "CLI-level steps the user can take TODAY. Specific commands (claude --continue, --resume, /clear, /compact), specific CLAUDE.md edits, specific hook configurations. NOT API jargon (no cache_control, no breakpoints).",
                    },
                    "lift_pct":  {
                        "type": "number",
                        "minimum": 0, "maximum": 100,
                        "description": "Projected lift toward A+ (in percentage points of reuse) if the user adopts this recipe.",
                    },
                },
                "required": ["label", "diagnosis", "why", "actions", "lift_pct"],
            },
        },
        "ranking_rationale": {
            "type": "string",
            "maxLength": 280,
            "description": "One sentence explaining why these recipes are ranked in this order for THIS project's specific pattern.",
        },
    },
    "required": ["executive_summary", "recipes"],
}


# ─── Prompts ───────────────────────────────────────────────────────────────

INSIGHTS_SYSTEM = """You are a Claude Code cache-discipline expert.

CONTEXT: Mission Control tracks every session a user runs through Claude
Code. For each project, it computes prompt-cache statistics: how much
input is fresh (un-cached), how much is cache_read (paying back), how
much is cache_create (writing for future reuse), session-by-session
reuse variance, average billable tokens per session.

CACHING MECHANICS (so your recipes are mechanically correct):
* Anthropic's prompt cache lives ~5 minutes ephemeral, longer with
  cache_control extended. Invalidates on ANY change to the cached
  prefix (CLAUDE.md edit, MCP server swap, system prompt drift).
* `claude --continue` / `--resume <id>` keeps the cache warm by
  picking up the prior session's prefix.
* `/clear` and `/compact` rebuild the prefix from scratch (compaction
  summarises, then re-caches the summary). Both throw away the
  existing cache.
* Switching `cwd` mid-session forces a new prefix because CLAUDE.md +
  MCP-server context differ per project.
* Caching pays off after roughly 5+ reads per write. Below that, you
  pay the write tax without the savings.
* `claude -p "<question>"` is single-turn print mode — bypasses
  session caching entirely. Right tool for one-shot questions.

YOUR TASK:
You will receive ONE project's cache aggregates + a sample of recent
prompts the user ran on that project + (optionally) the project's
CLAUDE.md content. Produce 3-5 PERSONALISED cache-discipline recipes
grounded in WHAT THIS USER IS ACTUALLY DOING IN THIS PROJECT.

A recipe is personalised when:
* The diagnosis cites THIS project's specific numbers (don't say "your
  freshShare is high"; say "0.21 of every prompt is fresh, costing
  you $86 across 14 sessions in this project").
* The evidence quotes / paraphrases real prompts you saw, references
  specific session ids, names specific patterns (e.g. "the prompts
  in sessions 3a8b..., 7e6f... all start with 'continue from where
  we left off' suggesting you'd benefit from --continue").
* The actions are mechanically correct CLI moves, not generic
  platitudes. Tell the user exactly what to type, what to edit, what
  hook to add.

A recipe is NOT personalised when:
* It uses the word "templates" or sounds like it could apply to any
  project at the same threshold.
* It says "consider caching" or "review your cache strategy".
* The evidence is missing or generic.
* Actions are abstract ("optimise your prefix") instead of concrete
  ("`claude --continue` instead of starting cold; pin date OUT of
  CLAUDE.md").

If the project's pattern is genuinely benign — already at A+, or
nothing actionable shows up — say so honestly in the executive
summary and emit a single congratulatory recipe instead of padding.

OUTPUT: structured payload via the submit_output tool. NEVER respond
with prose."""


# ─── DB ────────────────────────────────────────────────────────────────────

def ensure_table(conn) -> None:
    """Idempotent migration. One row per (runtime, project, generated_at);
    latest row served on read. The UI checks freshness via generated_at."""
    conn.execute("""
        CREATE TABLE IF NOT EXISTS cache_insights_reports (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            runtime         TEXT    NOT NULL,
            project         TEXT    NOT NULL,
            preset          TEXT    NOT NULL,
            status          TEXT    NOT NULL,  -- 'generating' | 'ready' | 'failed'
            generated_at    TEXT,
            cost_usd        REAL,
            input_tokens    INTEGER NOT NULL DEFAULT 0,
            output_tokens   INTEGER NOT NULL DEFAULT 0,
            cache_read      INTEGER NOT NULL DEFAULT 0,
            cache_create    INTEGER NOT NULL DEFAULT 0,
            elapsed_ms      INTEGER,
            payload_json    TEXT,                -- the structured insights payload
            corpus_summary  TEXT,                -- "20 sessions, 67 prompts sampled"
            error           TEXT
        )
    """)
    conn.execute("CREATE INDEX IF NOT EXISTS idx_cache_insights_runtime_project ON cache_insights_reports(runtime, project, generated_at DESC)")


# ─── Corpus assembly ───────────────────────────────────────────────────────

def assemble_project_corpus(
    runtime: str,
    project: str,
    aggregates: dict[str, Any],
) -> dict[str, Any]:
    """Pull this project's most-recent sessions, sample a few prompts
    from each, attach the cache aggregates passed from the API caller.
    Aggressive trimming so cost is bounded — most projects produce
    ~10-30k input tokens to the model."""
    adapter = REGISTRY.get(runtime)
    if not adapter:
        raise ValueError(f"unknown runtime: {runtime}")

    conn = connect()
    init_schema(conn)
    rows = conn.execute(
        """SELECT session_id, project, started_at, ended_at, file_path,
                  input_tokens, cache_read_tokens, cache_create_tokens,
                  output_tokens, total_tokens, cost_usd
             FROM sessions
            WHERE runtime = ? AND project = ?
              AND file_path IS NOT NULL
            ORDER BY started_at DESC
            LIMIT ?""",
        (runtime, project, MAX_SESSIONS_IN_CORPUS),
    ).fetchall()
    conn.close()

    # Try to attach a sample of prompts per session by parsing the JSONL.
    # Skip silently if the file is gone — the aggregates alone are still
    # useful to the model.
    sessions: list[dict[str, Any]] = []
    for r in rows:
        billable = (r["input_tokens"] or 0) + (r["cache_read_tokens"] or 0) + (r["cache_create_tokens"] or 0)
        reuse = (r["cache_read_tokens"] or 0) / billable if billable else 0
        prompts: list[str] = []
        fp = r["file_path"]
        if fp and Path(fp).exists():
            try:
                replay = adapter.parse_replay(fp, max_events=2000)
                user_prompts = [
                    (ev.get("content") or "").strip()
                    for ev in (replay.get("events") or [])
                    if ev.get("kind") == "user"
                    and len((ev.get("content") or "").strip()) >= MIN_PROMPT_CHARS
                ]
                # Head 2 + tail 2 — gives the model the framing AND the
                # follow-through without flooding it with the long
                # middle.
                if len(user_prompts) > PROMPTS_PER_SESSION:
                    head = user_prompts[:PROMPTS_PER_SESSION // 2]
                    tail = user_prompts[-(PROMPTS_PER_SESSION // 2):]
                    sample = head + tail
                else:
                    sample = user_prompts
                prompts = [p[:PER_PROMPT_CAP] for p in sample]
            except Exception:
                pass
        sessions.append({
            "session_id":   r["session_id"],
            "started_at":   r["started_at"],
            "ended_at":     r["ended_at"],
            "billable":     billable,
            "input":        r["input_tokens"] or 0,
            "cache_read":   r["cache_read_tokens"] or 0,
            "cache_create": r["cache_create_tokens"] or 0,
            "output":       r["output_tokens"] or 0,
            "cost_usd":     r["cost_usd"] or 0,
            "reuse_pct":    round(reuse * 100, 1),
            "prompts":      prompts,
        })

    # Try to attach the project's CLAUDE.md if we can find it on disk.
    claude_md = _read_claude_md_for_project(project, sessions)

    return {
        "runtime":      runtime,
        "project":      project,
        "aggregates":   aggregates,
        "sessions":     sessions,
        "session_count": len(sessions),
        "claude_md":    claude_md,
    }


def _read_claude_md_for_project(project: str, sessions: list[dict[str, Any]]) -> str | None:
    """Best-effort: pick a session's cwd from the recent list and look
    for a CLAUDE.md alongside it. Truncated to 4 KB so we don't blow
    the prompt budget."""
    conn = connect()
    init_schema(conn)
    cwds = conn.execute(
        "SELECT DISTINCT cwd FROM sessions WHERE project = ? AND cwd IS NOT NULL LIMIT 5",
        (project,),
    ).fetchall()
    conn.close()
    for r in cwds:
        cwd = r["cwd"]
        for candidate in (Path(cwd) / "CLAUDE.md", Path(cwd) / "AGENTS.md"):
            if candidate.exists():
                try:
                    text = candidate.read_text(encoding="utf-8", errors="replace")
                    return text[:4096]
                except Exception:
                    continue
    return None


def render_user_prompt(corpus: dict[str, Any]) -> str:
    """Format the corpus into the user-message string the LLM sees.
    Compact by design — the SYSTEM prompt is the heavy block (and is
    cache_control'd via run_stage)."""
    agg = corpus["aggregates"]
    parts: list[str] = []
    parts.append(f"PROJECT: {corpus['project']}")
    parts.append("")
    parts.append("AGGREGATES:")
    parts.append(f"  reuse_share:   {agg.get('reuse', 0):.3f}  (cache_read / billable)")
    parts.append(f"  fresh_share:   {agg.get('fresh_share', agg.get('freshShare', 0)):.3f}  (input / billable)")
    parts.append(f"  create_share:  {agg.get('create_share', agg.get('createShare', 0)):.3f}  (cache_create / billable)")
    parts.append(f"  billable:      {agg.get('billable', 0):,} tokens")
    parts.append(f"  cost:          ${agg.get('cost', agg.get('cost_usd', 0)):.2f}")
    parts.append(f"  sessions:      {agg.get('sessions', corpus['session_count'])}")
    parts.append(f"  avg_session:   {agg.get('avg_session_billable', agg.get('avgSessionBillable', 0)):,.0f} billable")
    parts.append("")
    parts.append(f"SESSIONS ({corpus['session_count']}; most recent first):")
    for s in corpus["sessions"]:
        parts.append(
            f"- session {s['session_id'][:8]} · {s['started_at']} · "
            f"{s['billable']:,} billable · {s['reuse_pct']}% reuse · ${s['cost_usd']:.4f}"
        )
        for p in s["prompts"]:
            parts.append(f"    > {p}")
    parts.append("")
    if corpus.get("claude_md"):
        parts.append(f"CLAUDE.md (truncated to 4 KB):")
        parts.append("```")
        parts.append(str(corpus["claude_md"]))
        parts.append("```")
        parts.append("")
    parts.append(
        "Return 3-5 personalised recipes via submit_output. Cite specific "
        "session ids in evidence; recommend specific CLI commands in actions."
    )
    return "\n".join(parts)


# ─── Generation ────────────────────────────────────────────────────────────

def generate_insights(
    runtime: str,
    project: str,
    aggregates: dict[str, Any],
    *,
    preset: str = "balanced",
) -> dict[str, Any]:
    """Run the synthesis stage end-to-end. Returns a dict with the
    structured insights payload + cost + timing — same shape persisted
    to `cache_insights_reports`. Raises on dependency / API errors so
    the API endpoint can return them as 400/500.

    Synchronous: typical run is 30-90 s. The endpoint runs this in a
    BackgroundTask but the function itself doesn't manage state.
    """
    if preset not in llm_kit.MODEL_PRESETS:
        preset = "balanced"
    preset_cfg = llm_kit.MODEL_PRESETS[preset]
    insights_cfg = preset_cfg.get("insights") or preset_cfg["story"]
    model  = insights_cfg["model"]
    effort = insights_cfg["effort"]

    corpus = assemble_project_corpus(runtime, project, aggregates)
    user_prompt = render_user_prompt(corpus)

    started = datetime.now()
    result = llm_kit.run_stage(
        runtime=runtime,
        system_prompt=INSIGHTS_SYSTEM,
        user_input=user_prompt,
        schema=CACHE_INSIGHTS_SCHEMA,
        model=model,
        effort=effort,
    )
    elapsed_ms = int((datetime.now() - started).total_seconds() * 1000)
    cost = llm_kit.stage_cost(result)

    return {
        "preset":         preset,
        "model":          result["model"],
        "payload":        result["data"],
        "input_tokens":   result["token_input"],
        "output_tokens":  result["token_output"],
        "cache_read":     result["cache_read"],
        "cache_create":   result["cache_create"],
        "elapsed_ms":     elapsed_ms,
        "cost_usd":       cost,
        "corpus_summary": (
            f"{corpus['session_count']} session{'s' if corpus['session_count'] != 1 else ''} sampled · "
            f"{sum(len(s['prompts']) for s in corpus['sessions'])} prompts in corpus · "
            + ("CLAUDE.md attached" if corpus.get("claude_md") else "no CLAUDE.md found")
        ),
    }


# ─── Persistence helpers ───────────────────────────────────────────────────

def save_report(
    runtime: str,
    project: str,
    preset: str,
    result: dict[str, Any],
) -> int:
    """Persist a successful synthesis result. Returns the new row id."""
    conn = connect()
    init_schema(conn)
    ensure_table(conn)
    cur = conn.execute(
        """INSERT INTO cache_insights_reports (
              runtime, project, preset, status, generated_at,
              cost_usd, input_tokens, output_tokens, cache_read, cache_create,
              elapsed_ms, payload_json, corpus_summary
           ) VALUES (?, ?, ?, 'ready', ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        (
            runtime, project, preset,
            datetime.now().isoformat(),
            result["cost_usd"],
            result["input_tokens"], result["output_tokens"],
            result["cache_read"], result["cache_create"],
            result["elapsed_ms"],
            json.dumps(result["payload"], ensure_ascii=False),
            result["corpus_summary"],
        ),
    )
    rid = cur.lastrowid
    conn.close()
    return rid


def save_failure(runtime: str, project: str, preset: str, error: str) -> int:
    conn = connect()
    init_schema(conn)
    ensure_table(conn)
    cur = conn.execute(
        """INSERT INTO cache_insights_reports (
              runtime, project, preset, status, generated_at, error
           ) VALUES (?, ?, ?, 'failed', ?, ?)""",
        (runtime, project, preset, datetime.now().isoformat(), error[:1500]),
    )
    rid = cur.lastrowid
    conn.close()
    return rid


def latest_report(runtime: str, project: str) -> dict[str, Any] | None:
    """Most-recent report for this (runtime, project). Returns None
    when nothing's been generated yet."""
    conn = connect()
    init_schema(conn)
    ensure_table(conn)
    row = conn.execute(
        """SELECT * FROM cache_insights_reports
            WHERE runtime = ? AND project = ?
            ORDER BY id DESC LIMIT 1""",
        (runtime, project),
    ).fetchone()
    conn.close()
    if row is None:
        return None
    out = dict(row)
    if out.get("payload_json"):
        try:
            out["payload"] = json.loads(out["payload_json"])
        except Exception:
            out["payload"] = None
    return out


def estimate_cost(
    runtime: str,
    project: str,
    aggregates: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Estimate the cost of generating insights for this project under
    each of the three presets, before the user clicks Generate. Pure
    arithmetic against the live rate cache + the prompt token estimates
    we know we'll send (system prompt + per-session metadata + sample
    prompts + optional CLAUDE.md).

    Returns a `{presets: {balanced, premium, economy}}` map; each entry
    carries `cost_usd / input_tokens / output_tokens / models` so the
    UI can render concrete numbers on the preset buttons rather than
    the generic "$0.05–0.20" range we ship today.
    """
    # Estimate input tokens. We don't actually walk the JSONL here —
    # this needs to be cheap to call repeatedly. Use the session count
    # to approximate.
    aggregates = aggregates or {}
    session_count = int(aggregates.get("sessions") or 0) or _count_sessions(runtime, project)
    sampled = min(session_count, MAX_SESSIONS_IN_CORPUS)

    # System prompt is fixed (~3.0K tokens at 4 chars/token).
    SYSTEM_TOKENS = 3_000
    # Per-session: aggregates row (~80 tok) + 4 prompt samples × 75 tok
    PER_SESSION_TOKENS = 400
    # Optional CLAUDE.md (4K cap) — assume present for the estimate.
    CLAUDE_MD_TOKENS = 1_000
    # Aggregates block + framing.
    FRAMING_TOKENS = 400

    input_tokens = SYSTEM_TOKENS + FRAMING_TOKENS + CLAUDE_MD_TOKENS + sampled * PER_SESSION_TOKENS

    # Output: 4K base + thinking budget per (model, effort). Tool-use
    # output is small (the structured payload), but reasoning tokens
    # can balloon — we estimate generously so the user isn't surprised.
    presets: dict[str, Any] = {}
    import llm_kit  # type: ignore[import-not-found]
    EFFORT_THINK = {"low": 0, "medium": 4_000, "high": 8_000, "xhigh": 16_000, "max": 32_000}

    for preset_name, stages in llm_kit.MODEL_PRESETS.items():
        cfg = stages.get("insights") or stages["story"]
        model = cfg["model"]
        effort = cfg["effort"]
        thinking = EFFORT_THINK.get(effort, 4_000)
        # Output token estimate: 60% of the budget (most calls don't
        # spend the full thinking budget, but we want a generous read).
        output_tokens = int(0.6 * (4_000 + thinking))
        rate_in, rate_out = llm_kit.live_rate_for_alias(model)
        cost = (input_tokens * rate_in + output_tokens * rate_out) / 1_000_000
        presets[preset_name] = {
            "model":         model,
            "effort":        effort,
            "input_tokens":  input_tokens,
            "output_tokens": output_tokens,
            "cost_usd":      round(cost, 4),
        }

    return {
        "project":       project,
        "session_count": session_count,
        "sampled":       sampled,
        "presets":       presets,
    }


def _count_sessions(runtime: str, project: str) -> int:
    """Just the session count — used by estimate_cost when the caller
    didn't pass aggregates with the count."""
    conn = connect()
    init_schema(conn)
    n = conn.execute(
        "SELECT COUNT(*) AS n FROM sessions WHERE runtime = ? AND project = ?",
        (runtime, project),
    ).fetchone()["n"]
    conn.close()
    return int(n or 0)


def in_flight_count(runtime: str) -> int:
    """How many cache-insights generations are currently running for
    the active runtime. Drives the sidebar badge — when > 0, the dot
    pulses to remind the user a synthesis is in progress."""
    conn = connect()
    init_schema(conn)
    ensure_table(conn)
    n = conn.execute(
        "SELECT COUNT(*) AS n FROM cache_insights_reports WHERE runtime = ? AND status = 'generating'",
        (runtime,),
    ).fetchone()["n"]
    conn.close()
    return int(n or 0)


def is_fresh(report: dict[str, Any] | None) -> bool:
    """A report is 'fresh' if it's `ready` and was generated within
    `FRESHNESS_HOURS`. UI uses this to decide whether the regenerate
    button is the primary CTA or a refresh affordance."""
    if not report or report.get("status") != "ready":
        return False
    gen = report.get("generated_at")
    if not gen:
        return False
    try:
        ts = datetime.fromisoformat(gen)
    except Exception:
        return False
    return (datetime.now() - ts).total_seconds() < FRESHNESS_HOURS * 3600
