import { useNavigate } from '@tanstack/react-router';
import { ArrowUpRight } from 'lucide-react';
import { useHourDetail } from '@/hooks/useApi';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { Badge } from '@/components/ui/badge';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Separator } from '@/components/ui/separator';
import { MiniBars } from '@/components/charts/MiniBars';
import { ChartLegend, INTENSITY_LEGEND } from '@/components/charts/ChartLegend';
import { StatBox } from '@/components/widgets/StatBox';
import { ErrorBadge } from '@/components/widgets/ErrorBadge';
import {
  formatCount, formatCountUnit, formatDuration, formatPercent, formatPercentRaw,
} from '@/lib/format';

type Props = {
  hour: number | null;
  daysWindow?: number;
  onOpenChange: (open: boolean) => void;
};

/** Drill into a single hour-of-day across the last N days. Companion to the
 *  HourOfDayCard on Today. */
export function HourDrillSheet({ hour, daysWindow = 14, onOpenChange }: Props) {
  const open = hour != null;
  const navigate = useNavigate();
  const { data, isLoading } = useHourDetail(hour, daysWindow);

  const hourLabel = hour != null ? `${String(hour).padStart(2, '0')}:00–${String(hour).padStart(2, '0')}:59` : '';

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="flex w-full flex-col sm:max-w-md">
        <SheetHeader className="shrink-0 space-y-1.5">
          <SheetTitle className="flex items-center gap-2 text-base">
            Hour drill
            <Badge variant="outline" className="num text-[10px]">{hourLabel}</Badge>
          </SheetTitle>
          <SheetDescription className="text-xs">
            across the last {daysWindow} days
          </SheetDescription>
        </SheetHeader>

        {isLoading || !data ? (
          <div className="mt-6 space-y-3">
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-32 w-full" />
          </div>
        ) : data.summary.calls === 0 ? (
          <div className="mt-10 text-center text-sm text-muted-foreground">
            No activity recorded in this hour over the window.
          </div>
        ) : (
          <ScrollArea className="-mx-6 mt-4 flex-1 px-6">
            <div className="space-y-5 pb-6 pr-3">
              <SummarySection summary={data.summary} />
              <Separator />
              <WeekdaySection weekday={data.weekday} totalCalls={data.summary.calls} />
              <Separator />
              <ToolsSection tools={data.tools} totalCalls={data.summary.calls} />
              <Separator />
              <SessionsSection
                sessions={data.sessions}
                totalCalls={data.summary.calls}
                onOpenSession={(id) => { onOpenChange(false); navigate({ to: `/session/${id}` }); }}
              />
            </div>
          </ScrollArea>
        )}
      </SheetContent>
    </Sheet>
  );
}

// ─────────────────────────────────────────────────────────────────────────────

function SummarySection({
  summary,
}: {
  summary: { calls: number; sessions: number; active_days: number; errors: number; avg_ms: number | null };
}) {
  const errRate = summary.calls > 0 ? summary.errors / summary.calls : 0;
  return (
    <div>
      <h3 className="mb-2 text-xs font-medium uppercase tracking-wider text-muted-foreground">
        Summary
      </h3>
      <div className="grid grid-cols-2 gap-3">
        <StatBox kicker="Tool calls"  value={formatCountUnit(summary.calls, 'call')} />
        <StatBox kicker="Sessions"    value={formatCountUnit(summary.sessions, 'session')} />
        <StatBox kicker="Active days" value={formatCountUnit(summary.active_days, 'day')} />
        <StatBox
          kicker="Error rate"
          value={formatPercent(errRate)}
          tone={errRate >= 0.05 ? 'destructive' : 'default'}
        />
        {summary.avg_ms != null && (
          <StatBox kicker="Avg call" value={formatDuration(summary.avg_ms)} />
        )}
      </div>
    </div>
  );
}

// Mon-first display order; API returns 0=Sun..6=Sat.
const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0];
const WEEKDAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function WeekdaySection({
  weekday, totalCalls,
}: {
  weekday: { weekday: number; calls: number; errors: number; sessions: number; active_days: number }[];
  totalCalls: number;
}) {
  if (totalCalls === 0) return null;
  const byKey = new Map(weekday.map((w) => [w.weekday, w]));
  const ordered = WEEKDAY_ORDER.map((w, i) => {
    const data = byKey.get(w) ?? { weekday: w, calls: 0, errors: 0, sessions: 0, active_days: 0 };
    return { ...data, label: WEEKDAY_LABELS[i] };
  });
  const activeDayNames = ordered.filter((d) => d.calls > 0).map((d) => d.label);
  const subtitle = activeDayNames.length === 0
    ? 'never active at this hour'
    : activeDayNames.length === 7
      ? 'active every weekday at this hour'
      : `usually ${activeDayNames.join(' · ')} (${activeDayNames.length} of 7 weekdays)`;
  return (
    <div>
      <h3 className="mb-1 text-xs font-medium uppercase tracking-wider text-muted-foreground">
        Which weekdays you work at this hour
      </h3>
      <p className="mb-2 text-[11px] text-muted-foreground">{subtitle}</p>
      <MiniBars
        height={56}
        bars={ordered.map((d) => ({
          label: d.label,
          value: d.calls,
          tooltip: (
            <div className="space-y-0.5 text-[11px]">
              <div className="font-medium">{d.label}</div>
              <div className="num text-muted-foreground">
                {d.calls === 0
                  ? 'never active in this hour'
                  : `${formatCount(d.calls)} calls · ${d.sessions} sess · ${d.active_days} day${d.active_days === 1 ? '' : 's'}${d.errors > 0 ? ` · ${d.errors} err` : ''}`}
              </div>
            </div>
          ),
        }))}
      />
      <div className="mt-1 grid grid-cols-7 num text-[10px] text-muted-foreground text-center">
        {ordered.map((d) => <span key={d.label}>{d.label.slice(0, 1)}</span>)}
      </div>
      <ChartLegend items={INTENSITY_LEGEND} className="mt-2 justify-end" />
    </div>
  );
}

function ToolsSection({
  tools, totalCalls,
}: {
  tools: { tool_name: string; calls: number; errors: number; avg_ms: number | null }[];
  totalCalls: number;
}) {
  if (tools.length === 0) return null;
  return (
    <div>
      <h3 className="mb-2 text-xs font-medium uppercase tracking-wider text-muted-foreground">
        Tools · {tools.length}
      </h3>
      <div className="space-y-1.5">
        {tools.map((t) => {
          const pct = totalCalls > 0 ? (t.calls / totalCalls) * 100 : 0;
          return (
            <div key={t.tool_name} className="flex items-baseline justify-between gap-2 text-sm">
              <span className="truncate font-mono text-[12px]">{t.tool_name}</span>
              <span className="num text-xs text-muted-foreground">
                {formatCountUnit(t.calls, 'call')} · {formatPercentRaw(pct)}
                <ErrorBadge errors={t.errors} toolName={t.tool_name} className="ml-1" />
                {t.avg_ms != null && (
                  <span className="ml-1.5 text-muted-foreground/70">· avg {formatDuration(t.avg_ms)}</span>
                )}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function SessionsSection({
  sessions, totalCalls, onOpenSession,
}: {
  sessions: { session_id: string; project: string | null; model: string | null; calls: number; errors: number }[];
  totalCalls: number;
  onOpenSession: (id: string) => void;
}) {
  if (sessions.length === 0) return null;
  return (
    <div>
      <h3 className="mb-2 text-xs font-medium uppercase tracking-wider text-muted-foreground">
        Sessions · {sessions.length}
      </h3>
      <div className="space-y-2">
        {sessions.map((s) => {
          const pct = totalCalls > 0 ? (s.calls / totalCalls) * 100 : 0;
          return (
            <button
              key={s.session_id}
              type="button"
              onClick={() => onOpenSession(s.session_id)}
              className="block w-full rounded-md border bg-card p-2.5 text-left transition-colors hover:bg-accent/40"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-sm font-medium">
                  {s.project ?? s.session_id.slice(0, 8)}
                </span>
                <div className="flex items-center gap-2">
                  {s.model && (
                    <Badge variant="outline" className="font-mono text-[10px]">
                      {s.model.replace('claude-', '')}
                    </Badge>
                  )}
                  <ArrowUpRight className="h-3 w-3 text-muted-foreground" />
                </div>
              </div>
              <div className="mt-1 flex items-center justify-between text-xs">
                <span className="num text-muted-foreground">
                  {formatCount(s.calls)} call{s.calls === 1 ? '' : 's'}
                  <ErrorBadge errors={s.errors} sessionId={s.session_id} className="ml-1" />
                </span>
                <span className="num text-muted-foreground">{formatPercentRaw(pct)}</span>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}
