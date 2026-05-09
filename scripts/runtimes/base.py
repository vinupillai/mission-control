"""Abstract base for runtime adapters."""
from __future__ import annotations

import sqlite3
from abc import ABC, abstractmethod
from dataclasses import dataclass
from typing import Any, Optional

from .manifest import (
    EXTENDED_CAPABILITIES,
    RuntimeManifest,
)


# Canonical capability strings. Tabs and panels declare which of these they
# require; when the active runtime's capability set doesn't contain a tab's
# requirement, the tab is hidden — no "feature unavailable" empty states.
#
# Add to this set sparingly; once a string is exposed to the client it's
# part of the contract. Check existing capabilities first when adding a
# new tab — chances are it already maps cleanly.
CAPABILITIES: frozenset[str] = EXTENDED_CAPABILITIES


@dataclass(frozen=True)
class RuntimeMetadata:
    """Snapshot of one runtime's state at a point in time. The `/api/runtimes`
    endpoint returns a list of these; the client uses them to build the
    workspace switcher and to gate which tabs render.

    `lifecycle_status` is the user-controlled state distinct from `present`
    (which is purely on-disk detection). The four-value taxonomy:
      - 'not_detected' — adapter exists but detect()=False
      - 'discovered'   — detected on disk, never opted in (no row in
                         runtime_lifecycle)
      - 'inactive'     — opted in previously, ingest paused
      - 'active'       — opted in, ingest runs each tick
    The registry composes this from `detect()` + a `runtime_lifecycle` snapshot
    in `RUNTIME_REGISTRY.snapshot(conn)`."""
    id: str
    label: str
    present: bool
    version: Optional[str]
    last_activity: Optional[str]   # ISO 8601 timestamp of last observed session activity
    capabilities: frozenset[str]
    lifecycle_status: str = "discovered"   # 'active' | 'inactive' | 'discovered' | 'not_detected'
    added_at: Optional[str] = None
    deactivated_at: Optional[str] = None


class RuntimeAdapter(ABC):
    """Abstract adapter for a single AI coding runtime.

    Each adapter owns:
      * detection — is this runtime installed on the user's machine and how
        recently has it been used
      * version — semver string captured at detection
      * capability declaration — version-aware: capabilities can land in
        later releases (e.g. Codex 0.124 stabilised hooks, 0.128 added
        goal workflows)
      * ingest (TBD in follow-up PR) — parse the runtime's session log into
        the normalised event stream the dashboard already consumes
      * substrate I/O (TBD in follow-up PR) — apply/preview/audit against
        the runtime's config locations

    For the seam PR we only require id/label/detect/capabilities. Ingest
    and substrate land in subsequent PRs without changing this contract.
    """

    @property
    @abstractmethod
    def id(self) -> str:
        """Stable identifier persisted in the database. Once chosen, never
        rename — `sessions.runtime` and `actions_log.runtime` reference it."""

    @property
    @abstractmethod
    def label(self) -> str:
        """Human-friendly name shown in the workspace switcher."""

    @property
    def rates_provider(self) -> str:
        """Provider key used when looking up the runtime's models in the
        rate cache / `rate_history` table — e.g. `'anthropic'` for Claude
        Code, `'openai'` for Codex. Endpoints that need historical rates
        for a session call this rather than maintaining their own
        runtime-id → provider mapping (no hardcoded mappings outside the
        adapter)."""
        return ""

    @abstractmethod
    def detect(self) -> tuple[bool, Optional[str], Optional[str]]:
        """Probe the user's machine for this runtime.

        Returns `(present, version, last_activity_iso)`:
          present       — True when the runtime's config / session directory
                          is detectable; doesn't require the binary to be on
                          PATH
          version       — semver if discoverable from the runtime's metadata
                          files; None when the runtime exposes no version
                          marker (Claude Code does not maintain a version
                          file)
          last_activity — ISO timestamp of the most recent session-log mtime,
                          or None when no sessions exist
        Should be cheap (≤ a few stat calls); called on every /api/runtimes
        request."""

    @abstractmethod
    def capabilities(self, version: Optional[str]) -> frozenset[str]:
        """Return the set of capability flags applicable to this runtime at
        the given version. Implementations must only return strings drawn
        from `CAPABILITIES` so client gating stays consistent."""

    def metadata(self) -> RuntimeMetadata:
        """Compose detection + capability declaration into a single snapshot
        the API endpoint can serialise directly. Override when a runtime
        needs to do anything cleverer than `detect → capabilities`."""
        present, version, last_activity = self.detect()
        return RuntimeMetadata(
            id=self.id,
            label=self.label,
            present=present,
            version=version,
            last_activity=last_activity,
            capabilities=self.capabilities(version),
        )

    @abstractmethod
    def manifest(self) -> RuntimeManifest:
        """Return the full runtime manifest — vocab, substrate, action paths,
        models, primitives. Served at `/api/runtime/manifest?id=<id>`.

        This is the single contract between the runtime and the rest of the
        system. Adapters MUST populate every required field; the UI and
        endpoints read everything off the manifest, never inspect runtime IDs
        directly. Adding a new runtime = authoring one new adapter file that
        implements this method end-to-end."""

    def compute_cost(
        self,
        model: Optional[str],
        input_tokens: int,
        output_tokens: int,
        cache_read_tokens: int = 0,
        cache_create_tokens: int = 0,
    ) -> float:
        """Return USD cost for a token mix. Each adapter resolves the
        runtime's `provider` (anthropic / openai / google_ai) and routes
        through the shared `runtimes.rates.compute_cost` calculator. The
        caller never sees a model name or a rate sheet.

        Default returns 0.0 — adapters that produce session data must
        override; adapters whose runtime doesn't have published per-token
        pricing leave the default."""
        del model, input_tokens, output_tokens, cache_read_tokens, cache_create_tokens
        return 0.0

    def rates_for(self, model: Optional[str]) -> tuple[float, float, float]:
        """Return per-million-token rates for cost decomposition:
            (input, cache_read, cache_write).
        The cache-decomposition endpoints (context/health, cache/insights)
        need per-token rates, not just a final cost number — they
        attribute spend to fresh-input vs cache-read vs cache-create
        buckets to drive the leak diagnostics. Adapters resolve via the
        shared rate loader.

        Default is `(0.0, 0.0, 0.0)` — strict "no hardcoded prices"
        contract. A runtime without registered rates produces zero-cost
        decompositions and the UI surfaces a 'rates unavailable' state
        rather than a silent best-effort fallback that could mislead the
        user about what they're actually paying."""
        del model
        return (0.0, 0.0, 0.0)

    def rate_record(self, model: Optional[str]) -> Optional[Any]:
        """Return the FULL ModelRate row for this runtime's lookup of
        `model`, including output / context-window. None when the model
        isn't in the cache. Endpoints that need more than the
        cache-decomposition triple (e.g. session detail's full cost
        breakdown including output rate) call this. The adapter resolves
        provider; the endpoint stays runtime-agnostic."""
        del model
        return None

    def peek_session_state(
        self,
        file_path: Optional[str],
        model: Optional[str],
    ) -> dict[str, Any]:
        """Return continuously-updating per-session state by tail-reading
        the session's log file. Used by `/api/sessions/live` to populate
        cockpit fields that change as the session runs — current input
        tokens, the model's context-window cap, etc.

        Contract:
            current_input_tokens : int | None
                Tokens currently sitting in the session's input window
                (input + cache_read + cache_create equivalents). None
                when the file has no parseable usage record yet.
            max_context_tokens : int
                Best-known context cap for this session. Adapters may
                derive this from the model name, the session log
                (Codex publishes it explicitly in task_started), an
                observed-max cache, or any combination. Always > 0.

        Default no-op so adapters that don't expose live state stay
        compliant with the base contract."""
        del file_path, model
        return {"current_input_tokens": None, "max_context_tokens": 0}

    def parse_replay(
        self,
        file_path: str,
        max_events: int = 3000,
    ) -> dict[str, Any]:
        """Parse a session log file into a chronological event stream for the
        Replay timeline. Concept-shaped: each runtime's session log has its
        own envelope (Claude Code's per-line `type: 'user'|'assistant'|...`
        records vs Codex's `type: 'session_meta'|'turn_context'|'event_msg'|
        'response_item'` rollout). The endpoint stays runtime-agnostic.

        Returns:
            events       : list of {ts, kind, ...} dicts. `kind` in
                           {'user','assistant','thinking','tool_use',
                            'tool_result','system'} — universal taxonomy.
                           Runtimes that don't model a kind (e.g. Codex
                           has no Anthropic-style 'thinking' blocks)
                           simply omit those entries.
            context_fill : list of {ts, tokens} samples, one per
                           assistant turn.
            truncated    : True if max_events was hit before EOF.

        Default returns empty — every adapter that produces session logs
        must override."""
        del file_path, max_events
        return {"events": [], "context_fill": [], "truncated": False}

    def assemble_decay_corpus(self, session_id: str) -> dict[str, Any]:
        """Build the per-session corpus for instruction-decay analysis.

        Universal parts (session metadata + events with turn numbers) are
        built from the existing `parse_replay()` output. Per-runtime extras
        — rules_in_scope (CLAUDE.md / AGENTS.md), subagents (Claude Code's
        Task nesting), goals (Codex) — are populated by adapter overrides
        via `_load_decay_rules` / `_load_decay_extras` hooks.

        Returns:
            session_id        : str
            runtime           : str
            duration_min      : float | None
            turn_count        : int
            peak_input_tokens : int | None
            compact_events    : int
            events            : [{turn, kind, content?, tool_name?, args_summary?, error?}]
            rules_in_scope    : [{source, text}]
            subagents         : [{parent_turn, events}]   (Claude Code only)
            goals             : list[str]                  (Codex only)
        """
        from db import connect, init_schema  # type: ignore[import-not-found]

        conn = connect()
        init_schema(conn)
        row = conn.execute(
            """SELECT session_id, file_path,
                      assistant_turns, user_turns,
                      duration_ms, total_tokens, project, cwd
                 FROM sessions WHERE runtime = ? AND session_id = ?""",
            (self.id, session_id),
        ).fetchone()
        conn.close()
        if row is None:
            raise ValueError(f"session not found: runtime={self.id} id={session_id}")

        file_path = row["file_path"]
        replay = self.parse_replay(file_path, max_events=2000) if file_path else {"events": []}
        events = self._number_turns_for_decay(replay.get("events") or [])

        # Best-effort peak context — derive from replay's context_fill[].
        # This is the only place we have it cheaply (already parsed for
        # the timeline). When the parse fails, fall back to total_tokens
        # as a rough proxy.
        cf = replay.get("context_fill") or []
        peak_input_tokens = max((s.get("tokens") or 0 for s in cf), default=0) or (row["total_tokens"] or 0)

        return {
            "session_id":        session_id,
            "runtime":           self.id,
            "project":           row["project"],
            "duration_min":      round((row["duration_ms"] or 0) / 60_000, 1),
            "turn_count":        (row["assistant_turns"] or 0) + (row["user_turns"] or 0),
            "peak_input_tokens": peak_input_tokens,
            "compact_events":    self._count_compact_events(replay),
            "events":            events,
            "rules_in_scope":    self._load_decay_rules(row),
            "subagents":         self._load_decay_subagents(replay),
            "goals":             self._load_decay_goals(row),
        }

    def _count_compact_events(self, replay: dict[str, Any]) -> int:
        """Count `/compact` events in the parsed replay. Default scans
        events for `kind='system'` with subtype/content matching compact
        patterns. Adapters with explicit compact markers can override."""
        n = 0
        for ev in replay.get("events", []):
            if ev.get("kind") == "system":
                subtype = (ev.get("subtype") or "").lower()
                content = (ev.get("content") or "").lower()
                if "compact" in subtype or "/compact" in content or "compaction" in content:
                    n += 1
        return n

    def _number_turns_for_decay(self, events: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """Walk events in order, assigning a 1-indexed `turn` to each.
        A turn increments at every `kind: 'user'` event — assistant text +
        tool_use that follow share the same turn number as the user prompt
        that triggered them."""
        out: list[dict[str, Any]] = []
        turn = 0
        for ev in events:
            kind = ev.get("kind")
            if kind == "user":
                turn += 1
            if turn == 0:
                # Pre-first-user events (system prompt, etc.) — skip
                continue
            ev_out = {"turn": turn, "kind": kind}
            if kind in ("user", "assistant"):
                ev_out["content"] = ev.get("content") or ""
            elif kind == "tool_use":
                ev_out["tool_name"] = ev.get("tool_name") or ev.get("name")
                args = ev.get("tool_input") or ev.get("args") or {}
                if isinstance(args, dict):
                    # Compact arg summary — first 3 keys, truncated values
                    parts = []
                    for k in list(args.keys())[:3]:
                        v = args.get(k)
                        if isinstance(v, str):
                            parts.append(f"{k}={v[:60]!r}")
                        else:
                            parts.append(f"{k}=…")
                    ev_out["args_summary"] = ", ".join(parts)
                else:
                    ev_out["args_summary"] = str(args)[:200]
                ev_out["error"] = bool(ev.get("is_error") or ev.get("error"))
            else:
                # tool_result / thinking / system — omit from decay corpus
                continue
            out.append(ev_out)
        return out

    def _load_decay_rules(self, session_row: Any) -> list[dict[str, str]]:
        """Override to attach the runtime's "rules in scope" — prose from
        CLAUDE.md / AGENTS.md / equivalent. Default returns nothing."""
        del session_row
        return []

    def _load_decay_subagents(self, replay: dict[str, Any]) -> list[dict[str, Any]]:
        """Override (Claude Code) to walk Task subagent nested transcripts.
        Default returns nothing — most runtimes don't have nested subagents."""
        del replay
        return []

    def _load_decay_goals(self, session_row: Any) -> list[str]:
        """Override (Codex) to attach the session's stated goals. Default
        returns nothing — most runtimes don't have an explicit goals concept."""
        del session_row
        return []

    def compute_cache_summary(
        self,
        totals: dict[str, int],
        rates: dict[str, float],
    ) -> dict[str, Any]:
        """Compute cache-leak summary for a window of token totals.

        Concept-shaped algorithm — different runtimes model their prompt
        cache differently, so the formula lives here, not in the endpoint.
        Default implementation is Anthropic-style (separate cache_create
        and cache_read costs, leak = fresh-input cost). Adapters whose
        provider has a different cache shape (OpenAI's implicit cache, no
        separate create cost) override.

        Inputs:
            totals : { input_tokens, cache_read_tokens, cache_create_tokens }
            rates  : { input, cache_read, cache_create } in USD per million

        Output schema (stable — UI consumes these fields):
            cache_concept       : 'prompt_cache_anthropic' | 'prompt_cache_openai' | …
            billable_tokens     : i + rd + cr
            actual_cost         : USD billed for the window
            would_have_cost     : counterfactual at uncached rate
            cache_savings       : would_have_cost − actual_cost (≥ 0)
            leak                : "wasted" cost — runtime-specific definition
            fresh_input_cost    : input × input_rate
            cache_read_cost     : cache_read × cache_read_rate
            cache_create_cost   : cache_create × cache_create_rate
            fresh_share         : input / billable
        """
        i = int(totals.get("input_tokens") or 0)
        rd = int(totals.get("cache_read_tokens") or 0)
        cr = int(totals.get("cache_create_tokens") or 0)
        billable = i + rd + cr
        p_in = float(rates.get("input") or 0.0)
        p_read = float(rates.get("cache_read") or 0.0)
        p_create = float(rates.get("cache_create") or 0.0)
        fresh_input_cost = i * p_in / 1_000_000.0
        cache_read_cost = rd * p_read / 1_000_000.0
        cache_create_cost = cr * p_create / 1_000_000.0
        actual_cost = fresh_input_cost + cache_read_cost + cache_create_cost
        would_have_cost = billable * p_in / 1_000_000.0
        return {
            "cache_concept": "prompt_cache_anthropic",
            "billable_tokens": billable,
            "actual_cost": round(actual_cost, 4),
            "would_have_cost": round(would_have_cost, 4),
            "cache_savings": round(max(would_have_cost - actual_cost, 0.0), 4),
            "leak": round(fresh_input_cost, 4),
            "fresh_input_cost": round(fresh_input_cost, 4),
            "cache_read_cost": round(cache_read_cost, 4),
            "cache_create_cost": round(cache_create_cost, 4),
            "fresh_share": round(i / billable, 4) if billable else 0.0,
        }

    def compute_amortization_summary(
        self,
        totals: dict[str, int],
        rates: dict[str, float],
    ) -> Optional[dict[str, Any]]:
        """Compute the cache-amortization payback ratio for a window.

        Concept-shaped: only meaningful when the runtime's cache model
        has a *separate* create cost that needs to be amortized over reads.
        Default = Anthropic-style (cache-create premium repaid by reads).
        Adapters whose cache has no separate create cost should return
        None so the UI hides the AmortizationCard.

        Output schema (when not None):
            invested        : USD spent on cache_create
            returned        : USD saved by reads (read_tokens × (input − read) per M)
            payback         : returned / invested  (>1 = winning)
            reads_per_create: cache_read_tokens / cache_create_tokens
        """
        i = int(totals.get("input_tokens") or 0)
        del i  # kept for symmetry; not part of amortization math
        rd = int(totals.get("cache_read_tokens") or 0)
        cr = int(totals.get("cache_create_tokens") or 0)
        if cr <= 0:
            return None
        p_in = float(rates.get("input") or 0.0)
        p_read = float(rates.get("cache_read") or 0.0)
        p_create = float(rates.get("cache_create") or 0.0)
        invested = cr * p_create / 1_000_000.0
        saved_per_read = max(p_in - p_read, 0.0)
        returned = rd * saved_per_read / 1_000_000.0
        payback = returned / invested if invested > 0 else 0.0
        return {
            "invested": round(invested, 4),
            "returned": round(returned, 4),
            "payback": round(payback, 2),
            "reads_per_create": round(rd / cr, 2) if cr else 0.0,
        }

    def peek_substrate(self) -> dict[str, Any]:
        """Cheap pre-ingest peek of the runtime's session log directory.

        Used by the Discovery card to show "X session files found,
        ~Y MB on disk, last activity Z" before the user clicks Add. Reads
        the manifest's `session_log_glob` and stat()s each match.

        Returns:
            file_count    : int   — number of session log files discoverable
            total_bytes   : int   — sum of file sizes (bytes)
            last_activity : str?  — ISO timestamp of newest mtime, or None
            sample_paths  : list  — up to 3 representative paths (for UI hint)

        Defaults work for any runtime whose manifest has a session_log_glob;
        adapters with concept-shaped substrates (e.g. multi-glob) may
        override."""
        import glob as _glob
        import os as _os
        from datetime import datetime as _dt, timezone as _tz
        try:
            m = self.manifest()
        except Exception:
            return {"file_count": 0, "total_bytes": 0, "last_activity": None, "sample_paths": []}
        pattern = _os.path.expanduser(m.substrate.session_log_glob)
        paths = _glob.glob(pattern, recursive=True)
        total_bytes = 0
        newest_mtime: Optional[float] = None
        for p in paths:
            try:
                st = _os.stat(p)
                total_bytes += int(st.st_size)
                if newest_mtime is None or st.st_mtime > newest_mtime:
                    newest_mtime = st.st_mtime
            except OSError:
                continue
        last_activity = (
            _dt.fromtimestamp(newest_mtime, tz=_tz.utc).isoformat()
            if newest_mtime is not None else None
        )
        return {
            "file_count": len(paths),
            "total_bytes": total_bytes,
            "last_activity": last_activity,
            "sample_paths": paths[:3],
        }

    def ingest(self, conn: sqlite3.Connection, force: bool = False) -> dict[str, Any]:
        """Walk this runtime's session log + substrate, parse it, and write
        runtime-tagged rows into Mission Control's runtime-agnostic tables
        (`sessions`, `tool_calls`, `session_token_deltas`, `actions_log`).
        Returns a counts dict the lifespan loop logs into LAST_SYNC.

        `force=True` requests a full re-parse — adapters that maintain an
        incremental cursor (Claude Code's `sync_state` mtime tracker) clear
        the cursor for their substrate before walking. Adapters with no
        cursor (Codex's immutable rollouts) ignore `force` and always do a
        full walk.

        The default is a no-op so adapters can be registered before their
        ingest path is implemented (a registered-but-no-data runtime still
        renders correctly in the workspace switcher). Override in any
        adapter that produces session data."""
        del conn, force  # default no-op
        return {"sessions_written": 0, "sessions_skipped": 0, "noop": True}
