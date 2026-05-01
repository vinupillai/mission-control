# scripts/charter.py
"""Charter hub — YAML loader + leverage-scoring + state aggregation."""
from __future__ import annotations

import json
import os
import yaml
from pathlib import Path
from typing import Any
import sqlite3
from datetime import datetime, timedelta

CHARTER_YAML = Path("docs/harness engineering/harness-doctrine-map.yml")
HOME = Path(os.path.expanduser("~"))
CLAUDE_HOME = HOME / ".claude"


def load_doctrine_map() -> list[dict[str, Any]]:
    """Read the curated doctrine YAML; return primitives list."""
    if not CHARTER_YAML.exists():
        return []
    data = yaml.safe_load(CHARTER_YAML.read_text())
    return data.get("primitives", [])


def is_deployed(primitive: dict) -> bool:
    """Scan ~/.claude/ for the install path matching this primitive."""
    payload = primitive.get("action", {}).get("payload_template", {})
    raw_path = payload.get("path")
    if not raw_path:
        return False
    expanded = Path(os.path.expanduser(raw_path))
    return expanded.exists()


def pain_count(primitive: dict, conn: sqlite3.Connection, days: int = 7) -> int:
    """Count detected pattern fires in the last N days for this primitive."""
    patterns = primitive.get("patterns") or []
    if not patterns:
        return 0
    placeholders = ",".join("?" for _ in patterns)
    since = (datetime.now() - timedelta(days=days)).isoformat()
    row = conn.execute(
        f"""
        SELECT COUNT(*) AS n
        FROM detected_patterns
        WHERE pattern_id IN ({placeholders})
          AND created_at >= ?
        """,
        (*patterns, since),
    ).fetchone()
    return row["n"] if row else 0


def compute_state(conn: sqlite3.Connection) -> dict[str, Any]:
    """Compute the full Charter state — primitives × deployed × pain × leverage."""
    primitives = load_doctrine_map()
    if not primitives:
        return {"primitives": [], "hero": [], "matrix": _empty_matrix(), "summary": _empty_summary()}

    enriched = []
    pain_counts = []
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


def _build_matrix(primitives: list[dict]) -> dict[str, Any]:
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
        priority = "priority" if "priority" in tiers else (
            "candidate" if "candidate" in tiers else (
                "consider" if "consider" in tiers else "monitor"
            )
        )
        return {
            "deployed": deployed_count,
            "gap": gap_count,
            "active_pain": active_pain,
            "tier": priority,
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


def _build_summary(primitives: list[dict], hero: list[dict]) -> dict[str, int]:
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
