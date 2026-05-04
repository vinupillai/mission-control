import { useMemo } from 'react';
import { Wrench, AlertTriangle, Activity, Clock, FolderTree } from 'lucide-react';
import { SmartBack } from '@/components/shell/SmartBack';
import { useNavigate, useRouter } from '@tanstack/react-router';
import { useDrillNav } from '@/lib/use-drill-nav';
import { useToolDetail } from '@/hooks/useApi';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Badge } from '@/components/ui/badge';
import { ChartLegend } from '@/components/charts/ChartLegend';
import { KpiTile } from './KpiTile';
import { RankList, type RankItem } from './RankList';
import { formatCount, formatCountUnit, formatDuration, formatPercentRaw, formatRelativeTime } from '@/lib/format';
import { cn } from '@/lib/utils';

export function ToolDetailPage({ toolName }: { toolName: string }) {
  const navigate = useNavigate();
  const router = useRouter();
  const drillNav = useDrillNav();
  const { data, isLoading, isError } = useToolDetail(toolName);

  const goBack = () => {
    if (window.history.length > 1) router.history.back();
    else navigate({ to: '/today' });
  };

  if (isError) {
    return (
      <div className="space-y-4">
        <SmartBack fallback={goBack} />
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Tool not found</CardTitle>
            <CardDescription>
              No call history for <code className="num">{toolName}</code>.
            </CardDescription>
          </CardHeader>
        </Card>
      </div>
    );
  }
  if (isLoading || !data) {
    return (
      <div className="space-y-4">
        <SmartBack fallback={goBack} />
        <Skeleton className="h-12 w-72" />
        <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-28" />)}
        </div>
        <Skeleton className="h-72" />
      </div>
    );
  }

  const t = data.totals;
  const callsTrend  = data.trend_14d.map((d) => d.calls);
  const errorsTrend = data.trend_14d.map((d) => d.errors);

  const projectItems: RankItem[] = data.by_project.map((p) => ({
    label: p.project,
    value: formatCount(p.calls),
    share: t.calls > 0 ? p.calls / t.calls : 0,
    badge: p.errors > 0 ? `${p.errors} err` : undefined,
    badgeTone: p.errors > 0 ? 'destructive' : 'muted',
    onClick: () => drillNav(`/project/${p.project}`, `Project · ${p.project}`),
  }));

  return (
    <div className="space-y-6">
      <SmartBack fallback={goBack} />

      <div className="space-y-1">
        <div className="flex items-center gap-2">
          <Wrench className="h-4 w-4 text-chart-2" />
          <Badge variant="outline" className="text-[10px] uppercase tracking-wider">
            Tool
          </Badge>
        </div>
        <h1 className="num text-2xl font-semibold tracking-tight">{data.tool_name}</h1>
        <p className="text-xs text-muted-foreground">
          first seen {t.first_seen ? formatRelativeTime(t.first_seen) : '—'} ·
          last used {t.last_seen ? formatRelativeTime(t.last_seen) : '—'} ·
          across {formatCountUnit(t.sessions, 'session')}
        </p>
      </div>

      <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
        <KpiTile
          icon={<Activity />}
          label="Total calls"
          value={formatCount(t.calls)}
          subtitle={`${formatCountUnit(t.sessions, 'session')}`}
          spark={callsTrend}
          sparkLegend="14-day calls"
          tooltip={
            <>
              <div className="font-medium">Total invocations of this tool</div>
              <div className="text-muted-foreground">
                Number of times the harness called <span className="num">{data.tool_name}</span> across
                every session in scope. The subtitle counts the distinct sessions that contributed.
                The sparkline shows the daily-call trend over the last 14 days — useful for spotting
                ramps and decay against the baseline volume.
              </div>
            </>
          }
        />
        <KpiTile
          icon={<AlertTriangle />}
          label="Errors"
          value={formatCount(t.errors)}
          subtitle={t.calls > 0 ? `${formatPercentRaw(t.error_rate * 100)} error rate` : undefined}
          spark={errorsTrend}
          sparkLegend="14-day errors"
          tooltip={
            <>
              <div className="font-medium">Failed invocations of this tool</div>
              <div className="text-muted-foreground">
                Calls where the tool returned an error or threw. The subtitle expresses errors as a
                percentage of total calls — a stable read above your tool's noise floor (≥ 5%
                sustained) suggests the harness is invoking it incorrectly or the upstream is
                unreliable. Sparkline = 14-day error count.
              </div>
            </>
          }
        />
        <KpiTile
          icon={<Clock />}
          label="p95 latency"
          value={t.p95_ms != null ? formatDuration(t.p95_ms) : '—'}
          subtitle={t.p99_ms != null ? `p99 ${formatDuration(t.p99_ms)}` : undefined}
          spark={callsTrend}
          sparkLegend="14-day calls"
          tooltip={
            <>
              <div className="font-medium">95th-percentile call duration</div>
              <div className="text-muted-foreground">
                95% of this tool's calls finished faster than this. The subtitle shows P99 — the
                tail-of-the-tail. Use P95 to set timeout budgets and to compare a tool's worst-case
                cost across surfaces. Numbers exclude tool calls capped at 10 minutes (orphan
                calls from crashed sessions).
              </div>
            </>
          }
        />
        <KpiTile
          icon={<Clock />}
          label="Median latency"
          value={t.p50_ms != null ? formatDuration(t.p50_ms) : '—'}
          subtitle={t.avg_ms != null ? `avg ${formatDuration(t.avg_ms)}` : undefined}
          spark={callsTrend}
          sparkLegend="14-day calls"
          tooltip={
            <>
              <div className="font-medium">Median (P50) call duration</div>
              <div className="text-muted-foreground">
                Half of this tool's calls finished faster than this, half slower. The subtitle
                shows the arithmetic mean — when mean ≫ P50, a few slow tail calls are dragging
                the average and you should look at P95/P99 instead.
              </div>
            </>
          }
        />
      </div>

      <div className="grid items-start gap-6 lg:grid-cols-2">
        <LatencyDistributionCard totals={t} />
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-sm">
              <FolderTree className="h-3.5 w-3.5 text-chart-2" />
              Top projects
            </CardTitle>
            <CardDescription className="text-xs">
              {data.by_project.length} project{data.by_project.length === 1 ? '' : 's'} use this tool · click to drill
            </CardDescription>
          </CardHeader>
          <CardContent>
            <RankList items={projectItems} empty={`No project bound to ${toolName} yet.`} />
          </CardContent>
        </Card>
      </div>

      <RecentErrorsCard
        toolName={data.tool_name}
        errors={data.recent_errors}
        onOpenSession={(sid) => drillNav(`/session/${sid}`, `Session · ${sid.slice(0, 6)}`)}
      />
    </div>
  );
}

function LatencyDistributionCard({ totals }: { totals: ToolDetailTotals }) {
  // A compact "p50 → p95 → p99" stat strip on a shared scale; visual cue is
  // the relative-position bar so the user sees how fat the tail is without
  // needing axis labels.
  const max = useMemo(
    () => Math.max(totals.p50_ms ?? 0, totals.p95_ms ?? 0, totals.p99_ms ?? 0, totals.avg_ms ?? 0, 1),
    [totals],
  );
  const pct = (v: number | null) => v == null ? 0 : Math.max(2, (v / max) * 100);
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-sm">
          <Clock className="h-3.5 w-3.5 text-chart-1" />
          Latency distribution
        </CardTitle>
        <CardDescription className="text-xs">
          p50 / p95 / p99 from completed calls · scaled to p99
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <LatencyBar label="p50" value={totals.p50_ms} pct={pct(totals.p50_ms)} tone="bg-chart-2" />
        <LatencyBar label="p95" value={totals.p95_ms} pct={pct(totals.p95_ms)} tone="bg-chart-1" />
        <LatencyBar label="p99" value={totals.p99_ms} pct={pct(totals.p99_ms)} tone="bg-chart-5" />
        <LatencyBar label="avg" value={totals.avg_ms} pct={pct(totals.avg_ms)} tone="bg-muted-foreground/40" />
        <ChartLegend
          className="pt-1"
          items={[
            { kind: 'series', label: 'p50', colorClass: 'text-chart-2' },
            { kind: 'series', label: 'p95', colorClass: 'text-chart-1' },
            { kind: 'series', label: 'p99', colorClass: 'text-chart-5' },
            { kind: 'series', label: 'avg', colorClass: 'text-muted-foreground' },
          ]}
        />
      </CardContent>
    </Card>
  );
}

type ToolDetailTotals = {
  p50_ms: number | null; p95_ms: number | null; p99_ms: number | null; avg_ms: number | null;
};

function LatencyBar({ label, value, pct, tone }: { label: string; value: number | null; pct: number; tone: string }) {
  return (
    <div className="grid grid-cols-[40px_1fr_70px] items-center gap-3 text-[11px]">
      <span className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</span>
      <div className="h-2 w-full overflow-hidden rounded-sm bg-muted/40">
        <div className={cn('h-full rounded-sm transition-[width]', tone)} style={{ width: `${pct}%` }} />
      </div>
      <span className="num text-right">{value != null ? formatDuration(value) : '—'}</span>
    </div>
  );
}

function RecentErrorsCard({
  toolName, errors, onOpenSession,
}: {
  toolName: string;
  errors: { tool_use_id: string; session_id: string; ts: string; duration_ms: number | null; error_text: string | null }[];
  onOpenSession: (sid: string) => void;
}) {
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-sm">
          <AlertTriangle className="h-3.5 w-3.5 text-destructive" />
          Recent errors
        </CardTitle>
        <CardDescription className="text-xs">
          last 10 errors for {toolName} · click a row to open the session it came from
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-1.5 pb-4">
        {errors.length === 0 ? (
          <p className="text-xs text-muted-foreground">No errors recorded for this tool.</p>
        ) : errors.map((e) => (
          <button
            key={e.tool_use_id}
            type="button"
            onClick={() => onOpenSession(e.session_id)}
            className="group flex w-full min-w-0 items-center gap-2.5 rounded-md border bg-muted/15 px-3 py-2 text-left hover:bg-muted/30"
          >
            <Wrench className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            <span className="num shrink-0 text-[11px] text-muted-foreground">
              {formatRelativeTime(e.ts)}
            </span>
            {e.duration_ms != null && (
              <span className="num shrink-0 text-[11px] text-muted-foreground">
                · {formatDuration(e.duration_ms)}
              </span>
            )}
            <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">
              {e.error_text ?? 'no error text captured'}
            </span>
            <span className="num shrink-0 text-[10px] text-muted-foreground/70">
              {e.session_id.slice(0, 6)}
            </span>
          </button>
        ))}
      </CardContent>
    </Card>
  );
}




