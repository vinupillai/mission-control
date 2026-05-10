"""Codex CLI runtime adapter — probes ~/.codex/ and ingests rollout JSONLs.

Codex's session log layout:

    ~/.codex/
        version.json                            # current CLI version
        sessions/YYYY/MM/DD/rollout-*.jsonl     # one file per session
        log/codex-tui.log                       # TUI log (not used here)
        config.toml                             # MCP servers, hooks, profiles
        auth.json                               # auth token
        logs_2.sqlite                           # internal local store

Each rollout file is JSONL with a uniform envelope:

    { "timestamp": "<iso>", "type": "<kind>", "payload": { … } }

Record types observed in 0.128.0:
    session_meta     — emitted once at the start. Contains session id, cwd,
                       cli_version, model_provider, base_instructions.
    turn_context     — emitted per turn. Carries `model`, sandbox_policy,
                       approval_policy, permission_profile, turn_id.
    event_msg        — lifecycle events (task_started, task_complete,
                       agent_message, exec_command_end, token_count, …).
    response_item    — model output bodies — `message`, `function_call`,
                       `function_call_output`, `reasoning`.

The adapter ingests these into Mission Control's runtime-agnostic tables
(`sessions`, `tool_calls`, `session_token_deltas`) tagged with
runtime='codex' so the existing dashboard queries surface them through
the workspace switcher.
"""
from __future__ import annotations

import json
import os
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable, Optional

from .base import CAPABILITIES, RuntimeAdapter
from .manifest import (
    RuntimeActionPaths,
    RuntimeManifest,
    RuntimeModelInfo,
    RuntimeSubstrate,
    RuntimeVocab,
)

# `or` (not .get default) so an empty `CODEX_HOME=` in .env doesn't shadow
# the home-dir fallback (dotenv loads empty values as empty strings).
CODEX_HOME = Path(os.environ.get("CODEX_HOME") or str(Path.home() / ".codex"))
SESSIONS_ROOT = CODEX_HOME / "sessions"
VERSION_FILE = CODEX_HOME / "version.json"


class CodexAdapter(RuntimeAdapter):
    """Codex's primitives map cleanly onto Claude Code's: skills, hooks, MCP,
    subagents, permissions, sessions, plus Codex-specific goals and plugins.

    Capabilities are returned as the canonical Codex capability set rather
    than gated on specific version thresholds. Codex ships rapid releases
    (multiple per month); hard-coding "feature X requires version Y" goes
    stale quickly and forces this adapter to be edited every cycle. Users
    on very old versions may see UI for capabilities not yet present in
    their CLI — that's a minor cosmetic issue compared to the maintenance
    cost of chasing the changelog.

    The actual `runtime_version` is captured per-session at ingest time
    from the rollout's `cli_version` field, and surfaced in the workspace
    switcher — so the user knows exactly which version is producing data.
    """

    @property
    def id(self) -> str:
        return "codex"

    @property
    def label(self) -> str:
        return "Codex"

    @property
    def rates_provider(self) -> str:
        return "openai"

    def detect(self) -> tuple[bool, Optional[str], Optional[str]]:
        if not CODEX_HOME.exists():
            return False, None, None

        # Version: ~/.codex/version.json carries `latest_version`. Fall back
        # to None when the file is missing (a fresh install before its first
        # update probe). The session's own `cli_version` field is captured
        # per-row in `runtime_version` during ingest, so we don't strictly
        # need this — but the workspace switcher renders it, so we surface it.
        version: Optional[str] = None
        if VERSION_FILE.exists():
            try:
                with VERSION_FILE.open() as f:
                    version = (json.load(f) or {}).get("latest_version")
            except (OSError, json.JSONDecodeError):
                version = None

        # Last activity: max mtime across all rollout JSONLs. Walk
        # YYYY/MM/DD partitions; cap at one stat call per directory's
        # newest entry by listing-then-sorting.
        last_activity_iso: Optional[str] = None
        latest_mtime: float = 0.0
        if SESSIONS_ROOT.exists():
            try:
                for jsonl in SESSIONS_ROOT.rglob("rollout-*.jsonl"):
                    try:
                        m = jsonl.stat().st_mtime
                        if m > latest_mtime:
                            latest_mtime = m
                    except OSError:
                        continue
            except OSError:
                pass
        if latest_mtime > 0:
            last_activity_iso = datetime.fromtimestamp(
                latest_mtime, tz=timezone.utc
            ).isoformat()

        return True, version, last_activity_iso

    def peek_session_state(
        self,
        file_path: Optional[str],
        model: Optional[str],
    ) -> dict[str, Any]:
        """Tail-read the rollout JSONL for the most recent
        `event_msg.token_count.info.total_token_usage`, plus the
        `task_started.model_context_window` value if we encounter it.
        Codex publishes both in the rollout itself — the
        `model_context_window` is per-session (different reasoning effort
        / model can change it), so reading from the file is more truthful
        than a per-model lookup table."""
        del model  # codex's max comes from the file, not the model name
        if not file_path:
            return {"current_input_tokens": None, "max_context_tokens": 0}
        p = Path(file_path)
        if not p.exists():
            return {"current_input_tokens": None, "max_context_tokens": 0}

        # Walk the file end-to-end. Rollouts top out around a few MB even
        # for long sessions; this is fine. We track the LAST token_count
        # event and the FIRST task_started's model_context_window.
        last_tokens: Optional[int] = None
        max_ctx: int = 0
        try:
            with p.open("r", errors="replace") as f:
                for line in f:
                    line = line.strip()
                    if not line:
                        continue
                    try:
                        rec = json.loads(line)
                    except json.JSONDecodeError:
                        continue
                    t = rec.get("type")
                    payload = rec.get("payload") or {}
                    if t == "event_msg":
                        inner = payload.get("type")
                        if inner == "task_started" and not max_ctx:
                            mcw = payload.get("model_context_window")
                            if isinstance(mcw, int) and mcw > 0:
                                max_ctx = mcw
                        elif inner == "token_count":
                            info = payload.get("info") or {}
                            # Use `last_token_usage` (the most recent
                            # turn's slice), not `total_token_usage`
                            # (cumulative across the whole session). For
                            # the cockpit "context fill" gauge we care
                            # about what's currently sitting in the
                            # model's input window — same semantics as
                            # Claude Code's "last assistant turn".
                            #
                            # `input_tokens` here is all-inclusive (it
                            # already counts the cached portion). Don't
                            # add `cached_input_tokens` on top — that
                            # double-counts. Output tokens have already
                            # left the input window.
                            usage = info.get("last_token_usage") or info.get("total_token_usage") or {}
                            i = int(usage.get("input_tokens") or 0)
                            if i > 0:
                                last_tokens = i
                            # Pick up model_context_window from
                            # token_count info as a fallback when
                            # task_started wasn't in the tail window.
                            if not max_ctx:
                                mcw = info.get("model_context_window")
                                if isinstance(mcw, int) and mcw > 0:
                                    max_ctx = mcw
        except OSError:
            return {"current_input_tokens": None, "max_context_tokens": 0}

        return {
            "current_input_tokens": last_tokens,
            "max_context_tokens": max_ctx,
        }

    def capabilities(self, version: Optional[str]) -> frozenset[str]:
        # Canonical Codex capability set. The `version` argument is
        # accepted (the base contract requires it) but intentionally
        # unused — see the class docstring for why version gating is
        # avoided here.
        del version
        return frozenset({
            # Coarse flags (kept for backward compatibility):
            "sessions",
            "skills",
            "hooks",
            "mcp",
            "permissions",
            "goals",
            "plugins",
            # Granular concept flags. Notably absent: subagents_anthropic_style
            # (Codex models them as goals, not parent-child UUID lineage),
            # prompt_cache_anthropic (OpenAI's prompt cache has different
            # semantics — no separate cache_create cost), extended_thinking
            # (Anthropic-only role).
            "skills_codex_style",          # ~/.codex/skills/<name>.md
            "goals_codex_style",           # 0.128+ durable workflow goals
        }) & CAPABILITIES

    def manifest(self) -> RuntimeManifest:
        """Full Codex manifest. Substrate paths anchor under ~/.codex/;
        action paths return None for actions Codex doesn't model (subagent
        creation), telling the UI to hide those Install buttons."""
        present, version, last_activity = self.detect()
        home = str(CODEX_HOME).replace(str(Path.home()), "~", 1)

        vocab = RuntimeVocab(
            runtime_brand="Codex",
            agent_pronoun="Codex",
            vendor_name="OpenAI",
            package_name="@openai/codex",
            dispatcher_cli="codex",
            memory_file="AGENTS.md",
            settings_file="config.toml",
            skill_catalogue_label="Codex's skill registry",
            cache_vendor_label="OpenAI prompt-cache",
            rates_attribution="OpenAI published rates",
            reset_command="/reset",
            empty_session_hint="Start a Codex session to see live data here.",
        )

        substrate = RuntimeSubstrate(
            home=home,
            session_log_glob=f"{home}/sessions/YYYY/MM/DD/rollout-*.jsonl",
            settings_path=f"{home}/config.toml",
            allowed_write_roots=[
                home,
                str(Path(os.environ.get("MC_DATA_DIR") or str(Path.home() / ".mission-control")).resolve()),
            ],
        )

        # Codex 0.128: skills under ~/.codex/skills/<name>.md (single file,
        # not a directory). Hooks live in config.toml [hooks]. Slash commands
        # are prompts under ~/.codex/prompts/. AGENTS.md is the project-
        # instructions file (analog to CLAUDE.md). create_agent is None —
        # Codex doesn't model named subagent files; goals are runtime-managed.
        action_paths = RuntimeActionPaths(
            create_skill=f"{home}/skills/{{slug}}.md",
            add_hook=f"{home}/config.toml",
            create_agent=None,  # not modelled in Codex
            create_command=f"{home}/prompts/{{slug}}.md",
            append_memory_global=f"{home}/AGENTS.md",
            append_memory_project="./AGENTS.md",
            enrich_memory=f"{home}/projects/{{project_slug}}/memory/{{slug}}.md",
        )

        return RuntimeManifest(
            id=self.id,
            label=self.label,
            version=version,
            last_activity=last_activity,
            capabilities=self.capabilities(version),
            vocab=vocab,
            substrate=substrate,
            action_paths=action_paths,
            models=_models_for_provider("openai"),
            primitives=_primitives_for_runtime(self.id, substrate.home),
        )

    def compute_cost(
        self,
        model: Optional[str],
        input_tokens: int,
        output_tokens: int,
        cache_read_tokens: int = 0,
        cache_create_tokens: int = 0,
    ) -> float:
        """Resolve the model name against the shared rates table under
        the `openai` provider. Codex models include gpt-5, gpt-5.5, o3,
        o3-mini, o4-mini — all populated from LiteLLM's JSON on each
        rate refresh."""
        if not model:
            return 0.0
        from .rates import compute_cost as _rates_cost  # noqa: PLC0415
        return _rates_cost(
            "openai", model,
            input_tokens, output_tokens,
            cache_read_tokens, cache_create_tokens,
        )

    def rates_for(self, model: Optional[str]) -> tuple[float, float, float]:
        """Per-million-token rates for cache decomposition under the
        `openai` provider. OpenAI doesn't expose a separate cache-write
        rate (cache creation is implicit in input pricing), so we
        return 0 for the cache_write slot when the rate sheet says so.
        Returns `(0.0, 0.0, 0.0)` when the model isn't in the rate cache
        — strict "no hardcoded prices" contract; an unrecognised model
        renders zero-cost decompositions until upstream rate sheets
        catch up rather than fabricating a ballpark figure."""
        rate = self.rate_record(model)
        if rate is None:
            return (0.0, 0.0, 0.0)
        return (
            rate.input_per_m,
            rate.cache_read_per_m if rate.cache_read_per_m is not None else 0.0,
            rate.cache_write_per_m if rate.cache_write_per_m is not None else 0.0,
        )

    def rate_record(self, model: Optional[str]):
        """Full ModelRate row under the `openai` provider."""
        from .rates import find_rate as _find_rate  # noqa: PLC0415
        return _find_rate("openai", model or "") if model else None

    def compute_cache_summary(
        self,
        totals: dict[str, int],
        rates: dict[str, float],
    ) -> dict[str, Any]:
        """OpenAI's prompt cache is *implicit*: a single `cached_tokens` count
        served at a discount, billed as input. There's no separate
        `cache_create` cost — Anthropic's "first call seeds the cache, pay
        the premium" model doesn't apply. Codex emits cached tokens through
        `cache_read_tokens`; `cache_create_tokens` is always 0.

        Returned schema matches the base contract so the UI consumes the
        same fields, but `cache_create_cost` is always 0 and
        `cache_concept = 'prompt_cache_openai'` lets components branch on
        copy / chart shape when concept-aware narrative matters."""
        i = int(totals.get("input_tokens") or 0)
        rd = int(totals.get("cache_read_tokens") or 0)
        # Codex never reports cache_create — drop it from the math entirely
        # rather than carry a 0× p_create term that pretends to be meaningful.
        billable = i + rd
        p_in = float(rates.get("input") or 0.0)
        p_read = float(rates.get("cache_read") or 0.0)
        fresh_input_cost = i * p_in / 1_000_000.0
        cache_read_cost = rd * p_read / 1_000_000.0
        actual_cost = fresh_input_cost + cache_read_cost
        would_have_cost = billable * p_in / 1_000_000.0
        return {
            "cache_concept": "prompt_cache_openai",
            "billable_tokens": billable,
            "actual_cost": round(actual_cost, 4),
            "would_have_cost": round(would_have_cost, 4),
            "cache_savings": round(max(would_have_cost - actual_cost, 0.0), 4),
            "leak": round(fresh_input_cost, 4),
            "fresh_input_cost": round(fresh_input_cost, 4),
            "cache_read_cost": round(cache_read_cost, 4),
            "cache_create_cost": 0.0,  # not modelled in OpenAI's cache shape
            "fresh_share": round(i / billable, 4) if billable else 0.0,
        }

    def compute_amortization_summary(
        self,
        totals: dict[str, int],
        rates: dict[str, float],
    ) -> Optional[dict[str, Any]]:
        """OpenAI's implicit cache has no investment-step to amortize —
        there's no separate cache_create cost to recover. Returning None
        tells the UI to hide AmortizationCard rather than render a card
        whose math is undefined for this runtime's cache model."""
        del totals, rates
        return None

    def parse_replay(
        self,
        file_path: str,
        max_events: int = 3000,
    ) -> dict[str, Any]:
        """Parse a Codex rollout JSONL into the universal replay event
        stream. Codex's envelope is fundamentally different from Claude's:
        every line is `{ timestamp, type: 'session_meta'|'turn_context'|
        'event_msg'|'response_item', payload }`. We map Codex sub-types
        onto the universal `kind` taxonomy:

            event_msg.user_message            → user
            event_msg.agent_message           → assistant
            response_item.reasoning           → thinking (Codex's
                                                 equivalent of Anthropic's
                                                 thinking blocks)
            response_item.function_call       → tool_use
            response_item.function_call_output → tool_result
            response_item.custom_tool_call    → tool_use
            response_item.custom_tool_call_output → tool_result
            event_msg.task_started/complete   → system
            event_msg.token_count             → context_fill sample
                                                 (info.last_token_usage)
        """
        if not file_path or not Path(file_path).exists():
            return {"events": [], "context_fill": [], "truncated": False}

        def _trunc(text: str, n: int = 600) -> str:
            if text is None:
                return ""
            return text if len(text) <= n else text[:n] + "…"

        def _content_to_text(content: Any) -> str:
            """Codex content can be a string OR a list of typed blocks
            (`input_text`, `output_text`, etc.). Flatten to one string."""
            if content is None:
                return ""
            if isinstance(content, str):
                return content
            if isinstance(content, list):
                parts: list[str] = []
                for b in content:
                    if isinstance(b, dict):
                        # input_text / output_text / text — all carry the
                        # actual user-visible text under `text`.
                        txt = b.get("text")
                        if isinstance(txt, str):
                            parts.append(txt)
                return "".join(parts)
            return str(content)

        events: list[dict[str, Any]] = []
        context_fill: list[dict[str, Any]] = []

        try:
            with open(file_path, "r", errors="replace") as f:
                for line in f:
                    line = line.strip()
                    if not line:
                        continue
                    try:
                        rec = json.loads(line)
                    except Exception:
                        continue
                    ts = rec.get("timestamp")
                    t = rec.get("type")
                    payload = rec.get("payload") or {}
                    if not ts or not t or not isinstance(payload, dict):
                        continue
                    inner = payload.get("type")

                    if t == "event_msg" and inner == "user_message":
                        msg = payload.get("message") or ""
                        events.append({
                            "ts": ts, "kind": "user",
                            "content": _trunc(str(msg)),
                            "length": len(str(msg)),
                        })

                    elif t == "event_msg" and inner == "agent_message":
                        msg = payload.get("message") or ""
                        events.append({
                            "ts": ts, "kind": "assistant",
                            "content": _trunc(str(msg)),
                            "length": len(str(msg)),
                            "tokens_out": None,
                            "model": None,
                        })

                    elif t == "response_item" and inner == "reasoning":
                        # Reasoning blocks have `summary: [{type: 'summary_text',
                        # text: ...}]` or `content: [...]`. Either becomes
                        # universal "thinking".
                        text_parts: list[str] = []
                        for k in ("summary", "content"):
                            v = payload.get(k)
                            if isinstance(v, list):
                                for b in v:
                                    if isinstance(b, dict) and isinstance(b.get("text"), str):
                                        text_parts.append(b["text"])
                        text = "\n".join(text_parts)
                        if text:
                            events.append({
                                "ts": ts, "kind": "thinking",
                                "content": _trunc(text),
                                "length": len(text),
                            })

                    elif t == "response_item" and inner in ("function_call", "custom_tool_call"):
                        args = payload.get("arguments") or payload.get("input") or ""
                        if not isinstance(args, str):
                            try:
                                args = json.dumps(args, ensure_ascii=False)
                            except Exception:
                                args = str(args)
                        events.append({
                            "ts": ts, "kind": "tool_use",
                            "tool_name": payload.get("name") or "exec",
                            "tool_use_id": payload.get("call_id") or payload.get("id"),
                            "content": _trunc(args),
                            "length": len(args),
                        })

                    elif t == "response_item" and inner in ("function_call_output", "custom_tool_call_output"):
                        out = payload.get("output") or payload.get("content") or ""
                        out_str = _content_to_text(out) if not isinstance(out, str) else out
                        events.append({
                            "ts": ts, "kind": "tool_result",
                            "tool_use_id": payload.get("call_id") or payload.get("id"),
                            "is_error": False,  # Codex doesn't flag per-output; exec_command_end carries exit_code separately
                            "content": _trunc(out_str),
                            "length": len(out_str),
                        })

                    elif t == "response_item" and inner == "message":
                        # role can be 'developer' / 'user' / 'assistant' / 'system'.
                        # 'developer' messages are the system prompt — emit as
                        # `system` so they don't conflate with user turns.
                        role = payload.get("role")
                        text = _content_to_text(payload.get("content"))
                        if not text:
                            continue
                        if role == "developer" or role == "system":
                            events.append({
                                "ts": ts, "kind": "system",
                                "subtype": "system_prompt",
                                "content": _trunc(text),
                                "length": len(text),
                            })
                        elif role == "user":
                            events.append({
                                "ts": ts, "kind": "user",
                                "content": _trunc(text),
                                "length": len(text),
                            })
                        else:
                            events.append({
                                "ts": ts, "kind": "assistant",
                                "content": _trunc(text),
                                "length": len(text),
                            })

                    elif t == "event_msg" and inner in ("task_started", "task_complete"):
                        events.append({
                            "ts": ts, "kind": "system",
                            "subtype": inner,
                            "duration_ms": None,
                            "content": inner,
                        })

                    elif t == "event_msg" and inner == "token_count":
                        # context_fill sample — input_tokens here is the
                        # input window total at the most recent turn (matches
                        # Claude's input + cache_read + cache_create sum).
                        info = payload.get("info") or {}
                        last = info.get("last_token_usage") or info.get("total_token_usage") or {}
                        toks = int(last.get("input_tokens") or 0)
                        if toks > 0:
                            context_fill.append({"ts": ts, "tokens": toks})

        except OSError:
            return {"events": [], "context_fill": [], "truncated": False}

        events.sort(key=lambda x: x.get("ts") or "")
        context_fill.sort(key=lambda x: x.get("ts") or "")

        # Truncate to the LATEST `max_events` events (drop oldest). Live
        # sessions need the most recent activity in view; completed
        # sessions surface the resolution. Mirrors the Claude adapter's
        # truncation discipline.
        truncated = False
        if len(events) > max_events:
            truncated = True
            events = events[-max_events:]
            if events:
                first_ts = events[0].get("ts") or ""
                context_fill = [c for c in context_fill if (c.get("ts") or "") >= first_ts]
        return {"events": events, "context_fill": context_fill, "truncated": truncated}

    def _load_decay_rules(self, session_row: Any) -> list[dict[str, str]]:
        """Read project AGENTS.md from the session's cwd. Codex's
        equivalent of CLAUDE.md. Truncated to 4 KB."""
        out: list[dict[str, str]] = []
        cwd = session_row["cwd"] if session_row else None
        if cwd:
            agents_file = Path(cwd) / "AGENTS.md"
            if agents_file.exists():
                try:
                    text = agents_file.read_text(encoding="utf-8", errors="replace")[:4096]
                    out.append({"source": f"{cwd}/AGENTS.md (project)", "text": text})
                except OSError:
                    pass
        return out

    def _load_decay_goals(self, session_row: Any) -> list[str]:
        """Codex sessions can carry stated goals — pulled from the session
        rollout file's task_started records. v1: if the session_row carries
        a `goals` blob, parse and return; otherwise empty.

        Future enhancement: walk the rollout JSONL to extract goals when
        not denormalised on the row. For now, we trust whatever the ingest
        pass already captured."""
        del session_row
        # TODO: parse rollout for `task_started` records' goals field;
        # leave empty for v1 pending data shape verification.
        return []

    def peek_substrate(self) -> dict[str, Any]:
        """Walk ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl. The base-class
        default would use the manifest's session_log_glob, but that string
        is documentation (carries `YYYY/MM/DD` placeholders) — Codex
        organises rollouts under date-partitioned directories, so the
        actual walk is rglob('rollout-*.jsonl')."""
        from datetime import datetime as _dt, timezone as _tz
        if not SESSIONS_ROOT.exists():
            return {"file_count": 0, "total_bytes": 0, "last_activity": None, "sample_paths": []}
        files = list(SESSIONS_ROOT.rglob("rollout-*.jsonl"))
        total = 0
        newest_mtime: Optional[float] = None
        for p in files:
            try:
                st = p.stat()
                total += int(st.st_size)
                if newest_mtime is None or st.st_mtime > newest_mtime:
                    newest_mtime = st.st_mtime
            except OSError:
                continue
        last = (
            _dt.fromtimestamp(newest_mtime, tz=_tz.utc).isoformat()
            if newest_mtime is not None else None
        )
        return {
            "file_count": len(files),
            "total_bytes": total,
            "last_activity": last,
            "sample_paths": [str(p) for p in files[:3]],
        }

    def ingest(self, conn: sqlite3.Connection, force: bool = False) -> dict[str, Any]:
        """Walk every rollout JSONL under ~/.codex/sessions/ and write
        runtime-tagged rows for any file whose mtime+size has changed
        since the last pass. Idempotent — re-runs overwrite existing
        sessions in place rather than duplicating.

        `force=True` clears this runtime's `sync_state` cursor first so
        every rollout re-parses end-to-end, mirroring Claude Code's
        force-rescan behavior. Scoping the DELETE to ~/.codex/* paths
        keeps Claude Code's cursor untouched."""
        if not SESSIONS_ROOT.exists():
            return {"sessions_written": 0, "sessions_skipped": 0, "runtime": self.id, "noop": True}
        if force:
            conn.execute(
                "DELETE FROM sync_state WHERE file_path LIKE ?",
                (str(CODEX_HOME) + "%",),
            )
        written, skipped = ingest_all(conn, force=force)
        return {
            "sessions_written": written,
            "sessions_skipped": skipped,
            "runtime": self.id,
            "forced": force,
        }


# ──────────────────────────────────────────────────────────────────────────
# Ingest — parse one rollout JSONL into Mission Control's tables.
#
# Why this lives in the adapter rather than alongside sync_sessions.py:
# the schema is Codex-specific and version-aware. When 0.130 changes the
# rollout shape, the adapter's parser changes — sync_sessions stays
# Claude-Code-only. The contract is that ingest_rollout() writes to the
# same runtime-agnostic tables Claude Code's sync writes to, just with
# `runtime='codex'`.

def parse_rollout(path: Path) -> Optional["RolloutAggregate"]:
    """Parse one rollout JSONL into a tagged aggregate. Returns None when
    the file is missing/empty or has no session_meta record."""
    if not path.exists():
        return None
    agg: Optional[RolloutAggregate] = None
    pending_calls: dict[str, dict[str, Any]] = {}
    last_token_event: Optional[dict[str, Any]] = None
    last_model: Optional[str] = None

    with path.open() as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                rec = json.loads(line)
            except json.JSONDecodeError:
                continue
            t = rec.get("type")
            p = rec.get("payload") or {}
            ts = rec.get("timestamp")

            if t == "session_meta":
                agg = RolloutAggregate(
                    session_id=p.get("id") or path.stem,
                    cwd=p.get("cwd"),
                    cli_version=p.get("cli_version"),
                    started_at=p.get("timestamp"),
                    file_path=str(path),
                )
            elif t == "turn_context":
                m = p.get("model")
                if m:
                    last_model = m
            elif t == "response_item":
                inner = p.get("type")
                if inner == "function_call":
                    call_id = p.get("call_id")
                    name = p.get("name") or "(unknown)"
                    if call_id:
                        pending_calls[call_id] = {
                            "tool_use_id": call_id,
                            "tool_name": name,
                            "ts": ts,
                            "duration_ms": None,
                            "error": None,
                            "error_text": None,
                        }
                elif inner == "function_call_output":
                    call_id = p.get("call_id")
                    out_text = (p.get("output") or "")
                    rec_call = pending_calls.get(call_id)
                    if rec_call is not None:
                        # Compute duration from timestamps when both ends
                        # have ISO timestamps. Codex also emits exec_command_end
                        # with an exact duration {secs, nanos} but the
                        # response_item pair is the universal fallback.
                        rec_call["duration_ms"] = _diff_ms(rec_call["ts"], ts)
                        # Detect non-zero exit / failure via output text scan.
                        # exec_command_end's exit_code/status is more reliable;
                        # captured below when we see it.
                        if "Process exited with code 0" not in out_text and "exited with code" in out_text:
                            rec_call["error"] = "non_zero_exit"
                            rec_call["error_text"] = _truncate(out_text, 4000)
            elif t == "event_msg":
                inner = p.get("type")
                if inner == "exec_command_end":
                    call_id = p.get("call_id")
                    rec_call = pending_calls.get(call_id)
                    if rec_call is not None:
                        # Override with the precise duration carried on the
                        # exec event. Codex reports it as {secs, nanos} —
                        # convert to ms.
                        dur = p.get("duration") or {}
                        secs = float(dur.get("secs") or 0)
                        nanos = float(dur.get("nanos") or 0)
                        ms = int((secs + nanos / 1e9) * 1000)
                        if ms > 0:
                            rec_call["duration_ms"] = ms
                        # Status/exit_code is the most reliable error signal.
                        ec = p.get("exit_code")
                        st = p.get("status")
                        if (ec is not None and ec != 0) or (st and st != "completed"):
                            rec_call["error"] = "non_zero_exit"
                            stderr = p.get("stderr") or p.get("aggregated_output") or ""
                            rec_call["error_text"] = _truncate(stderr, 4000)
                elif inner == "token_count":
                    info = p.get("info") or {}
                    if info.get("total_token_usage"):
                        last_token_event = info
                elif inner == "task_complete":
                    if agg is not None and not agg.ended_at:
                        agg.ended_at = ts

    if agg is None:
        return None

    agg.model = last_model
    agg.tool_calls = list(pending_calls.values())

    if last_token_event:
        usage = last_token_event.get("total_token_usage") or {}
        # Codex names cache hits `cached_input_tokens`; we surface that as
        # `cache_read_tokens` in our schema. There's no separate cache_create
        # bucket exposed in token_count, so leave that 0 for codex sessions.
        agg.input_tokens = int(usage.get("input_tokens") or 0) - int(usage.get("cached_input_tokens") or 0)
        agg.input_tokens = max(agg.input_tokens, 0)
        agg.cache_read_tokens = int(usage.get("cached_input_tokens") or 0)
        agg.output_tokens = int(usage.get("output_tokens") or 0) + int(usage.get("reasoning_output_tokens") or 0)
        agg.cache_create_tokens = 0
        agg.total_tokens = int(usage.get("total_tokens") or 0)

    agg.tool_count = len(agg.tool_calls)
    agg.error_count = sum(1 for tc in agg.tool_calls if tc["error"])
    return agg


class RolloutAggregate:
    """In-memory roll-up of one rollout JSONL — what we'll write into the
    sessions / tool_calls / session_token_deltas tables. Mirrors the
    Claude Code SessionAggregate shape so the writer is symmetrical."""

    def __init__(self, session_id: str, cwd: Optional[str], cli_version: Optional[str],
                 started_at: Optional[str], file_path: str) -> None:
        self.session_id = session_id
        self.cwd = cwd
        self.cli_version = cli_version
        self.started_at = started_at
        self.ended_at: Optional[str] = None
        self.file_path = file_path
        self.model: Optional[str] = None
        self.input_tokens = 0
        self.output_tokens = 0
        self.cache_read_tokens = 0
        self.cache_create_tokens = 0
        self.total_tokens = 0
        self.tool_count = 0
        self.error_count = 0
        self.tool_calls: list[dict[str, Any]] = []

    @property
    def project(self) -> Optional[str]:
        """Project = basename of cwd. Mission Control's project pages key
        on this so a Codex session under
        ~/Documents/personal/codex_projects/lumen surfaces as `lumen`,
        same name the Claude session for the same product would carry."""
        if not self.cwd:
            return None
        return Path(self.cwd).name or None

    @property
    def duration_ms(self) -> Optional[int]:
        if not self.started_at or not self.ended_at:
            return None
        return _diff_ms(self.started_at, self.ended_at)


def write_aggregate(conn: sqlite3.Connection, agg: RolloutAggregate) -> None:
    # Cost is resolved against the rate that was in effect on the session's
    # start date — not "today's" rate. Future OpenAI price changes write a
    # new history row with effective_from=today; old sessions keep the
    # rate they consumed at. Stays 0.0 when no row covers the date —
    # surfaced via the "no rate sheet for this model on this date"
    # audit feed rather than a silent default-to-something-similar.
    from .rates import compute_cost_at as _rates_cost_at  # noqa: PLC0415
    if agg.model and agg.started_at:
        try:
            on_date = agg.started_at.split("T", 1)[0]
        except (AttributeError, IndexError):
            on_date = datetime.now().strftime("%Y-%m-%d")
        cost_usd = _rates_cost_at(
            conn,
            "openai", agg.model, on_date,
            agg.input_tokens, agg.output_tokens,
            agg.cache_read_tokens, agg.cache_create_tokens,
        )
    else:
        cost_usd = 0.0
    """Idempotent write — INSERT … ON CONFLICT DO UPDATE for the session
    row, plus a clean DELETE+INSERT for the tool_calls + token_delta rows
    keyed by session_id. Mirrors sync_sessions.py's pattern so re-running
    the ingest is safe."""
    conn.execute("DELETE FROM tool_calls WHERE session_id = ?", (agg.session_id,))
    conn.execute("DELETE FROM session_token_deltas WHERE session_id = ?", (agg.session_id,))

    file_mtime = None
    try:
        file_mtime = Path(agg.file_path).stat().st_mtime
    except OSError:
        pass

    conn.execute(
        """INSERT INTO sessions (
            session_id, project, cwd, git_branch, model,
            started_at, ended_at,
            input_tokens, output_tokens, cache_read_tokens, cache_create_tokens,
            total_tokens, cost_usd, tool_count, error_count, duration_ms,
            assistant_turns, user_turns,
            file_path, file_mtime, synced_at,
            runtime, runtime_version
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(session_id) DO UPDATE SET
            project = excluded.project,
            cwd = excluded.cwd,
            model = excluded.model,
            started_at = excluded.started_at,
            ended_at = excluded.ended_at,
            input_tokens = excluded.input_tokens,
            output_tokens = excluded.output_tokens,
            cache_read_tokens = excluded.cache_read_tokens,
            cache_create_tokens = excluded.cache_create_tokens,
            total_tokens = excluded.total_tokens,
            cost_usd = excluded.cost_usd,
            tool_count = excluded.tool_count,
            error_count = excluded.error_count,
            duration_ms = excluded.duration_ms,
            file_path = excluded.file_path,
            file_mtime = excluded.file_mtime,
            synced_at = excluded.synced_at,
            runtime = excluded.runtime,
            runtime_version = excluded.runtime_version
        """,
        (
            agg.session_id, agg.project, agg.cwd, None, agg.model,
            agg.started_at, agg.ended_at,
            agg.input_tokens, agg.output_tokens,
            agg.cache_read_tokens, agg.cache_create_tokens,
            agg.total_tokens, round(cost_usd, 6), agg.tool_count, agg.error_count, agg.duration_ms,
            0, 0,  # assistant_turns / user_turns — Codex's transcript model is
                   # different (no clean "turn = message pair"); leave 0 for now
            agg.file_path, file_mtime, datetime.now(timezone.utc).isoformat(),
            "codex", agg.cli_version,
        ),
    )

    for tc in agg.tool_calls:
        conn.execute(
            """INSERT OR REPLACE INTO tool_calls
                (tool_use_id, session_id, tool_name, ts, duration_ms, error, error_text)
               VALUES (?,?,?,?,?,?,?)""",
            (
                tc["tool_use_id"], agg.session_id, tc["tool_name"], tc["ts"],
                tc["duration_ms"], tc["error"], tc["error_text"],
            ),
        )

    # Per-session-day-model token delta. Codex doesn't bucket usage by day
    # natively in the rollout; we bucket the cumulative totals into the
    # day the session started. Multi-day Codex sessions are rare (the CLI
    # tends to wrap up within a single sitting); when they happen, the
    # totals attribute to the start day — same heuristic as Claude Code.
    if agg.started_at and agg.model and agg.total_tokens > 0:
        try:
            day = agg.started_at.split("T", 1)[0]
        except (AttributeError, IndexError):
            day = datetime.now().strftime("%Y-%m-%d")
        conn.execute(
            """INSERT INTO session_token_deltas
                (session_id, date, model, input_tokens, output_tokens,
                 cache_read_tokens, cache_create_tokens, cost_usd)
               VALUES (?,?,?,?,?,?,?,?)
               ON CONFLICT(session_id, date, model) DO UPDATE SET
                 input_tokens = excluded.input_tokens,
                 output_tokens = excluded.output_tokens,
                 cache_read_tokens = excluded.cache_read_tokens,
                 cache_create_tokens = excluded.cache_create_tokens,
                 cost_usd = excluded.cost_usd""",
            (
                agg.session_id, day, agg.model,
                agg.input_tokens, agg.output_tokens,
                agg.cache_read_tokens, agg.cache_create_tokens,
                round(cost_usd, 6),
            ),
        )


def find_rollouts() -> Iterable[Path]:
    """Yield every rollout JSONL under ~/.codex/sessions/. Date partitioning
    is deep but small (one dir per calendar day)."""
    if not SESSIONS_ROOT.exists():
        return iter(())
    return SESSIONS_ROOT.rglob("rollout-*.jsonl")


def ingest_all(conn: sqlite3.Connection, force: bool = False) -> tuple[int, int]:
    """Walk every rollout file under ~/.codex/sessions/ and ingest changed
    files. Returns (sessions_written, sessions_skipped).

    Skip-if-unchanged: stat each rollout, compare against `sync_state`'s
    cached `(file_mtime, file_size)`. Files whose mtime AND size match
    skip the parse entirely — same incremental pattern Claude Code uses
    via `sync_sessions.py`. Codex sessions average a few hundred KB; a
    user with ~100 Codex sessions can incrementally re-tick in ~50 stat
    calls + the parse cost of just the open / recently-active session.

    `force=True` bypasses the cache: every file gets re-parsed end-to-end.
    Used by the per-runtime "Rescan" button when the user wants to
    backfill new columns or verify drift.

    Tail-resume (parse-from-last-offset) is intentionally NOT implemented
    yet. Codex aggregate token counts are emitted as cumulative
    `token_count` events near the end of a session — a partial parse
    would miss them and report 0 tokens for in-progress sessions. Until
    that's worth the engineering, full-reparse-when-changed is correct
    and fast enough."""
    written = 0
    skipped = 0
    for path in find_rollouts():
        try:
            stat = path.stat()
        except OSError:
            skipped += 1
            continue
        mtime = stat.st_mtime
        size = stat.st_size

        if not force:
            row = conn.execute(
                "SELECT file_mtime, file_size FROM sync_state WHERE file_path = ?",
                (str(path),),
            ).fetchone()
            if row and row["file_mtime"] == mtime and row["file_size"] == size:
                skipped += 1
                continue

        agg = parse_rollout(path)
        if agg is None:
            skipped += 1
            continue
        write_aggregate(conn, agg)

        # Record the cursor — last_offset is unused (we always parse from
        # the start) but we still write file_size so future parsers that
        # do want tail-resume have the seam ready.
        conn.execute(
            """INSERT INTO sync_state (file_path, file_mtime, file_size, last_offset, last_synced)
               VALUES (?, ?, ?, 0, ?)
               ON CONFLICT(file_path) DO UPDATE SET
                 file_mtime = excluded.file_mtime,
                 file_size = excluded.file_size,
                 last_synced = excluded.last_synced""",
            (str(path), mtime, size, datetime.now(timezone.utc).isoformat()),
        )
        written += 1
    return written, skipped


# ──────────────────────────────────────────────────────────────────────────
# Helpers

def _diff_ms(a_iso: Optional[str], b_iso: Optional[str]) -> Optional[int]:
    if not a_iso or not b_iso:
        return None
    try:
        a = datetime.fromisoformat(a_iso.replace("Z", "+00:00"))
        b = datetime.fromisoformat(b_iso.replace("Z", "+00:00"))
        return int((b - a).total_seconds() * 1000)
    except (ValueError, AttributeError):
        return None


def _truncate(s: str, n: int) -> str:
    if not s:
        return ""
    return s if len(s) <= n else s[: n - 1] + "…"


def _models_for_provider(provider: str) -> list[RuntimeModelInfo]:
    """Read the rate cache and return one row per model under `provider`.
    Mirrors the Claude Code adapter helper — same loader, different provider
    string. UI dropdowns / cost decompositions read this list, not a
    hardcoded model registry."""
    from .rates import rates_for_provider as _rates_for_provider  # noqa: PLC0415
    out: list[RuntimeModelInfo] = []
    for r in _rates_for_provider(provider):
        out.append(RuntimeModelInfo(
            name=r.model,
            context_window=r.context_window or None,
            input_per_m=r.input_per_m,
            output_per_m=r.output_per_m,
            cache_read_per_m=r.cache_read_per_m,
            cache_create_per_m=r.cache_write_per_m,
        ))
    return out


def _primitives_for_runtime(runtime_id: str, substrate_home: str) -> list[dict[str, Any]]:
    """Same primitive filter as the Claude Code adapter — included here so
    Codex's manifest can resolve placeholders against its own substrate
    home. Codex-targeted primitives carry `runtimes: [codex]` in YAML."""
    try:
        from charter import load_doctrine_map  # type: ignore[import-not-found]
    except ImportError:
        return []
    raw = load_doctrine_map() or []
    out: list[dict[str, Any]] = []
    for p in raw:
        allowed = p.get("runtimes") or ["claude_code"]
        if runtime_id not in allowed:
            continue
        resolved = json.loads(json.dumps(p))
        payload = resolved.get("action", {}).get("payload_template", {}) or {}
        path = payload.get("path")
        if isinstance(path, str) and "{{substrate_home}}" in path:
            payload["path"] = path.replace("{{substrate_home}}", substrate_home)
            resolved["action"]["payload_template"] = payload
        out.append(resolved)
    return out
