---
purpose: <StatBox> slots, tones, formatters; the canonical KPI atom
canonical_for: KPI rendering, number formatting
loads_with: 30-visualizations.md (chart selection) · 32-card-rhythm.md (peer alignment)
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
formatCost(305.09)         // "$ 305.09"        — symbol + space + 2 decimals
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

Cost specifically: **symbol + space + 2 decimals**, even for round numbers. `$ 100.00`, not `$100`. The space is intentional and matches `lib/format.ts` precisely.

Duration / relative time: 2 decimals + space + unit. `12.00 min`, `5.00 s ago`. Never abbreviates seconds to "5s".

Token multiplier: 2 decimals + space + suffix. `3.79 B`, `115.22 M`. The B / M / k boundaries are 1e9 / 1e6 / 1e3.

## Why this matters

Three things converge:

1. **Tabular numerics** make tables and tile rows readable at a glance.
2. **Consistent formatting** means a `$ 305.09` here looks identical to a `$ 305.09` there — the eye doesn't have to context-switch.
3. **Centralised formatters** mean a one-line change to a format propagates everywhere.

Inline `toFixed` violates all three. The format helpers are mandatory.

## Adding a new format

Two-step:
1. Add the helper to `lib/format.ts` with a 1–2-line comment explaining when to use it vs the existing helpers.
2. Use it in components. Never inline.

If two helpers feel close, that's a sign the new one isn't needed — extend the existing helper's contract instead.
