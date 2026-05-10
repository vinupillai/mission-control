import { useMemo, useState } from 'react';
import { Wrench, AlertTriangle, Activity, Clock, FolderTree, Layers, Sparkles } from 'lucide-react';
import { SmartBack } from '@/components/shell/SmartBack';
import { useNavigate, useRouter } from '@tanstack/react-router';
import { useDrillNav } from '@/lib/use-drill-nav';
import { pushReturnContext } from '@/lib/return-context';
import { useToolDetail, useByTool, useHarnessCharter } from '@/hooks/useApi';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Badge } from '@/components/ui/badge';
import { KpiTile } from './KpiTile';
import { RankList, type RankItem } from './RankList';
import { ActionConfirmSheet } from '@/components/widgets/ActionConfirmSheet';
import { primitiveToActionRequest } from '@/components/widgets/charter/primitiveToActionRequest';
import { formatCount, formatCountUnit, formatDuration, formatPercentRaw, formatRelativeTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { CharterPrimitive } from '@/lib/api';

export function ToolDetailPage({ toolName }: { toolName: string }) {
  const navigate = useNavigate();
  const router = useRouter();
  const drillNav = useDrillNav();
  const qc = useQueryClient();
  const { data, isLoading, isError } = useToolDetail(toolName);
  const { data: byTool } = useByTool('30d', 50);
  const { data: charter } = useHarnessCharter();
  const [applyTarget, setApplyTarget] = useState<CharterPrimitive | null>(null);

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
        <div className="grid grid-cols-2 gap-4 md:grid-cols-3">
          {Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-28" />)}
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
    anchorId: `rank-project-${p.project}`,
  }));

  // Drill to replay positioned at the failing tool_use_id. Pushes a return-
  // context key so SmartBack lands on this page; the replay route reads
  // `?event=` to set its initial scrubber position.
  const drillToFailingEvent = (sessionId: string, toolUseId: string) => {
    const key = pushReturnContext({
      label: `Tool · ${data.tool_name}`,
      to: `/tool-detail/${encodeURIComponent(data.tool_name)}`,
    });
    navigate({
      to: `/replay/${sessionId}?event=${encodeURIComponent(toolUseId)}&return=${key}` as never,
    });
  };

  return (
    <div className="space-y-6">
      <SmartBack fallback={goBack} />

      <div className="space-y-1">
        <div className="flex items-center gap-2">
          <Wrench className="h-4 w-4 text-chart-2" />
          <Badge variant="outline" className="text-[10px] uppercase tracking-wider">Tool</Badge>
        </div>
        <h1 className="num text-xl sm:text-2xl font-semibold tracking-tight">{data.tool_name}</h1>
        <p className="num text-xs text-muted-foreground">
          {t.first_seen ? formatRelativeTime(t.first_seen) : '—'} → {t.last_seen ? formatRelativeTime(t.last_seen) : '—'}
          {' · '}{formatCountUnit(t.sessions, 'session')}
        </p>
      </div>

      {/* 3 KPI tiles — Total calls / Errors / p95 latency. Median dropped (it
          repeats the distribution card below). p99/avg subtitles dropped (same
          reason). p95 sparkline dropped — it would have to plot true latency
          trend, which the trend_14d payload doesn't carry. */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <KpiTile
          icon={<Activity />}
          label="Total calls"
          value={formatCount(t.calls)}
          subtitle={formatCountUnit(t.sessions, 'session')}
          spark={callsTrend}
          sparkLegend="14-day calls"
          tooltip={
            <>
              <div className="font-medium">Total invocations of this tool</div>
              <div className="text-muted-foreground">
                Number of times the harness called <span className="num">{data.tool_name}</span> across
                every session in scope. Subtitle counts the distinct sessions that contributed.
                Sparkline is the daily-call trend over the last 14 days — useful for spotting ramps
                and decay against the baseline volume.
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
                Calls where the tool returned an error or threw. Subtitle expresses errors as a
                percentage of total calls — a stable read above the noise floor (≥ 5% sustained)
                suggests the harness is invoking it incorrectly or the upstream is unreliable.
                Sparkline = 14-day error count.
              </div>
            </>
          }
        />
        <KpiTile
          icon={<Clock />}
          label="p95 latency"
          value={t.p95_ms != null ? formatDuration(t.p95_ms) : '—'}
          tooltip={
            <>
              <div className="font-medium">95th-percentile call duration</div>
              <div className="text-muted-foreground">
                95% of this tool's calls finished faster than this. Use p95 to set timeout budgets
                and to compare a tool's worst-case cost across surfaces. The full distribution
                (p50 / p95 / p99 / avg) sits in the card below. Numbers exclude tool calls capped
                at 10 minutes (orphan calls from crashed sessions).
              </div>
            </>
          }
        />
      </div>

      {/* Recent errors lead the page when this tool has any. Otherwise they
          sit at the bottom — the KPI strip already shows 0 errors so there's
          no triage urgency, and latency / fleet / primitives become the more
          useful narrative. */}
      {t.errors > 0 && (
        <RecentErrorsCard
          toolName={data.tool_name}
          errors={data.recent_errors}
          onDrill={drillToFailingEvent}
        />
      )}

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

      <div className="grid items-start gap-6 lg:grid-cols-2">
        <FleetComparisonCard tool={t} fleet={byTool?.items ?? []} />
        <RelatedPrimitivesCard
          toolName={data.tool_name}
          allPrimitives={charter?.primitives ?? []}
          onApply={(p) => setApplyTarget(p)}
        />
      </div>

      {t.errors === 0 && (
        <RecentErrorsCard
          toolName={data.tool_name}
          errors={data.recent_errors}
          onDrill={drillToFailingEvent}
        />
      )}

      {applyTarget ? (() => {
        const req = primitiveToActionRequest(applyTarget);
        if (!req) return null;
        return (
          <ActionConfirmSheet
            open
            onOpenChange={(o) => !o && setApplyTarget(null)}
            action={req}
            kind={req.kind}
            onApplied={() => {
              toast.success(`Installed ${applyTarget.title}`);
              setApplyTarget(null);
              qc.invalidateQueries({ queryKey: ['harness-charter'] });
              qc.invalidateQueries({ queryKey: ['actions-log'] });
            }}
          />
        );
      })() : null}
    </div>
  );
}

function LatencyDistributionCard({ totals }: { totals: ToolDetailTotals }) {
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
      </CardContent>
    </Card>
  );
}

type ToolDetailTotals = {
  calls: number; errors: number; error_rate: number;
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

function FleetComparisonCard({
  tool, fleet,
}: {
  tool: ToolDetailTotals;
  fleet: { tool_name: string; calls: number; errors: number; avg_ms: number | null }[];
}) {
  // Two-bar comparison per metric — this tool above, fleet average below.
  // Avg-ms can be null on tools without latency samples; treat as zero.
  const fleetCalls   = fleet.reduce((s, x) => s + x.calls, 0);
  const fleetErrors  = fleet.reduce((s, x) => s + x.errors, 0);
  const fleetAvgMs   = fleet.length > 0
    ? fleet.reduce((s, x) => s + (x.avg_ms ?? 0), 0) / fleet.length
    : 0;
  const fleetErrRate = fleetCalls > 0 ? fleetErrors / fleetCalls : 0;
  const avgCallsPerTool = fleet.length > 0 ? fleetCalls / fleet.length : 0;
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-sm">
          <Layers className="h-3.5 w-3.5 text-chart-1" />
          This tool vs fleet
        </CardTitle>
        <CardDescription className="text-xs">
          how this tool compares to the {fleet.length === 0 ? 'fleet' : `other ${fleet.length - 1}`} tools across 30d
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-2">
        <ComparisonBar
          label="Calls"
          tool={tool.calls}
          fleet={avgCallsPerTool}
          format={(v) => formatCount(Math.round(v))}
        />
        <ComparisonBar
          label="Error rate"
          tool={tool.error_rate * 100}
          fleet={fleetErrRate * 100}
          format={(v) => formatPercentRaw(v)}
        />
        <ComparisonBar
          label="Avg ms"
          tool={tool.avg_ms ?? 0}
          fleet={fleetAvgMs}
          format={(v) => formatDuration(v)}
        />
      </CardContent>
    </Card>
  );
}

function ComparisonBar({
  label, tool, fleet, format,
}: {
  label: string;
  tool: number;
  fleet: number;
  format: (v: number) => string;
}) {
  const max = Math.max(tool, fleet, 1);
  const toolPct  = (tool / max) * 100;
  const fleetPct = (fleet / max) * 100;
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-muted-foreground">
        <span>{label}</span>
        <span className="num normal-case tracking-normal text-foreground/80">
          {format(tool)} <span className="text-muted-foreground">vs fleet {format(fleet)}</span>
        </span>
      </div>
      <div className="space-y-1">
        <div className="h-2 w-full overflow-hidden rounded bg-muted/30">
          <div className="h-2 rounded bg-chart-1" style={{ width: `${toolPct}%` }} aria-label={`${label} tool`} />
        </div>
        <div className="h-2 w-full overflow-hidden rounded bg-muted/30">
          <div className="h-2 rounded bg-muted-foreground/40" style={{ width: `${fleetPct}%` }} aria-label={`${label} fleet`} />
        </div>
      </div>
    </div>
  );
}

function RelatedPrimitivesCard({
  toolName, allPrimitives, onApply,
}: {
  toolName: string;
  allPrimitives: CharterPrimitive[];
  onApply: (p: CharterPrimitive) => void;
}) {
  // Primitives whose patterns reference this tool, plus any tools-component
  // primitives — first match per group, capped at 4 to keep the card light.
  const related = useMemo<CharterPrimitive[]>(() => {
    const lc = toolName.toLowerCase();
    const out: CharterPrimitive[] = [];
    const seen = new Set<string>();
    for (const p of allPrimitives) {
      const matches = (p.patterns ?? []).some((pid) => pid.toLowerCase().includes(lc));
      if (matches && !seen.has(p.id)) {
        out.push(p);
        seen.add(p.id);
      }
    }
    for (const p of allPrimitives) {
      if (out.length >= 4) break;
      if (p.component === 'tools' && !seen.has(p.id)) {
        out.push(p);
        seen.add(p.id);
      }
    }
    return out;
  }, [toolName, allPrimitives]);

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-sm">
          <Sparkles className="h-3.5 w-3.5 text-chart-3" />
          Related charter primitives
        </CardTitle>
        <CardDescription className="text-xs">
          install application-legibility or invariant primitives that target this tool
        </CardDescription>
      </CardHeader>
      <CardContent>
        {related.length === 0 ? (
          <p className="text-xs italic text-muted-foreground">
            No charter primitives map directly to this tool yet.
          </p>
        ) : (
          <ul className="space-y-2">
            {related.map((p) => (
              <li
                key={p.id}
                className="flex items-start justify-between gap-3 rounded-md border bg-muted/10 p-2.5"
              >
                <div className="min-w-0 flex-1">
                  <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
                    {p.component} × {p.control_type} · {p.action.kind}
                  </div>
                  <div className="truncate text-xs font-medium">{p.title}</div>
                </div>
                <button
                  type="button"
                  onClick={() => onApply(p)}
                  className="shrink-0 rounded-md border border-chart-1/30 bg-chart-1/10 px-2 py-1 text-[10px] font-medium text-chart-1 hover:bg-chart-1/20"
                >
                  Install →
                </button>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function RecentErrorsCard({
  toolName, errors, onDrill,
}: {
  toolName: string;
  errors: { tool_use_id: string; session_id: string; ts: string; duration_ms: number | null; error_text: string | null }[];
  onDrill: (sessionId: string, toolUseId: string) => void;
}) {
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-sm">
          <AlertTriangle className="h-3.5 w-3.5 text-destructive" />
          Recent errors
        </CardTitle>
        <CardDescription className="text-xs">
          last {errors.length === 1 ? 'error' : `${errors.length} errors`} for {toolName} · click a row to replay the failing call
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-1.5 pb-4">
        {errors.length === 0 ? (
          <p className="text-xs text-muted-foreground">No errors recorded for this tool.</p>
        ) : errors.map((e) => (
          <button
            key={e.tool_use_id}
            type="button"
            onClick={() => onDrill(e.session_id, e.tool_use_id)}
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
