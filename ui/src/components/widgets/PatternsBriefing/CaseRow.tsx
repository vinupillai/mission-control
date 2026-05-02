import { Button } from '@/components/ui/button';
import { ActionButton } from '@/components/widgets/ActionButton';
import { buildActionRequest } from '@/components/widgets/PatternDetailPage';
import { ImpactPill } from './ImpactPill';
import type { PatternIntelligence, PatternKind } from '@/lib/api';
import { cn } from '@/lib/utils';

/**
 * Pattern row — two layouts:
 *
 *   1-line (compact, ~32px) — used wherever density matters. Shape:
 *      [3px tone-bar] [title text-sm] [impact text-xs] [Apply]
 *
 *   2-line (~64px) — used in the per-action sub-tab body of the briefing.
 *      Activated by passing `previewLine`. Shape:
 *      [3px tone-bar] ┬ [title text-sm]   ┬ [impact text-xs]   [Apply]
 *                     └ [previewLine xs muted]
 *
 * Click anywhere on the row except the Apply button → fires `onSelect`
 * (briefing routes to `/patterns/$id`). Tone-bar saturation tracks confidence so a glance still
 * encodes which rows are highest-signal — the rest of the row stays clean.
 */
export function CaseRow({
  pattern,
  onSelect,
  previewLine,
}: {
  pattern: PatternIntelligence;
  onSelect: () => void;
  previewLine?: string;
}) {
  const tone = TONE[pattern.kind];
  const conf = pattern.confidence;
  const action = pattern.recommended_action;
  const request = action ? buildActionRequest(action.kind, action.payload as Record<string, unknown>) : null;

  const isTwoLine = Boolean(previewLine);

  return (
    <div
      className={cn(
        'group relative flex items-center gap-2.5 px-3 transition-colors hover:bg-accent/40',
        isTwoLine ? 'min-h-16 py-2.5' : 'h-8',
      )}
    >
      <span
        className={cn(
          'shrink-0 rounded-full',
          isTwoLine ? 'h-8 w-[3px]' : 'h-4 w-[3px]',
          tone.barClass,
        )}
        style={{ opacity: 0.35 + 0.65 * Math.max(0, Math.min(1, conf)) }}
        aria-hidden
      />

      {isTwoLine ? (
        <button
          type="button"
          onClick={onSelect}
          className="min-w-0 flex-1 cursor-pointer text-left"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-sm font-medium text-foreground">
              {pattern.title}
            </span>
            <span className="shrink-0">
              <ImpactPill impact={pattern.impact} compact />
            </span>
          </div>
          <div className="mt-1 truncate text-xs text-muted-foreground">
            {previewLine}
          </div>
        </button>
      ) : (
        <>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onSelect}
            className="h-7 min-w-0 flex-1 justify-start truncate px-1 text-sm font-normal hover:bg-transparent hover:text-foreground"
          >
            <span className="truncate">{pattern.title}</span>
          </Button>
          <span className="shrink-0">
            <ImpactPill impact={pattern.impact} compact />
          </span>
        </>
      )}

      {action && request ? (
        <ActionButton
          label="Apply"
          kind={action.kind}
          action={request}
          variant="outline"
          size="sm"
          className="h-6 shrink-0 px-2 text-[11px]"
        />
      ) : null}
    </div>
  );
}

// ────────────────────────────────────────────────────────────────────────────

const TONE: Record<PatternKind, { barClass: string }> = {
  cache_bust:      { barClass: 'bg-chart-5' },
  stuck_loop:      { barClass: 'bg-chart-1' },
  skill_emergence: { barClass: 'bg-chart-2' },
};
