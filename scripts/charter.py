# scripts/charter.py
"""Charter hub — YAML loader + leverage-scoring + state aggregation."""
from __future__ import annotations

import os
import yaml
from pathlib import Path
from typing import Any
import sqlite3
from datetime import datetime, timedelta

HOME = Path(os.path.expanduser("~"))
DNA = HOME / "dna"

# Repo root — the directory containing scripts/, config/, etc. Computed
# from this file's location so the loader works regardless of the
# server's CWD (older path was bare `Path("docs/...")` relative to CWD,
# which broke when the server launched from anywhere but repo root).
REPO_ROOT = Path(__file__).resolve().parent.parent

# Doctrine YAML lookup order — first match wins:
#
#   1. ~/.mission-control/charter/harness-doctrine-map.yml — user's
#      personal override; lives alongside the user data dir, gitignored
#      by virtue of being outside the repo. Use this for permanent
#      customizations the user doesn't want overwritten by repo updates.
#
#   2. <repo>/docs/harness engineering/harness-doctrine-map.yml — legacy
#      path. Pre-2026-05-08 the only doctrine location. Kept as a
#      fallback so existing installs (yours) keep working without manual
#      migration. New users / fresh checkouts won't have anything here.
#
#   3. <repo>/config/charter/harness-doctrine-map.yml — committed default.
#      The 12 primitives synthesised from OpenAI Codex / Anthropic /
#      Fowler / personal harness charter. Ships in git so a fresh
#      checkout has a populated dashboard out-of-the-box. This is the
#      "factory default" everyone gets.
USER_DOCTRINE_YAML  = HOME / ".mission-control" / "charter" / "harness-doctrine-map.yml"
LEGACY_DOCTRINE_YAML = REPO_ROOT / "docs" / "harness engineering" / "harness-doctrine-map.yml"
DEFAULT_DOCTRINE_YAML = REPO_ROOT / "config" / "charter" / "harness-doctrine-map.yml"

# Backward-compat alias — older code may still reference CHARTER_YAML.
CHARTER_YAML = DEFAULT_DOCTRINE_YAML


def load_doctrine_map() -> list[dict[str, Any]]:
    """Read the curated doctrine YAML; return primitives list.

    Three-tier fallback (user override → legacy → committed default).
    Returns [] only when ALL three locations are missing — which would
    mean the repo is broken (default file should always exist)."""
    for candidate in (USER_DOCTRINE_YAML, LEGACY_DOCTRINE_YAML, DEFAULT_DOCTRINE_YAML):
        if candidate.exists():
            data = yaml.safe_load(candidate.read_text())
            if data:
                return data.get("primitives") or []
    return []


def save_user_overrides(updates: list[dict[str, Any]]) -> int:
    """Apply user-edits to the doctrine map and write to the user override
    file. Bootstraps `~/.mission-control/charter/harness-doctrine-map.yml`
    from defaults on first call.

    `updates` is a list of partial primitive dicts; each MUST carry at
    least an `id` field. Recognized fields: priority_weight,
    effort_minutes, deployed (manual override of the auto-detected
    deployment status — sets a `deployed_override` field that
    is_deployed() respects).

    Returns the number of primitives modified.
    """
    if not updates:
        return 0
    USER_DOCTRINE_YAML.parent.mkdir(parents=True, exist_ok=True)
    # If the user override doesn't exist yet, bootstrap from the current
    # effective doctrine (whatever load_doctrine_map() returns — which is
    # legacy or default depending on what's present). This way, the user
    # override starts as a copy of what they were already seeing, not as
    # a sparse delta.
    if not USER_DOCTRINE_YAML.exists():
        primitives = load_doctrine_map()
    else:
        data = yaml.safe_load(USER_DOCTRINE_YAML.read_text()) or {}
        primitives = data.get("primitives") or []

    by_id = {p.get("id"): p for p in primitives if p.get("id")}
    modified = 0
    for upd in updates:
        pid = upd.get("id")
        if not pid or pid not in by_id:
            continue
        p = by_id[pid]
        # Only write the editable fields back. The rest of the primitive
        # (action template, charter address, references, etc.) is curated
        # doctrine and not user-tunable.
        if "priority_weight" in upd:
            p["priority_weight"] = float(upd["priority_weight"])
        if "effort_minutes" in upd:
            p["effort_minutes"] = int(upd["effort_minutes"])
        if "deployed_override" in upd:
            # Manual override of the auto-detected deployment status.
            # null/None clears the override (back to filesystem-detected).
            v = upd["deployed_override"]
            if v is None:
                p.pop("deployed_override", None)
            else:
                p["deployed_override"] = bool(v)
        modified += 1

    USER_DOCTRINE_YAML.write_text(
        yaml.safe_dump({"primitives": primitives}, sort_keys=False, allow_unicode=True),
        encoding="utf-8",
    )
    return modified


def reset_user_overrides() -> bool:
    """Delete the user override file so the loader falls through to
    defaults. Returns True if a file was deleted; False if there was
    nothing to reset."""
    if USER_DOCTRINE_YAML.exists():
        USER_DOCTRINE_YAML.unlink()
        return True
    return False


def is_deployed(primitive: dict[str, Any]) -> bool:
    """Scan ~/.claude/ for the install path matching this primitive.

    Respects user override: if `deployed_override` is set on the
    primitive (via the in-UI editor), it wins over the filesystem
    check. Lets the user mark a primitive as deployed/not-deployed
    manually when the path-existence proxy is wrong (e.g. the file
    exists but is a stale stub; or the primitive is deployed via a
    mechanism other than file-write)."""
    if "deployed_override" in primitive:
        return bool(primitive["deployed_override"])
    payload = primitive.get("action", {}).get("payload_template", {})
    raw_path = payload.get("path")
    if not raw_path:
        return False
    expanded = Path(os.path.expanduser(raw_path))
    return expanded.exists()


def pain_count(primitive: dict[str, Any], conn: sqlite3.Connection, days: int = 7) -> int:
    """Count detected pattern fires in the last N days for this primitive.

    Patterns is YAML-controlled — placeholders are static `?`s, values bound.
    Returns 0 when detected_patterns table doesn't exist yet (pre-Phase-3 deploys).
    """
    patterns = primitive.get("patterns") or []
    if not patterns:
        return 0
    placeholders = ",".join("?" for _ in patterns)
    since = (datetime.now() - timedelta(days=days)).isoformat()
    try:
        row = conn.execute(
            f"""
            SELECT COUNT(*) AS n
            FROM detected_patterns
            WHERE pattern_id IN ({placeholders})
              AND created_at >= ?
            """,
            (*patterns, since),
        ).fetchone()
    except sqlite3.OperationalError:
        return 0
    return row["n"] if row else 0


def compute_state(conn: sqlite3.Connection, runtime: str | None = None) -> dict[str, Any]:
    """Compute the full Charter state — primitives × deployed × pain × leverage.

    `runtime` (optional) filters primitives by their declared `runtimes:`
    YAML field. A primitive that declares `runtimes: [claude_code]` only
    surfaces when `runtime == 'claude_code'`. Primitives without a
    `runtimes` field are runtime-agnostic and surface for every runtime.
    """
    primitives = load_doctrine_map()
    if runtime:
        primitives = [
            p for p in primitives
            if not p.get("runtimes") or runtime in p.get("runtimes", [])
        ]
    if not primitives:
        return {"primitives": [], "hero": [], "matrix": _empty_matrix(), "summary": _empty_summary()}

    enriched: list[dict[str, Any]] = []
    pain_counts: list[int] = []
    for p in primitives:
        deployed = is_deployed(p)
        pain = pain_count(p, conn)
        pain_counts.append(pain)
        enriched.append({**p, "deployed": deployed, "pain": pain})

    total_pain = sum(pain_counts)
    max_pain = max(pain_counts) if pain_counts else 1
    if max_pain == 0:
        max_pain = 1

    # Leverage formula has two regimes:
    #   * Detector evidence exists (total_pain > 0) — blend observed pain
    #     with the curator's stated priority_weight, scaled by effort.
    #     Primitives whose patterns are firing rise above quiet ones.
    #   * No detector evidence yet (total_pain == 0) — fall back to the
    #     curator's priority_weight alone. The Investment backlog still
    #     populates, ranked by the doctrine YAML's stated priorities.
    #     Once detected_patterns is populated by the intelligence pipeline,
    #     this branch goes dormant and pain-driven ranking takes over.
    has_pain_evidence = total_pain > 0
    for e in enriched:
        e["pain_norm"] = e["pain"] / max_pain
        effort_norm = max(e.get("effort_minutes", 30), 10) / 60.0  # hours, min 1/6
        if has_pain_evidence:
            e["leverage"] = (e["pain_norm"] * e.get("priority_weight", 1.0)) / effort_norm
        else:
            e["leverage"] = e.get("priority_weight", 1.0) / effort_norm

    # Priority tier — only over GAP primitives (deployed=False)
    gaps = [e for e in enriched if not e["deployed"]]
    gaps.sort(key=lambda x: x["leverage"], reverse=True)

    if gaps:
        leverages = [g["leverage"] for g in gaps]
        p95 = _percentile(leverages, 95)
        p75 = _percentile(leverages, 75)
        p50 = _percentile(leverages, 50)
    else:
        p95 = p75 = p50 = 0.0

    for e in enriched:
        if e["deployed"]:
            e["tier"] = "deployed"
        elif e["leverage"] <= 0:
            # Zero-leverage gaps don't deserve a priority bump even when p95 collapses to 0.
            e["tier"] = "monitor"
        elif e["leverage"] >= p95:
            e["tier"] = "priority"
        elif e["leverage"] >= p75:
            e["tier"] = "candidate"
        elif e["leverage"] >= p50:
            e["tier"] = "consider"
        else:
            e["tier"] = "monitor"

    # Hero = top-3 most-leveraged gaps (regardless of tier). The tier
    # classification above (priority/candidate/consider/monitor) still
    # drives the full doctrine matrix view, but Investment backlog on
    # Overview always surfaces 3 actionable cards as long as at least 3
    # gaps exist. The previous filter-by-priority-tier semantics caused
    # Investment backlog to show 0–1 cards when leverages didn't cross
    # the p95 threshold — useful for signal-purity but bad for getting
    # the user a concrete next step.
    hero = list(gaps[:3])

    return {
        "primitives": enriched,
        "hero": hero,
        "matrix": _build_matrix(enriched),
        "summary": _build_summary(enriched, hero),
    }


def _build_matrix(primitives: list[dict[str, Any]]) -> dict[str, Any]:
    """Group primitives by (component, control_type) and (component, extension_tier)."""
    components = ["agent-loop", "tools", "permissions", "context", "extensibility", "persistence", "sub-agents"]
    control_types = ["guide", "sensor", "action", "audit"]
    extension_tiers = ["hook", "skill", "plugin", "mcp", "agent", "claude-md", "command"]

    def cell(comp: str, axis_name: str, axis_val: str) -> dict[str, Any]:
        members = [p for p in primitives if p["component"] == comp and p.get(axis_name) == axis_val]
        deployed_count = sum(1 for m in members if m["deployed"])
        gap_count = sum(1 for m in members if not m["deployed"])
        active_pain = max((m["pain_norm"] for m in members), default=0.0)
        tiers = [m["tier"] for m in members]
        # Cell tier ladder: a fully-deployed cell reads as solved; otherwise pick
        # the worst (highest-priority) gap tier present.
        if members and gap_count == 0:
            cell_tier = "deployed"
        elif "priority" in tiers:
            cell_tier = "priority"
        elif "candidate" in tiers:
            cell_tier = "candidate"
        elif "consider" in tiers:
            cell_tier = "consider"
        else:
            cell_tier = "monitor"
        return {
            "deployed": deployed_count,
            "gap": gap_count,
            "active_pain": active_pain,
            "tier": cell_tier,
            "primitive_ids": [m["id"] for m in members],
        }

    return {
        "components": components,
        "control_types": control_types,
        "extension_tiers": extension_tiers,
        "by_control_type": {
            comp: {ct: cell(comp, "control_type", ct) for ct in control_types}
            for comp in components
        },
        "by_extension_tier": {
            comp: {et: cell(comp, "extension_tier", et) for et in extension_tiers}
            for comp in components
        },
    }


def _build_summary(primitives: list[dict[str, Any]], hero: list[dict[str, Any]]) -> dict[str, int]:
    deployed = sum(1 for p in primitives if p["deployed"])
    total = len(primitives)
    active_pain_cells = sum(1 for p in primitives if p["pain_norm"] > 0.1)
    return {
        "deployed": deployed,
        "total": total,
        "active_pain_cells": active_pain_cells,
        "priority_count": len(hero),
        "primitives_mapped": total,
    }


def _empty_matrix() -> dict[str, Any]:
    return {"components": [], "control_types": [], "extension_tiers": [],
            "by_control_type": {}, "by_extension_tier": {}}


def _empty_summary() -> dict[str, int]:
    return {"deployed": 0, "total": 0, "active_pain_cells": 0, "priority_count": 0, "primitives_mapped": 0}


def _percentile(xs: list[float], p: int) -> float:
    if not xs:
        return 0.0
    s = sorted(xs)
    k = (len(s) - 1) * p / 100
    f = int(k)
    c = min(f + 1, len(s) - 1)
    return s[f] if f == c else s[f] + (s[c] - s[f]) * (k - f)


def cell_detail(conn: sqlite3.Connection, component: str, lens: str, axis_val: str, runtime: str | None = None) -> dict[str, Any]:
    """Detail for a single matrix cell — investments + deployed + doctrine refs + 30d pain trend.

    Performance note: this re-runs full `compute_state` (filesystem stat per
    primitive + per-primitive pain SQL). At ~12 primitives this is fine; if the
    YAML grows past ~50, memoize the state per-request or share a cache key.

    `runtime` is forwarded to `compute_state` so the cell only includes
    primitives whose `runtimes:` field admits the active runtime.
    """
    if lens not in ("control_types", "extension_tiers"):
        raise ValueError(f"unknown lens: {lens!r}")
    state = compute_state(conn, runtime)
    axis_field = "control_type" if lens == "control_types" else "extension_tier"
    members = [p for p in state["primitives"]
               if p["component"] == component and p.get(axis_field) == axis_val]
    investments = sorted([m for m in members if not m["deployed"]],
                         key=lambda x: x["leverage"], reverse=True)
    deployed = [m for m in members if m["deployed"]]

    # 30-day pain trend — sum across all member patterns per day
    patterns = sorted({pid for m in members for pid in m.get("patterns", [])})
    if patterns:
        placeholders = ",".join("?" for _ in patterns)
        try:
            rows = conn.execute(f"""
                SELECT DATE(created_at, 'localtime') AS d, COUNT(*) AS n
                FROM detected_patterns
                WHERE pattern_id IN ({placeholders})
                  AND created_at >= datetime('now', '-30 days', 'localtime')
                GROUP BY d
                ORDER BY d
            """, patterns).fetchall()
            trend = [{"date": r["d"], "count": r["n"]} for r in rows]
        except sqlite3.OperationalError:
            trend = []
    else:
        trend = []

    chips = [m["id"] for m in members]

    deployed_rows: list[dict[str, Any]] = []
    for m in deployed:
        # Find the most-recent applied action for this primitive (by pattern_id).
        # `pattern_id` here is the primitive's `id` (matches what apply-flow logs).
        # Defensive try/except — actions_log may be missing or pre-Phase-3 schema
        # (no uninstalled_at column) in fresh checkouts.
        try:
            install_action = conn.execute(
                """
                SELECT id, applied_at, uninstalled_at
                FROM actions_log
                WHERE pattern_id = ? AND status IN ('applied', 'reverted')
                ORDER BY applied_at DESC LIMIT 1
                """,
                (m["id"],),
            ).fetchone()
        except sqlite3.OperationalError:
            install_action = None

        if install_action and not install_action["uninstalled_at"]:
            installed_at = install_action["applied_at"]
            pre, post = _pain_pre_post(conn, m, installed_at)
            outcome = _classify_outcome(pre, post)
            deployed_rows.append({
                "id": m["id"], "title": m["title"],
                "action_id": install_action["id"],
                "installed_at": installed_at,
                "pain_pre": pre, "pain_post": post,
                "outcome": outcome,
            })
        else:
            deployed_rows.append({
                "id": m["id"], "title": m["title"],
                "action_id": None, "installed_at": None,
                "pain_pre": 0, "pain_post": 0, "outcome": "unknown",
            })

    return {
        "component": component,
        "lens": lens,
        "axis_val": axis_val,
        "investments": investments[:5],
        "deployed": deployed_rows,
        "pain_trend": trend,
        "doctrine_chips": chips[:6],
        "summary": {
            "mapped": len(members),
            "deployed_count": len(deployed),
            "gap_count": len(investments),
            "peak_per_day": max((t["count"] for t in trend), default=0),
        },
    }


def _pain_pre_post(
    conn: sqlite3.Connection, primitive: dict[str, Any], installed_at: str
) -> tuple[int, int]:
    """Count pattern fires in 14d before vs 14d after install.

    Returns (0, 0) when the primitive has no patterns or `detected_patterns`
    is missing (pre-Phase-3 schema). Fires the same shape as `pain_count`.
    """
    patterns = primitive.get("patterns") or []
    if not patterns:
        return 0, 0
    placeholders = ",".join("?" for _ in patterns)
    try:
        pre_row = conn.execute(
            f"""
            SELECT COUNT(*) AS n FROM detected_patterns
            WHERE pattern_id IN ({placeholders})
              AND created_at >= datetime(?, '-14 days')
              AND created_at < ?
            """,
            (*patterns, installed_at, installed_at),
        ).fetchone()
        post_row = conn.execute(
            f"""
            SELECT COUNT(*) AS n FROM detected_patterns
            WHERE pattern_id IN ({placeholders})
              AND created_at >= ?
              AND created_at < datetime(?, '+14 days')
            """,
            (*patterns, installed_at, installed_at),
        ).fetchone()
    except sqlite3.OperationalError:
        return 0, 0
    return (pre_row["n"] if pre_row else 0, post_row["n"] if post_row else 0)


def _classify_outcome(pre: int, post: int) -> str:
    """Coarse classifier — 'effective' / 'neutral' / 'regression' / 'unknown'.

    30% bands chosen empirically: tighter than 50% (so genuine drift gets
    flagged) but loose enough to absorb week-to-week noise on small N.
    """
    if pre == 0 and post == 0:
        return "unknown"
    if post < pre * 0.7:
        return "effective"
    if post > pre * 1.3:
        return "regression"
    return "neutral"


def cell_deep(conn: sqlite3.Connection, component: str, lens: str, axis_val: str, runtime: str | None = None) -> dict[str, Any]:
    """Deep payload — same shape as cell_detail + related cells + action history.

    The `lens` arg is the axis VALUE (e.g. 'sensor' or 'hook'), not the lens
    kind. Backend infers kind from value so the URL stays compact (one
    parameter for the cell coordinate, not two). The deep payload extends the
    sheet payload with cross-cell context — same row + same column
    neighbours, plus a recent slice of actions_log entries scoped to the
    primitives that live in this cell.

    `runtime` forwards to compute_state / cell_detail for runtime-scoped
    primitive filtering — same contract as the cell_detail entry point.
    """
    lens_kind = "control_types" if axis_val in ("guide", "sensor", "action", "audit") else "extension_tiers"
    base = cell_detail(conn, component, lens_kind, axis_val, runtime)
    state = compute_state(conn, runtime)

    axis_field = "control_type" if lens_kind == "control_types" else "extension_tier"
    components = state["matrix"]["components"]
    cols = (state["matrix"]["control_types"] if lens_kind == "control_types"
            else state["matrix"]["extension_tiers"])

    row_data = state["matrix"][f"by_{axis_field}"][component]
    related_row = [{"axis_val": c, "tier": row_data[c]["tier"]}
                   for c in cols if c != axis_val]

    related_column = []
    for comp in components:
        if comp == component:
            continue
        comp_data = state["matrix"][f"by_{axis_field}"][comp]
        related_column.append({"component": comp, "tier": comp_data[axis_val]["tier"]})

    related = {"row": related_row, "column": related_column}

    # Actions whose primitive belongs in this cell — pattern_id matches the
    # primitive's id (apply-flow logs the primitive id as pattern_id).
    primitive_ids = row_data[axis_val]["primitive_ids"]
    history_rows: list[dict[str, Any]] = []
    if primitive_ids:
        placeholders = ",".join("?" for _ in primitive_ids)
        try:
            cur = conn.execute(f"""
                SELECT id, kind, target_path, status, applied_at, uninstalled_at, pattern_id
                FROM actions_log
                WHERE pattern_id IN ({placeholders})
                ORDER BY applied_at DESC
                LIMIT 20
            """, primitive_ids)
            history_rows = [dict(r) for r in cur.fetchall()]
        except sqlite3.OperationalError:
            history_rows = []

    return {**base, "related": related, "action_history": history_rows}


def compute_practice() -> dict[str, Any]:
    """Read the 5 substrate logs + technique-registry; compute scoreboard state."""
    return {
        "techniques":   _practice_techniques(),
        "reading":      _practice_jsonl(DNA / "reading-log.jsonl",       date_field="ts"),
        "shipped":      _practice_jsonl(DNA / "articles-shipped.jsonl",  date_field="ts"),
        "citations":    _practice_jsonl(DNA / "citations.jsonl",         date_field="ts"),
        "transmission": _practice_jsonl(DNA / "transmissions.jsonl",     date_field="ts"),
    }


def _practice_jsonl(path: Path, date_field: str = "ts") -> dict[str, Any]:
    """Parse an append-only JSONL log; return {count, last_ts, last_days_ago, entries[-20:]}."""
    if not path.exists():
        return {"count": 0, "last_ts": None, "last_days_ago": None, "entries": []}
    import json as _json
    entries: list[dict[str, Any]] = []
    last_ts: datetime | None = None
    for line in path.read_text().splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            row = _json.loads(line)
        except _json.JSONDecodeError:
            continue
        if "_schema" in row:
            continue
        ts = row.get(date_field)
        if ts:
            try:
                # Tolerate both "2026-05-02T10:30:00" and "2026-05-02T10:30:00+00:00"
                dt = datetime.fromisoformat(ts.replace("Z", "+00:00"))
                if last_ts is None or dt > last_ts:
                    last_ts = dt
            except ValueError:
                pass
        entries.append(row)
    if last_ts is None:
        days_ago = None
    else:
        # Compare in the same tz space — naive vs aware mismatch trips here, so coerce.
        now = datetime.now(last_ts.tzinfo) if last_ts.tzinfo else datetime.now()
        days_ago = (now - last_ts).days
    return {
        "count": len(entries),
        "last_ts": last_ts.isoformat() if last_ts else None,
        "last_days_ago": days_ago,
        "entries": entries[-20:],
    }


def _practice_techniques() -> dict[str, Any]:
    """Parse ~/dna/technique-registry.md — count adopted vs candidate vs null-result."""
    reg = DNA / "technique-registry.md"
    if not reg.exists():
        return {"adopted": 0, "candidate": 0, "null_result": 0,
                "last_added": None, "last_days_ago": None}
    text = reg.read_text().lower()
    adopted = text.count("status: adopted")
    candidate = text.count("status: candidate")
    null_result = text.count("status: null-result")
    mtime = datetime.fromtimestamp(reg.stat().st_mtime)
    days_ago = (datetime.now() - mtime).days
    return {
        "adopted": adopted, "candidate": candidate, "null_result": null_result,
        "last_added": mtime.isoformat(), "last_days_ago": days_ago,
    }
