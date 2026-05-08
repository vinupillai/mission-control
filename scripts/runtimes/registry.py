"""Process-wide runtime registry. The seam through which every adapter is
exposed to the FastAPI app, the ingest layer, and the substrate-write
endpoints.

Adapters self-register at import time. The registry is intentionally a
plain module-level dict — no DI framework, no lazy imports gymnastics;
just `REGISTRY.snapshot()` for the API endpoint and `REGISTRY.get(id)`
for surgical lookups.
"""
from __future__ import annotations

import sqlite3
from dataclasses import replace
from typing import Dict, List, Optional

from .base import RuntimeAdapter, RuntimeMetadata
from .claude_code import ClaudeCodeAdapter
# Codex runtime is temporarily disabled (2026-05-09). The adapter file
# still ships in the package; reinstating Codex is a one-line change —
# uncomment the import below and the matching REGISTRY.register() call.
# from .codex import CodexAdapter


class _RuntimeRegistry:
    def __init__(self) -> None:
        self._adapters: Dict[str, RuntimeAdapter] = {}

    def register(self, adapter: RuntimeAdapter) -> None:
        if adapter.id in self._adapters:
            raise ValueError(f"runtime already registered: {adapter.id}")
        self._adapters[adapter.id] = adapter

    def get(self, runtime_id: str) -> RuntimeAdapter:
        return self._adapters[runtime_id]

    def has(self, runtime_id: str) -> bool:
        return runtime_id in self._adapters

    def ids(self) -> List[str]:
        return list(self._adapters.keys())

    def snapshot(self, conn: Optional[sqlite3.Connection] = None) -> List[RuntimeMetadata]:
        """Detection runs on every call — `/api/runtimes` is hit on a
        timer from the workspace switcher. Each adapter's detect() is
        expected to be cheap (a few stat calls); we don't memoize here so
        that runtime install / activity changes propagate within one poll
        cycle.

        When `conn` is supplied, the lifecycle status is composed in by
        joining against `runtime_lifecycle`. Without a connection the
        snapshot reports legacy semantics (lifecycle_status='active' when
        present, 'not_detected' otherwise) so callers that pre-date the
        lifecycle layer keep working."""
        lifecycle: dict[str, dict[str, object]] = {}
        if conn is not None:
            from db import get_runtime_lifecycle  # lazy: avoid circular import
            lifecycle = get_runtime_lifecycle(conn)
        out: List[RuntimeMetadata] = []
        for a in self._adapters.values():
            md = a.metadata()
            life = lifecycle.get(md.id)
            if life is not None:
                status = str(life["status"])
                added_at = life["added_at"] if isinstance(life["added_at"], str) else None
                deactivated_at = (
                    life["deactivated_at"]
                    if isinstance(life.get("deactivated_at"), str) else None
                )
            else:
                status = "discovered" if md.present else "not_detected"
                added_at = None
                deactivated_at = None
            out.append(replace(
                md,
                lifecycle_status=status,
                added_at=added_at,
                deactivated_at=deactivated_at,
            ))
        return out

    def active_ids(self, conn: sqlite3.Connection) -> List[str]:
        """Return ids of runtimes the user has activated. Used by the ingest
        loop to gate which adapters run."""
        rows = conn.execute(
            "SELECT id FROM runtime_lifecycle WHERE status = 'active'"
        ).fetchall()
        return [r["id"] for r in rows]


REGISTRY = _RuntimeRegistry()
REGISTRY.register(ClaudeCodeAdapter())
# REGISTRY.register(CodexAdapter())  # disabled 2026-05-09

# When GeminiCliAdapter (or future runtimes) lands, it self-registers at
# import time below this line. The seam is intentionally shaped so adding
# a runtime is a one-line change here plus the new module.
