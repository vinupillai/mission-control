import { useEffect, useMemo, useState } from 'react';
import { Network } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { LoadingState, LoadingStrip } from '@/components/widgets/charter/loading-states';
import { StatBox } from '@/components/widgets/StatBox';
import { Takeaway } from '@/components/widgets/charter/Takeaway';
import { PrimitiveRow } from '@/components/widgets/charter/PrimitiveRow';
import { ActionConfirmSheet } from '@/components/widgets/ActionConfirmSheet';
import { primitiveToActionRequest } from '@/components/widgets/charter/primitiveToActionRequest';
import { InsightStrip, type Insight } from '@/components/widgets/charter/InsightStrip';
import { useHarnessCharter, useHarnessSubagents } from '@/hooks/useApi';
import { pushReturnContext } from '@/lib/return-context';
import { formatCount, formatDuration, formatPercent } from '@/lib/format';
import { cn } from '@/lib/utils';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { toast } from 'sonner';
import type { CharterPrimitive } from '@/lib/api';

const TOP_PAIRS = 12;

// Strip the user's home-dir prefix on cwd-style paths so labels read short.
const shortenLabel = (s: string | null) => (s ?? '(unknown project)').replace(/^\/Users\/[^/]+\//, '~/');

type DispatchPair = {
  /** Display label — home dir replaced with ~/ for readability. */
  project: string;
  /** Raw project slug as emitted by the API; used for navigation. */
  projectSlug: string | null;
  agentType: string;
  count: number;
  errors: number;
  durationsMs: number[];
};

export function HarnessSubagentsTab() {
  const qc = useQueryClient();
  const navigate = useNavigate();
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
      const projectSlug = p.parent_project;
      for (const c of p.children) {
        const key = `${proj}::${c.agent_type}`;
        const row = map.get(key) ?? { project: proj, projectSlug, agentType: c.agent_type, count: 0, errors: 0, durationsMs: [] };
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

  // The lineage UUID isn't always emitted by the runtime's session log; in
  // that case the endpoint returns supported='lineage_uuid_unsupported' and
  // there is no meaningful data to render. Empty data WITH lineage support
  // (i.e. the user just hasn't dispatched sub-agents recently) falls
  // through to the populated branch's empty state — which is honest.
  const lineageSupported = subagents?.summary?.supported;
  const isLineageUnsupported =
    !loadingSubagents && lineageSupported === 'lineage_uuid_unsupported';

  // When lineage isn't emitted, redirect to Charter — sub-agent doctrine
  // lives there, and a "confession card" inside an empty tab is worse UX
  // than letting the user land on the conceptually closest substitute.
  // Capability gating in routes.ts hides the tab entirely for runtimes
  // that don't model sub-agents at all (e.g. Codex); this redirect catches
  // the per-runtime-version case where the capability is declared but the
  // emit-shape isn't there yet.
  useEffect(() => {
    if (isLineageUnsupported) {
      navigate({ to: '/harness', search: { tab: 'charter' } as never, replace: true });
    }
  }, [isLineageUnsupported, navigate]);

  // Drill into the project page that owns the concentrated dispatches. The
  // /project/$slug route accepts the raw project name; the API uses the same
  // identifier in `parent_project`. Push a return-context key so back banner
  // lands the user on the Sub-agents tab.
  const drillToProject = (slug: string, returnLabel: string) => {
    const key = pushReturnContext({
      label: returnLabel,
      to: '/harness?tab=subagents',
    });
    navigate({ to: `/project/${encodeURIComponent(slug)}?return=${key}` as never });
  };

  // Insights for the data path (when we DO have dispatches).
  const dataInsights = useMemo<Insight[]>(() => {
    const out: Insight[] = [];
    if (pairs.length === 0) return out;

    // A — concentration: top pair > 40% share. Primary: drill to the project
    // page when we have a slug; otherwise drop the CTA — observation alone
    // tells the user where to look.
    const top = pairs[0];
    const share = childTotal > 0 ? top.count / childTotal : 0;
    if (share > 0.4) {
      out.push({
        observation: `${top.project} → ${top.agentType} concentrates ${formatPercent(share)} of all sub-agent runs.`,
        recommendation: 'High concentration suggests a missing skill abstraction; consider promoting this pair into a deployed skill.',
        severity: 'opportunity',
        ctaLabel: top.projectSlug ? `View ${top.project} project` : undefined,
        onCta: top.projectSlug
          ? () => drillToProject(top.projectSlug!, `Sub-agents · ${top.project} concentration`)
          : undefined,
      });
    }

    // B — duration outlier (avg > 5 min suggests poor sub-agent ROI). Primary:
    // drill into the top project so the user can inspect long-running sessions.
    // No good "Apply primitive" exists for this; the doctrine pointer was
    // killing focus and is removed.
    if (avgMs != null && avgMs > 5 * 60_000) {
      out.push({
        observation: `Average sub-agent run is ${formatDuration(avgMs)} — long enough to question dispatch ROI.`,
        recommendation: 'Sub-agents earn their context cost only when the parent saves more than 7× the dispatched tokens.',
        severity: 'warn',
        ctaLabel: top.projectSlug ? `View ${top.project} project` : undefined,
        onCta: top.projectSlug
          ? () => drillToProject(top.projectSlug!, `Sub-agents · ${top.project} duration`)
          : undefined,
      });
    }

    // C — error rate. Primary: drill to the project that owns the most
    // dispatches so the user can audit the failing sessions in context.
    if (errRate > 0.05) {
      out.push({
        observation: `Sub-agent error rate is ${formatPercent(errRate)} — above the 5% bar.`,
        recommendation: 'Each errored dispatch wasted its context cost. Add an evaluator template before generators run.',
        severity: 'critical',
        ctaLabel: top.projectSlug ? `View ${top.project} project` : undefined,
        onCta: top.projectSlug
          ? () => drillToProject(top.projectSlug!, `Sub-agents · ${top.project} errors`)
          : undefined,
      });
    }
    return out;
  }, [pairs, childTotal, avgMs, errRate, navigate]); // eslint-disable-line react-hooks/exhaustive-deps

  if (isLineageUnsupported) {
    // useEffect above is mid-flight redirecting to /harness?tab=charter.
    // Render nothing — a flash of the loading skeleton is the wrong UX for
    // a tab we're choosing to hide, not load.
    return null;
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center gap-3">
        <Network className="h-5 w-5 text-muted-foreground" />
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-base font-semibold">Sub-agents</h2>
          </div>
          <p className="text-xs text-muted-foreground">
            Sub-agent dispatch ROI · planner / generator / evaluator triad · 7× context budget rule
          </p>
        </div>
        {(loadingSubagents || loadingCharter) ? (
          <div className="ml-auto">
            <LoadingStrip label="Loading sub-agents data…" />
          </div>
        ) : null}
      </div>

      {/* Insight strip — observations + one-click actions */}
      <InsightStrip insights={dataInsights} loading={loadingSubagents || loadingCharter} />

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
            <LoadingState label="Loading dispatch pairs…" height="h-72" />
          ) : pairs.length === 0 ? (
            <p className="py-8 text-center text-[11px] italic text-muted-foreground">
              No sub-agent dispatches in this range.
            </p>
          ) : (
            <DispatchRankedList pairs={pairs} maxCount={maxCount} />
          )}
          {!loadingSubagents ? <Takeaway>{takeawayLine}</Takeaway> : null}
        </CardContent>
      </Card>

      {/* Stat strip — three telemetry-grounded cells. The fourth slot
          ("Sub-agent primitives") was a YAML-state count masquerading as
          a vital — dropped 2026-05-09 per the systemic jargon cleanup. */}
      <div className="grid gap-3 md:grid-cols-3">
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
      </div>

      {/* Recommended primitives — install affordances ranked by leverage. */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Recommended primitives</CardTitle>
          <CardDescription className="text-xs">
            ROI detector · evaluator template · sprint contract · planner-generator-evaluator triad — sorted by leverage
          </CardDescription>
        </CardHeader>
        <CardContent>
          {loadingCharter ? (
            <LoadingState label="Loading sub-agent primitives…" height="h-32" />
          ) : primitives.length === 0 ? (
            <p className="text-[11px] italic text-muted-foreground">
              No sub-agent primitives in your charter yet.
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
