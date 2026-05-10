---
purpose: peer-card alignment via subgrid (CLAUDE.md rule 20e)
canonical_for: horizontal card grids
loads_with: visualizations.md · stat-box-format.md
---

# Card rhythm — peer alignment via subgrid

![Peer cards subscribe to a parent grid's row tracks via CSS subgrid — kicker / description / body / footer all aligned](../_screenshots/chart-grammar/peer-card-alignment.png)

CLAUDE.md rule 20e: **horizontally-arranged peer cards must align all four edges**. This is non-negotiable — a stair-step layout where one column is taller than its peer reads as careless every time.

## The rhythm

![Single card with the four anatomy slots labelled — kicker / description / body / footer](../_screenshots/chart-grammar/anatomy-slots.png)

Every horizontal card has a fixed vertical anatomy:

```
kicker (auto)
description (auto, line-clamped if long)
body (1fr, centred)
footer (auto, mt-auto)
```

The parent grid declares those four rows once; each card subscribes to the parent's rows via CSS subgrid:

```tsx
// Parent
<div className="grid gap-4 md:grid-cols-2 md:[grid-template-rows:auto_auto_1fr_auto]">
  {items.map(item => <Card key={item.id} item={item} />)}
</div>

// Each card
<div className="
  grid grid-rows-[auto_auto_1fr_auto]
  rounded-xl border bg-card text-card-foreground shadow
  md:row-span-4 md:[grid-template-rows:subgrid]
">
  <div className="p-6 pb-3">{kicker content}</div>
  <div className="px-6">{description / capabilities}</div>
  <div className="flex items-start px-6 pt-3">{body content}</div>
  <div className="border-t border-border/40 px-6 py-3">{footer}</div>
</div>
```

## Why subgrid (not `mt-auto` alone)

`mt-auto` only fixes the **bottom** edge — the footer pins to the bottom of each card. But the rows in between (capabilities, helper paragraph) still float at different y-positions because each card sizes its own internal sections.

CSS subgrid declares the row tracks once on the parent. Every card's slot N inherits the height of the **tallest peer's slot N**. So:

- All kickers land on the same y-line at the top.
- All capability rows land on the same y-line in row 2.
- All helper paragraphs land on the same y-line in row 3.
- All footers land on the same y-line at the bottom.

The card with fewer badges or shorter description gets symmetric whitespace inside the slot — not a visual mismatch.

## Anatomy slots — definitions

| Slot | Tailwind row template | What goes here |
|---|---|---|
| 1. Kicker | `auto` | Title + status badge + version line. Fixed-shape elements |
| 2. Description / capabilities | `auto` | Sub-title or capability badge row. Variable height; sized by tallest peer |
| 3. Body | `1fr` | The variable / "centre" content. Grows to fill remaining height |
| 4. Footer | `auto` | Action buttons + meta. Always at the bottom of every peer |

## Button widths

When buttons live in the footer (Add / Resume / Pause / Rescan / Remove), declare a `min-w-[N]` so the action column has stable width across cards and doesn't jitter when the label flips ("Resume" → "Resuming…", "Pause" → "Pausing…", "Rescan" → "Rescanning…"):

```tsx
<Button className="h-7 min-w-[92px] gap-1 px-2 text-[11px]">
  <Pause className="h-3 w-3" />
  {pending ? 'Pausing…' : 'Pause'}
</Button>
```

Common widths: 78 px (Add), 88 px (Pause), 92 px (Resume / Rescan / Remove).

## Where this rule applies

- **Discovery cards** (`OnboardingPage.tsx:RuntimeCard`) — the canonical example. Two runtime cards side-by-side, capability counts differ.
- **Charter doctrine matrix cells** — paired cells must align.
- **Library Patterns case files** — when laid out in pairs.
- **Charter primitives row** — multiple primitives on one row.

## Where the rule doesn't apply

- **Single-column stack** — when there's only one card per row, peer alignment is moot. Subgrid degrades to a normal grid.
- **Tab content with a single body** — no peers.
- **Hero + ribbon layouts** — different card shapes are intentional.

## Testing

The Playwright parity harness screenshots every surface × every runtime. A regression that breaks card alignment is visually obvious in the artifacts even if no assertion fires — review the diff manually if a test passes but the screenshot looks wrong.

For new horizontal grids, add a row to `SURFACES` in `runtime-parity.spec.ts` so the harness covers it.
