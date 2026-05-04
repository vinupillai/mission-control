import { HelpCircle } from 'lucide-react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

/**
 * Single canonical "what does this metric mean?" affordance — a small help
 * icon next to a metric label that reveals an explainer popover on hover or
 * focus. EVERY metric tile across the app (BulletTile, KpiTile, StatBox,
 * future tile types) routes through this component so the explainer style
 * is consistent: same icon, same trigger affordance, same popover surface,
 * same width, same typography, same dark/light behaviour.
 *
 * Why centralised:
 *   - One styling decision propagates everywhere — no per-call drift.
 *   - Default `TooltipContent` uses `bg-primary` (the brand-accent blue)
 *     which is the wrong semantic surface for an explainer. We pin this
 *     wrapper to `bg-popover text-popover-foreground` + `border-border`
 *     which respond correctly to both themes.
 *   - Forgotten tooltips become discoverable through type errors (where
 *     the host component declares `tooltip` as required).
 *
 * Theming: the surface tokens (`--popover`, `--popover-foreground`,
 * `--border`) flip with the theme. Don't add literal hex / hsl in here.
 */
export function MetricHelp({
  /** Tooltip body. Plain JSX. Pattern: a `<div className="font-medium">`
   *  one-line summary, followed by a `<div className="text-muted-foreground">`
   *  paragraph explaining computation and how to read the metric. */
  children,
  /** Optional: a11y label for the trigger button. Defaults to a generic
   *  "explain this metric" — pass a more specific label for screen readers
   *  (e.g. "explain calls per minute"). */
  label = 'explain this metric',
  /** Side the popover opens on. Default 'bottom' so it doesn't collide
   *  with the metric value above it. */
  side = 'bottom',
  /** Trigger size. 'sm' = h-3 w-3 (default, fits inline with kicker text);
   *  'md' = h-3.5 w-3.5 (use next to a heading). */
  size = 'sm',
  /** Optional class merge for the trigger button (e.g. extra margin). */
  className,
}: {
  children: React.ReactNode;
  label?: string;
  side?: 'top' | 'right' | 'bottom' | 'left';
  size?: 'sm' | 'md';
  className?: string;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          // stopPropagation: many host tiles are clickable (drillable). The
          // help icon sits inside that click target, so without this the
          // hover-over-icon would also fire the tile's drill on tap.
          onClick={(e) => e.stopPropagation()}
          className={cn(
            'inline-flex shrink-0 cursor-help items-center text-muted-foreground/45 transition-colors',
            'hover:text-muted-foreground/85 focus-visible:outline-none focus-visible:text-muted-foreground',
            className,
          )}
        >
          <HelpCircle className={cn(size === 'md' ? 'h-3.5 w-3.5' : 'h-3 w-3')} />
        </button>
      </TooltipTrigger>
      <TooltipContent
        side={side}
        // Sizing + typography only. Surface (bg-popover, border, text colour)
        // is owned by the base TooltipContent so every tooltip in the app
        // sits on the same theme-correct surface. Override only when the
        // explainer genuinely needs a different shape.
        className="max-w-xs space-y-1.5 px-3 py-2 text-[11px] leading-relaxed"
      >
        {children}
      </TooltipContent>
    </Tooltip>
  );
}
