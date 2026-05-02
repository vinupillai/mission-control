import { useMemo, useState } from 'react';
import { useUsage, useHourOfDay, useHeatmap } from '@/hooks/useApi';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { CalendarHeatmap } from '@/components/charts/CalendarHeatmap';
import { MiniBars } from '@/components/charts/MiniBars';
import { Donut, type DonutSlice } from '@/components/charts/Donut';
import { ChartLegend, INTENSITY_LEGEND } from '@/components/charts/ChartLegend';
import { BucketDrillSheet } from '@/components/charts/BucketDrillSheet';
import { formatTokens, formatPercentRaw, formatCount } from '@/lib/format';
import type { UsageDay, HeatmapCell } from '@/lib/api';
import { Takeaway } from '@/components/widgets/charter/Takeaway';

const WEEKDAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const HOUR_TICKS = ['00', '06', '12', '18', '23'];
const SLICE_COLORS = ['text-chart-1', 'text-chart-2', 'text-chart-5', 'text-chart-4', 'text-chart-3'];

export function PatternsTab() {
  const heat = useHeatmap(30);
  const usage = useUsage('30d');
  const hours = useHourOfDay(30);
  const [drillTs, setDrillTs] = useState<string | null>(null);

  const onCellClick = (cell: HeatmapCell) => {
    // Open day-bucket drill at midnight local for the clicked date.
    setDrillTs(`${cell.date}T00:00:00`);
  };

  // Pull a single named peak so the bottom line names a specific hour + day,
  // not a generic roll-up. Drives the Takeaway under the row.
  const peakHour = useMemo(() => {
    const cells = hours.data?.cells ?? [];
    return cells.reduce<{ h: number; v: number } | null>(
      (acc, c) => (c.avg_per_day > (acc?.v ?? -1) ? { h: c.hour, v: c.avg_per_day } : acc),
      null,
    );
  }, [hours.data]);

  const peakWeekday = useMemo(() => {
    const days = usage.data?.days ?? [];
    if (days.length === 0) return null;
    const buckets = Array(7).fill(0);
    const seen = Array(7).fill(0);
    for (const d of days) {
      const dow = new Date(d.date + 'T00:00:00').getDay();
      const sum = d.input_tokens + d.output_tokens + d.cache_read_tokens + d.cache_create_tokens;
      buckets[dow] += sum;
      if (sum > 0) seen[dow] += 1;
    }
    let best = 0;
    let bestVal = -1;
    for (let i = 0; i < 7; i += 1) {
      const avg = seen[i] > 0 ? buckets[i] / seen[i] : 0;
      if (avg > bestVal) { bestVal = avg; best = i; }
    }
    return { dow: best, avg: bestVal };
  }, [usage.data]);

  return (
    <div className="space-y-6">
      <CalendarCard
        cells={heat.data?.cells ?? []}
        loading={heat.isLoading}
        onCellClick={onCellClick}
        selectedDate={drillTs ? drillTs.slice(0, 10) : null}
      />
      <div className="grid gap-6 lg:grid-cols-3">
        <WeekdayCard days={usage.data?.days ?? []} loading={usage.isLoading} />
        <ModelCard days={usage.data?.days ?? []} loading={usage.isLoading} />
        <HourCard cells={hours.data?.cells ?? []} loading={hours.isLoading} />
      </div>

      {peakHour && peakWeekday && (
        <Takeaway>
          Peak rhythm:{' '}
          <span className="font-semibold not-italic text-foreground">
            {WEEKDAY_LABELS[peakWeekday.dow]}s
          </span>{' '}
          carry the most tokens; busiest hour is{' '}
          <span className="font-semibold not-italic text-foreground">
            {String(peakHour.h).padStart(2, '0')}:00
          </span>
          {' '}({formatCount(peakHour.v)} avg calls/day). Click any calendar cell
          to drill into that day's sessions.
        </Takeaway>
      )}

      <BucketDrillSheet
        ts={drillTs}
        granularity="day"
        onOpenChange={(open) => !open && setDrillTs(null)}
      />
    </div>
  );
}

// ─── Calendar ───────────────────────────────────────────────────────────────

function CalendarCard({
  cells, loading, onCellClick, selectedDate,
}: {
  cells: HeatmapCell[];
  loading: boolean;
  onCellClick?: (cell: HeatmapCell) => void;
  selectedDate?: string | null;
}) {
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-sm">30-day calendar</CardTitle>
        <CardDescription className="text-xs">
          Daily tool-call density · click any day to drill into its sessions
        </CardDescription>
      </CardHeader>
      <CardContent>
        {loading
          ? <Skeleton className="h-40 max-w-[360px]" />
          : <CalendarHeatmap cells={cells} onCellClick={onCellClick} selectedDate={selectedDate} />}
      </CardContent>
    </Card>
  );
}

// ─── Weekday rollup ─────────────────────────────────────────────────────────

function WeekdayCard({ days, loading }: { days: UsageDay[]; loading: boolean }) {
  const buckets = Array(7).fill(0).map((_, i) => ({
    label: WEEKDAY_LABELS[i],
    tokens: 0,
    cost: 0,
    sessions: 0,
    daysSeen: 0,
  }));
  for (const d of days) {
    const dow = new Date(d.date + 'T00:00:00').getDay();
    const sum = d.input_tokens + d.output_tokens + d.cache_read_tokens + d.cache_create_tokens;
    buckets[dow].tokens += sum;
    buckets[dow].cost += d.cost_usd;
    buckets[dow].sessions += d.sessions;
    buckets[dow].daysSeen += sum > 0 ? 1 : 0;
  }
  const totalTokens = buckets.reduce((s, b) => s + b.tokens, 0);
  const totalDays = buckets.reduce((s, b) => s + b.daysSeen, 0);

  // Reorder Sun→Mon-first for human reading
  const ordered = [1, 2, 3, 4, 5, 6, 0].map((i) => buckets[i]);

  return (
    <Card className="flex h-full flex-col">
      <CardHeader className="pb-3">
        <CardTitle className="text-sm">By day-of-week</CardTitle>
        <CardDescription className="text-xs">
          Avg tokens / weekday · last 30 days
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col gap-2">
        {loading ? (
          <Skeleton className="h-24 w-full" />
        ) : totalDays === 0 ? (
          <Empty />
        ) : (
          <>
            <MiniBars
              height={64}
              bars={ordered.map((b) => ({
                label: b.label,
                value: b.daysSeen > 0 ? b.tokens / b.daysSeen : 0,
                tooltip: (
                  <div className="space-y-0.5 text-[11px]">
                    <div className="font-medium">{b.label}</div>
                    <div className="num text-muted-foreground">
                      {formatTokens(b.daysSeen > 0 ? b.tokens / b.daysSeen : 0)} avg ·
                      {' '}{b.daysSeen}/{Math.ceil(days.length / 7)} active
                    </div>
                  </div>
                ),
              }))}
            />
            <div className="grid grid-cols-7 text-[10px] num text-muted-foreground text-center">
              {ordered.map((b) => <span key={b.label}>{b.label.slice(0, 1)}</span>)}
            </div>
            <p className="num text-[11px] text-muted-foreground">
              {formatTokens(totalTokens)} · {totalDays} active day{totalDays === 1 ? '' : 's'} of 30
            </p>
            <ChartLegend items={INTENSITY_LEGEND} className="mt-auto justify-end" />
          </>
        )}
      </CardContent>
    </Card>
  );
}

// ─── Per-model donut ────────────────────────────────────────────────────────

function ModelCard({ days, loading }: { days: UsageDay[]; loading: boolean }) {
  // We only have totals at (date, model) granularity in the existing endpoint;
  // model breakdown isn't in /api/usage/tokens directly. Approximate from
  // sessions data instead — model-by-model totals require a small enhancement.
  // For now: aggregate "tokens by date" — the donut variant uses chart-1..5
  // arbitrarily for the daily slices. Replace with true model breakdown when
  // /api/usage/by-model lands.
  const slices: DonutSlice[] = [];
  const totalTokens = days.reduce(
    (s, d) => s + d.input_tokens + d.output_tokens + d.cache_read_tokens + d.cache_create_tokens, 0,
  );

  const totalRead   = days.reduce((s, d) => s + d.cache_read_tokens, 0);
  const totalCreate = days.reduce((s, d) => s + d.cache_create_tokens, 0);
  const totalIn     = days.reduce((s, d) => s + d.input_tokens, 0);
  const totalOut    = days.reduce((s, d) => s + d.output_tokens, 0);

  const sliceTip = (label: string, tokens: number) => (
    <div className="space-y-0.5 text-[11px]">
      <div className="font-medium">{label}</div>
      <div className="num text-muted-foreground">
        {formatTokens(tokens)} · {formatPercentRaw((tokens / (totalTokens || 1)) * 100)}
      </div>
    </div>
  );
  if (totalTokens > 0) {
    slices.push({ label: 'cache read',   value: totalRead,   colorClass: SLICE_COLORS[0], tooltip: sliceTip('cache read',   totalRead) });
    slices.push({ label: 'cache create', value: totalCreate, colorClass: SLICE_COLORS[1], tooltip: sliceTip('cache create', totalCreate) });
    slices.push({ label: 'output',       value: totalOut,    colorClass: SLICE_COLORS[2], tooltip: sliceTip('output',       totalOut) });
    slices.push({ label: 'input',        value: totalIn,     colorClass: SLICE_COLORS[3], tooltip: sliceTip('input',        totalIn) });
  }

  return (
    <Card className="flex h-full flex-col">
      <CardHeader className="pb-3">
        <CardTitle className="text-sm">Token mix</CardTitle>
        <CardDescription className="text-xs">
          Token type composition · last 30 days
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col items-center gap-3">
        {loading ? (
          <Skeleton className="aspect-square w-32 rounded-full" />
        ) : slices.length === 0 ? (
          <Empty />
        ) : (
          <>
            <Donut
              slices={slices}
              size={140}
              centerLabel={formatTokens(totalTokens)}
              centerSub="total"
              centerTooltip={
                <div className="space-y-0.5 text-[11px]">
                  <div className="font-medium">Token mix · last 30 days</div>
                  <div className="num text-muted-foreground">
                    {formatTokens(totalTokens)} total tokens
                  </div>
                </div>
              }
            />
            <ul className="grid grid-cols-2 gap-x-4 gap-y-1 text-[11px] self-stretch">
              {slices.map((s) => (
                <li key={s.label} className="flex items-center gap-1.5">
                  <span className={`h-2 w-2 rounded-sm ${s.colorClass} bg-current`} />
                  <span className="truncate">{s.label}</span>
                  <span className="num ml-auto text-muted-foreground">
                    {formatPercentRaw((s.value / totalTokens) * 100)}
                  </span>
                </li>
              ))}
            </ul>
          </>
        )}
      </CardContent>
    </Card>
  );
}

// ─── Hour-of-day (30 days) ──────────────────────────────────────────────────

function HourCard({
  cells, loading,
}: {
  cells: { hour: number; calls: number; active_days: number; avg_per_day: number }[];
  loading: boolean;
}) {
  const peak = cells.reduce<{ h: number; v: number }>(
    (acc, c) => (c.avg_per_day > acc.v ? { h: c.hour, v: c.avg_per_day } : acc),
    { h: 0, v: 0 },
  );
  return (
    <Card className="flex h-full flex-col">
      <CardHeader className="pb-3">
        <div className="flex items-baseline justify-between">
          <div>
            <CardTitle className="text-sm">By hour-of-day</CardTitle>
            <CardDescription className="text-xs">
              Avg tool calls / hour · last 30 days
            </CardDescription>
          </div>
          <span className="num text-xs text-muted-foreground">
            peak {String(peak.h).padStart(2, '0')}:00
          </span>
        </div>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col gap-2">
        {loading ? (
          <Skeleton className="h-16 w-full" />
        ) : (
          <>
            <MiniBars
              height={64}
              bars={cells.map((c) => ({
                label: `${String(c.hour).padStart(2, '0')}:00`,
                value: c.avg_per_day,
                tooltip: (
                  <div className="space-y-0.5 text-[11px]">
                    <div className="font-medium">{String(c.hour).padStart(2, '0')}:00</div>
                    <div className="num text-muted-foreground">
                      {formatCount(c.avg_per_day)} avg / day · {c.active_days} active days
                    </div>
                  </div>
                ),
              }))}
            />
            <div className="flex justify-between text-[10px] num text-muted-foreground">
              {HOUR_TICKS.map((l) => <span key={l}>{l}</span>)}
            </div>
            <ChartLegend items={INTENSITY_LEGEND} className="mt-auto justify-end" />
          </>
        )}
      </CardContent>
    </Card>
  );
}

function Empty() {
  return <p className="text-xs text-muted-foreground">No activity in this window.</p>;
}
