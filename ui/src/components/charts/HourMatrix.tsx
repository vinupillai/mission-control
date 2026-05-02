import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import type { HourMatrixCell } from '@/lib/api';

// Display order: Mon-first to Sun-last (most dashboards convention).
// API returns 0=Sun..6=Sat. Map order via this lookup.
const ORDER = [1, 2, 3, 4, 5, 6, 0]; // Mon, Tue, Wed, Thu, Fri, Sat, Sun
const ROW_LABELS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
const HOUR_TICKS = [0, 6, 12, 18, 23];

type Props = {
  cells: HourMatrixCell[];
  /** Click an hour-column to drill — fires once per click with the hour. */
  onHourClick?: (hour: number) => void;
};

/** 7 × 24 weekday × hour heatmap. GitHub-style intensity grid. */
export function HourMatrix({ cells, onHourClick }: Props) {
  // Group cells by (weekday, hour) for fast lookup.
  const byKey = new Map<string, HourMatrixCell>();
  for (const c of cells) byKey.set(`${c.weekday}:${c.hour}`, c);
  const max = cells.reduce((m, c) => Math.max(m, c.calls), 0);

  return (
    <TooltipProvider delayDuration={80}>
      <div className="flex h-full flex-col gap-1.5">
        {/* Hour-axis tick labels (top) */}
        <div
          aria-hidden
          className="grid shrink-0 pl-6 num text-[9px] text-muted-foreground"
          style={{ gridTemplateColumns: 'repeat(24, minmax(0, 1fr))' }}
        >
          {Array.from({ length: 24 }).map((_, h) => (
            <span key={h} className="text-center">
              {HOUR_TICKS.includes(h) ? String(h).padStart(2, '0') : ''}
            </span>
          ))}
        </div>

        {/* 7 rows × 24 columns. Each row is flex-1 so the grid fills the
            parent's height — pair with a fixed-height wrapper outside. */}
        <div className="flex flex-1 flex-col gap-[3px]">
          {ORDER.map((weekday, rowIdx) => (
            <div
              key={weekday}
              className="grid flex-1 items-stretch gap-[3px]"
              style={{ gridTemplateColumns: '20px repeat(24, minmax(0, 1fr))' }}
            >
              <span className="num self-center text-[10px] text-muted-foreground text-center">
                {ROW_LABELS[rowIdx]}
              </span>
              {Array.from({ length: 24 }).map((_, h) => {
                const cell = byKey.get(`${weekday}:${h}`) ?? {
                  weekday, hour: h, calls: 0, active_days: 0, errors: 0,
                };
                return (
                  <Cell
                    key={h}
                    cell={cell}
                    max={max}
                    onClick={onHourClick}
                  />
                );
              })}
            </div>
          ))}
        </div>
      </div>
    </TooltipProvider>
  );
}

function Cell({
  cell, max, onClick,
}: {
  cell: HourMatrixCell;
  max: number;
  onClick?: (hour: number) => void;
}) {
  const r = max > 0 ? cell.calls / max : 0;
  const empty = cell.calls === 0;
  const clickable = !!onClick && !empty;

  const baseClass = cn(
    'h-full w-full rounded-sm transition-all',
    cellClass(r, empty),
    cell.errors > 0 && 'outline outline-1 outline-destructive/70',
    clickable
      ? 'cursor-pointer hover:ring-2 hover:ring-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
      : '',
  );

  const tooltip = (
    <TooltipContent side="top">
      <div className="space-y-0.5 text-[11px]">
        <div className="font-medium">
          {weekdayName(cell.weekday)} · {String(cell.hour).padStart(2, '0')}:00
        </div>
        <div className="num text-muted-foreground">
          {empty
            ? 'no activity'
            : `${cell.calls} call${cell.calls === 1 ? '' : 's'}${cell.errors > 0 ? ` · ${cell.errors} err` : ''} · ${cell.active_days} day${cell.active_days === 1 ? '' : 's'}`}
        </div>
        {clickable && <div className="text-[10px] text-muted-foreground">click to drill the hour</div>}
      </div>
    </TooltipContent>
  );

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {clickable ? (
          <button
            type="button"
            onClick={() => onClick(cell.hour)}
            className={baseClass}
            aria-label={`${weekdayName(cell.weekday)} ${String(cell.hour).padStart(2, '0')}:00 — ${cell.calls} calls`}
          />
        ) : (
          <div
            className={baseClass}
            aria-label={`${weekdayName(cell.weekday)} ${String(cell.hour).padStart(2, '0')}:00 — ${cell.calls} calls`}
          />
        )}
      </TooltipTrigger>
      {tooltip}
    </Tooltip>
  );
}

function cellClass(r: number, empty: boolean): string {
  if (empty) return 'bg-chart-2/10';
  if (r >= 0.85) return 'bg-chart-5';
  if (r >= 0.6)  return 'bg-chart-1';
  if (r >= 0.3)  return 'bg-chart-2';
  return 'bg-chart-2/55';
}

function weekdayName(w: number): string {
  return ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][w];
}
