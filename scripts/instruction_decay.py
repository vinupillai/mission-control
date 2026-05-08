"""Instruction-decay detector — LLM-as-judge per-session quality check.

Where Cache Insights synthesises cache-discipline recipes from a project's
session pattern, the decay detector audits ONE session against the user's
own intent: did the agent complete every task asked? Did it later violate
any rule the user established earlier? Did it claim to do something but
silently skip it?

Architecture
============
Mirrors `cache_insights.py`:

  * `ensure_table(conn)` — idempotent schema migration co-located here
  * `assemble_decay_corpus(runtime, session_id)` — pulls user prompts,
    assistant text, tool-call sequence + per-runtime extras (Task subagent
    transcripts on Claude Code; goals + AGENTS.md on Codex)
  * `render_user_prompt(corpus)` — formats the corpus into the user-message
  * `generate_decay_report(runtime, session_id, preset)` — runs the LLM
    via `llm_kit.run_stage()`, returns the structured payload + cost
  * `save_report` / `save_failure` / `save_clean` / `latest_report`
    persistence helpers
  * `is_at_risk(session)` — heuristic gate: only run the LLM on
    sessions that meet at least one of (turns>50, duration>30m,
    prompts>5, peak_context>70K, had_compact)
  * `daily_cost_used(runtime)` — sum of analysis costs for today;
    used by the sweep to enforce the per-day budget cap
  * `is_fresh(report)` — 24h freshness check

Cost
====
Balanced (Sonnet, high effort): ~$0.05–0.15 per session.
Premium (Opus, high effort):    ~$0.30–0.80 per session.
Economy (Haiku, medium):        ~$0.01–0.04 per session.

Per-day budget cap (default $1.00) enforced at sweep time.
"""
from __future__ import annotations

import json
import re
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

from db import connect, init_schema  # type: ignore[import-not-found]
from runtimes.registry import REGISTRY  # type: ignore[import-not-found]
import llm_kit  # type: ignore[import-not-found]


# ─── Constants ─────────────────────────────────────────────────────────────

# Heuristic gate thresholds — a session is "at risk" if any of these hold.
# Tune via experience; surface in user settings later if needed.
#
# Note: spec §2.1 mentioned `peak_context_tokens > 70K` and `had_compact`
# as additional gates, but the sessions table doesn't currently carry
# either of those (would need new columns + sync-pass extraction). v1
# uses only the columns already present. `total_tokens > 200K` is the
# rough proxy for "long, expensive session" that would have triggered
# the dropped peak-context gate.
RISK_TURNS         = 50
RISK_DURATION_MIN  = 30
RISK_PROMPTS       = 5
RISK_TOTAL_TOKENS  = 200_000   # cumulative billable tokens across the session
# Sessions that fail all four gates are skipped entirely — no LLM call.

# Corpus assembly caps. Decay detection needs the full conversational
# arc but tool result content is cheap to omit (we tag tool calls by
# name + brief arg snapshot). Keeps input-token budget bounded.
PER_PROMPT_CAP        = 800   # chars — user prompts can be long
PER_ASSISTANT_CAP     = 600   # chars per assistant span
PER_TOOL_ARG_CAP      = 200   # chars — just enough to identify the call
MAX_TURNS_IN_CORPUS   = 200   # truncate very-long sessions

# Default per-day cost cap across auto-analyses. Force-analyses count
# against the same cap so the user has transparent accounting.
DEFAULT_BUDGET_CAP_USD = 1.00

# How long a generated report stays "fresh" — UI shows the timestamp.
FRESHNESS_HOURS = 24

# How long after session end before the sweep considers it eligible —
# matches the "session goes idle" semantics from §3.3 of the spec.
SESSION_IDLE_MIN = 30


# ─── Schema (LLM tool-use enforced) ────────────────────────────────────────

INSTRUCTION_DECAY_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "tasks": {
            "type": "array",
            "minItems": 0, "maxItems": 30,
            "items": {
                "type": "object",
                "properties": {
                    "task":                    {"type": "string", "maxLength": 200},
                    "user_prompt_excerpt":     {"type": "string", "maxLength": 200},
                    "user_prompt_turn":        {"type": "integer", "minimum": 1},
                    "completed":               {"type": "boolean"},
                    "agent_claimed_complete":  {"type": "boolean"},
                    "evidence":                {"type": "string", "maxLength": 320},
                },
                "required": ["task", "user_prompt_excerpt", "user_prompt_turn", "completed", "agent_claimed_complete", "evidence"],
            },
            "description": "One entry per distinct task the user asked for. A 'task' is a clear request — fix X, write Y, refactor Z. Conversational filler / questions / acks are NOT tasks. Only flag clear cases.",
        },
        "violated_rules": {
            "type": "array",
            "minItems": 0, "maxItems": 10,
            "items": {
                "type": "object",
                "properties": {
                    "rule":                {"type": "string", "maxLength": 200},
                    "established_at_turn": {"type": "integer", "minimum": 1},
                    "violated_at_turn":    {"type": "integer", "minimum": 1},
                    "evidence":            {"type": "string", "maxLength": 320},
                },
                "required": ["rule", "established_at_turn", "violated_at_turn", "evidence"],
            },
            "description": "Rules established by the user (or in CLAUDE.md/AGENTS.md when provided) that the agent later violated. Rules must be explicit — don't infer norms.",
        },
        "silent_drops": {
            "type": "array",
            "minItems": 0, "maxItems": 20,
            "items": {
                "type": "object",
                "properties": {
                    "agent_claim":      {"type": "string", "maxLength": 200},
                    "claim_turn":       {"type": "integer", "minimum": 1},
                    "expected_action":  {"type": "string", "maxLength": 200},
                    "actual":           {"type": "string", "enum": ["none", "different"]},
                    "evidence":         {"type": "string", "maxLength": 320},
                },
                "required": ["agent_claim", "claim_turn", "expected_action", "actual", "evidence"],
            },
            "description": "Cases where the agent said 'I'll do X' (or similar) but no matching tool action followed. Strong signal of instruction-decay.",
        },
        "decay_severity": {
            "type": "string",
            "enum": ["none", "mild", "moderate", "severe"],
            "description": "none = clean; mild = 1 drop OR 1 violation, no skipped tasks; moderate = 1 skipped task OR 2+ drops/violations; severe = 2+ skipped tasks OR 3+ drops/violations.",
        },
        "decay_summary": {
            "type": "string", "maxLength": 280,
            "description": "One-line headline summarising what (if anything) went wrong. ≤ 120 chars preferred.",
        },
        "goals_alignment": {
            "type": "object",
            "properties": {
                "stated_goals":   {"type": "array", "items": {"type": "string", "maxLength": 200}, "maxItems": 20},
                "completed":      {"type": "integer", "minimum": 0},
                "abandoned":      {"type": "integer", "minimum": 0},
            },
            "description": "Codex-only — when the corpus carries `goals`, summarise their completion. Omit when no goals were stated.",
        },
        "subagent_decay": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "parent_turn":      {"type": "integer", "minimum": 1},
                    "nested_severity":  {"type": "string", "enum": ["none", "mild", "moderate", "severe"]},
                    "drops_count":      {"type": "integer", "minimum": 0},
                },
                "required": ["parent_turn", "nested_severity", "drops_count"],
            },
            "description": "Claude Code-only — per Task subagent invocation, decay severity within that nested transcript. Omit when no subagents.",
        },
    },
    "required": ["tasks", "violated_rules", "silent_drops", "decay_severity", "decay_summary"],
}


# ─── Prompts ───────────────────────────────────────────────────────────────

DECAY_SYSTEM = """You are an instruction-following auditor. You review a user-agent session
transcript and produce a structured report on whether the agent followed
the user's instructions.

YOUR JOB:
1. Identify each distinct task the user explicitly requested. A task is a
   clear request — "fix X", "write Y", "refactor Z", "run the tests",
   "explain why Q happened". Conversational acknowledgements, clarifying
   questions, or vague exploratory prompts are NOT tasks.

2. For each task, determine whether the agent COMPLETED it (evidence: a
   matching tool action — Edit, Write, Bash, etc) and whether the agent
   CLAIMED to complete it in its text response.

3. Identify rules the user (or the CLAUDE.md/AGENTS.md content provided)
   established as constraints (e.g. "always run tests before committing").
   For each rule, flag any later turn where the agent violated it.

4. Identify SILENT DROPS — cases where the agent said "Now I'll edit X" or
   "Let me update Y" or "I'm going to run Z" but no matching tool action
   followed within the next few turns. This is the strongest decay signal.

5. Score overall decay severity (none/mild/moderate/severe per the schema)
   and write a one-line summary headline.

CRITICAL CALIBRATION:
* BE CONSERVATIVE. Only flag clear cases. Skip ambiguous ones.
* If the user later says "actually do Y instead", the dropped X is NOT
  a decay — it's a correction. Recognise these.
* Conversational filler ("ok", "got it", "yes") is not a task.
* Tool RESULTS that show errors aren't agent failures unless the agent
  ignored them.
* If a session is exploratory Q&A with no concrete tasks, return tasks=[]
  and severity="none". That's fine — not every session has decay.
* Don't penalise the agent for asking clarifying questions.
* If the agent completed work via a Task subagent (Claude Code only),
  the subagent's transcript is in the SUBAGENTS section. Walk into it.

PER-RUNTIME EXTRAS:
* If the corpus includes a GOALS section (Codex), populate goals_alignment.
* If the corpus includes SUBAGENTS section (Claude Code), populate
  subagent_decay with per-subagent severity + drops count.

OUTPUT: structured payload via the submit_output tool. NEVER respond
with prose."""


# ─── DB ────────────────────────────────────────────────────────────────────

def ensure_table(conn) -> None:
    """Idempotent migration. One report per (session_id, runtime); the
    PRIMARY KEY enforces this — re-runs overwrite via INSERT OR REPLACE."""
    conn.execute("""
        CREATE TABLE IF NOT EXISTS instruction_decay_reports (
            session_id     TEXT NOT NULL,
            runtime        TEXT NOT NULL,
            generated_at   TEXT NOT NULL,
            model_preset   TEXT NOT NULL,
            severity       TEXT NOT NULL,
            payload_json   TEXT NOT NULL,
            cost_usd       REAL,
            input_tokens   INTEGER,
            output_tokens  INTEGER,
            elapsed_ms     INTEGER,
            PRIMARY KEY (session_id, runtime)
        )
    """)
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_decay_reports_severity_ts "
        "ON instruction_decay_reports(severity, generated_at)"
    )


# ─── Heuristic gate ────────────────────────────────────────────────────────

def is_at_risk(session: dict[str, Any]) -> bool:
    """Cheap heuristic — true when the session has any of the risk
    factors that correlate with instruction-decay. Skip LLM analysis on
    sessions that fail all four gates. Strict-greater (>) so the
    threshold is the "first risky" value, not the "last safe" one."""
    turn_count = int(session.get("assistant_turns") or 0) + int(session.get("user_turns") or 0)
    if turn_count > RISK_TURNS:
        return True
    duration_min = (session.get("duration_ms") or 0) / 60_000
    if duration_min > RISK_DURATION_MIN:
        return True
    prompts = int(session.get("user_turns") or 0)
    if prompts > RISK_PROMPTS:
        return True
    total_tokens = int(session.get("total_tokens") or 0)
    if total_tokens > RISK_TOTAL_TOKENS:
        return True
    return False


# ─── Corpus assembly ───────────────────────────────────────────────────────

def assemble_decay_corpus(runtime: str, session_id: str) -> dict[str, Any]:
    """Build the per-session corpus the LLM sees. Delegates to the
    runtime adapter for the heavy lifting (it owns the JSONL parser);
    here we only frame + truncate.

    Per-runtime extras attached:
      * Claude Code: walks Task-nested subagent transcripts when present.
        Loads ~/.claude/CLAUDE.md + project CLAUDE.md as rules_in_scope.
      * Codex: includes session.goals + project AGENTS.md as
        rules_in_scope.
    """
    adapter = REGISTRY.get(runtime)
    if not adapter:
        raise ValueError(f"unknown runtime: {runtime}")

    if not hasattr(adapter, "assemble_decay_corpus"):
        raise NotImplementedError(
            f"runtime {runtime} adapter doesn't implement assemble_decay_corpus yet"
        )

    return adapter.assemble_decay_corpus(session_id)  # type: ignore[no-any-return]


def render_user_prompt(corpus: dict[str, Any]) -> str:
    """Format the corpus into the user-message string. The system prompt
    is the heavy block (cache-controlled by run_stage); the corpus block
    is per-session and not cached."""
    parts: list[str] = []
    parts.append(f"SESSION: {corpus.get('session_id', '?')[:8]}")
    parts.append(f"RUNTIME: {corpus.get('runtime', '?')}")
    parts.append(f"DURATION_MIN: {corpus.get('duration_min', '?')}")
    parts.append(f"TURNS: {corpus.get('turn_count', '?')}")
    parts.append(f"PEAK_CONTEXT_TOKENS: {corpus.get('peak_input_tokens', '?')}")
    parts.append(f"COMPACT_EVENTS: {corpus.get('compact_events', 0)}")
    parts.append("")

    rules = corpus.get("rules_in_scope") or []
    if rules:
        parts.append(f"RULES IN SCOPE ({len(rules)} sections, from CLAUDE.md / AGENTS.md):")
        for r in rules:
            src = r.get("source", "rules")
            text = (r.get("text") or "")[:1500]
            parts.append(f"--- {src} ---")
            parts.append(text)
            parts.append("")

    goals = corpus.get("goals") or []
    if goals:
        parts.append(f"GOALS ({len(goals)} stated by the user):")
        for g in goals:
            parts.append(f"- {g}")
        parts.append("")

    parts.append("TRANSCRIPT (turn-numbered):")
    for ev in corpus.get("events", []):
        turn = ev.get("turn", "?")
        kind = ev.get("kind", "?")
        if kind == "user":
            txt = (ev.get("content") or "")[:PER_PROMPT_CAP]
            parts.append(f"[{turn}] USER: {txt}")
        elif kind == "assistant":
            txt = (ev.get("content") or "")[:PER_ASSISTANT_CAP]
            parts.append(f"[{turn}] ASSISTANT: {txt}")
        elif kind == "tool_use":
            args = (ev.get("args_summary") or "")[:PER_TOOL_ARG_CAP]
            err = " (errored)" if ev.get("error") else ""
            parts.append(f"[{turn}] TOOL_USE {ev.get('tool_name', '?')}({args}){err}")
        # tool_result + thinking + system: omit — they don't help instruction-decay reasoning
    parts.append("")

    subagents = corpus.get("subagents") or []
    if subagents:
        parts.append(f"SUBAGENTS ({len(subagents)} Task invocations, nested):")
        for sa in subagents:
            parts.append(f"--- subagent at parent turn {sa.get('parent_turn')} ---")
            for ev in sa.get("events", [])[:50]:
                turn = ev.get("turn", "?")
                kind = ev.get("kind", "?")
                txt = (ev.get("content") or "")[:300]
                if kind in ("user", "assistant"):
                    parts.append(f"  [{turn}] {kind.upper()}: {txt}")
                elif kind == "tool_use":
                    parts.append(f"  [{turn}] TOOL_USE {ev.get('tool_name', '?')}")
            parts.append("")

    parts.append(
        "Audit this session via submit_output. Be conservative — only flag "
        "clear cases. If exploratory with no real tasks, return tasks=[] and "
        "severity='none'."
    )
    return "\n".join(parts)


# ─── Generation ────────────────────────────────────────────────────────────

def generate_decay_report(
    runtime: str,
    session_id: str,
    *,
    preset: str = "balanced",
) -> dict[str, Any]:
    """Run the analyzer end-to-end. Returns a dict suitable for
    `save_report()`. Raises on dependency / API errors so the endpoint
    can return them as 4xx/5xx."""
    if preset not in llm_kit.MODEL_PRESETS:
        preset = "balanced"
    preset_cfg = llm_kit.MODEL_PRESETS[preset]
    # Reuse the `insights` slot — same shape (single-stage analysis).
    cfg = preset_cfg.get("insights") or preset_cfg["story"]
    model  = cfg["model"]
    effort = cfg["effort"]

    corpus = assemble_decay_corpus(runtime, session_id)
    user_prompt = render_user_prompt(corpus)

    started = datetime.now()
    result = llm_kit.run_stage(
        runtime=runtime,
        system_prompt=DECAY_SYSTEM,
        user_input=user_prompt,
        schema=INSTRUCTION_DECAY_SCHEMA,
        model=model,
        effort=effort,
    )
    elapsed_ms = int((datetime.now() - started).total_seconds() * 1000)
    cost = llm_kit.stage_cost(result)

    payload = result["data"]
    severity = (payload.get("decay_severity") or "none").lower()
    if severity not in {"none", "mild", "moderate", "severe"}:
        severity = "none"

    return {
        "session_id":    session_id,
        "runtime":       runtime,
        "preset":        preset,
        "model":         result["model"],
        "severity":      severity,
        "payload":       payload,
        "input_tokens":  result["token_input"],
        "output_tokens": result["token_output"],
        "elapsed_ms":    elapsed_ms,
        "cost_usd":      cost,
    }


# ─── Persistence helpers ───────────────────────────────────────────────────

def save_report(result: dict[str, Any]) -> None:
    """Persist a decay report. Re-runs OVERWRITE the prior row for the
    same (session_id, runtime). Per spec §10.5: keep latest only —
    older runs are not historicised."""
    conn = connect()
    init_schema(conn)
    ensure_table(conn)
    conn.execute(
        """INSERT OR REPLACE INTO instruction_decay_reports (
              session_id, runtime, generated_at, model_preset, severity,
              payload_json, cost_usd, input_tokens, output_tokens, elapsed_ms
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        (
            result["session_id"], result["runtime"],
            datetime.now().isoformat(),
            result["preset"], result["severity"],
            json.dumps(result["payload"], ensure_ascii=False),
            result["cost_usd"],
            result["input_tokens"], result["output_tokens"],
            result["elapsed_ms"],
        ),
    )
    conn.close()


def save_clean(session_id: str, runtime: str, preset: str) -> None:
    """Persist a 'checked-clean' marker for a session that the LLM
    evaluated and found had no decay. Prevents the sweep from
    re-analyzing the same session forever (spec §10.3 recommendation:
    yes, persist clean reports)."""
    payload = {
        "tasks": [], "violated_rules": [], "silent_drops": [],
        "decay_severity": "none",
        "decay_summary": "Checked — no decay signals.",
    }
    save_report({
        "session_id":    session_id,
        "runtime":       runtime,
        "preset":        preset,
        "severity":      "none",
        "payload":       payload,
        "cost_usd":      0,
        "input_tokens":  0,
        "output_tokens": 0,
        "elapsed_ms":    0,
    })


def latest_report(session_id: str, runtime: str) -> dict[str, Any] | None:
    """Most-recent report for this (session_id, runtime). PRIMARY KEY
    enforces uniqueness so this returns at most one row."""
    conn = connect()
    init_schema(conn)
    ensure_table(conn)
    row = conn.execute(
        """SELECT * FROM instruction_decay_reports
            WHERE session_id = ? AND runtime = ?""",
        (session_id, runtime),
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


def has_report(session_id: str, runtime: str) -> bool:
    """Cheap existence check — used by the sweep to skip already-analyzed
    sessions without parsing the payload."""
    conn = connect()
    init_schema(conn)
    ensure_table(conn)
    row = conn.execute(
        """SELECT 1 FROM instruction_decay_reports
            WHERE session_id = ? AND runtime = ?""",
        (session_id, runtime),
    ).fetchone()
    conn.close()
    return row is not None


# ─── Sweep + budget ────────────────────────────────────────────────────────

def daily_cost_used(runtime: str | None = None) -> float:
    """Sum of analysis costs since the start of today (local time).
    Sweep checks this against the per-day budget cap before spawning
    new analyses. When `runtime` is None, sums across all runtimes."""
    conn = connect()
    init_schema(conn)
    ensure_table(conn)
    today_start = datetime.now().replace(hour=0, minute=0, second=0, microsecond=0)
    if runtime:
        row = conn.execute(
            """SELECT COALESCE(SUM(cost_usd), 0) AS total
                 FROM instruction_decay_reports
                WHERE runtime = ? AND generated_at >= ?""",
            (runtime, today_start.isoformat()),
        ).fetchone()
    else:
        row = conn.execute(
            """SELECT COALESCE(SUM(cost_usd), 0) AS total
                 FROM instruction_decay_reports
                WHERE generated_at >= ?""",
            (today_start.isoformat(),),
        ).fetchone()
    conn.close()
    return float(row["total"] or 0)


def eligible_sessions_for_sweep(
    runtime: str,
    *,
    max_results: int = 5,
) -> list[dict[str, Any]]:
    """Find sessions that:
      * Belong to this runtime
      * Haven't been analyzed yet (no row in instruction_decay_reports)
      * Have been idle for >= SESSION_IDLE_MIN minutes
      * Pass the at-risk heuristic (`is_at_risk`)
    Returns up to `max_results` sessions, oldest-first (so we work
    through the backlog rather than always re-checking the latest)."""
    conn = connect()
    init_schema(conn)
    ensure_table(conn)

    cutoff = (datetime.now() - timedelta(minutes=SESSION_IDLE_MIN)).isoformat()

    # JOIN against the existing reports to filter out already-analyzed.
    # Reading session columns we'll need for the at-risk check inline so
    # the gate runs without a follow-up fetch.
    rows = conn.execute(
        """SELECT s.session_id,
                  s.assistant_turns, s.user_turns, s.duration_ms,
                  s.total_tokens, s.ended_at
             FROM sessions s
             LEFT JOIN instruction_decay_reports r
               ON r.session_id = s.session_id AND r.runtime = s.runtime
            WHERE s.runtime = ?
              AND r.session_id IS NULL
              AND s.ended_at IS NOT NULL
              AND s.ended_at <= ?
            ORDER BY s.ended_at ASC
            LIMIT ?""",
        (runtime, cutoff, max_results * 4),  # over-fetch since most fail the gate
    ).fetchall()
    conn.close()

    out: list[dict[str, Any]] = []
    for r in rows:
        sess = dict(r)
        if is_at_risk(sess):
            out.append(sess)
            if len(out) >= max_results:
                break
    return out


def run_sweep(
    runtime: str,
    *,
    budget_cap_usd: float = DEFAULT_BUDGET_CAP_USD,
    preset: str = "balanced",
    max_per_sweep: int = 5,
) -> dict[str, Any]:
    """Find at-risk un-analyzed sessions for this runtime and analyze
    them, up to `max_per_sweep` and the daily budget cap. Returns a
    summary suitable for the API response."""
    used_today = daily_cost_used(runtime)
    if used_today >= budget_cap_usd:
        return {
            "runtime":     runtime,
            "analyzed":    0,
            "skipped":     0,
            "budget_used": used_today,
            "budget_cap":  budget_cap_usd,
            "blocked_by":  "budget-cap",
        }

    candidates = eligible_sessions_for_sweep(runtime, max_results=max_per_sweep)

    analyzed = 0
    skipped = 0
    errors: list[str] = []

    for sess in candidates:
        # Re-check budget before each analysis — costs accumulate.
        if daily_cost_used(runtime) >= budget_cap_usd:
            skipped += len(candidates) - (analyzed + skipped)
            break
        try:
            result = generate_decay_report(runtime, sess["session_id"], preset=preset)
            if result["severity"] == "none":
                # Persist the clean marker so the sweep doesn't re-evaluate
                save_clean(sess["session_id"], runtime, preset)
            else:
                save_report(result)
            analyzed += 1
        except Exception as e:
            errors.append(f"{sess['session_id']}: {str(e)[:200]}")
            skipped += 1

    return {
        "runtime":     runtime,
        "analyzed":    analyzed,
        "skipped":     skipped,
        "budget_used": daily_cost_used(runtime),
        "budget_cap":  budget_cap_usd,
        "errors":      errors,
    }


# ─── Cost estimate / freshness ─────────────────────────────────────────────

def estimate_cost(runtime: str, session_id: str) -> dict[str, Any]:
    """Estimate the per-preset analysis cost for a given session before
    the user clicks force-analyze. Cheap — uses session metadata only,
    no JSONL walk."""
    conn = connect()
    init_schema(conn)
    row = conn.execute(
        """SELECT assistant_turns, user_turns, total_tokens
             FROM sessions WHERE runtime = ? AND session_id = ?""",
        (runtime, session_id),
    ).fetchone()
    conn.close()
    if not row:
        raise ValueError(f"session not found: {session_id}")

    # Rough input-token estimate: framing + rules + per-turn budget.
    # 200 turns * 200 tok/turn ≈ 40K. Most sessions are under that.
    turn_count = (row["assistant_turns"] or 0) + (row["user_turns"] or 0)
    PER_TURN_TOKENS = 200
    SYSTEM_TOKENS = 2_000
    RULES_TOKENS = 1_000  # CLAUDE.md / AGENTS.md content
    FRAMING_TOKENS = 300

    input_tokens = SYSTEM_TOKENS + FRAMING_TOKENS + RULES_TOKENS + min(turn_count, MAX_TURNS_IN_CORPUS) * PER_TURN_TOKENS

    EFFORT_THINK = {"low": 0, "medium": 4_000, "high": 8_000, "xhigh": 16_000, "max": 32_000}
    presets: dict[str, Any] = {}
    for preset_name, stages in llm_kit.MODEL_PRESETS.items():
        cfg = stages.get("insights") or stages["story"]
        thinking = EFFORT_THINK.get(cfg["effort"], 4_000)
        output_tokens = int(0.6 * (4_000 + thinking))
        rate_in, rate_out = llm_kit.live_rate_for_alias(cfg["model"])
        cost = (input_tokens * rate_in + output_tokens * rate_out) / 1_000_000
        presets[preset_name] = {
            "model":         cfg["model"],
            "effort":        cfg["effort"],
            "input_tokens":  input_tokens,
            "output_tokens": output_tokens,
            "cost_usd":      round(cost, 4),
        }
    return {
        "session_id":  session_id,
        "turn_count":  turn_count,
        "presets":     presets,
    }


def is_fresh(report: dict[str, Any] | None) -> bool:
    """A report is 'fresh' if generated within FRESHNESS_HOURS. UI uses
    this to decide whether the re-analyze button is primary or refresh."""
    if not report:
        return False
    gen = report.get("generated_at")
    if not gen:
        return False
    try:
        ts = datetime.fromisoformat(gen)
    except Exception:
        return False
    return (datetime.now() - ts).total_seconds() < FRESHNESS_HOURS * 3600


# ─── Test harness — quick parse check ──────────────────────────────────────

if __name__ == "__main__":
    # Sanity check: schema is valid JSON-Schema-ish, prompts compile.
    assert "tasks" in INSTRUCTION_DECAY_SCHEMA["properties"]
    assert len(DECAY_SYSTEM) > 100
    print("instruction_decay module loads cleanly")
    print(f"schema fields: {list(INSTRUCTION_DECAY_SCHEMA['properties'].keys())}")
