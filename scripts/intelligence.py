"""Wave-2 patterns engine — three forensic detectors over real session data.

Each detector mines the user's actual JSONL stream (read selectively from
the file paths recorded in `sessions.file_path`) plus the `tool_calls` table,
emits evidence-rich pattern instances, and proposes a Wave-1 action that
mutates the harness so the underlying problem stops happening.

Pattern shape — see `types.PatternIntelligence` (mirrored in `ui/src/lib/api.ts`).

Detectors:
    1. cache_bust    — clusters of high cache_creation_input_tokens turns
                       attributed to noisy regex patterns in the prefix delta
                       (timestamps, mtimes, absolute paths, hex IDs).
    2. stuck_loop    — repeated 2-3 tool n-grams firing 3+ times within
                       a 10-min window on overlapping arg signatures.
    3. skill_emergence — tool n-grams of length 3-6 firing 10+ times across
                         multiple sessions, ready to seal as a one-command skill.

Caching: the detector pass is heavy (full JSONL parse for cache-bust). The
endpoint memoises results for 5 min keyed by `range`.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import time
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Iterable, Literal

from db import connect, init_schema
from runtimes.rates import find_rate as _find_rate

Range = Literal["7d", "30d", "all"]


# ---------------------------------------------------------------------------
# Common helpers
# ---------------------------------------------------------------------------

def _range_start_iso(rng: Range) -> tuple[str, str]:
    """Return (start_iso_utc, start_date_local) for a range key."""
    today_local = datetime.now().astimezone().replace(
        hour=0, minute=0, second=0, microsecond=0,
    )
    if rng == "7d":
        start_dt = today_local - timedelta(days=6)
    elif rng == "30d":
        start_dt = today_local - timedelta(days=29)
    else:
        start_dt = today_local - timedelta(days=365 * 5)
    return (
        start_dt.astimezone(timezone.utc).isoformat(),
        start_dt.strftime("%Y-%m-%d"),
    )


def _stable_id(*parts: str) -> str:
    """Deterministic short id for pattern instances. Used as the `id` field
    + the `pattern_id` foreign key on `actions_log`."""
    h = hashlib.sha1("|".join(parts).encode("utf-8")).hexdigest()
    return h[:16]


def _ts_to_ms(ts_iso: str) -> int | None:
    if not ts_iso:
        return None
    if ts_iso.endswith("Z"):
        ts_iso = ts_iso[:-1] + "+00:00"
    try:
        return int(datetime.fromisoformat(ts_iso).timestamp() * 1000)
    except ValueError:
        return None


# ---------------------------------------------------------------------------
# Detector 1 — cache-bust attribution
# ---------------------------------------------------------------------------
#
# Anthropic's prompt cache breaks any time a previously-cached prefix has new
# bytes injected before its anchor block. The bust shows up on the next
# assistant turn as a large `cache_creation_input_tokens` value. We attribute
# the bust by:
#   1. Reconstructing the *delta text* — every user-message + tool_result
#      block that landed since the previous assistant turn.
#   2. Pattern-matching the delta against a fixed set of high-signal regex
#      probes (timestamps, mtimes, hex IDs, absolute /Users/ paths, …).
#   3. Clustering across sessions: each (probe, project) pair becomes one
#      pattern instance whose evidence is the top-N busts that triggered it.
#
# Cost attribution: each bust contributes (cache_creation_input_tokens *
# $price_per_M / 1e6) to the pattern's cost impact.

_NOISE_PROBES: list[tuple[str, str, str]] = [
    # (probe-id, regex-pattern, action-strip-fragment-hint)
    ("iso-timestamp",   r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}", r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}"),
    ("clock-timestamp", r"\[\d{1,2}:\d{2}:\d{2}\]",             r"\[\d{1,2}:\d{2}:\d{2}\]"),
    ("epoch-mtime",     r"mtime=\d{10}\.?\d*",                  r"mtime=\d+\\.?\d*"),
    ("hex-id-32",       r"\b[a-f0-9]{32,40}\b",                 r"\\b[a-f0-9]{32,40}\\b"),
    ("uuid-v4",         r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", r"[0-9a-f-]{36}"),
    ("abs-user-path",   r"/Users/[a-zA-Z0-9_-]+/",              r"/Users/[^/]+/"),
    ("size-bytes",      r"\b\d{1,4}[KMG]B\b",                   r"\\b\\d+[KMG]B\\b"),
]


def _block_text(content: Any) -> str:
    """Flatten a Claude `content` field (str | list of blocks) into plain text."""
    if isinstance(content, str):
        return content
    if not isinstance(content, list):
        return ""
    out: list[str] = []
    for b in content:
        if not isinstance(b, dict):
            continue
        kind = b.get("type")
        if kind == "text":
            out.append(b.get("text") or "")
        elif kind == "tool_result":
            inner = b.get("content")
            if isinstance(inner, list):
                out.extend(
                    x.get("text", "") for x in inner
                    if isinstance(x, dict) and x.get("type") == "text"
                )
            elif isinstance(inner, str):
                out.append(inner)
    return "\n".join(out)


def _bust_threshold_tokens() -> int:
    """Cache-creation tokens above this count as a bust worth investigating.
    50k is the default cache breakpoint anchor — anything bigger means a
    full prefix re-encode, not a routine micro-bust."""
    return 50_000


def _price_per_m_create(model: str | None) -> float:
    """Cache-creation price per million tokens for the cache-bust detector.
    Resolves against the same rate cache the rest of the dashboard uses.
    Returns 0.0 when the model isn't in the rate table — strict "no
    hardcoded prices" contract; the detector renders a `$0` impact for
    that pattern instance until upstream rate sheets catch up rather than
    fabricating a Sonnet-tier estimate that would mislead the user."""
    if not model:
        return 0.0
    rate = _find_rate("anthropic", model)
    if rate is None or rate.cache_write_per_m is None:
        return 0.0
    return rate.cache_write_per_m


def _file_for_session(conn: Any, session_id: str) -> Path | None:
    row = conn.execute(
        "SELECT file_path FROM sessions WHERE session_id = ?", (session_id,),
    ).fetchone()
    if not row or not row["file_path"]:
        return None
    p = Path(row["file_path"])
    return p if p.exists() else None


def _scan_session_busts(
    file_path: Path,
    session_id: str,
    project: str | None,
    started_at_iso: str | None,
    range_start_ms: int,
) -> list[dict[str, Any]]:
    """Return a list of bust events found in one session's JSONL.

    Each event: {ts, tokens, model, delta_text, before_text, hits[]}.
    `before_text` is the *previous* delta (for diff-style display); `delta_text`
    is the new prefix bytes since the prior assistant turn.
    """
    busts: list[dict[str, Any]] = []
    prev_delta = ""
    pending_user_blocks: list[str] = []

    try:
        with file_path.open("r", encoding="utf-8", errors="replace") as f:
            lines = f.readlines()
    except OSError:
        return busts

    for line in lines:
        line = line.strip()
        if not line:
            continue
        try:
            rec = json.loads(line)
        except json.JSONDecodeError:
            continue
        t = rec.get("type")
        ts = rec.get("timestamp") or ""
        if t == "user":
            msg = rec.get("message") or {}
            txt = _block_text(msg.get("content"))
            if txt:
                pending_user_blocks.append(txt)
        elif t == "assistant":
            msg = rec.get("message") or {}
            usage = msg.get("usage") or {}
            cc = int(usage.get("cache_creation_input_tokens") or 0)
            model = msg.get("model")
            delta = "\n".join(pending_user_blocks)
            pending_user_blocks = []

            if cc >= _bust_threshold_tokens() and delta:
                ms = _ts_to_ms(ts)
                if ms is None or ms < range_start_ms:
                    prev_delta = delta
                    continue
                hits = []
                for probe_id, pattern, _hint in _NOISE_PROBES:
                    m = re.findall(pattern, delta)
                    if m:
                        # Pick the first match for the diff-line preview.
                        hits.append({
                            "probe": probe_id,
                            "pattern": pattern,
                            "examples": list(dict.fromkeys(m))[:3],
                            "count": len(m),
                        })
                if hits:
                    busts.append({
                        "session_id": session_id,
                        "project": project,
                        "ts": ts,
                        "tokens": cc,
                        "model": model,
                        "delta_text": delta[:1200],
                        "before_text": prev_delta[:1200],
                        "hits": hits,
                    })
            prev_delta = delta or prev_delta
    return busts


def detect_cache_bust(rng: Range) -> list[dict[str, Any]]:
    """Cluster cache busts by (probe, project) and emit one pattern per cluster."""
    start_iso_utc, _ = _range_start_iso(rng)
    range_start_ms = _ts_to_ms(start_iso_utc) or 0

    conn = connect()
    init_schema(conn)
    sessions = conn.execute(
        """SELECT session_id, project, started_at, file_path, model
             FROM sessions
            WHERE started_at >= ? AND file_path IS NOT NULL
            ORDER BY started_at DESC""",
        (start_iso_utc,),
    ).fetchall()
    conn.close()

    all_busts: list[dict[str, Any]] = []
    for s in sessions:
        fp = Path(s["file_path"])
        if not fp.exists():
            continue
        all_busts.extend(_scan_session_busts(
            fp, s["session_id"], s["project"], s["started_at"], range_start_ms,
        ))

    # Cluster by (probe, project). Project keeps the action proposal scoped —
    # a user-path bust in /argus tells you to strip /argus paths, not a fleet rule.
    clusters: dict[tuple[str, str | None], list[dict[str, Any]]] = defaultdict(list)
    for b in all_busts:
        for h in b["hits"]:
            clusters[(h["probe"], b["project"])].append({**b, "_active_probe": h})

    patterns: list[dict[str, Any]] = []
    for (probe, project), evs in clusters.items():
        if len(evs) < 2:
            continue
        sessions_seen = {e["session_id"] for e in evs}
        total_create_tokens = sum(e["tokens"] for e in evs)
        # Cost: weight per-event by its model's cache_create rate.
        cost = sum(
            e["tokens"] * _price_per_m_create(e.get("model")) / 1_000_000
            for e in evs
        )
        # Confidence = saturating curve on (occurrences, sessions, evidence).
        confidence = min(
            0.97,
            0.45
            + 0.05 * min(len(evs), 10)
            + 0.05 * min(len(sessions_seen), 6)
            + 0.0008 * (total_create_tokens // 1000),
        )
        ev_sorted = sorted(evs, key=lambda x: -x["tokens"])[:8]
        evidence = [{
            "session_id": e["session_id"],
            "ts": e["ts"],
            "summary": f"{e['tokens']:,} cache-create tokens · {e['_active_probe']['count']}× {probe}",
            "detail": {
                "tokens": e["tokens"],
                "project": e["project"],
                "model": e["model"],
                "probe": e["_active_probe"]["probe"],
                "examples": e["_active_probe"]["examples"],
                "before_text": e["before_text"],
                "delta_text": e["delta_text"],
            },
        } for e in ev_sorted]

        # Forward projection: assume the same bust rate continues for 30 days.
        days_in_range = {"7d": 7, "30d": 30, "all": 90}[rng]
        monthly = (cost / max(days_in_range, 1)) * 30

        # Recommended action: a PostToolUse hook that strips the noise pattern
        # from tool output before it lands in the prefix. The user can audit
        # the diff before applying via Wave-1 ActionConfirmSheet.
        probe_to_sed = {
            "iso-timestamp":   r"sed -E 's/[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}/<TIME>/g'",
            "clock-timestamp": r"sed -E 's/\[[0-9]{1,2}:[0-9]{2}:[0-9]{2}\]/[<TIME>]/g'",
            "epoch-mtime":     r"sed -E 's/mtime=[0-9]+(\\.[0-9]+)?/mtime=<MTIME>/g'",
            "hex-id-32":       r"sed -E 's/\\b[a-f0-9]{32,40}\\b/<HASH>/g'",
            "uuid-v4":         r"sed -E 's/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/<UUID>/g'",
            "abs-user-path":   r"sed -E 's|/Users/[^/]+/|/Users/<USER>/|g'",
            "size-bytes":      r"sed -E 's/\\b[0-9]+[KMG]B\\b/<SIZE>/g'",
        }
        sed_cmd = probe_to_sed.get(probe, r"cat")
        # PostToolUse hook payload — Claude Code pipes tool output through stdin.
        hook_command = f"{sed_cmd}"

        scope_label = project or "(all projects)"
        pattern_id = _stable_id("cache_bust", probe, project or "*")

        title = {
            "iso-timestamp":   "ISO timestamps in tool output bust the cache",
            "clock-timestamp": "Bracketed [HH:MM:SS] clock stamps bust the cache",
            "epoch-mtime":     "File mtime= epoch values bust the cache",
            "hex-id-32":       "Long hex IDs (commit SHAs / hashes) bust the cache",
            "uuid-v4":         "UUIDs in tool output bust the cache",
            "abs-user-path":   "Absolute /Users/ paths leak into the prefix",
            "size-bytes":      "Variable file sizes (KB/MB) bust the cache",
        }.get(probe, f"{probe} bust pattern")

        confidence_factors = [
            f"{len(evs)} bust occurrences",
            f"{len(sessions_seen)} affected session{'s' if len(sessions_seen) != 1 else ''}",
            f"{total_create_tokens:,} cache-create tokens attributed",
            f"scope: {scope_label}",
        ]

        patterns.append({
            "id": pattern_id,
            "kind": "cache_bust",
            "title": f"{title} ({scope_label})",
            "detected_at": datetime.now(timezone.utc).isoformat(),
            "confidence": round(confidence, 3),
            "confidence_factors": confidence_factors,
            "impact": {
                "kind": "cost",
                "estimate": round(cost, 4),
                "horizon": "historical",
                "counterfactual": (
                    f"Stripping this noise across the last {days_in_range} days would"
                    f" have saved $ {cost:.2f}. At today's rate that's"
                    f" $ {monthly:.2f} per 30-day window."
                ),
            },
            "evidence": evidence,
            "recommended_action": {
                "kind": "hook",
                "label": f"Add PostToolUse hook to strip {probe}",
                "description": (
                    f"Filters {probe} matches out of Bash/Read tool output before they"
                    f" land in the prefix. Eliminates the {len(evs)}× cache-bust pattern"
                    f" worth $ {cost:.2f} of historical waste."
                ),
                "payload": {
                    "event": "PostToolUse",
                    "matcher": "Bash|Read",
                    "command": hook_command,
                    "description": f"Strip {probe} noise to preserve cache",
                    "pattern_id": pattern_id,
                },
            },
            "_sort_impact": cost,
        })
    return patterns


# ---------------------------------------------------------------------------
# Detector 2 — stuck-loop detection
# ---------------------------------------------------------------------------
#
# A loop is "stuck" when the same 2-3 tool n-gram fires 3+ times within a
# 10-minute window. We hash the tool name + a coarse arg signature to
# dedupe within-session retries (same Edit on the same file = one signature).
# The breakout-tool heuristic: in *other* sessions where the same loop
# fired, what tool ended the streak? That's the recommended next move.

_LOOP_WINDOW_MS = 10 * 60 * 1000


def _arg_signature(tool_name: str, args_json: str) -> str:
    """Reduce a tool_use input to a stable signature.

    For Bash: the first command word. For Read/Edit/Write: the file path.
    For Grep: the pattern. Else: the tool name alone.
    """
    if not args_json:
        return tool_name
    try:
        a = json.loads(args_json)
    except (json.JSONDecodeError, TypeError):
        return tool_name
    if not isinstance(a, dict):
        return tool_name
    if tool_name == "Bash":
        cmd = (a.get("command") or "").strip().split()
        return f"Bash:{cmd[0] if cmd else ''}"
    if tool_name in ("Read", "Edit", "Write", "MultiEdit", "NotebookEdit"):
        return f"{tool_name}:{a.get('file_path') or a.get('notebook_path') or ''}"
    if tool_name == "Grep":
        return f"Grep:{a.get('pattern') or ''}"
    if tool_name == "Glob":
        return f"Glob:{a.get('pattern') or ''}"
    return tool_name


def _args_preview(tool_name: str, raw_args: Any, limit: int = 50) -> str:
    """Produce a 50-char human-readable preview of a tool_use input.

    Mirrors the frontend `abbreviateArgs` logic in StuckLoopView so server
    and client render the same shape. Returns an empty string when nothing
    meaningful can be extracted — callers filter those out.
    """
    if raw_args is None:
        return ""
    a: dict[str, Any] | None = None
    if isinstance(raw_args, dict):
        a = raw_args
    elif isinstance(raw_args, str):
        try:
            parsed = json.loads(raw_args)
            if isinstance(parsed, dict):
                a = parsed
        except (json.JSONDecodeError, TypeError):
            a = None

    def _trim(s: str) -> str:
        s = " ".join(s.split())
        return s if len(s) <= limit else s[: limit - 1] + "…"

    if a is None:
        return ""

    if tool_name == "Bash":
        cmd = a.get("command")
        return _trim(cmd) if isinstance(cmd, str) and cmd.strip() else ""
    if tool_name in ("Edit", "Write", "MultiEdit", "NotebookEdit"):
        fp = a.get("file_path") or a.get("notebook_path") or ""
        line = a.get("offset") or a.get("line") or a.get("start_line")
        if isinstance(fp, str) and fp:
            base = fp.rsplit("/", 1)[-1] if len(fp) > limit else fp
            return _trim(f"{base} (line {line})") if line else _trim(base)
        return ""
    if tool_name == "Read":
        fp = a.get("file_path") or ""
        if isinstance(fp, str) and fp:
            base = fp.rsplit("/", 1)[-1] if len(fp) > limit else fp
            return _trim(base)
        return ""
    if tool_name in ("Grep", "Glob"):
        p = a.get("pattern") or ""
        return _trim(str(p)) if p else ""
    if tool_name == "Task":
        desc = a.get("description") or a.get("subagent_type") or ""
        return _trim(str(desc)) if desc else ""
    if tool_name == "WebFetch":
        url = a.get("url") or ""
        return _trim(str(url)) if url else ""
    # Generic fallback — first key=value pair, JSON-stringified.
    if a:
        first_key = next(iter(a.keys()))
        try:
            val = json.dumps(a[first_key], ensure_ascii=False)
        except (TypeError, ValueError):
            val = str(a[first_key])
        return _trim(f"{first_key}={val}")
    return ""


def _scan_session_loops(file_path: Path, session_id: str, project: str | None) -> list[dict[str, Any]]:
    """Stream the JSONL once, accumulating tool_use events with arg signatures.
    Detect 3+ consecutive identical signatures within 10 min."""
    events: list[tuple[str, str, str]] = []  # (ts, tool, signature)
    try:
        with file_path.open("r", encoding="utf-8", errors="replace") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                try:
                    rec = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if rec.get("type") != "assistant":
                    continue
                msg = rec.get("message") or {}
                content = msg.get("content")
                if not isinstance(content, list):
                    continue
                for block in content:
                    if not isinstance(block, dict) or block.get("type") != "tool_use":
                        continue
                    tn = block.get("name") or "unknown"
                    try:
                        args_json = json.dumps(block.get("input") or {})
                    except (TypeError, ValueError):
                        args_json = ""
                    events.append((rec.get("timestamp") or "", tn, _arg_signature(tn, args_json)))
    except OSError:
        return []

    if len(events) < 3:
        return []

    loops: list[dict[str, Any]] = []
    i = 0
    n = len(events)
    while i < n - 2:
        sig = events[i][2]
        # Find the longest run starting at i with the same signature, within
        # the 10-min window of the first event.
        first_ms = _ts_to_ms(events[i][0])
        if first_ms is None:
            i += 1
            continue
        j = i + 1
        while j < n and events[j][2] == sig:
            ts_ms = _ts_to_ms(events[j][0])
            if ts_ms is None or ts_ms - first_ms > _LOOP_WINDOW_MS:
                break
            j += 1
        run = events[i:j]
        if len(run) >= 3:
            # Capture the first event AFTER the loop ended — the breakout move.
            breakout = events[j] if j < n else None
            loops.append({
                "session_id": session_id,
                "project": project,
                "tool": run[0][1],
                "signature": sig,
                "count": len(run),
                "start_ts": run[0][0],
                "end_ts": run[-1][0],
                "duration_ms": (_ts_to_ms(run[-1][0]) or first_ms) - first_ms,
                "breakout_tool": breakout[1] if breakout else None,
                "breakout_signature": breakout[2] if breakout else None,
            })
            i = j
        else:
            i += 1
    return loops


def detect_stuck_loops(rng: Range) -> list[dict[str, Any]]:
    """One pattern per (tool, signature-shape) that recurred across sessions."""
    start_iso_utc, _ = _range_start_iso(rng)

    conn = connect()
    init_schema(conn)
    sessions = conn.execute(
        """SELECT session_id, project, file_path
             FROM sessions
            WHERE started_at >= ? AND file_path IS NOT NULL
            ORDER BY started_at DESC""",
        (start_iso_utc,),
    ).fetchall()
    conn.close()

    all_loops: list[dict[str, Any]] = []
    for s in sessions:
        fp = Path(s["file_path"])
        if not fp.exists():
            continue
        all_loops.extend(_scan_session_loops(fp, s["session_id"], s["project"]))

    # Cluster by (tool, signature). The signature is already arg-shape-aware
    # (same file path, same Bash-cmd-word, …) so identical signatures across
    # sessions mean the same recurring problem.
    by_sig: dict[tuple[str, str], list[dict[str, Any]]] = defaultdict(list)
    for L in all_loops:
        by_sig[(L["tool"], L["signature"])].append(L)

    patterns: list[dict[str, Any]] = []
    days_in_range = {"7d": 7, "30d": 30, "all": 90}[rng]
    for (tool, sig), loops in by_sig.items():
        # Bar: ≥2 sessions AND ≥3 loop instances OR ≥10 cumulative repeats.
        # Single-instance loops are noise; cross-session recurrence is the
        # signal. Same goes for "TaskCreate" loops where the signature is
        # just the tool name with no arg shape — common but uninformative.
        sessions_seen = {L["session_id"] for L in loops}
        total_count = sum(L["count"] for L in loops)
        if len(sessions_seen) < 2:
            continue
        if len(loops) < 3 and total_count < 10:
            continue
        # Skip patterns whose signature is bare tool-name (no arg shape) —
        # they don't tell the user *which* file/command was looped.
        if sig == tool and len(loops) < 4:
            continue
        total_ms = sum(L["duration_ms"] for L in loops)
        avg_count = total_count / len(loops)

        breakouts: Counter[str] = Counter(
            L["breakout_tool"] for L in loops if L["breakout_tool"]
        )
        top_breakouts = breakouts.most_common(3)
        breakout_hint = top_breakouts[0][0] if top_breakouts else None

        confidence = min(
            0.95,
            0.4
            + 0.05 * min(len(loops), 8)
            + 0.05 * min(len(sessions_seen), 6)
            + 0.02 * min(int(avg_count), 8),
        )
        ev_sorted = sorted(loops, key=lambda x: -x["count"])[:8]
        evidence = [{
            "session_id": L["session_id"],
            "ts": L["start_ts"],
            "summary": (
                f"{L['count']}× {L['tool']} on {sig} over"
                f" {(L['duration_ms']/1000):.1f}s · "
                f"broke out via {L['breakout_tool'] or '(end of session)'}"
            ),
            "detail": {
                "tool": L["tool"],
                "signature": L["signature"],
                "count": L["count"],
                "duration_ms": L["duration_ms"],
                "start_ts": L["start_ts"],
                "end_ts": L["end_ts"],
                "breakout_tool": L["breakout_tool"],
                "project": L["project"],
            },
        } for L in ev_sorted]

        # Time impact: estimate 6s wasted per repeat call beyond the third.
        wasted_seconds = sum(max(0, L["count"] - 2) * 6 for L in loops)
        wasted_minutes = wasted_seconds / 60.0
        monthly_minutes = (wasted_minutes / max(days_in_range, 1)) * 30

        pattern_id = _stable_id("stuck_loop", tool, sig)

        confidence_factors = [
            f"{len(loops)} loop instances",
            f"{len(sessions_seen)} affected sessions",
            f"{int(avg_count)} avg repetitions per loop",
            f"breakout: {breakout_hint or '(no clear pattern)'}",
        ]

        # Memory-node payload — append to the project's MEMORY.md as a
        # locked feedback rule that names the loop signature.
        memory_content = (
            f"When `{tool}` on `{sig}` fires 3 times in a row inside 10 min,"
            f" stop and try a different angle. In observed history, the move"
            f" that successfully broke this loop was"
            f" `{breakout_hint or 'reading a wider region first'}`"
            f" — promote it to the *first* attempt next time.\n\n"
            f"Signature: `{sig}`  \n"
            f"Observed: {len(loops)} times across {len(sessions_seen)} sessions.\n"
        )

        patterns.append({
            "id": pattern_id,
            "kind": "stuck_loop",
            "title": f"{tool} loops on `{sig}` ({len(loops)} times)",
            "detected_at": datetime.now(timezone.utc).isoformat(),
            "confidence": round(confidence, 3),
            "confidence_factors": confidence_factors,
            "impact": {
                "kind": "time",
                "estimate": round(wasted_minutes, 2),
                "horizon": "historical",
                "counterfactual": (
                    f"Breaking out at the third repetition would have saved"
                    f" ~{wasted_minutes:.1f} min over {days_in_range} days."
                    f" Forward projection: ~{monthly_minutes:.1f} min / 30-day window."
                ),
            },
            "evidence": evidence,
            "recommended_action": {
                "kind": "memory",
                "label": f"Save loop-breakout rule for {tool}",
                "description": (
                    f"Persists the loop signature + observed breakout move into"
                    f" project memory so future Claude sessions try"
                    f" `{breakout_hint or 'a different tool'}` first."
                ),
                "payload": {
                    "type": "feedback",
                    "name": f"loop-breakout-{tool.lower()}-{sig.replace(':','-').replace('/','-')[:40]}",
                    "description": f"Loop-breakout rule: {tool} on {sig}",
                    "content": memory_content,
                    "pattern_id": pattern_id,
                },
            },
            "_breakouts": [{"tool": t, "count": c} for t, c in top_breakouts],
            "_sort_impact": wasted_minutes,
        })
    return patterns


# ---------------------------------------------------------------------------
# Detector 3 — skill emergence
# ---------------------------------------------------------------------------
#
# A tool n-gram (length 3-6) that fires 10+ times across 2+ sessions on
# similar arg shapes is a candidate skill — a one-command shortcut the user
# is unconsciously hand-rolling. We propose creating a skill markdown that
# bakes the sequence in.

def _emit_ngrams(
    seq: list[tuple[str, str, str, str]], n: int,
) -> Iterable[tuple[tuple[str, ...], list[str], str, list[str]]]:
    """Yield (n-gram-of-tool-names, arg-signatures, start-ts, args-previews).

    The start-timestamp is the ts of the first tool in the n-gram window,
    used downstream to plot per-day firing histograms. The args-previews
    list carries one human-readable preview per slot — used to render real
    examples on the SkillEmergenceView.
    """
    if len(seq) < n:
        return
    for i in range(len(seq) - n + 1):
        window = seq[i:i + n]
        names = tuple(t for t, _, _, _ in window)
        sigs = [s for _, s, _, _ in window]
        previews = [p for _, _, _, p in window]
        ts = window[0][2]
        yield names, sigs, ts, previews


def detect_skill_emergence(rng: Range) -> list[dict[str, Any]]:
    """Frequent tool n-grams (n=3..5) → candidate skill payloads."""
    start_iso_utc, _ = _range_start_iso(rng)

    conn = connect()
    init_schema(conn)
    sessions = conn.execute(
        """SELECT session_id, project, file_path
             FROM sessions
            WHERE started_at >= ? AND file_path IS NOT NULL""",
        (start_iso_utc,),
    ).fetchall()

    # Pull tool_use sequences per session — but enrich with arg shapes by
    # streaming the JSONL only once per file. Each entry is
    # (tool_name, arg_signature, timestamp_iso, args_preview). The ts is
    # needed to plot the temporal-density histogram; the args_preview lets
    # the frontend show actual commands the user ran rather than abstract
    # arg-shape buckets.
    per_session_seqs: dict[str, list[tuple[str, str, str, str]]] = {}
    session_to_project: dict[str, str | None] = {}
    for s in sessions:
        fp = Path(s["file_path"])
        if not fp.exists():
            continue
        session_to_project[s["session_id"]] = s["project"]
        seq: list[tuple[str, str, str, str]] = []
        try:
            with fp.open("r", encoding="utf-8", errors="replace") as f:
                for line in f:
                    line = line.strip()
                    if not line:
                        continue
                    try:
                        rec = json.loads(line)
                    except json.JSONDecodeError:
                        continue
                    if rec.get("type") != "assistant":
                        continue
                    ts = rec.get("timestamp") or ""
                    msg = rec.get("message") or {}
                    content = msg.get("content")
                    if not isinstance(content, list):
                        continue
                    for block in content:
                        if not isinstance(block, dict) or block.get("type") != "tool_use":
                            continue
                        tn = block.get("name") or "unknown"
                        raw_input = block.get("input") or {}
                        try:
                            sig = _arg_signature(tn, json.dumps(raw_input))
                        except (TypeError, ValueError):
                            sig = tn
                        preview = _args_preview(tn, raw_input)
                        seq.append((tn, sig, ts, preview))
        except OSError:
            continue
        if seq:
            per_session_seqs[s["session_id"]] = seq

    conn.close()

    # Mine n-grams of length 3..5 (length 6 explodes combinatorially).
    ngram_counts: Counter[tuple[str, ...]] = Counter()
    ngram_sessions: dict[tuple[str, ...], set[str]] = defaultdict(set)
    ngram_arg_examples: dict[tuple[str, ...], list[list[str]]] = defaultdict(list)
    # Every firing of an n-gram, keyed by the n-gram. Used downstream to
    # build a per-day histogram on the frontend; capped at 500 per pattern
    # via even-stride downsampling so the API payload stays bounded.
    ngram_firing_ts: dict[tuple[str, ...], list[str]] = defaultdict(list)
    # First 3 firings per n-gram with concrete args — what the user actually
    # typed. These ground the SkillEmergenceView in real session data so the
    # user immediately recognises the pattern instead of decoding arg-shape
    # buckets. We require ≥1 non-empty preview in the window before keeping
    # an example so we don't surface ("Bash", "Edit", "Edit") with three
    # blank pills.
    ngram_examples: dict[tuple[str, ...], list[dict[str, Any]]] = defaultdict(list)

    for sid, seq in per_session_seqs.items():
        for n in (3, 4, 5):
            for names, sigs, ts, previews in _emit_ngrams(seq, n):
                ngram_counts[names] += 1
                ngram_sessions[names].add(sid)
                if len(ngram_arg_examples[names]) < 5:
                    ngram_arg_examples[names].append(sigs)
                if ts:
                    ngram_firing_ts[names].append(ts)
                if (
                    len(ngram_examples[names]) < 3
                    and any(p for p in previews)
                ):
                    ngram_examples[names].append({
                        "session_id": sid,
                        "ts": ts,
                        "calls": [
                            {"tool_name": tn, "args_preview": p}
                            for tn, p in zip(names, previews)
                        ],
                    })

    patterns: list[dict[str, Any]] = []
    days_in_range = {"7d": 7, "30d": 30, "all": 90}[rng]

    # Filter: ≥10 occurrences, ≥2 sessions, not all-same-tool (Read→Read→Read
    # is a loop, not a skill — we already cover that in detector 2).
    for names, count in ngram_counts.most_common(60):
        if count < 10:
            break
        sess_n = len(ngram_sessions[names])
        if sess_n < 2:
            continue
        if len(set(names)) == 1:
            continue
        # Skip n-grams where one tool dominates ≥75% of slots — that's a
        # loop (covered by detector 2), not a multi-step skill.
        most_common_tool = Counter(names).most_common(1)[0][1]
        if most_common_tool / len(names) >= 0.75:
            continue
        # Prefer longer n-grams when they meet threshold — avoids surfacing
        # the trivial trigram inside an existing 5-gram.
        is_subsumed = any(
            len(other) > len(names) and ngram_counts[other] >= count * 0.6
            and "".join(names) in "".join(other)
            for other in ngram_counts
        )
        if is_subsumed:
            continue

        sessions_for_pattern = list(ngram_sessions[names])[:8]
        # Time savings: 30s shaved per execution if this becomes a skill.
        seconds_saved = count * 30
        minutes_saved = seconds_saved / 60.0
        monthly_minutes = (minutes_saved / max(days_in_range, 1)) * 30

        confidence = min(
            0.95,
            0.40
            + 0.05 * min(sess_n, 8)
            + 0.0025 * count
            + 0.04 * (len(names) - 3),
        )

        pattern_id = _stable_id("skill_emergence", *names)

        examples = ngram_arg_examples[names][:5]
        # Cap firing timestamps at 500 via even-stride downsampling so the
        # payload stays bounded for popular n-grams (the temporal-density
        # histogram only needs day-level resolution anyway).
        all_ts = ngram_firing_ts[names]
        firing_ts: list[str]
        if len(all_ts) <= 500:
            firing_ts = list(all_ts)
        else:
            stride = len(all_ts) / 500.0
            firing_ts = [all_ts[int(i * stride)] for i in range(500)]
        example_firings = ngram_examples[names]
        evidence = []
        for sid, sigs in zip(sessions_for_pattern, examples + [[]] * 5):
            evidence.append({
                "session_id": sid,
                "ts": "",   # n-gram positions are not single-ts events
                "summary": " → ".join(names),
                "detail": {
                    "ngram": list(names),
                    "arg_shapes": sigs,
                    "project": session_to_project.get(sid),
                    "firing_timestamps": firing_ts,
                    "example_firings": example_firings,
                },
            })

        # Build a skill markdown body — frontmatter + when-to-use + tools.
        skill_body = (
            f"# {' → '.join(names)}\n\n"
            f"## When to use\n"
            f"You hand-rolled this {len(names)}-step sequence {count} times across"
            f" {sess_n} sessions. When you notice yourself starting with"
            f" `{names[0]}` followed by `{names[1]}`, invoke this skill instead.\n\n"
            f"## Steps\n"
            + "\n".join(
                f"{i+1}. **{tn}** — typical args: `{examples[0][i] if examples and i < len(examples[0]) else tn}`"
                for i, tn in enumerate(names)
            )
            + "\n\n## Outcome\n"
            f"Skips ~{int(seconds_saved/count*1)}s of orchestration overhead per invocation"
            f" by collapsing the n-gram into a single skill call.\n"
        )
        skill_name = "-".join(t.lower() for t in names)[:60]
        # `description` is the SKILL.md frontmatter trigger Claude reads at
        # discovery time to decide whether to invoke the skill on the
        # current task. It MUST be condition-shaped ("Use when …") — not
        # pedigree metadata. The previous copy ("Auto-extracted from N
        # occurrences across S sessions: A → B → C") never matched any
        # task signature, so the skill never fired. Generating a real
        # trigger from the n-gram: name the first two tools as the entry
        # signal Claude can pattern-match on, and call out the outcome.
        first_two = " then ".join(f"`{t}`" for t in names[:2])
        skill_description = (
            f"Use when the user's next steps look like {first_two} —"
            f" this skill collapses the {len(names)}-step "
            f"{' → '.join(names)} sequence into one invocation"
            f" (observed {count} hand-rolled times in past sessions)."
        )

        confidence_factors = [
            f"{count} sequence occurrences",
            f"{sess_n} sessions show the pattern",
            f"length {len(names)}",
            f"avg {(count/sess_n):.1f} per session",
        ]

        patterns.append({
            "id": pattern_id,
            "kind": "skill_emergence",
            "title": f"{' → '.join(names)} (×{count})",
            "detected_at": datetime.now(timezone.utc).isoformat(),
            "confidence": round(confidence, 3),
            "confidence_factors": confidence_factors,
            "impact": {
                "kind": "time",
                "estimate": round(minutes_saved, 2),
                "horizon": "historical",
                "counterfactual": (
                    f"Sealing as a skill would save ~30s per execution × {count}"
                    f" = ~{minutes_saved:.1f} min over {days_in_range} days,"
                    f" projected to ~{monthly_minutes:.1f} min / 30-day window."
                ),
            },
            "evidence": evidence,
            "recommended_action": {
                "kind": "skill",
                "label": f"Seal `{'-'.join(names)}` as a skill",
                "description": (
                    f"Creates ~/.claude/skills/{skill_name}.md with the {len(names)}-step"
                    f" recipe so future invocations are one command instead of"
                    f" {count} hand-rolled sequences."
                ),
                "payload": {
                    "name": skill_name,
                    "description": skill_description,
                    "content": skill_body,
                    "overwrite": False,
                    "pattern_id": pattern_id,
                },
            },
            "_ngram": list(names),
            "_count": count,
            "_sort_impact": minutes_saved,
        })
        if len(patterns) >= 8:
            break
    return patterns


# ---------------------------------------------------------------------------
# Detector — instruction_decay
# ---------------------------------------------------------------------------
#
# Reads from `instruction_decay_reports` (populated by the LLM-as-judge
# in scripts/instruction_decay.py). No new LLM calls here — this is a
# pure DB read that converts cached decay reports into PatternIntelligence
# rows for the PatternsBriefing surface.
#
# Filter: severity in ('moderate', 'severe') — `mild` decay is recorded
# but doesn't earn a card; `none` is the clean-marker stub. Only the
# notable cases bubble up.

def detect_instruction_decay(rng: Range, runtime: str) -> list[dict[str, Any]]:
    """Surface cached LLM-as-judge instruction-decay reports as patterns."""
    from db import connect, init_schema  # local import — keeps cold-start fast

    cutoff = _range_to_cutoff(rng)

    conn = connect()
    init_schema(conn)
    # The reports table is created lazily by instruction_decay.ensure_table.
    # If the analyzer has never run, no rows; we just return [] silently.
    try:
        rows = conn.execute(
            """SELECT r.session_id, r.runtime, r.generated_at, r.severity,
                      r.payload_json, r.cost_usd, r.input_tokens, r.output_tokens,
                      s.duration_ms, s.project, s.cwd
                 FROM instruction_decay_reports r
                 LEFT JOIN sessions s
                   ON s.session_id = r.session_id AND s.runtime = r.runtime
                WHERE r.runtime = ?
                  AND r.severity IN ('moderate', 'severe')
                  AND r.generated_at >= ?
                ORDER BY r.generated_at DESC""",
            (runtime, cutoff),
        ).fetchall()
    except Exception:
        # Table doesn't exist yet — analyzer hasn't run.
        conn.close()
        return []
    conn.close()

    out: list[dict[str, Any]] = []
    for r in rows:
        try:
            payload = json.loads(r["payload_json"])
        except Exception:
            continue

        tasks         = payload.get("tasks") or []
        skipped_tasks = [t for t in tasks if not t.get("completed")]
        silent_drops  = payload.get("silent_drops") or []
        violations    = payload.get("violated_rules") or []
        severity      = (r["severity"] or "none").lower()

        # Confidence: severe → 0.85, moderate → 0.70 (per spec §4.1).
        confidence = 0.85 if severity == "severe" else 0.70

        # "Time" impact estimate: session duration is the upper bound on
        # wasted effort if the user has to redo dropped work. Cheap proxy.
        duration_min = round((r["duration_ms"] or 0) / 60_000, 1)

        evidence: list[dict[str, Any]] = []
        for t in skipped_tasks[:5]:
            evidence.append({
                "kind":       "task",
                "ts":         r["generated_at"],
                "session_id": r["session_id"],
                "summary":    f"Skipped: {t.get('task', '')[:120]}",
                "detail":     {
                    "task":               t.get("task"),
                    "user_prompt_excerpt": t.get("user_prompt_excerpt"),
                    "user_prompt_turn":    t.get("user_prompt_turn"),
                    "agent_claimed":       t.get("agent_claimed_complete"),
                    "evidence":            t.get("evidence"),
                },
            })
        for d in silent_drops[:5]:
            evidence.append({
                "kind":       "silent_drop",
                "ts":         r["generated_at"],
                "session_id": r["session_id"],
                "summary":    f"Silent drop: {d.get('agent_claim', '')[:120]}",
                "detail":     d,
            })
        for v in violations[:5]:
            evidence.append({
                "kind":       "rule_violation",
                "ts":         r["generated_at"],
                "session_id": r["session_id"],
                "summary":    f"Rule violated: {v.get('rule', '')[:120]}",
                "detail":     v,
            })

        title = payload.get("decay_summary") or f"Decay detected — {len(skipped_tasks)} skipped, {len(silent_drops)} drops"

        out.append({
            "id":           f"decay:{r['session_id']}",
            "kind":         "instruction_decay",
            "title":        title[:280],
            "occurrences":  len(skipped_tasks) + len(silent_drops) + len(violations),
            "detected_at":  r["generated_at"],
            "confidence":   confidence,
            "confidence_factors": [
                f"{len(skipped_tasks)} task(s) unmatched by tool calls",
                f"{len(silent_drops)} silent drop(s)",
                f"{len(violations)} rule violation(s)",
                f"session ran {duration_min} min" if duration_min else "session metadata unavailable",
            ],
            "impact": {
                "kind":     "time",  # wasted effort as time
                "estimate": duration_min if severity == "severe" else duration_min * 0.5,
                "horizon":  "per_session",
            },
            "evidence": evidence,
            "recommended_action": {
                "kind":  "review",
                "label": "Open session for review",
                "target_session_id": r["session_id"],
                # Carry the project so the breadcrumb in PatternDetailPage
                # can show context without a follow-up fetch.
                "project": r["project"],
            },
            # Per-runtime extras live nested in payload — UI reads them
            # directly. Surface only the headline fields here.
            "_payload": payload,  # _-prefixed; stripped by the aggregator
        })
    return out


def _range_to_cutoff(rng: Range) -> str:
    """Map a Range string to an ISO-8601 cutoff. Mirrors the windows
    cache_bust / stuck_loops use, so all detectors share the same scope."""
    now = datetime.now(timezone.utc)
    days = {"7d": 7, "30d": 30, "all": 365}.get(rng, 30)
    return (now - timedelta(days=days)).isoformat()


# ---------------------------------------------------------------------------
# Aggregator + cache
# ---------------------------------------------------------------------------

# Cache key includes runtime so workspace switches don't re-use the wrong
# runtime's patterns. Each entry is keyed by `f"{rng}:{runtime}"`.
_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}
_CACHE_TTL_S = 5 * 60


def all_patterns(rng: Range, runtime: str | None = None) -> dict[str, Any]:
    """Run all detectors, sort by impact, summarise. Cached for 5 min.

    `runtime` param: detectors that scope by runtime (instruction_decay)
    consume it. The cache_bust / stuck_loop / skill_emergence detectors
    don't currently runtime-scope (they walk the live JSONL globs which
    are inherently per-runtime via the adapter registry); they'll
    naturally see only the active runtime's data when MC is filtered."""
    now = time.monotonic()
    cache_key = f"{rng}:{runtime or '*'}"
    cached = _CACHE.get(cache_key)
    if cached and now - cached[0] < _CACHE_TTL_S:
        return cached[1]

    cb = detect_cache_bust(rng)
    sl = detect_stuck_loops(rng)
    se = detect_skill_emergence(rng)
    decay = detect_instruction_decay(rng, runtime) if runtime else []

    # Sort by impact descending. Cost in $, time in min — normalise so a
    # $10 finding ranks ahead of a 1-min finding. Scale: 1 USD ≈ 5 min equiv.
    def _score(p: dict[str, Any]) -> float:
        kind = p["impact"]["kind"]
        e = p["impact"]["estimate"]
        if kind == "cost":
            return e * 5.0
        if kind == "time":
            return e
        return e

    merged = sorted([*cb, *sl, *se, *decay], key=_score, reverse=True)

    # Strip private fields the API shouldn't expose.
    for p in merged:
        for k in list(p.keys()):
            if k.startswith("_"):
                p.pop(k, None)

    total_cost = sum(p["impact"]["estimate"] for p in merged if p["impact"]["kind"] == "cost")
    total_time = sum(p["impact"]["estimate"] for p in merged if p["impact"]["kind"] == "time")
    total_errors = sum(p["impact"]["estimate"] for p in merged if p["impact"]["kind"] == "errors")

    by_kind = Counter(p["kind"] for p in merged)

    out = {
        "range": rng,
        "detected_at": datetime.now(timezone.utc).isoformat(),
        "patterns": merged,
        "summary": {
            "total_patterns": len(merged),
            "by_kind": {k: by_kind.get(k, 0) for k in ("cache_bust", "stuck_loop", "skill_emergence", "instruction_decay")},
            "total_potential_impact": {
                "cost_usd": round(total_cost, 4),
                "time_minutes": round(total_time, 2),
                "errors": int(total_errors),
            },
        },
    }
    _CACHE[cache_key] = (now, out)
    return out


def invalidate_cache() -> None:
    """Allow callers (action endpoints) to nuke the cache after a write."""
    _CACHE.clear()
