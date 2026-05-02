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
import { TokenCompositionChart } from '@/components/widgets/charter/TokenCompositionChart';
import { useHarnessCharter, useUsage } from '@/hooks/useApi';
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

  const contextInsights = useMemo<Insight[]>(() => {
    const out: Insight[] = [];
    if (usageDays.length === 0) return out;

    // A — high-pressure days (P90+)
    if (resetCount > 3) {
      const prim =
        findPrimitiveById(allPrimitives, 'context-anxiety-detector')
        ?? findPriorityGapInComponent(allPrimitives, 'context');
      out.push({
        observation: `${formatCount(resetCount)} days exceeded ${formatTokens(pressureThreshold)} tokens (P90 of the window) — sessions hit context pressure repeatedly.`,
        recommendation: 'Install a context-anxiety detector hook to catch premature wraps before context fills.',
        severity: 'critical',
        ctaLabel: prim ? truncateLabel(`Install ${prim.title}`) : 'Browse charter',
        onCta: prim
          ? () => setApplyTarget(prim)
          : () => navigate({ to: '/harness', search: { tab: 'charter' } as never }),
      });
    }

    // B — cache opportunity (cache_read share < 50%)
    if (grandTotal > 0 && cacheReadShare < 0.5) {
      out.push({
        observation: `Cache reads are only ${formatPercentRaw(cacheReadShare * 100)} of total tokens — you're paying full price more than necessary.`,
        recommendation: 'Review whether long-lived context (CLAUDE.md, system prompts) is being cached effectively.',
        severity: 'opportunity',
        ctaLabel: 'View context ops',
        onCta: () => navigate({ to: '/context' as never }),
      });
    }

    // C — output dominance (output > 40%)
    const outputShare = grandTotal > 0 ? totals.output / grandTotal : 0;
    if (outputShare > 0.4) {
      const prim = findPrimitiveById(allPrimitives, 'token-budget-alarm');
      out.push({
        observation: `Output tokens are ${formatPercentRaw(outputShare * 100)} of spend — your sessions skew heavy on generation.`,
        recommendation: 'Consider a token-budget alarm hook to cap per-turn output.',
        severity: 'warn',
        ctaLabel: prim ? truncateLabel(`Install ${prim.title}`) : 'Browse charter',
        onCta: prim
          ? () => setApplyTarget(prim)
          : () => navigate({ to: '/harness', search: { tab: 'charter' } as never }),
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
    </div>
  );
}

function truncateLabel(label: string, max = 28): string {
  return label.length <= max ? label : `${label.slice(0, max - 1)}…`;
}
