import { useMemo, useState } from 'react';
import { Brain } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { LoadingState, LoadingStrip } from '@/components/widgets/charter/loading-states';
import { StatBox } from '@/components/widgets/StatBox';
import { ActionConfirmSheet } from '@/components/widgets/ActionConfirmSheet';
import { primitiveToActionRequest } from '@/components/widgets/charter/primitiveToActionRequest';
import { PrimitiveRow } from '@/components/widgets/charter/PrimitiveRow';
import { InsightStrip, type Insight } from '@/components/widgets/charter/InsightStrip';
import { findPrimitiveById, findPriorityGapInComponent } from '@/components/widgets/charter/findPrimitive';
import { DrillSheet } from '@/components/widgets/charter/DrillSheet';
import { TokenCompositionChart } from '@/components/widgets/charter/TokenCompositionChart';
import { useHarnessCharter, useUsage } from '@/hooks/useApi';
import { pushReturnContext } from '@/lib/return-context';
import { formatCount, formatPercentRaw, formatTokens } from '@/lib/format';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { toast } from 'sonner';
import type { CharterPrimitive } from '@/lib/api';

type TokenKey = 'cache_read' | 'cache_create' | 'input' | 'output';

export function HarnessContextTab() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { data: charter, isLoading: loadingCharter } = useHarnessCharter();
  const { data: usage, isLoading: loadingUsage } = useUsage('30d');
  const [applyTarget, setApplyTarget] = useState<CharterPrimitive | null>(null);
  const [pressureDrillOpen, setPressureDrillOpen] = useState(false);

  const primitives = useMemo(
    () => (charter?.primitives ?? []).filter((p) => p.component === 'context'),
    [charter],
  );
  const allPrimitives = charter?.primitives ?? [];

  const usageDays = usage?.days ?? [];

  const totals = useMemo(() => {
    const t: Record<TokenKey, number> = { cache_read: 0, cache_create: 0, input: 0, output: 0 };
    for (const d of usageDays) {
      t.cache_read   += d.cache_read_tokens;
      t.cache_create += d.cache_create_tokens;
      t.input        += d.input_tokens;
      t.output       += d.output_tokens;
    }
    return t;
  }, [usageDays]);

  const grandTotal = totals.cache_read + totals.cache_create + totals.input + totals.output;
  const cacheReadShare = grandTotal > 0 ? totals.cache_read / grandTotal : 0;

  // Adaptive P90 pressure threshold — replaces the old hardcoded 500K.
  const { pressureThreshold, resetCount } = useMemo(() => {
    if (usageDays.length === 0) return { pressureThreshold: 0, resetCount: 0 };
    const totalsArr = usageDays
      .map((d) => d.cache_read_tokens + d.cache_create_tokens + d.input_tokens + d.output_tokens)
      .sort((a, b) => a - b);
    const p90 = totalsArr[Math.floor(totalsArr.length * 0.9)] ?? 0;
    const halfMax = (totalsArr[totalsArr.length - 1] ?? 0) / 2;
    const threshold = Math.max(p90, halfMax);
    const count = totalsArr.filter((t) => t > threshold).length;
    return { pressureThreshold: threshold, resetCount: count };
  }, [usageDays]);

  const onApplied = () => {
    if (applyTarget) toast.success(`Installed ${applyTarget.title}`);
    setApplyTarget(null);
    qc.invalidateQueries({ queryKey: ['harness-charter'] });
    qc.invalidateQueries({ queryKey: ['actions-log'] });
  };
  const action = applyTarget ? primitiveToActionRequest(applyTarget) : null;

  // High-pressure day list — derived from the same usageDays + threshold pair.
  const pressureDays = useMemo(() => {
    if (pressureThreshold === 0) return [];
    return usageDays
      .map((d) => ({
        date: d.date,
        total: d.cache_read_tokens + d.cache_create_tokens + d.input_tokens + d.output_tokens,
      }))
      .filter((d) => d.total > pressureThreshold)
      .sort((a, b) => b.total - a.total);
  }, [usageDays, pressureThreshold]);

  const contextInsights = useMemo<Insight[]>(() => {
    const out: Insight[] = [];
    if (usageDays.length === 0) return out;

    // A — high-pressure days (P90+). Primary: install the anxiety detector
    // (the action). Secondary: open a drill listing the high-pressure days.
    if (resetCount > 3) {
      const prim =
        findPrimitiveById(allPrimitives, 'context-anxiety-detector')
        ?? findPriorityGapInComponent(allPrimitives, 'context');
      out.push({
        observation: `${formatCount(resetCount)} days exceeded ${formatTokens(pressureThreshold)} tokens (P90 of the window) — sessions hit context pressure repeatedly.`,
        recommendation: 'Install a context-anxiety detector hook to catch premature wraps before context fills.',
        severity: 'critical',
        ctaLabel: prim ? truncateLabel(`Install ${prim.title}`) : 'Review pressure days',
        onCta: prim
          ? () => setApplyTarget(prim)
          : () => setPressureDrillOpen(true),
        secondaryCtaLabel: prim ? 'Review pressure days' : undefined,
        onSecondaryCta: prim ? () => setPressureDrillOpen(true) : undefined,
      });
    }

    // B — cache opportunity (cache_read share < 50%). The deep operational
    // data lives at /context, so cross-surface navigation is legitimate here —
    // push a return-context key so the user lands back on this tab.
    if (grandTotal > 0 && cacheReadShare < 0.5) {
      out.push({
        observation: `Cache reads are only ${formatPercentRaw(cacheReadShare * 100)} of total tokens — you're paying full price more than necessary.`,
        recommendation: 'Review whether long-lived context (CLAUDE.md, system prompts) is being cached effectively.',
        severity: 'opportunity',
        ctaLabel: 'View context ops',
        onCta: () => {
          const key = pushReturnContext({
            label: 'Context · cache opportunity',
            to: '/harness?tab=context',
          });
          navigate({ to: `/context?return=${key}` as never });
        },
      });
    }

    // C — output dominance (output > 40%). Primary: install token-budget alarm
    // when the primitive exists; otherwise drop the CTA — observation alone
    // tells the user where the spend is going.
    const outputShare = grandTotal > 0 ? totals.output / grandTotal : 0;
    if (outputShare > 0.4) {
      const prim = findPrimitiveById(allPrimitives, 'token-budget-alarm');
      out.push({
        observation: `Output tokens are ${formatPercentRaw(outputShare * 100)} of spend — your sessions skew heavy on generation.`,
        recommendation: 'Consider a token-budget alarm hook to cap per-turn output.',
        severity: 'warn',
        ctaLabel: prim ? truncateLabel(`Install ${prim.title}`) : undefined,
        onCta: prim ? () => setApplyTarget(prim) : undefined,
      });
    }
    return out;
  }, [usageDays, resetCount, pressureThreshold, grandTotal, cacheReadShare, totals, allPrimitives, navigate]);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center gap-3">
        <Brain className="h-5 w-5 text-muted-foreground" />
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-base font-semibold">Context</h2>
            <Badge variant="outline" className="text-[10px]">Component 4 · Context management</Badge>
            <Badge variant="outline" className="text-[10px]">Axiom 4 · Context as scarce resource</Badge>
          </div>
          <p className="text-xs text-muted-foreground">
            Token budget per turn · per session · context-anxiety detection · reset vs compaction preference.
            For deep operational data, see <a href="/context" className="underline underline-offset-2">/context</a>.
          </p>
        </div>
        {(loadingUsage || loadingCharter) ? (
          <div className="ml-auto">
            <LoadingStrip label="Loading context data…" />
          </div>
        ) : null}
      </div>

      {/* Insight strip — observations + one-click actions */}
      <InsightStrip insights={contextInsights} loading={loadingUsage || loadingCharter} />

      {/* Primary viz — interactive token composition */}
      <TokenCompositionChart
        days={usageDays}
        loading={loadingUsage}
        primitives={allPrimitives}
        onApply={(p) => setApplyTarget(p)}
      />

      {/* Window summary — single-row reference */}
      <div className="grid gap-3 md:grid-cols-2">
        <StatBox kicker="Total tokens · 30d" value={formatTokens(grandTotal)} tone="primary" />
        <StatBox
          kicker="Context primitives"
          value={formatCount(primitives.length)}
          tone="muted"
          sub="mapped to Component 4"
        />
      </div>

      {/* Primitives ranked */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Context primitives</CardTitle>
          <CardDescription className="text-xs">
            Anxiety detectors · compaction trackers · reset skills · token-budget alarms — sorted by leverage
          </CardDescription>
        </CardHeader>
        <CardContent>
          {loadingCharter ? (
            <LoadingState label="Loading context primitives…" height="h-32" />
          ) : primitives.length === 0 ? (
            <p className="text-[11px] italic text-muted-foreground">
              No primitives mapped to <code>component: context</code> yet.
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

      <DrillSheet
        open={pressureDrillOpen}
        onOpenChange={(o) => setPressureDrillOpen(o)}
        kicker="High-pressure days"
        title={`${formatCount(pressureDays.length)} day${pressureDays.length === 1 ? '' : 's'} above ${formatTokens(pressureThreshold)}`}
        description="Days where total token traffic crossed the P90 of the window — the days your context-anxiety detector would have fired."
        sections={[
          {
            title: 'Days ranked by total tokens',
            body: pressureDays.length === 0 ? (
              <p className="text-[11px] italic text-muted-foreground">No high-pressure days in this window.</p>
            ) : (
              <ul className="divide-y rounded-md border">
                {pressureDays.map((d) => (
                  <li key={d.date} className="flex items-center justify-between px-3 py-2 text-xs">
                    <span className="font-medium">{d.date}</span>
                    <span className="num text-[10px] text-muted-foreground">{formatTokens(d.total)}</span>
                  </li>
                ))}
              </ul>
            ),
          },
        ]}
        returnLabel={'Context · pressure days'}
        returnTo={'/harness?tab=context'}
      />
    </div>
  );
}

function truncateLabel(label: string, max = 28): string {
  return label.length <= max ? label : `${label.slice(0, max - 1)}…`;
}
