# scripts/charter.py
"""Charter hub — YAML loader + leverage-scoring + state aggregation."""
from __future__ import annotations

import os
import yaml
from pathlib import Path
from typing import Any
import sqlite3
from datetime import datetime, timedelta

CHARTER_YAML = Path("docs/harness engineering/harness-doctrine-map.yml")
HOME = Path(os.path.expanduser("~"))


def load_doctrine_map() -> list[dict[str, Any]]:
    """Read the curated doctrine YAML; return primitives list."""
    if not CHARTER_YAML.exists():
        return []
    data = yaml.safe_load(CHARTER_YAML.read_text())
    return data.get("primitives", [])


def is_deployed(primitive: dict[str, Any]) -> bool:
    """Scan ~/.claude/ for the install path matching this primitive."""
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


def compute_state(conn: sqlite3.Connection) -> dict[str, Any]:
    """Compute the full Charter state — primitives × deployed × pain × leverage."""
    primitives = load_doctrine_map()
    if not primitives:
        return {"primitives": [], "hero": [], "matrix": _empty_matrix(), "summary": _empty_summary()}

    enriched: list[dict[str, Any]] = []
    pain_counts: list[int] = []
    for p in primitives:
        deployed = is_deployed(p)
        pain = pain_count(p, conn)
        pain_counts.append(pain)
        enriched.append({**p, "deployed": deployed, "pain": pain})

    max_pain = max(pain_counts) if pain_counts else 1
    if max_pain == 0:
        max_pain = 1

    for e in enriched:
        e["pain_norm"] = e["pain"] / max_pain
        effort_norm = max(e.get("effort_minutes", 30), 10) / 60.0  # hours, min 1/6
        e["leverage"] = (e["pain_norm"] * e.get("priority_weight", 1.0)) / effort_norm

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

    hero = [e for e in enriched if e["tier"] == "priority"][:3]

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


def cell_detail(conn: sqlite3.Connection, component: str, lens: str, axis_val: str) -> dict[str, Any]:
    """Detail for a single matrix cell — investments + deployed + doctrine refs + 30d pain trend.

    Performance note: this re-runs full `compute_state` (filesystem stat per
    primitive + per-primitive pain SQL). At ~12 primitives this is fine; if the
    YAML grows past ~50, memoize the state per-request or share a cache key.
    """
    if lens not in ("control_types", "extension_tiers"):
        raise ValueError(f"unknown lens: {lens!r}")
    state = compute_state(conn)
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

    return {
        "component": component,
        "lens": lens,
        "axis_val": axis_val,
        "investments": investments[:5],
        "deployed": [{"id": m["id"], "title": m["title"]} for m in deployed],
        "pain_trend": trend,
        "doctrine_chips": chips[:6],
        "summary": {
            "mapped": len(members),
            "deployed_count": len(deployed),
            "gap_count": len(investments),
            "peak_per_day": max((t["count"] for t in trend), default=0),
        },
    }
