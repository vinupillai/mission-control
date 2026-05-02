import { useMemo, useState } from 'react';
import { Network } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { StatBox } from '@/components/widgets/StatBox';
import { Takeaway } from '@/components/widgets/charter/Takeaway';
import { PrimitiveRow } from '@/components/widgets/charter/PrimitiveRow';
import { ActionConfirmSheet } from '@/components/widgets/ActionConfirmSheet';
import { primitiveToActionRequest } from '@/components/widgets/charter/primitiveToActionRequest';
import { useHarnessCharter, useHarnessSubagents } from '@/hooks/useApi';
import { formatCount, formatDuration, formatPercent } from '@/lib/format';
import { cn } from '@/lib/utils';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { CharterPrimitive } from '@/lib/api';

const TOP_PAIRS = 12;

// Strip the user's home-dir prefix on cwd-style paths so labels read short.
const shortenLabel = (s: string | null) => (s ?? '(unknown project)').replace(/^\/Users\/[^/]+\//, '~/');

type DispatchPair = {
  project: string;
  agentType: string;
  count: number;
  errors: number;
  durationsMs: number[];
};

export function HarnessSubagentsTab() {
  const qc = useQueryClient();
  const { data: charter, isLoading: loadingCharter } = useHarnessCharter();
  const { data: subagents, isLoading: loadingSubagents } = useHarnessSubagents('30d', 200);
  const [applyTarget, setApplyTarget] = useState<CharterPrimitive | null>(null);

  const primitives = useMemo(
    () => (charter?.primitives ?? []).filter((p) => p.component === 'sub-agents'),
    [charter],
  );

  // Aggregate parents → children into project × agent-type pairs. This is the
  // same data the chord visualised, but as a ranked list — every row reads
  // top-to-bottom in one sweep.
  const { pairs, parentTotal, childTotal, errorTotal, avgMs } = useMemo(() => {
    if (!subagents || subagents.parents.length === 0) {
      return { pairs: [] as DispatchPair[], parentTotal: 0, childTotal: 0, errorTotal: 0, avgMs: null as number | null };
    }
    const map = new Map<string, DispatchPair>();
    let errors = 0;
    const allDurations: number[] = [];
    for (const p of subagents.parents) {
      const proj = shortenLabel(p.parent_project);
      for (const c of p.children) {
        const key = `${proj}::${c.agent_type}`;
        const row = map.get(key) ?? { project: proj, agentType: c.agent_type, count: 0, errors: 0, durationsMs: [] };
        row.count += 1;
        if (c.status === 'error') row.errors += 1;
        if (c.duration_ms != null) row.durationsMs.push(c.duration_ms);
        map.set(key, row);
        if (c.duration_ms != null) allDurations.push(c.duration_ms);
        if (c.status === 'error') errors += 1;
      }
    }
    const sorted = Array.from(map.values())
      .sort((a, b) => b.count - a.count)
      .slice(0, TOP_PAIRS);
    return {
      pairs: sorted,
      parentTotal: subagents.summary.parents,
      childTotal: subagents.summary.children,
      errorTotal: errors,
      avgMs: allDurations.length > 0 ? allDurations.reduce((s, d) => s + d, 0) / allDurations.length : null,
    };
  }, [subagents]);

  const errRate = childTotal > 0 ? errorTotal / childTotal : 0;
  const maxCount = Math.max(1, ...pairs.map((p) => p.count));

  // Takeaway — top pair with hard numbers.
  const takeawayLine = useMemo(() => {
    if (pairs.length === 0) return 'No sub-agent dispatches in the current window.';
    const top = pairs[0];
    const share = childTotal > 0 ? top.count / childTotal : 0;
    return `${top.project} dispatches ${top.agentType} ${formatCount(top.count)}× — ${formatPercent(share)} of all sub-agent runs concentrated on one pair.`;
  }, [pairs, childTotal]);

  const onApplied = () => {
    if (applyTarget) toast.success(`Installed ${applyTarget.title}`);
    setApplyTarget(null);
    qc.invalidateQueries({ queryKey: ['harness-charter'] });
    qc.invalidateQueries({ queryKey: ['actions-log'] });
  };
  const action = applyTarget ? primitiveToActionRequest(applyTarget) : null;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center gap-3">
        <Network className="h-5 w-5 text-muted-foreground" />
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-base font-semibold">Sub-agents</h2>
            <Badge variant="outline" className="text-[10px]">Component 7 · Sub-agent coordination</Badge>
            <Badge variant="outline" className="text-[10px]">Axiom 2 · Graduated layering</Badge>
          </div>
          <p className="text-xs text-muted-foreground">
            Sub-agent dispatch ROI · planner / generator / evaluator triad · 7× context budget rule
          </p>
        </div>
      </div>

      {/* Primary viz — ranked project ↔ agent-type pairs */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Top project ↔ agent-type pairs · 30d</CardTitle>
          <CardDescription className="text-xs">
            Real dispatch counts from <code>/api/harness/subagents</code> · top {TOP_PAIRS} pairs by frequency.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {loadingSubagents ? (
            <Skeleton className="h-72 w-full" />
          ) : pairs.length === 0 ? (
            <p className="py-8 text-center text-[11px] italic text-muted-foreground">
              No sub-agent dispatches in this range.
            </p>
          ) : (
            <DispatchRankedList pairs={pairs} maxCount={maxCount} />
          )}
          <Takeaway>{takeawayLine}</Takeaway>
        </CardContent>
      </Card>

      {/* Stat strip */}
      <div className="grid gap-3 md:grid-cols-4">
        <StatBox
          kicker="Parent sessions"
          value={formatCount(parentTotal)}
          tone="primary"
          sub="dispatched at least one sub-agent"
        />
        <StatBox
          kicker="Sub-agent runs"
          value={formatCount(childTotal)}
          sub={avgMs != null ? `avg ${formatDuration(avgMs)}` : 'avg —'}
        />
        <StatBox
          kicker="Error rate"
          value={childTotal > 0 ? formatPercent(errRate) : '—'}
          tone={errRate > 0.05 ? 'destructive' : 'positive'}
          sub={`${formatCount(errorTotal)} of ${formatCount(childTotal)}`}
        />
        <StatBox
          kicker="Sub-agent primitives"
          value={formatCount(primitives.length)}
          tone="muted"
          sub="mapped to Component 7"
        />
      </div>

      {/* Primitives ranked */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Sub-agent primitives</CardTitle>
          <CardDescription className="text-xs">
            ROI detector · evaluator template · sprint contract · planner-generator-evaluator triad — sorted by leverage
          </CardDescription>
        </CardHeader>
        <CardContent>
          {loadingCharter ? (
            <Skeleton className="h-32 w-full" />
          ) : primitives.length === 0 ? (
            <p className="text-[11px] italic text-muted-foreground">
              No primitives mapped to <code>component: sub-agents</code> yet.
            </p>
          ) : (
            <ul className="space-y-2">
              {[...primitives]
                .sort((a, b) => b.leverage - a.leverage)
                .map((p) => (
                  <PrimitiveRow key={p.id} primitive={p} onApply={() => setApplyTarget(p)} />
                ))}
            </ul>
          )}
        </CardContent>
      </Card>

      {action && applyTarget ? (
        <ActionConfirmSheet
          open={!!applyTarget}
          onOpenChange={(o) => !o && setApplyTarget(null)}
          action={action}
          kind={action.kind}
          onApplied={onApplied}
        />
      ) : null}
    </div>
  );
}

// ─── Ranked dispatch list ──────────────────────────────────────────────────

function DispatchRankedList({ pairs, maxCount }: { pairs: DispatchPair[]; maxCount: number }) {
  return (
    <div className="overflow-hidden rounded-md border">
      <div
        className="grid gap-3 border-b bg-muted/30 px-3 py-2 text-[10px] uppercase tracking-wider text-muted-foreground"
        style={{ gridTemplateColumns: '2fr 1fr 2fr 1fr' }}
      >
        <div>Project</div>
        <div>Agent type</div>
        <div>Volume</div>
        <div className="text-right">Dispatches</div>
      </div>
      <ul className="divide-y">
        {pairs.map((p, i) => {
          const widthPct = Math.min(100, Math.max(2, (p.count / maxCount) * 100));
          const errRate = p.count > 0 ? p.errors / p.count : 0;
          return (
            <li
              key={`${p.project}-${p.agentType}-${i}`}
              className="grid items-center gap-3 px-3 py-2"
              style={{ gridTemplateColumns: '2fr 1fr 2fr 1fr' }}
            >
              <div className="truncate text-xs font-medium" title={p.project}>{p.project}</div>
              <div className="truncate text-xs text-muted-foreground" title={p.agentType}>{p.agentType}</div>
              <div className="flex items-center">
                <div className="h-2 w-full rounded bg-chart-1/15">
                  <div
                    className="h-2 rounded bg-chart-1/60"
                    style={{ width: `${widthPct}%` }}
                    aria-label={`${p.project} ↔ ${p.agentType} ${formatCount(p.count)} dispatches`}
                  />
                </div>
              </div>
              <div className="text-right">
                <span className="num text-xs">{formatCount(p.count)}</span>
                {p.errors > 0 ? (
                  <span className={cn('ml-2 text-[10px]', errRate > 0.05 ? 'text-destructive' : 'text-chart-1')}>
                    {formatCount(p.errors)} err
                  </span>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
