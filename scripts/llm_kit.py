"""LLM synthesis kit — reusable infrastructure for Mission Control
features that need to call the provider directly (rather than through
the runtime CLI) for prompt caching, tool-use schema enforcement, and
fine-grained model + effort control.

Engineer 360° was the first consumer; Cache Insights is the second. The
kit pulls the shareable bits out of `engineer_360.py` so future synthesis
features (tool-error explainer, project mentor, etc.) get the same
SDK gate, install flow, model presets, timeout table, prompt caching,
and cancellation semantics for free.

Public API
==========

* `check_dependencies(runtime)` — does the active runtime have the
  optional provider SDK installed? Used to render the SetupRequiredCard.
* `install_sdk(runtime)` — one-click pip install for the missing SDK.
* `MODEL_PRESETS` — registry of named presets (`premium` / `balanced` /
  `economy`) mapping stage → (model alias, effort). Features extend
  this if they need different stage names.
* `run_stage(...)` — single-stage call. Wraps the Anthropic SDK with
  prompt caching, tool-use schema enforcement, extended thinking,
  per-(model, effort) timeouts, and clean error mapping.
* `CancelledByUser` — raise from a stage-checkpoint helper to abort
  cleanly; pipeline orchestrators catch it and stop without writing
  failure markers.
* `resolve_alias_to_concrete_model(alias)` /
  `live_rate_for_alias(alias)` — provider-aware rate lookup against
  the live rate cache.

Multi-runtime
=============

The kit currently dispatches to Anthropic only. The provider abstraction
is structured so OpenAI (for Codex) can drop in without touching
consumers — `check_dependencies` already returns the per-runtime SDK
descriptor; `run_stage` will branch on the resolved provider when the
OpenAI implementation lands.
"""
from __future__ import annotations

import subprocess
import sys
from datetime import datetime
from typing import Any

import mc_secrets  # type: ignore[import-not-found]


# ─── Provider registry — per-runtime SDK descriptors ───────────────────────

SDK_FOR_RUNTIME: dict[str, dict[str, str]] = {
    "claude_code": {
        "module":      "anthropic",
        "package":     "anthropic",
        "min_version": "0.40",
        "purpose":     "Talks to Claude with prompt caching + tool-use schema enforcement.",
    },
    # Codex / OpenAI placeholder — when implemented, add:
    # "codex": {"module": "openai", "package": "openai",
    #           "min_version": "1.0", "purpose": "..."},
}


def check_dependencies(runtime: str) -> dict[str, Any]:
    """Report which optional SDKs the active runtime needs and which are
    present. UI surfaces a 'Setup needed' card based on this result
    before any synthesis feature can fire its Generate button."""
    needed = SDK_FOR_RUNTIME.get(runtime)
    if needed is None:
        return {
            "runtime":               runtime,
            "engineer360_supported": False,
            "reason":                f"LLM synthesis doesn't yet support the '{runtime}' runtime.",
            "missing":               [],
            "installed":             [],
        }
    installed: list[dict[str, Any]] = []
    missing:   list[dict[str, Any]] = []
    try:
        import importlib  # noqa: PLC0415
        mod = importlib.import_module(needed["module"])
        version = getattr(mod, "__version__", None) or "unknown"
        installed.append({**needed, "version": version})
    except ImportError:
        missing.append({
            **needed,
            "install_cmd": f'pip install \'{needed["package"]}>={needed["min_version"]}\'',
        })
    # `engineer360_supported` is the legacy flag name — kept here for
    # backward compatibility with the existing UI hook. Effectively
    # means "synthesis-supported" for this runtime.
    return {
        "runtime":               runtime,
        "engineer360_supported": True,
        "missing":               missing,
        "installed":             installed,
    }


def install_sdk(runtime: str) -> dict[str, Any]:
    """One-click installer for the missing provider SDK. Runs `pip
    install` against the same Python that's hosting the server,
    captures stdout/stderr, invalidates the importlib cache so the next
    synthesis call picks up the freshly-installed module without a
    server restart. Falls back to `--user` if the primary install
    fails on permission-protected interpreters."""
    deps = check_dependencies(runtime)
    if not deps.get("engineer360_supported"):
        return {
            "ok":           False,
            "error":        deps.get("reason", f"Runtime '{runtime}' not supported."),
            "log":          "",
            "results":      [],
            "dependencies": deps,
        }
    missing = deps.get("missing", [])
    if not missing:
        return {
            "ok":           True,
            "log":          "All required SDKs are already installed.",
            "results":      [],
            "dependencies": deps,
            "message":      "Nothing to install — you're set.",
        }

    results: list[dict[str, Any]] = []
    log_lines: list[str] = []
    overall_ok = True

    for entry in missing:
        spec = f"{entry['package']}>={entry['min_version']}"
        log_lines.append(f"$ {sys.executable} -m pip install --break-system-packages {spec}")
        proc = subprocess.run(
            [sys.executable, "-m", "pip", "install", "--break-system-packages", spec],
            capture_output=True, text=True, timeout=240,
        )
        log_lines.append(proc.stdout.strip())
        if proc.stderr.strip():
            log_lines.append(proc.stderr.strip())
        ok = proc.returncode == 0

        if not ok:
            log_lines.append(f"$ {sys.executable} -m pip install --user --break-system-packages {spec}")
            proc2 = subprocess.run(
                [sys.executable, "-m", "pip", "install", "--user", "--break-system-packages", spec],
                capture_output=True, text=True, timeout=240,
            )
            log_lines.append(proc2.stdout.strip())
            if proc2.stderr.strip():
                log_lines.append(proc2.stderr.strip())
            ok = proc2.returncode == 0

        results.append({
            "package":     entry["package"],
            "spec":        spec,
            "ok":          ok,
            "returncode":  proc.returncode,
        })
        overall_ok = overall_ok and ok

    try:
        import importlib  # noqa: PLC0415
        importlib.invalidate_caches()
        for entry in missing:
            sys.modules.pop(entry["module"], None)
    except Exception as exc:  # pragma: no cover — defensive
        log_lines.append(f"# importlib.invalidate_caches failed: {exc}")

    return {
        "ok":           overall_ok,
        "log":          "\n".join(line for line in log_lines if line),
        "results":      results,
        "dependencies": check_dependencies(runtime),
        "message":      "Installed — you can hit Generate now." if overall_ok
                        else "pip install failed. See log for details.",
    }


# ─── Model alias resolution ────────────────────────────────────────────────

ALIAS_PREFERRED_FAMILIES = {
    "opus":   "claude-opus",
    "sonnet": "claude-sonnet",
    "haiku":  "claude-haiku",
}


def resolve_alias_to_concrete_model(alias: str) -> str:
    """Resolve 'opus' / 'sonnet' / 'haiku' to the highest-numbered
    concrete model name in the live rate table. Used for cost
    calculation; the SDK itself accepts the alias."""
    from runtimes.rates.loader import rates_for_provider  # type: ignore[import-not-found]
    family = ALIAS_PREFERRED_FAMILIES.get(alias.lower(), alias)
    rows = [r for r in rates_for_provider("anthropic") if r.model.startswith(family)]
    if not rows:
        return family
    def _ver_key(m: str) -> tuple[int, ...]:
        tail = m[len(family):].lstrip("-")
        return tuple(int(p) for p in tail.split("-") if p.isdigit())
    rows.sort(key=lambda r: _ver_key(r.model), reverse=True)
    return rows[0].model


def live_rate_for_alias(alias: str) -> tuple[float, float]:
    """Return (input_per_m, output_per_m) from the live rate cache.
    Falls back to (0,0) when the rate table doesn't know this model
    — we never silently substitute a hardcoded rate."""
    from runtimes.rates.loader import find_rate  # type: ignore[import-not-found]
    concrete = resolve_alias_to_concrete_model(alias)
    rate = find_rate("anthropic", concrete)
    if rate is None:
        return (0.0, 0.0)
    return (rate.input_per_m, rate.output_per_m)


# ─── Model presets ─────────────────────────────────────────────────────────

# Each preset maps stage-id → {model, effort}. Features extend this if
# they need stage names beyond the engineer-360 vocabulary; the
# preset-blur layer below describes them in user-facing terms.
MODEL_PRESETS: dict[str, dict[str, dict[str, str]]] = {
    "premium": {
        "synopsis": {"model": "sonnet", "effort": "low"},
        "story":    {"model": "opus",   "effort": "high"},
        "patterns": {"model": "opus",   "effort": "high"},
        "forward":  {"model": "sonnet", "effort": "medium"},
        "insights": {"model": "opus",   "effort": "high"},   # cache_insights
    },
    "balanced": {
        "synopsis": {"model": "sonnet", "effort": "low"},
        "story":    {"model": "sonnet", "effort": "high"},
        "patterns": {"model": "sonnet", "effort": "high"},
        "forward":  {"model": "sonnet", "effort": "low"},
        "insights": {"model": "sonnet", "effort": "high"},
    },
    "economy": {
        "synopsis": {"model": "haiku",  "effort": "low"},
        "story":    {"model": "sonnet", "effort": "medium"},
        "patterns": {"model": "sonnet", "effort": "medium"},
        "forward":  {"model": "haiku",  "effort": "low"},
        "insights": {"model": "haiku",  "effort": "medium"},
    },
}

PRESET_BLURBS: dict[str, str] = {
    "premium":  "Opus on heavy reasoning stages, Sonnet on the rest. Best output, slowest, most expensive.",
    "balanced": "Sonnet across the board. Excellent quality, ~3× cheaper than Premium.",
    "economy":  "Haiku where the work is cheap, Sonnet on the heavy reduce. Fastest, ~10× cheaper than Premium.",
}


# ─── Timeouts ──────────────────────────────────────────────────────────────

TIMEOUT_S: dict[tuple[str, str], int] = {
    ("haiku",  "low"):    120,
    ("haiku",  "medium"): 180,
    ("haiku",  "high"):   240,
    ("sonnet", "low"):    180,
    ("sonnet", "medium"): 300,
    ("sonnet", "high"):   480,
    ("opus",   "low"):    360,
    ("opus",   "medium"): 600,
    ("opus",   "high"):   900,   # 15 min — heavy reasoning at max effort
    ("opus",   "xhigh"):  1200,  # 20 min — give the model room to think
    ("opus",   "max"):    1500,  # 25 min — escape hatch for largest corpora
}


def timeout_for(model: str, effort: str) -> int:
    """Resolve a wall-time budget given (model, effort). Falls back to
    a generous default if the combination isn't in the table."""
    return TIMEOUT_S.get((model, effort), 600)


# ─── Cancellation ──────────────────────────────────────────────────────────

class CancelledByUser(Exception):
    """Raised inside a stage-checkpoint helper when the user has hit
    Stop on the in-flight synthesis. The pipeline catches this and
    stops cleanly without writing failure markers (the cancel endpoint
    has already written the row's failure state)."""


# ─── Stage runner ──────────────────────────────────────────────────────────

def run_stage(
    runtime: str,
    system_prompt: str,
    user_input: str,
    schema: dict[str, Any],
    *,
    timeout: int | None = None,
    model: str,
    effort: str = "medium",
    schema_tool_name: str = "submit_output",
) -> dict[str, Any]:
    """Run one synthesis stage via the Anthropic SDK.

    Why SDK instead of `claude -p` subprocess:
      * **Prompt caching** — system prompts get `cache_control: ephemeral`
        so subsequent calls with the same prefix pay 1/10× for that
        block. On parallel fan-out (synopsis fan-out) that's a real
        savings.
      * **Tool-use schema enforcement** — the model is given a single
        tool whose `input_schema` IS our JSON schema. No retry-on-
        validation-failure loop, no `error_max_turns`.
      * **Live concrete model resolution** — uses the rate cache to
        pick the latest concrete model (e.g. claude-opus-4-7) instead
        of the alias, so cost reporting is accurate.

    Returns: `{data, elapsed_ms, model, token_input, token_output,
              cache_read, cache_create}`. Cost is computed by the
    feature's pipeline using the rate cache.
    """
    if timeout is None:
        timeout = timeout_for(model, effort)

    api_key = mc_secrets.get_anthropic_key()
    if not api_key:
        raise RuntimeError(
            "ANTHROPIC_API_KEY not found in mission-control/.env or shell. "
            "Add a line: ANTHROPIC_API_KEY=sk-... · then chmod 600 .env."
        )

    try:
        import anthropic  # noqa: PLC0415  (lazy — only load when this stage runs)
    except ImportError:
        raise RuntimeError(
            "The `anthropic` Python SDK isn't installed. "
            "Mission Control's LLM-synthesis features need it. "
            "Install via `pip install anthropic`, or click Install on the "
            "SetupRequiredCard inside the dashboard."
        )

    concrete_model = resolve_alias_to_concrete_model(model)
    client = anthropic.Anthropic(api_key=api_key, timeout=timeout)

    thinking_budget = {
        "low":    None,
        "medium": 4_000,
        "high":   8_000,
        "xhigh":  16_000,
        "max":    32_000,
    }.get(effort)

    max_output_tokens = 4_000 + (thinking_budget or 0)

    create_kwargs: dict[str, Any] = {
        "model": concrete_model,
        "max_tokens": max_output_tokens,
        "system": [
            {"type": "text", "text": system_prompt,
             "cache_control": {"type": "ephemeral"}},
        ],
        "messages": [
            {"role": "user", "content": user_input},
        ],
        "tools": [
            {"name": schema_tool_name,
             "description": (
                 "Submit the structured output for this stage. "
                 "You MUST call this tool exactly once with a fully-populated "
                 "argument matching the schema. Do not respond with prose."
             ),
             "input_schema": schema},
        ],
    }
    if thinking_budget is not None:
        # Anthropic constraint: extended thinking is incompatible with a
        # forced tool_choice. Only 'auto' is allowed when thinking is on.
        create_kwargs["tool_choice"] = {"type": "auto"}
        create_kwargs["thinking"] = {
            "type": "enabled",
            "budget_tokens": thinking_budget,
        }
    else:
        create_kwargs["tool_choice"] = {"type": "tool", "name": schema_tool_name}

    started = datetime.now()
    try:
        response = client.messages.create(**create_kwargs)
    except anthropic.APITimeoutError:
        raise RuntimeError(f"runtime CLI timed out after {timeout}s")
    except anthropic.AuthenticationError as e:
        raise RuntimeError(f"auth failed: {e}")
    except anthropic.BadRequestError as e:
        raise RuntimeError(f"bad request: {str(e)[:500]}")
    except anthropic.APIError as e:
        raise RuntimeError(f"API error: {str(e)[:500]}")

    elapsed_ms = int((datetime.now() - started).total_seconds() * 1000)

    tool_input: dict[str, Any] | None = None
    for block in response.content:
        if getattr(block, "type", None) == "tool_use":
            tool_input = getattr(block, "input", None)
            break
    if tool_input is None:
        raise RuntimeError(
            "model didn't call the schema tool — try a smaller prompt or different preset"
        )

    usage = response.usage
    return {
        "data":         tool_input,
        "elapsed_ms":   elapsed_ms,
        "model":        concrete_model,
        "token_input":  int(getattr(usage, "input_tokens", 0) or 0),
        "token_output": int(getattr(usage, "output_tokens", 0) or 0),
        "cache_read":   int(getattr(usage, "cache_read_input_tokens", 0) or 0),
        "cache_create": int(getattr(usage, "cache_creation_input_tokens", 0) or 0),
    }


def stage_cost(stage_result: dict[str, Any]) -> float:
    """Compute the dollar cost of a `run_stage` result against the live
    rate cache. Includes cache_read + cache_create at their native
    prices when the rate table carries them."""
    from runtimes.rates.loader import find_rate  # type: ignore[import-not-found]
    rate = find_rate("anthropic", stage_result["model"])
    if rate is None:
        return 0.0
    cost = (
        stage_result["token_input"]  * rate.input_per_m  / 1_000_000
        + stage_result["token_output"] * rate.output_per_m / 1_000_000
    )
    # ModelRate exposes the cache-creation rate as `cache_write_per_m`
    # (mirroring LiteLLM's "cacheWritePricePerMToken"). The earlier
    # `cache_create_per_m` getattr-with-default-None silently dropped
    # every cache-create cost from the Engineer 360 stage cost rollup —
    # a ~6× under-attribution on cache-heavy stages (Opus cache_write
    # is 6.25/M; we'd been counting only the cache-read $0.50/M instead).
    cache_read_per_m  = getattr(rate, "cache_read_per_m",  None)
    cache_write_per_m = getattr(rate, "cache_write_per_m", None)
    if cache_read_per_m is not None:
        cost += stage_result["cache_read"]   * cache_read_per_m   / 1_000_000
    if cache_write_per_m is not None:
        cost += stage_result["cache_create"] * cache_write_per_m / 1_000_000
    return round(cost, 4)
