"""Runtime manifest — the single source of truth that drives all of Mission
Control off the active runtime.

The manifest is a structured snapshot the adapter publishes per-runtime; the
server endpoint `/api/runtime/manifest?id=<runtime>` serialises it; the UI
consumes it via `useRuntimeManifest()` and reads vocab, paths, capabilities,
and primitives off it. No vendor name, install path, command, or model rate
appears as a literal in any other file — they all flow from here.

This file is the runtime contract. Adapters subclass + populate; everything
else is mechanical.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Optional


@dataclass(frozen=True)
class RuntimeVocab:
    """Every user-visible string that varies per runtime.

    Keep this list closed: a label that doesn't fit one of these slots either
    needs a new slot here (so every adapter is forced to populate it) or it's
    runtime-agnostic and belongs as a hardcoded literal in the component."""

    # Brand / vendor surface
    runtime_brand: str
    """Display name of the runtime — 'Claude Code', 'Codex'. Used in tab
    headers, empty states, the workspace switcher."""

    agent_pronoun: str
    """How the runtime refers to itself in the third person. Claude Code says
    'Claude'; Codex says 'Codex'. Used in copy like 'X reads files for you'."""

    vendor_name: str
    """Provider org — 'Anthropic', 'OpenAI'. Used in 'X published rates'
    attribution copy and in the System tab."""

    package_name: str
    """npm install identifier — '@anthropic-ai/claude-code', '@openai/codex'.
    Used in onboarding install instructions."""

    dispatcher_cli: str
    """Command-line binary the user runs — 'claude' or 'codex'. Used in
    onboarding ('Run X once to create…') and in any /command-style copy."""

    # File / config conventions
    memory_file: str
    """Project-instructions filename — 'CLAUDE.md' for Claude Code,
    'AGENTS.md' for Codex. Drives the Library/Patterns 'append rule to X'
    surfaces."""

    settings_file: str
    """Settings filename (basename only, no path) — 'settings.json' or
    'config.toml'. Used in rollback copy."""

    # Concept labels
    skill_catalogue_label: str
    """How the runtime describes its skill collection in user copy —
    'Claude Code\'s skill catalogue' / 'Codex\'s skill registry'."""

    cache_vendor_label: str
    """Prompt-cache attribution copy — 'Anthropic prompt-cache' /
    'OpenAI prompt-cache'."""

    rates_attribution: str
    """Where the per-token rates come from — 'Anthropic published rates' /
    'OpenAI published rates'. Used in cost subtitles."""

    # Commands users type inside their session
    reset_command: str
    """The 'wipe context' command — '/compact' on Claude Code,
    '/reset' on Codex (when applicable, else empty string)."""

    # Empty state copy
    empty_session_hint: str
    """Shown when no sessions for this runtime exist yet — 'Start a Claude
    session to see…' / 'Start a Codex session to see…'."""


@dataclass(frozen=True)
class RuntimeSubstrate:
    """Filesystem + config layout for the runtime."""

    home: str
    """Substrate root — '~/.claude' or '~/.codex'."""

    session_log_glob: str
    """Human-readable glob for the System tab — '~/.claude/projects/<hash>/<sid>.jsonl'
    / '~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl'."""

    settings_path: str
    """Absolute settings file — '~/.claude/settings.json' / '~/.codex/config.toml'."""

    allowed_write_roots: list[str]
    """Roots `_validate_action_path()` permits writes under for this runtime.
    Always includes the substrate home; may add MC_DATA_DIR + repo cwd."""


@dataclass(frozen=True)
class RuntimeActionPaths:
    """Per `action_kind` (from charter YAML), the resolved write-path template.
    `None` means the action doesn't apply to this runtime — UI hides the
    Install button. `{slug}` is substituted client-side from the primitive's
    payload_template name."""

    create_skill: Optional[str] = None
    add_hook: Optional[str] = None
    create_agent: Optional[str] = None
    create_command: Optional[str] = None
    append_memory_global: Optional[str] = None
    append_memory_project: Optional[str] = None
    enrich_memory: Optional[str] = None


@dataclass(frozen=True)
class RuntimeModelInfo:
    """One row of the per-runtime model list. Pulled from the rates cache."""

    name: str
    context_window: Optional[int]
    input_per_m: float
    output_per_m: Optional[float]
    cache_read_per_m: Optional[float]
    cache_create_per_m: Optional[float]


@dataclass(frozen=True)
class RuntimeManifest:
    """Top-level snapshot. Serialised at `/api/runtime/manifest?id=<runtime>`
    and consumed by `useRuntimeManifest()` in the UI."""

    id: str
    label: str
    version: Optional[str]
    last_activity: Optional[str]

    capabilities: frozenset[str]

    vocab: RuntimeVocab
    substrate: RuntimeSubstrate
    action_paths: RuntimeActionPaths

    models: list[RuntimeModelInfo] = field(default_factory=list)
    primitives: list[dict[str, Any]] = field(default_factory=list)


# ─── Capability registry ──────────────────────────────────────────────────
#
# Granular concept flags. Coarser than today's set so the UI can gate tabs +
# component rows precisely. Old strings stay for backward compatibility; new
# strings here let adapters describe runtime-specific concept variants.

EXTENDED_CAPABILITIES: frozenset[str] = frozenset({
    # Existing coarse flags (kept):
    "sessions",
    "skills",
    "hooks",
    "mcp",
    "subagents",
    "permissions",
    "goals",
    "plugins",
    "telemetry_otlp",

    # New granular flags:
    "skills_anthropic_style",      # SKILL.md under ~/.claude/skills/<name>/
    "skills_codex_style",          # ~/.codex/skills/<name>.md (Codex 0.122+)
    "subagents_anthropic_style",   # parent-child UUID lineage in JSONL
    "goals_codex_style",           # Codex 0.128+ durable workflow goals
    "prompt_cache_anthropic",      # explicit cache_create / cache_read tokens
    "extended_thinking",           # Anthropic thinking blocks emitted as a role
    "task_dispatcher",             # Mission Control can spawn this runtime
                                   # via `claude -p` / `codex -p` heartbeat
})
