"""Multi-runtime registry — the seam Mission Control uses to support more
than one AI coding agent (Claude Code, Codex CLI, Gemini CLI, …) without
forking screens or queries.

Public surface:
    RuntimeAdapter           — abstract base; one subclass per runtime
    RuntimeMetadata          — the typed snapshot every adapter returns
    REGISTRY                 — process-wide singleton, returns metadata for
                               every registered adapter

Why a registry rather than a list of conditionals: the dashboard's API and
component code stays runtime-agnostic. Each adapter declares its identity,
capabilities, and probe; everything else (ingest, substrate writes, rate
cards) clips into the same interface as we extend it.
"""
from __future__ import annotations

from .base import RuntimeAdapter, RuntimeMetadata
from .registry import REGISTRY

__all__ = ["RuntimeAdapter", "RuntimeMetadata", "REGISTRY"]
