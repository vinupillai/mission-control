import { useMemo, useState } from 'react';
import { useHourMatrix } from '@/hooks/useApi';
import type { HourMatrixCell } from '@/lib/api';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { HourMatrix } from '@/components/charts/HourMatrix';
import { ChartLegend, INTENSITY_LEGEND } from '@/components/charts/ChartLegend';
import { HourDrillSheet } from '@/components/charts/HourDrillSheet';
import { StatBox } from './StatBox';
import { Takeaway } from './charter/Takeaway';
import { cn } from '@/lib/utils';
import { formatCount, formatPercentRaw } from '@/lib/format';

const DAYS_WINDOW = 14;
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** Activity heatmap — weekday × hour-of-day. Click any cell to drill the hour. */
export function HourOfDayCard({ className }: { className?: string }) {
  const [drillHour, setDrillHour] = useState<number | null>(null);
  const { data, isLoading } = useHourMatrix(DAYS_WINDOW);
  const cells = data?.cells ?? [];

  const stats = useMemo(() => deriveStats(cells), [cells]);

  return (
    <Card className={cn('flex h-full flex-col', className)}>
      <CardHeader className="pb-3">
        <div className="flex items-baseline justify-between gap-2">
          <div className="min-w-0">
            <CardTitle className="text-sm">Activity heatmap</CardTitle>
            <CardDescription className="text-xs">
              Hour × day-of-week · last {DAYS_WINDOW} days · brightest cell {stats.peakCell ? `${WEEKDAYS[stats.peakCell.weekday]} ${String(stats.peakCell.hour).padStart(2, '0')}:00` : '—'}
            </CardDescription>
          </div>
          <span className="flex shrink-0 items-baseline gap-1.5 whitespace-nowrap">
            <span className="num text-xl sm:text-2xl font-semibold tracking-tight">
              {formatCount(stats.totalCalls)}
            </span>
            <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
              calls
            </span>
          </span>
        </div>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col gap-3">
        <div className="h-44 w-full">
          {isLoading ? (
            <Skeleton className="h-full w-full" />
          ) : (
            <HourMatrix cells={cells} onHourClick={(h) => setDrillHour(h)} />
          )}
        </div>

        <div className="grid grid-cols-3 gap-3">
          <StatBox
            kicker={`Busiest weekday · ${DAYS_WINDOW}d`}
            value={stats.peakDayLabel}
            sub={stats.totalCalls > 0 ? `${formatPercentRaw(stats.peakDayShare)} of all tool calls` : '—'}
            tone="primary"
          />
          <StatBox
            kicker={`Busiest period · ${DAYS_WINDOW}d`}
            value={stats.peakBandLabel}
            sub={stats.totalCalls > 0 ? `${formatPercentRaw(stats.peakBandShare)} of calls · ${bandRange(stats.peakBandLabel)}` : '—'}
            tone="positive"
          />
          <StatBox
            kicker={`Hours covered · ${DAYS_WINDOW}d`}
            value={`${stats.activeHourCount} / 24`}
            sub={stats.totalCalls > 0 ? `you've worked in ${formatPercentRaw((stats.activeHourCount / 24) * 100)} of the day's hours` : '—'}
          />
        </div>

        <ChartLegend items={INTENSITY_LEGEND} className="justify-end" />

        {stats.totalCalls > 0 && stats.peakCell && (
          <Takeaway className="mt-auto">
            Peak hour is{' '}
            <span className="font-semibold">
              {WEEKDAYS[stats.peakCell.weekday]}{' '}
              {String(stats.peakCell.hour).padStart(2, '0')}:00
            </span>{' '}
            ({formatCount(stats.peakCell.calls)} calls) — schedule deep work for
            this slot. Click any cell to drill the hour.
          </Takeaway>
        )}
      </CardContent>

      <HourDrillSheet
        hour={drillHour}
        daysWindow={DAYS_WINDOW}
        onOpenChange={(open) => !open && setDrillHour(null)}
      />
    </Card>
  );
}

// ─── Derived stats ──────────────────────────────────────────────────────────

type Band = { label: string; from: number; to: number };  // [from, to)
const TIME_BANDS: Band[] = [
  { label: 'Night',     from: 23, to: 5  },
  { label: 'Morning',   from: 5,  to: 12 },
  { label: 'Afternoon', from: 12, to: 17 },
  { label: 'Evening',   from: 17, to: 23 },
];

function inBand(h: number, b: Band): boolean {
  return b.from <= b.to ? (h >= b.from && h < b.to) : (h >= b.from || h < b.to);
}

function bandRange(label: string): string {
  const b = TIME_BANDS.find((x) => x.label === label);
  if (!b) return '';
  const fmt = (n: number) => `${String(n).padStart(2, '0')}:00`;
  return `${fmt(b.from)}–${fmt(b.to)}`;
}

function deriveStats(cells: HourMatrixCell[]) {
  let total = 0;
  const byWeekday = new Map<number, number>();
  const activeHours = new Set<number>();
  const byBand = new Map<string, number>();
  // Find the SINGLE peak cell — the one painted brightest red on the heatmap.
  let peakCell: HourMatrixCell | null = null;
  for (const c of cells) {
    total += c.calls;
    if (c.calls > 0) activeHours.add(c.hour);
    byWeekday.set(c.weekday, (byWeekday.get(c.weekday) ?? 0) + c.calls);
    const band = TIME_BANDS.find((b) => inBand(c.hour, b));
    if (band) byBand.set(band.label, (byBand.get(band.label) ?? 0) + c.calls);
    if (peakCell == null || c.calls > peakCell.calls) peakCell = c;
  }

  let peakWeekday = 0, peakWeekdayCalls = 0;
  for (const [w, v] of byWeekday) if (v > peakWeekdayCalls) { peakWeekday = w; peakWeekdayCalls = v; }

  let peakBand = '—', peakBandCalls = 0;
  for (const [b, v] of byBand) if (v > peakBandCalls) { peakBand = b; peakBandCalls = v; }

  return {
    totalCalls: total,
    peakCell,
    peakDayLabel: total > 0 ? WEEKDAYS[peakWeekday] : '—',
    peakDayShare: total > 0 ? (peakWeekdayCalls / total) * 100 : 0,
    peakBandLabel: peakBand,
    peakBandShare: total > 0 ? (peakBandCalls / total) * 100 : 0,
    activeHourCount: activeHours.size,
  };
}
