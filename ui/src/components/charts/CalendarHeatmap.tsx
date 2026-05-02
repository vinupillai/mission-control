import { useMemo } from 'react';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { formatTokens, formatCost } from '@/lib/format';
import type { HeatmapCell } from '@/lib/api';

type Props = {
  cells: HeatmapCell[];
  /** Click a cell to filter the rest of the page. Phase-2 wiring. */
  onCellClick?: (cell: HeatmapCell) => void;
  selectedDate?: string | null;
};

/**
 * 30-day calendar heatmap, 7 columns wide (week rows top-to-bottom).
 * Intensity buckets: 0 / low / mid / high / peak by token count quartile.
 */
export function CalendarHeatmap({ cells, onCellClick, selectedDate }: Props) {
  const { rows, max } = useMemo(() => {
    if (cells.length === 0) return { rows: [], max: 0 };
    // Pad start so that the first cell aligns with day-of-week.
    const firstDow = new Date(cells[0].date + 'T00:00:00').getDay(); // 0=Sun
    const lead = firstDow; // empty cells before first day
    const padded: (HeatmapCell | null)[] = [
      ...Array(lead).fill(null),
      ...cells,
    ];
    while (padded.length % 7 !== 0) padded.push(null);
    const rows: (HeatmapCell | null)[][] = [];
    for (let i = 0; i < padded.length; i += 7) rows.push(padded.slice(i, i + 7));
    const max = Math.max(...cells.map((c) => c.tokens), 1);
    return { rows, max };
  }, [cells]);

  const dayLabels = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

  // Cap calendar block at ~360px wide (7 × 44px + gaps) so it reads as a
  // calendar, not a wall. Hint at click via cursor change on each cell.
  return (
    <TooltipProvider delayDuration={80}>
      <div className="space-y-2">
        <div className="flex items-end justify-between text-xs text-muted-foreground">
          <span>Last {cells.length} days</span>
          <Legend />
        </div>
        <div className="w-full max-w-[360px] space-y-1">
          {/* Day-of-week column headers */}
          <div className="grid grid-cols-7 gap-1 text-[10px] text-muted-foreground">
            {dayLabels.map((d, i) => (
              <span key={i} className="text-center">{d}</span>
            ))}
          </div>
          {rows.map((row, ri) => (
            <div key={ri} className="grid grid-cols-7 gap-1">
              {row.map((cell, ci) => (
                <Cell
                  key={ci}
                  cell={cell}
                  max={max}
                  selected={!!cell && cell.date === selectedDate}
                  onClick={onCellClick}
                />
              ))}
            </div>
          ))}
        </div>
        {onCellClick && (
          <p className="text-[10px] text-muted-foreground/80">
            Click any day to drill into its sessions
          </p>
        )}
      </div>
    </TooltipProvider>
  );
}

function Cell({
  cell,
  max,
  selected,
  onClick,
}: {
  cell: HeatmapCell | null;
  max: number;
  selected?: boolean;
  onClick?: (c: HeatmapCell) => void;
}) {
  if (!cell) return <span aria-hidden className="h-9 w-full" />;

  const intensity = cell.tokens === 0 ? 0 : Math.min(1, cell.tokens / max);
  const bucket = intensity === 0 ? 0 : Math.ceil(intensity * 4); // 1..4
  const isInteractive = !!onClick && cell.tokens > 0;

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={() => isInteractive && onClick(cell)}
          disabled={!isInteractive}
          aria-label={`${cell.date}: ${cell.sessions} sessions, ${formatTokens(cell.tokens)} tokens`}
          className={cn(
            'h-9 w-full rounded-sm transition-all',
            isInteractive
              ? 'cursor-pointer hover:scale-110 hover:ring-2 hover:ring-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
              : 'cursor-default',
            cell.is_today && 'ring-1 ring-primary/70',
            selected && 'ring-2 ring-primary',
            bucketClass(bucket),
          )}
        />
      </TooltipTrigger>
      <TooltipContent side="top">
        <div className="space-y-0.5 text-[11px]">
          <div className="font-medium">{cell.date}{cell.is_today ? ' · today' : ''}</div>
          <div className="num text-muted-foreground">
            {cell.sessions} session{cell.sessions === 1 ? '' : 's'} · {formatTokens(cell.tokens)} · {formatCost(cell.cost_usd)}
          </div>
        </div>
      </TooltipContent>
    </Tooltip>
  );
}

function bucketClass(b: number) {
  switch (b) {
    case 0: return 'bg-muted/40';
    case 1: return 'bg-primary/15';
    case 2: return 'bg-primary/35';
    case 3: return 'bg-primary/60';
    case 4: return 'bg-primary/90';
    default: return 'bg-muted/40';
  }
}

function Legend() {
  return (
    <div className="flex items-center gap-1 text-[10px] text-muted-foreground">
      <span>less</span>
      {[0, 1, 2, 3, 4].map((b) => (
        <span key={b} className={cn('h-2.5 w-2.5 rounded-sm', bucketClass(b))} />
      ))}
      <span>more</span>
    </div>
  );
}
