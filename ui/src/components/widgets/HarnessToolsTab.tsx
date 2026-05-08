import { useMemo, useState } from 'react';
import { Wrench, Eye, Pencil, Hand, ChevronRight } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { LoadingState, LoadingStrip } from '@/components/widgets/charter/loading-states';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { StatBox } from '@/components/widgets/StatBox';
import { ActionConfirmSheet } from '@/components/widgets/ActionConfirmSheet';
import { primitiveToActionRequest } from '@/components/widgets/charter/primitiveToActionRequest';
import { PrimitiveRow } from '@/components/widgets/charter/PrimitiveRow';
import { InsightStrip, type Insight } from '@/components/widgets/charter/InsightStrip';
import { findPrimitiveByPattern, findPrimitiveById } from '@/components/widgets/charter/findPrimitive';
import { DrillSheet } from '@/components/widgets/charter/DrillSheet';
import { useByTool, useHarnessCharter } from '@/hooks/useApi';
import { useRestoreDrill } from '@/lib/use-restore-drill';
import { usePreference } from '@/lib/preferences';
import { pushReturnContext } from '@/lib/return-context';
import { formatCount, formatDuration, formatPercentRaw } from '@/lib/format';
import { cn } from '@/lib/utils';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { toast } from 'sonner';
import type { CharterPrimitive, Range, ToolRow } from '@/lib/api';

const RANGES: { value: Range; label: string }[] = [
  { value: '7d',  label: '7 days' },
  { value: '30d', label: '30 days' },
  { value: 'all', label: 'All' },
];

// ─── Risk categorisation ────────────────────────────────────────────────────
//
// Tools group by blast-radius the same way Skills group by trust tier.
// The category is derived from the tool's name: built-ins use a small
// allowlist; MCP tools (`mcp__server__verb_object`) are classified by the
// verb segment. Falls back to 'workspace' for tools we don't recognise —
// safe default since most third-party tools mutate state.

type ToolCategory = 'safe' | 'workspace' | 'broad';

type CategoryMeta = {
  id: ToolCategory;
  label: string;
  headline: string;
  blurb: string;
  cardClass: string;
  icon: React.ReactNode;
};

const CATEGORIES: CategoryMeta[] = [
  {
    id: 'safe',
    label: 'Read-only',
    headline: 'Information gathering · no state change',
    blurb:
      'Tools that observe but don\'t modify anything — file reads, search, listing, MCP get / list / read. Errors here are usually about missing inputs, not damage done.',
    cardClass: 'border-chart-2/40 bg-chart-2/[0.04]',
    icon: <Eye className="h-4 w-4 text-chart-2" />,
  },
  {
    id: 'workspace',
    label: 'Workspace edits',
    headline: 'Scoped writes · stays inside your project',
    blurb:
      'Tools that change state but stay within your workspace — file edits, notebook cells, todo lists, web fetches, MCP create / update. Each error here is a half-applied change worth investigating.',
    cardClass: 'border-chart-1/40 bg-chart-1/[0.04]',
    icon: <Pencil className="h-4 w-4 text-chart-1" />,
  },
  {
    id: 'broad',
    label: 'Broad effect',
    headline: 'High blast-radius · system-level',
    blurb:
      'Shell commands, sub-agent dispatch, web searches, MCP execute — operations whose outcomes can reach beyond the workspace. Reliability matters most here.',
    cardClass: 'border-chart-5/40 bg-chart-5/[0.04]',
    icon: <Hand className="h-4 w-4 text-chart-5" />,
  },
];

const SAFE_BUILTINS = new Set(['read', 'grep', 'glob', 'ls', 'bashoutput', 'notebookread']);
const BROAD_BUILTINS = new Set(['bash', 'task', 'websearch', 'killshell']);

function categorize(toolName: string): ToolCategory {
  const lc = (toolName || '').toLowerCase();
  if (lc.startsWith('mcp__')) {
    if (/\b(get|list|read|search|fetch|find|query|browse|view)\b/i.test(toolName)) return 'safe';
    if (/\b(execute|exec|run|invoke|destroy|delete|drop|kill)\b/i.test(toolName)) return 'broad';
    return 'workspace';
  }
  if (SAFE_BUILTINS.has(lc)) return 'safe';
  if (BROAD_BUILTINS.has(lc)) return 'broad';
  return 'workspace';
}

// Trust signal — same paradigm as the Skills tab. Tools have slightly
// different signal kinds because their failure modes differ from skills:
// 'amplifier' replaces 'promotable' (skills want to lift; tools want
// you to look at concentration of cost).
type ToolTrustSignal =
  | { kind: 'idle';      label: 'Idle';            tone: 'muted';      reason: string }
  | { kind: 'risky';     label: 'Errors high';     tone: 'destructive'; reason: string }
  | { kind: 'amplifier'; label: 'Cost amplifier';  tone: 'primary';    reason: string }
  | { kind: 'healthy';   label: 'Healthy';         tone: 'positive';   reason: string };

function computeToolTrust(t: ToolRow, allTools: ToolRow[]): ToolTrustSignal {
  if (t.calls === 0) {
    return {
      kind: 'idle', label: 'Idle', tone: 'muted',
      reason: 'Zero calls in this range. The tool\'s schema still ships on every prompt — disable if you don\'t use it.',
    };
  }
  const errorRate = t.calls > 0 ? t.errors / t.calls : 0;
  if (errorRate > 0.05 && t.errors > 1) {
    return {
      kind: 'risky', label: 'Errors high', tone: 'destructive',
      reason: `${formatPercentRaw(errorRate * 100)} error rate on ${formatCount(t.calls)} calls — ${formatCount(t.errors)} of them failed.`,
    };
  }
  // Cost amplifier — top by call-count × avg-latency, AND > 2× the next.
  const ranked = [...allTools]
    .filter((x) => x.calls > 0 && x.avg_ms != null)
    .map((x) => ({ name: x.tool_name, cost: x.calls * (x.avg_ms ?? 0) }))
    .sort((a, b) => b.cost - a.cost);
  const myCost = t.calls * (t.avg_ms ?? 0);
  const second = ranked[1]?.cost ?? 0;
  if (ranked.length >= 2 && ranked[0]?.name === t.tool_name && second > 0 && myCost / second > 2) {
    return {
      kind: 'amplifier', label: 'Cost amplifier', tone: 'primary',
      reason: `${(myCost / second).toFixed(1)}× the next tool by call-count × latency. Concentrates loop cost — worth confirming this concentration is desired.`,
    };
  }
  return {
    kind: 'healthy', label: 'Healthy', tone: 'positive',
    reason: `${formatCount(t.calls)} calls at ${formatPercentRaw(errorRate * 100)} error rate.`,
  };
}

function trustRank(t: ToolTrustSignal): number {
  switch (t.kind) {
    case 'risky':     return 0;
    case 'amplifier': return 1;
    case 'idle':      return 2;
    case 'healthy':   return 3;
  }
}

const TRUST_TONE: Record<ToolTrustSignal['kind'], string> = {
  risky:     'border-destructive/40 bg-destructive/[0.08] text-destructive',
  amplifier: 'border-chart-1/40 bg-chart-1/[0.08] text-chart-1',
  idle:      'border-border/60 bg-muted/30 text-muted-foreground',
  healthy:   'border-chart-2/40 bg-chart-2/[0.08] text-chart-2',
};

export function HarnessToolsTab() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [{ value: range }, setRange] = usePreference('range.harness');
  const { data: charter, isLoading: loadingCharter } = useHarnessCharter();
  const { data: byTool, isLoading: loadingTools } = useByTool(range, 12);
  const [applyTarget, setApplyTarget] = useState<CharterPrimitive | null>(null);

  const primitives = useMemo(
    () => (charter?.primitives ?? []).filter((p) => p.component === 'tools'),
    [charter],
  );
  const allPrimitives = charter?.primitives ?? [];

  const tools = byTool?.items ?? [];

  const totalCalls = tools.reduce((s, t) => s + t.calls, 0);
  const totalErrors = tools.reduce((s, t) => s + t.errors, 0);
  const overallErrorRate = totalCalls > 0 ? totalErrors / totalCalls : 0;

  // Tools enriched with trust signal — consumed by both the category cards
  // and the cross-cutting insights.
  const enriched = useMemo(
    () => tools.map((t) => ({ tool: t, trust: computeToolTrust(t, tools), category: categorize(t.tool_name) })),
    [tools],
  );

  const takeawayLine = useMemo(() => {
    if (tools.length === 0) return 'No tool-call data in this range.';
    const ranked = [...tools].sort((a, b) => b.calls - a.calls);
    const top = ranked[0];
    if (ranked.length === 1) {
      return `${top.tool_name} owns 100% of tool calls — single-tool dominance suggests a missing application-legibility primitive.`;
    }
    const second = ranked[1];
    const ratio = second.calls > 0 ? top.calls / second.calls : top.calls;
    return `${top.tool_name} dominates with ${ratio.toFixed(2)}× the calls of ${second.tool_name} — a candidate for an application-legibility primitive.`;
  }, [tools]);

  const onApplied = () => {
    if (applyTarget) toast.success(`Installed ${applyTarget.title}`);
    setApplyTarget(null);
    qc.invalidateQueries({ queryKey: ['harness-charter'] });
    qc.invalidateQueries({ queryKey: ['actions-log'] });
  };
  const action = applyTarget ? primitiveToActionRequest(applyTarget) : null;

  // Primary action for tool-specific insights — drill into /tool-detail/{name}
  // with a return-context key so the user lands back on Tools tab when they
  // back out. The Apply-primitive becomes secondary (only when matched).
  const drillToToolDetail = (toolName: string, returnLabelPrefix: string) => {
    const key = pushReturnContext({
      label: `${returnLabelPrefix} · ${toolName}`,
      to: '/harness?tab=tools',
    });
    navigate({ to: `/tool-detail/${encodeURIComponent(toolName)}?return=${key}` as never });
  };

  const toolsInsights = useMemo<Insight[]>(() => {
    const out: Insight[] = [];
    if (tools.length === 0) return out;

    // A — top error rate. Primary: drill to that tool's detail page. Secondary:
    // install a matching application-legibility primitive when it exists.
    const ranked = [...tools].sort(
      (a, b) => (b.errors / Math.max(b.calls, 1)) - (a.errors / Math.max(a.calls, 1)),
    );
    const topErr = ranked[0];
    const topErrRate = topErr.calls > 0 ? topErr.errors / topErr.calls : 0;
    if (topErrRate > 0.05 && topErr.errors > 1) {
      const prim =
        findPrimitiveByPattern(allPrimitives, 'application-legibility')
        ?? findPrimitiveById(allPrimitives, 'custom-linters-speak-to-agents');
      out.push({
        observation: `${topErr.tool_name} has ${formatPercentRaw(topErrRate * 100)} error rate — highest in your fleet (${formatCount(topErr.errors)} of ${formatCount(topErr.calls)} calls).`,
        recommendation: 'Application-legibility primitives surface tool errors back to the agent so it can self-correct.',
        severity: 'critical',
        ctaLabel: `View ${truncateLabel(topErr.tool_name, 18)} detail`,
        onCta: () => drillToToolDetail(topErr.tool_name, 'Tools · error investigation'),
        secondaryCtaLabel: prim ? truncateLabel(`Install ${prim.title}`) : undefined,
        onSecondaryCta: prim ? () => setApplyTarget(prim) : undefined,
      });
    }

    // B — token amplifier (calls × avg_ms ratio over second-place). Primary:
    // drill to top tool's detail. Secondary: install MCP coverage scan if the
    // primitive exists in the charter.
    const costRanked = [...tools]
      .filter((t) => t.avg_ms != null)
      .sort((a, b) => (b.calls * (b.avg_ms ?? 0)) - (a.calls * (a.avg_ms ?? 0)));
    if (costRanked.length >= 2) {
      const top = costRanked[0];
      const second = costRanked[1];
      const topCost = top.calls * (top.avg_ms ?? 0);
      const secondCost = second.calls * (second.avg_ms ?? 0);
      if (secondCost > 0 && topCost / secondCost > 2) {
        const ratio = (topCost / secondCost).toFixed(2);
        const prim = findPrimitiveById(allPrimitives, 'mcp-tool-coverage-scan');
        out.push({
          observation: `${top.tool_name} is ${ratio}× the next tool in cost-impact (calls × latency).`,
          recommendation: 'Audit whether this tool deserves its concentration; consider an MCP coverage scan.',
          severity: 'warn',
          ctaLabel: `View ${truncateLabel(top.tool_name, 18)} detail`,
          onCta: () => drillToToolDetail(top.tool_name, 'Tools · cost concentration'),
          secondaryCtaLabel: prim ? truncateLabel(`Install ${prim.title}`) : undefined,
          onSecondaryCta: prim ? () => setApplyTarget(prim) : undefined,
        });
      }
    }

    // C — dead tools (zero calls in returned window). Aggregate insight — the
    // primary opens an in-place sheet listing the dead tools.
    const dead = tools.filter((t) => t.calls === 0);
    if (dead.length > 0) {
      out.push({
        observation: `${formatCount(dead.length)} tool${dead.length === 1 ? '' : 's'} haven't been called in 30 days.`,
        recommendation: 'Consider pruning unused tools to reduce context surface.',
        severity: 'opportunity',
        ctaLabel: 'Review unused tools',
        onCta: () => setDeadToolsOpen(true),
      });
    }
    return out;
  }, [tools, allPrimitives, navigate]); // eslint-disable-line react-hooks/exhaustive-deps

  // Dead-tools drill — opens an in-place sheet listing the unused tools so the
  // user can decide whether to prune without losing the Tools surface context.
  const [deadToolsOpen, setDeadToolsOpen] = useState(false);
  const deadTools = useMemo(() => tools.filter((t) => t.calls === 0), [tools]);

  // Re-open the dead-tools sheet when ?restore=<key> is present. Per-tool
  // drills now go straight to /tool-detail/$tool, so there's no sheet to
  // restore in the 'tool' kind branch.
  useRestoreDrill((drill) => {
    if (drill.kind === 'dead-tools') {
      setDeadToolsOpen(true);
    }
  });

  return (
    <div className="space-y-6">
      <Header
        loading={loadingTools || loadingCharter}
        toolsTracked={tools.length}
        totalCalls={totalCalls}
        totalErrors={totalErrors}
        overallErrorRate={overallErrorRate}
        takeawayLine={takeawayLine}
        range={range}
        onRange={(v) => setRange({ value: v })}
      />

      {/* Insight strip — observations + one-click actions */}
      <InsightStrip insights={toolsInsights} loading={loadingTools || loadingCharter} />

      {/* Risk-category cards — same paradigm as the Skills tab. */}
      {loadingTools ? (
        <LoadingState label="Loading tool footprint…" height="h-72" />
      ) : tools.length === 0 ? (
        <Card>
          <CardContent className="py-10 text-center text-xs italic text-muted-foreground">
            No tool-call data in this range.
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-4">
          {CATEGORIES.map((cat) => (
            <CategoryCard
              key={cat.id}
              category={cat}
              entries={enriched.filter((e) => e.category === cat.id)}
              onToolClick={(name) => drillToToolDetail(name, 'Tools')}
            />
          ))}
        </div>
      )}

      {/* Recommended primitives — install affordances ranked by leverage. */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Recommended primitives</CardTitle>
          <CardDescription className="text-xs">
            Hooks &amp; skills that improve tool reliability — sorted by leverage
          </CardDescription>
        </CardHeader>
        <CardContent>
          {loadingCharter ? (
            <LoadingState label="Loading tools primitives…" height="h-32" />
          ) : primitives.length === 0 ? (
            <p className="text-[11px] italic text-muted-foreground">
              No tool-related primitives in your charter yet.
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

      <DeadToolsDrill
        open={deadToolsOpen}
        onClose={() => setDeadToolsOpen(false)}
        deadTools={deadTools}
        onRowClick={(toolName) => {
          setDeadToolsOpen(false);
          drillToToolDetail(toolName, 'Tools · unused');
        }}
      />
    </div>
  );
}

// ─── Dead tools drill ──────────────────────────────────────────────────────
//
// Each row is now a button that drills to /tool-detail/{tool} — closes the
// dead-end-list anti-pattern flagged in the audit. The user can inspect
// the tool's full picture (last seen, parent server, error rate over time)
// before deciding whether to disable it. Disable mechanics live with the
// owning surface (MCP server config for mcp__* tools, settings.json for
// built-ins) so the drill is informational, not action-on-row.

function DeadToolsDrill({
  open, onClose, deadTools, onRowClick,
}: {
  open: boolean;
  onClose: () => void;
  deadTools: ToolRow[];
  onRowClick: (toolName: string) => void;
}) {
  return (
    <DrillSheet
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      kicker="Unused tools"
      title={`${formatCount(deadTools.length)} tool${deadTools.length === 1 ? '' : 's'} unused in 30d`}
      description="These tools have zero calls — every prompt still ships their schema. Click a row to inspect the tool's full footprint before disabling."
      sections={[
        {
          title: 'Unused tools',
          body: deadTools.length === 0 ? (
            <p className="text-[11px] italic text-muted-foreground">No unused tools — every tool earned its slot.</p>
          ) : (
            <ul className="divide-y rounded-md border">
              {deadTools.map((t) => (
                <li key={t.tool_name}>
                  <button
                    type="button"
                    onClick={() => onRowClick(t.tool_name)}
                    className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-xs transition-colors hover:bg-muted/30"
                  >
                    <span className="truncate font-medium">{t.tool_name}</span>
                    <span className="num text-[10px] text-muted-foreground">0 calls · view detail →</span>
                  </button>
                </li>
              ))}
            </ul>
          ),
        },
        {
          title: 'How to disable',
          body: (
            <p className="text-xs text-muted-foreground">
              MCP-prefixed tools (<code className="font-mono text-[10px]">mcp__server__name</code>) come from the named MCP server —
              disable the server in your MCP config to stop shipping its schemas. Built-in tools are pruned via
              the runtime's allowlist.
            </p>
          ),
        },
      ]}
      returnLabel={'Tools · unused tools'}
      returnTo={'/harness?tab=tools'}
      returnDrill={{ kind: 'dead-tools', id: 'all' }}
    />
  );
}

function truncateLabel(label: string, max = 28): string {
  return label.length <= max ? label : `${label.slice(0, max - 1)}…`;
}

// ─── Header — title + integrated stat strip ───────────────────────────────

function Header({
  loading, toolsTracked, totalCalls, totalErrors, overallErrorRate, takeawayLine, range, onRange,
}: {
  loading: boolean;
  toolsTracked: number;
  totalCalls: number;
  totalErrors: number;
  overallErrorRate: number;
  takeawayLine: string;
  range: Range;
  onRange: (r: Range) => void;
}) {
  const rangeLabel = RANGES.find((r) => r.value === range)?.label ?? range;
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Wrench className="h-5 w-5 text-muted-foreground" />
          <div>
            <h2 className="text-base font-semibold">Tools</h2>
            <p className="text-xs text-muted-foreground">{takeawayLine}</p>
          </div>
        </div>
        <div className="ml-auto flex items-center gap-3">
          {loading ? <LoadingStrip label="Loading tools data…" /> : null}
          <Tabs value={range} onValueChange={(v) => onRange(v as Range)}>
            <TabsList className="h-8">
              {RANGES.map((r) => (
                <TabsTrigger key={r.value} value={r.value} className="h-6 px-3 text-xs">{r.label}</TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
        <StatBox kicker="Tools tracked" value={formatCount(toolsTracked)} sub={`distinct tools · ${rangeLabel.toLowerCase()}`} />
        <StatBox kicker="Total calls"   value={formatCount(totalCalls)}   tone="primary" />
        <StatBox
          kicker="Overall error rate"
          value={formatPercentRaw(overallErrorRate * 100)}
          tone={overallErrorRate > 0.05 ? 'destructive' : overallErrorRate > 0.01 ? 'warn' : 'positive'}
          sub={`${formatCount(totalErrors)} of ${formatCount(totalCalls)}`}
        />
      </div>
    </div>
  );
}

// ─── CategoryCard — risk-tier card holding tool rows ──────────────────────
//
// Mirrors the Skills tab's TierCard. Each card carries the category
// headline + risk-frame blurb, then a list of tool rows sorted by trust
// signal severity (risky → amplifier → idle → healthy). Each row clicks
// through to the tool's detail page.

type EnrichedTool = { tool: ToolRow; trust: ToolTrustSignal; category: ToolCategory };

function CategoryCard({
  category, entries, onToolClick,
}: {
  category: CategoryMeta;
  entries: EnrichedTool[];
  onToolClick: (toolName: string) => void;
}) {
  const totalCalls = entries.reduce((s, e) => s + e.tool.calls, 0);
  const totalErrors = entries.reduce((s, e) => s + e.tool.errors, 0);
  const errRate = totalCalls > 0 ? totalErrors / totalCalls : 0;

  return (
    <Card className={cn('border', category.cardClass)}>
      <CardHeader className="pb-3">
        <div className="flex items-start gap-3">
          <span className="mt-0.5">{category.icon}</span>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2">
              <CardTitle className="text-sm">{category.label}</CardTitle>
              <Badge variant="outline" className="text-[10px]">{category.headline}</Badge>
              <Badge variant="outline" className="text-[10px]">
                {formatCount(entries.length)} {entries.length === 1 ? 'tool' : 'tools'}
              </Badge>
            </div>
            <CardDescription className="mt-1 text-xs">{category.blurb}</CardDescription>
          </div>
          <div className="flex shrink-0 items-baseline gap-3 text-[10px] uppercase tracking-wider text-muted-foreground">
            <span><span className="num text-foreground">{formatCount(totalCalls)}</span> calls</span>
            <span><span className={cn('num', errRate > 0.05 ? 'text-destructive' : 'text-foreground')}>{formatPercentRaw(errRate * 100)}</span> err</span>
          </div>
        </div>
      </CardHeader>
      <CardContent className="pt-0">
        {entries.length === 0 ? (
          <p className="py-3 text-xs italic text-muted-foreground">
            No tools detected at this risk level in the active window.
          </p>
        ) : (
          <ul className="divide-y rounded-md border">
            {entries
              .slice()
              .sort((a, b) => trustRank(a.trust) - trustRank(b.trust) || b.tool.calls - a.tool.calls)
              .map(({ tool, trust }) => (
                <ToolRowItem
                  key={tool.tool_name}
                  tool={tool}
                  trust={trust}
                  onClick={() => onToolClick(tool.tool_name)}
                />
              ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function ToolRowItem({
  tool, trust, onClick,
}: {
  tool: ToolRow;
  trust: ToolTrustSignal;
  onClick: () => void;
}) {
  const errorRate = tool.calls > 0 ? tool.errors / tool.calls : 0;
  return (
    <li>
      <button
        type="button"
        onClick={onClick}
        className="flex w-full items-center gap-3 px-3 py-2.5 text-left transition-colors hover:bg-muted/30 focus-visible:bg-muted/30 focus-visible:outline-none"
      >
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="truncate font-mono text-xs font-medium">{tool.tool_name}</span>
            <span
              className={cn(
                'rounded-md border px-1.5 py-0.5 text-[9px] uppercase tracking-wider',
                TRUST_TONE[trust.kind],
              )}
            >
              {trust.label}
            </span>
          </div>
          <p className="mt-1 line-clamp-1 text-[10.5px] leading-snug text-muted-foreground">
            {trust.reason}
          </p>
        </div>
        <div className="hidden shrink-0 items-baseline gap-4 text-right text-[10px] text-muted-foreground sm:flex">
          <span className="num"><span className="text-foreground">{formatCount(tool.calls)}</span> calls</span>
          <span
            className={cn(
              'num',
              errorRate > 0.05 ? 'text-destructive'
                : errorRate > 0.01 ? 'text-chart-1'
                : 'text-foreground',
            )}
          >
            {formatPercentRaw(errorRate * 100)} err
          </span>
          <span className="num">{formatDuration(tool.avg_ms)} avg</span>
          <span className="num hidden md:inline-block">{formatPercentRaw(tool.share * 100)} share</span>
        </div>
        <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground/60" aria-hidden />
      </button>
    </li>
  );
}
