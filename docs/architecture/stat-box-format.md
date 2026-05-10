---
purpose: <StatBox> slots, tones, formatters; the canonical KPI atom
canonical_for: KPI rendering, number formatting
loads_with: visualizations.md (chart selection) · card-rhythm.md (peer alignment)
---

# `<StatBox>` and number formatting

Every "kicker · big number · sub-label" pill in Mission Control goes through `<StatBox>` (`ui/src/components/widgets/StatBox.tsx`). Never re-implemented inline.

## The slots

```tsx
<StatBox
  kicker="Tokens today"           // tiny uppercase label, fixed height
  value="115.22 M"                // big number, mono + tabular
  sub="+12% vs yesterday"         // small descriptor below; optional
  tone="primary"                  // colour scheme; optional
/>
```

Four slots, in fixed vertical order: kicker → value → sub. Layout:
- Kicker: `text-[10px] uppercase tracking-wider text-muted-foreground`
- Value: `text-2xl font-semibold leading-none tracking-tight num`
- Sub: `text-[11px] text-muted-foreground num`

The `.num` class applies `font-feature-settings: "tnum"` so digits align by column.

## Tones

![All five &lt;StatBox&gt; tones side-by-side — default / primary / positive / destructive / muted](../_screenshots/chart-grammar/statbox-tones.png)

| Tone | Use |
|---|---|
| (default) | Standard tile |
| `primary` | Highlighted / hero KPI |
| `positive` | Healthy signal (green) |
| `destructive` | Error / over-budget |
| `warn` | Drift signal (amber / chart-1) |

New tones extend `StatTone`, never inline.

## Layout discipline (CLAUDE.md rule 20a applied)

Containers laying StatBoxes out:

- **KPI tile rows** — `grid grid-cols-2 gap-3 sm:grid-cols-4` (12 px between tiles).
- **Drill summary rows** — same grid; 12 px gap.
- **Card-internal stat strips** — `grid auto-cols-fr grid-flow-col gap-3`.

Page-level row spacing is `space-y-8` (32 px); rows of cards (each containing a StatBox row) sit `gap-6` apart.

## Number formatting (`lib/format.ts`)

Every numeric display goes through one of these helpers — never inline `toFixed` or template literals.

```typescript
formatCost(305.09)          // "$ 305.09"       — locale-grouped, 2 decimals
formatCost(6_591.54)        // "$ 6,591.54"     — same, locale comma kicks in at 4 digits
formatCost(171_380.09)      // "$ 171.38 K"     — auto-tier above $10K
formatCost(2_085_124.37)    // "$ 2.09 M"       — auto-tier above $1M
formatCost(1_500_000_000)   // "$ 1.50 B"       — auto-tier above $1B
formatCostExact(171_380.09) // "$ 171,380.09"   — full figure, audit / receipt only

formatTokens(3_790_000_000) // "3.79 B"          — auto B / M / k
formatPercent(0.974)        // "97.4%"           — 1 decimal
formatPercentRaw(1.32)      // "132%"            — for ratios over 1
formatCount(1234)           // "1,234"           — locale grouping
formatCountUnit(4, 'session') // "4 sessions"    — auto-pluralised
formatRelativeTime('2026-05-04T03:00:00Z')
                            // "5.00 s ago"
                            // "12.00 min ago"
                            // "2.43 h ago"
                            // "3.00 d ago"
```

Cost auto-tiers above **$10K** so 6+ digit values never wrap inside narrow stat boxes:

| Range | Format | Example |
|---|---|---|
| `< $10K`  | `$ ` + locale-grouped + 2 decimals | `$ 6,591.54` |
| `< $1M`   | `$ ` + (usd / 1K).toFixed(2) + ` K` | `$ 171.38 K` |
| `< $1B`   | `$ ` + (usd / 1M).toFixed(2) + ` M` | `$ 2.09 M`   |
| `≥ $1B`   | `$ ` + (usd / 1B).toFixed(2) + ` B` | `$ 1.50 B`   |

Negatives: leading `−` (minus sign, not hyphen). NaN / Infinity → `$ —`.

Use **`formatCostExact`** only when the user is reconciling line items and needs the full figure — receipts, audit logs, ledger drills. Every KPI / hero / stat-box uses `formatCost`.

Duration / relative time: 2 decimals + space + unit. `12.00 min`, `5.00 s ago`. Never abbreviates seconds to "5s".

Token multiplier: 2 decimals + space + suffix. `3.79 B`, `115.22 M`. The B / M / k boundaries are 1e9 / 1e6 / 1e3.

## Why this matters

Three things converge:

1. **Tabular numerics** make tables and tile rows readable at a glance.
2. **Consistent formatting** means a `$ 305.09` here looks identical to a `$ 305.09` there — the eye doesn't have to context-switch. Auto-tiering keeps that consistency under width pressure: a stat box that holds `$ 305.09` today still holds `$ 2.09 M` tomorrow without wrapping.
3. **Centralised formatters** mean a one-line change to a format propagates everywhere.

Inline `toFixed` violates all three. The format helpers are mandatory.

## Adding a new format

Two-step:
1. Add the helper to `lib/format.ts` with a 1–2-line comment explaining when to use it vs the existing helpers.
2. Use it in components. Never inline.

If two helpers feel close, that's a sign the new one isn't needed — extend the existing helper's contract instead.
