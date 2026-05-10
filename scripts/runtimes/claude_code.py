"""Claude Code runtime adapter — probes ~/.claude/ for substrate + sessions."""
from __future__ import annotations

import json
import os
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional

from .base import CAPABILITIES, RuntimeAdapter
from .manifest import (
    RuntimeActionPaths,
    RuntimeManifest,
    RuntimeModelInfo,
    RuntimeSubstrate,
    RuntimeVocab,
)

# `or` (not .get default) so an empty `CLAUDE_HOME=` in .env doesn't shadow
# the home-dir fallback (dotenv loads empty values as empty strings).
CLAUDE_HOME = Path(os.environ.get("CLAUDE_HOME") or str(Path.home() / ".claude"))
PROJECTS_DIR = CLAUDE_HOME / "projects"


class ClaudeCodeAdapter(RuntimeAdapter):
    """Detection wraps the existing JSONL-projects layout. Capabilities are
    canonical for Claude Code (sessions, skills, hooks, MCP, subagents,
    permissions, OTLP telemetry) — same shape across released versions.

    Version is read from the freshest session JSONL's first record; every
    Claude Code transcript carries a `version` field on each entry, which
    is cheaper and more reliable than shelling out to `claude --version`
    (the binary may not be on PATH; IDE-launched Claude Code uses embedded
    paths)."""

    @property
    def id(self) -> str:
        return "claude_code"

    @property
    def label(self) -> str:
        return "Claude Code"

    @property
    def rates_provider(self) -> str:
        return "anthropic"

    def detect(self) -> tuple[bool, Optional[str], Optional[str]]:
        if not PROJECTS_DIR.exists():
            return False, None, None
        # Walk one level (project hash dirs) and track the freshest JSONL
        # — its mtime is the runtime's last activity, and its first parseable
        # record carries the CLI version.
        freshest_path: Optional[Path] = None
        latest_mtime: float = 0.0
        try:
            for project_dir in PROJECTS_DIR.iterdir():
                if not project_dir.is_dir():
                    continue
                try:
                    for jsonl in project_dir.glob("*.jsonl"):
                        try:
                            mtime = jsonl.stat().st_mtime
                        except OSError:
                            continue
                        if mtime > latest_mtime:
                            latest_mtime = mtime
                            freshest_path = jsonl
                except OSError:
                    continue
        except OSError:
            return True, None, None

        last_activity = (
            datetime.fromtimestamp(latest_mtime, tz=timezone.utc).isoformat()
            if latest_mtime > 0
            else None
        )
        version = _peek_version(freshest_path) if freshest_path else None
        return True, version, last_activity

    def compute_cost(
        self,
        model: Optional[str],
        input_tokens: int,
        output_tokens: int,
        cache_read_tokens: int = 0,
        cache_create_tokens: int = 0,
    ) -> float:
        """Resolve the model name against the shared rates table under
        the `anthropic` provider. The loader handles `[1m]` / date-suffix
        normalisation and falls back to bootstrap rates when the cache
        hasn't refreshed yet."""
        if not model:
            return 0.0
        from .rates import compute_cost as _rates_cost  # noqa: PLC0415
        return _rates_cost(
            "anthropic", model,
            input_tokens, output_tokens,
            cache_read_tokens, cache_create_tokens,
        )

    def rates_for(self, model: Optional[str]) -> tuple[float, float, float]:
        """Per-million-token rates for cache decomposition. Looks up
        under the `anthropic` provider. Returns `(0.0, 0.0, 0.0)` when
        the model isn't in the rate cache — strict "no hardcoded
        prices" contract. The legacy Sonnet-tier fallback was removed
        because it silently produced ballpark numbers for unrecognised
        models (which masked typos / new model rollouts and made the
        cost number look authoritative when it wasn't)."""
        rate = self.rate_record(model)
        if rate is None:
            return (0.0, 0.0, 0.0)
        return (
            rate.input_per_m,
            rate.cache_read_per_m if rate.cache_read_per_m is not None else 0.0,
            rate.cache_write_per_m if rate.cache_write_per_m is not None else 0.0,
        )

    def rate_record(self, model: Optional[str]):
        """Full ModelRate row under the `anthropic` provider."""
        from .rates import find_rate as _find_rate  # noqa: PLC0415
        return _find_rate("anthropic", model or "") if model else None

    def ingest(self, conn: sqlite3.Connection, force: bool = False) -> dict[str, Any]:
        """Run the existing JSONL sync. Imported lazily so the runtimes
        package stays free of FastAPI / charter side dependencies — the
        sync_sessions module is heavy.

        When `force=True`, clear this runtime's per-file mtime cursor in
        `sync_state` before the walk so every JSONL re-parses end-to-end.
        Scoped to ~/.claude/ paths so a force-rescan of Claude Code never
        touches Codex's cursor (Codex doesn't use sync_state today, but
        the scoping is still the right invariant)."""
        if force:
            conn.execute(
                "DELETE FROM sync_state WHERE file_path LIKE ?",
                (str(CLAUDE_HOME) + "%",),
            )
        # Lazy import: sync_sessions pulls in tokenizer / pricing tables and
        # we don't want those loaded just to construct the adapter.
        from sync_sessions import sync as run_sync  # type: ignore[import-not-found]
        counts = run_sync(verbose=False) or {}
        return {**counts, "runtime": self.id, "forced": force}

    def peek_substrate(self) -> dict[str, Any]:
        """Walk ~/.claude/projects/ for *.jsonl files. Cheap stat() per
        file. The base-class default would use the manifest's
        session_log_glob, but that string is a *documentation* template
        (carries `<hash>` / `<sid>` placeholders), not a real glob —
        Claude Code organises its substrate by per-project hashes, so the
        actual walk is two levels deep."""
        from datetime import datetime as _dt, timezone as _tz
        if not PROJECTS_DIR.exists():
            return {"file_count": 0, "total_bytes": 0, "last_activity": None, "sample_paths": []}
        files: list[Path] = []
        try:
            for project_dir in PROJECTS_DIR.iterdir():
                if not project_dir.is_dir():
                    continue
                files.extend(p for p in project_dir.iterdir() if p.suffix == ".jsonl")
        except OSError:
            pass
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

    def peek_session_state(
        self,
        file_path: Optional[str],
        model: Optional[str],
    ) -> dict[str, Any]:
        """Tail-scan the Claude Code JSONL for the most recent assistant
        turn's `usage` block, sum input + cache_read + cache_create. The
        max-context cap comes from the shared `_context_window_for` lookup
        (lazy-imported to avoid circular deps with server.py)."""
        # Lazy import: server.py owns the canonical model→cap registry +
        # observed-max bypass. Importing it here would create a cycle if
        # server.py imports from this module too. Stage the import inside
        # the call so module load order doesn't matter.
        from server import _context_window_for  # type: ignore[import-not-found]

        ctx = _peek_last_assistant_input_tokens(file_path)
        max_ctx = _context_window_for(model)
        return {
            "current_input_tokens": ctx,
            "max_context_tokens": max_ctx,
        }

    def capabilities(self, version: Optional[str]) -> frozenset[str]:
        # Claude Code's primitives are stable across versions. The `version`
        # argument is accepted for the base contract but unused here — when
        # a future release lands a new primitive, extend the canonical set
        # below; don't gate on version strings (same reasoning as the Codex
        # adapter: changelog churn outpaces this code).
        del version
        return frozenset({
            # Coarse flags (kept for backward compatibility with existing UI):
            "sessions",
            "skills",
            "hooks",
            "mcp",
            "subagents",
            "permissions",
            "telemetry_otlp",
            # Granular concept flags — used by tab gating + component rows:
            "skills_anthropic_style",     # SKILL.md under ~/.claude/skills/<name>/
            "subagents_anthropic_style",  # parent-child UUID lineage
            "prompt_cache_anthropic",     # explicit cache_create / cache_read
            "extended_thinking",          # Anthropic thinking blocks
        }) & CAPABILITIES

    def manifest(self) -> RuntimeManifest:
        """Full Claude Code manifest. Every label, path, command, and
        primitive that varies per runtime is declared here — the UI never
        carries Claude-specific literals."""
        present, version, last_activity = self.detect()
        home = str(CLAUDE_HOME).replace(str(Path.home()), "~", 1)

        vocab = RuntimeVocab(
            runtime_brand="Claude Code",
            agent_pronoun="Claude",
            vendor_name="Anthropic",
            package_name="@anthropic-ai/claude-code",
            dispatcher_cli="claude",
            memory_file="CLAUDE.md",
            settings_file="settings.json",
            skill_catalogue_label="Claude Code's skill catalogue",
            cache_vendor_label="Anthropic prompt-cache",
            rates_attribution="Anthropic published rates",
            reset_command="/compact",
            empty_session_hint="Start a Claude session to see live data here.",
        )

        substrate = RuntimeSubstrate(
            home=home,
            session_log_glob=f"{home}/projects/<hash>/<sid>.jsonl",
            settings_path=f"{home}/settings.json",
            allowed_write_roots=[
                home,
                str(Path(os.environ.get("MC_DATA_DIR") or str(Path.home() / ".mission-control")).resolve()),
            ],
        )

        action_paths = RuntimeActionPaths(
            create_skill=f"{home}/skills/{{slug}}/SKILL.md",
            add_hook=f"{home}/settings.json",
            create_agent=f"{home}/agents/{{slug}}.md",
            create_command=f"{home}/commands/{{slug}}.md",
            append_memory_global=f"{home}/CLAUDE.md",
            append_memory_project="./CLAUDE.md",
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
            models=_models_for_provider("anthropic"),
            primitives=_primitives_for_runtime(self.id, substrate.home),
        )

    def parse_replay(
        self,
        file_path: str,
        max_events: int = 3000,
    ) -> dict[str, Any]:
        """Parse a Claude Code session JSONL into the universal replay
        event stream. Each line is a typed record:
            type: 'user' | 'assistant' | 'system' | …
        with `message.content` being either a string or a list of typed
        blocks ('text', 'thinking', 'tool_use', 'tool_result'). Token
        usage is on `message.usage`; we sum input + cache_read + cache_create
        for the context-fill sample at every assistant turn."""
        if not file_path or not Path(file_path).exists():
            return {"events": [], "context_fill": [], "truncated": False}

        def _trunc(text: str, n: int = 600) -> str:
            if text is None:
                return ""
            return text if len(text) <= n else text[:n] + "…"

        events: list[dict[str, Any]] = []
        context_fill: list[dict[str, Any]] = []

        try:
            with open(file_path, "r", errors="replace") as f:
                for line in f:
                    line = line.strip()
                    if not line:
                        continue
                    try:
                        e = json.loads(line)
                    except Exception:
                        continue
                    ts = e.get("timestamp")
                    t = e.get("type")
                    if not ts or not t:
                        continue

                    if t == "user" and isinstance(e.get("message"), dict):
                        msg = e["message"]
                        content = msg.get("content")
                        if isinstance(content, str):
                            events.append({
                                "ts": ts, "kind": "user",
                                "content": _trunc(content),
                                "length": len(content),
                            })
                        elif isinstance(content, list):
                            for block in content:
                                if not isinstance(block, dict):
                                    continue
                                bt = block.get("type")
                                if bt == "text":
                                    text = block.get("text", "")
                                    events.append({
                                        "ts": ts, "kind": "user",
                                        "content": _trunc(text),
                                        "length": len(text),
                                    })
                                elif bt == "tool_result":
                                    out = block.get("content")
                                    if isinstance(out, list):
                                        out = "".join(
                                            b.get("text", "") for b in out
                                            if isinstance(b, dict) and b.get("type") == "text"
                                        )
                                    out_str = str(out) if out is not None else ""
                                    events.append({
                                        "ts": ts, "kind": "tool_result",
                                        "tool_use_id": block.get("tool_use_id"),
                                        "is_error": bool(block.get("is_error")),
                                        "content": _trunc(out_str),
                                        "length": len(out_str),
                                    })

                    elif t == "assistant" and isinstance(e.get("message"), dict):
                        msg = e["message"]
                        usage = msg.get("usage") or {}
                        content = msg.get("content")
                        tokens_in = (
                            int(usage.get("input_tokens") or 0)
                            + int(usage.get("cache_read_input_tokens") or 0)
                            + int(usage.get("cache_creation_input_tokens") or 0)
                        )
                        tokens_out = int(usage.get("output_tokens") or 0)
                        model = msg.get("model")

                        if isinstance(content, list):
                            for block in content:
                                if not isinstance(block, dict):
                                    continue
                                bt = block.get("type")
                                if bt == "thinking":
                                    text = block.get("thinking", "")
                                    events.append({
                                        "ts": ts, "kind": "thinking",
                                        "content": _trunc(text),
                                        "length": len(text),
                                    })
                                elif bt == "text":
                                    text = block.get("text", "")
                                    events.append({
                                        "ts": ts, "kind": "assistant",
                                        "content": _trunc(text),
                                        "length": len(text),
                                        "tokens_out": tokens_out,
                                        "model": model,
                                    })
                                elif bt == "tool_use":
                                    args = block.get("input", {})
                                    try:
                                        args_str = json.dumps(args, ensure_ascii=False)
                                    except Exception:
                                        args_str = str(args)
                                    events.append({
                                        "ts": ts, "kind": "tool_use",
                                        "tool_name": block.get("name"),
                                        "tool_use_id": block.get("id"),
                                        "content": _trunc(args_str),
                                        "length": len(args_str),
                                    })

                        if tokens_in > 0:
                            context_fill.append({"ts": ts, "tokens": tokens_in})

                    elif t == "system":
                        subtype = e.get("subtype")
                        if subtype:
                            events.append({
                                "ts": ts, "kind": "system",
                                "subtype": subtype,
                                "duration_ms": e.get("durationMs"),
                                "content": subtype,
                            })

        except OSError:
            return {"events": [], "context_fill": [], "truncated": False}

        events.sort(key=lambda x: x.get("ts") or "")
        context_fill.sort(key=lambda x: x.get("ts") or "")

        # Truncate to the LATEST `max_events` events. For live sessions this
        # keeps the most recent activity in view; for completed sessions it
        # surfaces the resolution rather than the setup. The legacy
        # behaviour (first-N) was wrong for live sessions — the user wanted
        # to see what's happening NOW, not how the session opened.
        # Context-fill samples are filtered to the time-range of the kept
        # events so the fill curve aligns with the visible timeline.
        truncated = False
        if len(events) > max_events:
            truncated = True
            events = events[-max_events:]
            if events:
                first_ts = events[0].get("ts") or ""
                context_fill = [c for c in context_fill if (c.get("ts") or "") >= first_ts]

        return {"events": events, "context_fill": context_fill, "truncated": truncated}

    def _load_decay_rules(self, session_row: Any) -> list[dict[str, str]]:
        """Read ~/.claude/CLAUDE.md (user-level) + project CLAUDE.md from
        the session's cwd. Each is truncated to 4 KB so the prompt budget
        stays bounded; the LLM only needs the high-level rules to evaluate
        compliance, not the full prose."""
        out: list[dict[str, str]] = []
        # User-level CLAUDE.md
        user_file = Path.home() / ".claude" / "CLAUDE.md"
        if user_file.exists():
            try:
                text = user_file.read_text(encoding="utf-8", errors="replace")[:4096]
                out.append({"source": "~/.claude/CLAUDE.md (user-level)", "text": text})
            except OSError:
                pass
        # Project-level CLAUDE.md
        cwd = session_row["cwd"] if session_row else None
        if cwd:
            project_file = Path(cwd) / "CLAUDE.md"
            if project_file.exists():
                try:
                    text = project_file.read_text(encoding="utf-8", errors="replace")[:4096]
                    out.append({"source": f"{cwd}/CLAUDE.md (project)", "text": text})
                except OSError:
                    pass
        return out


def _peek_last_assistant_input_tokens(file_path: Optional[str]) -> Optional[int]:
    """Tail-scan a Claude Code session JSONL to find the most recent
    assistant message's input window total (input + cache_read +
    cache_create). Mirrors the legacy `_last_assistant_input_tokens` in
    server.py — relocated here so the adapter owns Claude-shape parsing.
    Returns None when the file is missing or has no assistant turn in
    the tail window."""
    if not file_path:
        return None
    p = Path(file_path)
    if not p.exists():
        return None
    try:
        size = p.stat().st_size
        # Read the last ~256 KB — enough to capture the most recent turn
        # even in long sessions, while keeping the per-call cost tiny.
        chunk = min(size, 262_144)
        with p.open("rb") as f:
            f.seek(size - chunk)
            data = f.read(chunk)
        text = data.decode("utf-8", errors="replace")
        for line in reversed(text.splitlines()):
            line = line.strip()
            if not line:
                continue
            try:
                rec = json.loads(line)
            except json.JSONDecodeError:
                continue
            if rec.get("type") == "assistant" and isinstance(rec.get("message"), dict):
                u = rec["message"].get("usage") or {}
                return (
                    int(u.get("input_tokens") or 0)
                    + int(u.get("cache_read_input_tokens") or 0)
                    + int(u.get("cache_creation_input_tokens") or 0)
                )
    except OSError:
        return None
    return None


def _peek_version(path: Path) -> Optional[str]:
    """Walk a session JSONL line-by-line until a record with a non-empty
    `version` field is found. Bounded scan — gives up after PEEK_LINE_BUDGET
    lines so very large opening attachment blocks don't cost a full file
    read just to grab a four-character semver string.

    Why a line-budget instead of a byte-budget: Claude Code transcripts open
    with `permission-mode` and `attachment` records that don't carry version.
    Attachment lines can each be hundreds of KB of base64 image data, so a
    naive 4 KB byte peek lands inside the first attachment and never reaches
    a versioned record. Iterating line-by-line is cheap; we cap at a small
    integer so a malformed file never reads forever."""
    PEEK_LINE_BUDGET = 64
    try:
        with path.open("r", errors="replace") as f:
            for i, line in enumerate(f):
                if i >= PEEK_LINE_BUDGET:
                    break
                line = line.strip()
                if not line:
                    continue
                try:
                    rec = json.loads(line)
                except json.JSONDecodeError:
                    continue
                v = rec.get("version")
                if isinstance(v, str) and v:
                    return v
    except OSError:
        return None
    return None


def _models_for_provider(provider: str) -> list[RuntimeModelInfo]:
    """Read the rate cache and return one row per model under `provider`.
    UI dropdowns + cost decompositions populate from this list — never from
    a hardcoded model registry. When the cache is empty (first boot before
    fetch), returns an empty list and the UI falls back to its loading state."""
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
    """Filter the charter YAML primitives by runtime and resolve the
    `{{substrate_home}}` placeholder in payload paths.

    A primitive declares `runtimes: [claude_code]` (or both, or codex) at
    YAML level. Missing field defaults to `[claude_code]` for backward
    compatibility (today's primitives target Claude Code only). Primitives
    not in the runtime's allowed list are filtered out — they never reach
    the UI for that runtime."""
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
        # Resolve any {{substrate_home}} placeholders in the payload_template
        # paths so the UI receives a fully-resolved string.
        resolved = json.loads(json.dumps(p))  # deep-clone
        payload = resolved.get("action", {}).get("payload_template", {}) or {}
        path = payload.get("path")
        if isinstance(path, str) and "{{substrate_home}}" in path:
            payload["path"] = path.replace("{{substrate_home}}", substrate_home)
            resolved["action"]["payload_template"] = payload
        out.append(resolved)
    return out
