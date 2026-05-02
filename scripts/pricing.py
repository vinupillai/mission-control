"""Approximate Anthropic per-million-token pricing, $USD.

Used to compute cost when the JSONL doesn't carry total_cost_usd. Prices reflect
public retail rates and are intentionally rough — the cost number is a guide,
not an audit trail. Update when Anthropic rotates pricing.
"""
from __future__ import annotations

# (input, output, cache_read, cache_create) in $/M tokens.
PRICING: dict[str, tuple[float, float, float, float]] = {
    "claude-opus-4-7":      (15.00, 75.00, 1.50, 18.75),
    "claude-opus-4-6":      (15.00, 75.00, 1.50, 18.75),
    "claude-opus-4":        (15.00, 75.00, 1.50, 18.75),
    "claude-sonnet-4-6":    ( 3.00, 15.00, 0.30,  3.75),
    "claude-sonnet-4-5":    ( 3.00, 15.00, 0.30,  3.75),
    "claude-sonnet-4":      ( 3.00, 15.00, 0.30,  3.75),
    "claude-haiku-4-5":     ( 1.00,  5.00, 0.10,  1.25),
    "claude-haiku-4":       ( 1.00,  5.00, 0.10,  1.25),
}

DEFAULT_PRICE = (3.00, 15.00, 0.30, 3.75)  # fall back to Sonnet-tier if unknown


def cost_for(
    model: str,
    input_tokens: int,
    output_tokens: int,
    cache_read_tokens: int,
    cache_create_tokens: int,
) -> float:
    base = model.lower().split("[")[0]  # strip any "[1m]" extended-context tag
    p_in, p_out, p_read, p_create = PRICING.get(base, DEFAULT_PRICE)
    return (
        input_tokens        * p_in     / 1_000_000
        + output_tokens     * p_out    / 1_000_000
        + cache_read_tokens * p_read   / 1_000_000
        + cache_create_tokens * p_create / 1_000_000
    )
