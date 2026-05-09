import { useMemo, useState } from 'react';
import { ArrowDownRight, ArrowUpRight, ExternalLink, FlaskConical, Minus } from 'lucide-react';
import { useNavigate } from '@tanstack/react-router';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { useRatesModels, useSummary } from '@/hooks/useApi';
import { useActiveRuntime } from '@/lib/runtime';
import { formatCost } from '@/lib/format';
import type { RateModel, Summary } from '@/lib/api';

/**
 * Bare panel — no Card wrapper. Used inside the Daily briefing card's
 * cost-tile expansion so the simulator lives one click away from the
 * authoritative cost figure rather than scrolled-to-the-bottom of the
 * Today page. The full Card wrapper version is `WhatIfCard` below.
 *
 * Hides on its own when there's no spend today (returns null) so the
 * trigger control upstream can decide whether to render the chip at all.
 */
export function WhatIfPanel() {
  const navigate = useNavigate();
  const { id: runtimeId, metadata } = useActiveRuntime();
  const { data: summary, isLoading: summaryLoading } = useSummary('today');
  const { data: ratesData, isLoading: ratesLoading } = useRatesModels({
    scope: 'provider',
    runtime: runtimeId,
  });

  const models = useMemo(() => {
    const items = ratesData?.items ?? [];
    return items
      .filter((r) =>
        !/-\d{4}-\d{2}-\d{2}$/.test(r.model) &&
        !/-\d{8}$/.test(r.model)
      )
      .sort((a, b) => {
        const fa = a.family ?? a.model;
        const fb = b.family ?? b.model;
        if (fa !== fb) return fa.localeCompare(fb);
        return b.model.localeCompare(a.model);
      });
  }, [ratesData]);

  const grouped = useMemo(() => {
    const out: { family: string; rows: RateModel[] }[] = [];
    let current: { family: string; rows: RateModel[] } | null = null;
    for (const m of models) {
      const key = m.family ?? m.model;
      if (!current || current.family !== key) {
        current = { family: key, rows: [] };
        out.push(current);
      }
      current.rows.push(m);
    }
    return out;
  }, [models]);

  const [selected, setSelected] = useState<string | null>(null);
  const defaultModel = useMemo(() => {
    if (!models.length) return null;
    if (selected) return selected;
    const sortedByUsage = [...models].sort(
      (a, b) => (b.session_count ?? 0) - (a.session_count ?? 0),
    );
    return sortedByUsage[0]?.model ?? null;
  }, [models, selected]);

  const target = useMemo(
    () => models.find((m) => m.model === (selected ?? defaultModel)) ?? null,
    [models, selected, defaultModel],
  );

  const sim = useMemo(() => simulate(summary, target), [summary, target]);
  const isLoading = summaryLoading || ratesLoading;

  if (isLoading) {
    return <Skeleton className="h-28 w-full" />;
  }
  if (models.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">
        No rates available for the active runtime. Open{' '}
        <button onClick={() => navigate({ to: '/rates' })} className="underline">
          /rates
        </button>{' '}
        to check.
      </p>
    );
  }
  if (!summary || (summary.cost_usd ?? 0) === 0) {
    return (
      <p className="text-xs text-muted-foreground">
        No spend on {metadata?.label ?? runtimeId} today — nothing to simulate.
      </p>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3 text-xs">
        <span className="text-muted-foreground">Re-price today on:</span>
        <Select
          value={target?.model ?? ''}
          onValueChange={(v) => setSelected(v)}
        >
          <SelectTrigger className="h-8 w-auto min-w-[14rem] text-xs">
            <SelectValue placeholder="Pick a model" />
          </SelectTrigger>
          <SelectContent className="max-h-[60vh]">
            {grouped.map((g, gi) => (
              <div key={g.family}>
                {gi > 0 && <div className="my-1 border-t border-border/50" />}
                <div className="px-2 py-1 text-[10px] uppercase tracking-wider text-muted-foreground">
                  {g.family}
                </div>
                {g.rows.map((m) => {
                  const isCurrent = (m.session_count ?? 0) > 0;
                  return (
                    <SelectItem key={m.model} value={m.model} className="text-xs">
                      <span className="num">{m.model}</span>
                      {isCurrent && (
                        <span className="ml-1.5 text-[10px] text-chart-2">
                          · used {m.session_count}×
                        </span>
                      )}
                      <span className="ml-2 text-muted-foreground">
                        ${m.input_per_m}/M in · ${m.output_per_m}/M out
                      </span>
                    </SelectItem>
                  );
                })}
              </div>
            ))}
          </SelectContent>
        </Select>
        <button
          type="button"
          onClick={() => navigate({ to: '/rates' })}
          className="ml-auto inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-chart-1"
        >
          View all rates
          <ExternalLink className="h-3 w-3" />
        </button>
      </div>

      <div className="grid grid-cols-3 gap-3">
        <SimBox
          kicker="Actual today"
          value={formatCost(summary.cost_usd ?? 0)}
          sub={`on ${metadata?.label ?? runtimeId}`}
        />
        <SimBox
          kicker={`Simulated (${target?.model ?? '—'})`}
          value={formatCost(sim.simulatedCost)}
          sub={`@ $${target?.input_per_m ?? 0}/M input`}
        />
        <SimBox
          kicker="Delta"
          value={fmtDelta(sim.delta)}
          sub={fmtDeltaPct(sim.deltaPct)}
          tone={sim.delta < 0 ? 'positive' : sim.delta > 0 ? 'destructive' : 'neutral'}
        />
      </div>

      <div className="text-[11px] text-muted-foreground">
        <strong>Disclaimer:</strong> token counts held constant. A real switch to
        a different model can change how often the prompt cache hits, how many
        turns the agent needs, and whether tasks need retries. Use this number
        as an upper-bound estimate, not a promise.
      </div>
    </div>
  );
}

/**
 * Standalone-card wrapper around WhatIfPanel. Kept for any external
 * caller; the Today page no longer uses this — the panel is folded into
 * the cost tile's collapsible expansion in DailyBriefingCard.
 */
export function WhatIfCard() {
  const navigate = useNavigate();

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-baseline justify-between gap-3">
          <div>
            <CardTitle className="flex items-center gap-2 text-sm">
              <FlaskConical className="h-3.5 w-3.5 text-chart-2" />
              What if you'd used a different model today?
            </CardTitle>
            <CardDescription className="text-xs">
              Re-prices today's actual token mix at the chosen model's rate.
              Pricing-only — no latency or quality simulation.
            </CardDescription>
          </div>
          <button
            type="button"
            onClick={() => navigate({ to: '/rates' })}
            className="hidden shrink-0 items-center gap-1 text-[11px] text-muted-foreground hover:text-chart-1 sm:inline-flex"
          >
            View all rates
            <ExternalLink className="h-3 w-3" />
          </button>
        </div>
      </CardHeader>
      <CardContent>
        <WhatIfPanel />
      </CardContent>
    </Card>
  );
}

function simulate(summary: Summary | undefined, target: RateModel | null) {
  if (!summary || !target) {
    return { simulatedCost: 0, delta: 0, deltaPct: 0 };
  }
  const simulatedCost =
    (summary.input_tokens        ?? 0) * (target.input_per_m       ?? 0) / 1_000_000 +
    (summary.output_tokens       ?? 0) * (target.output_per_m      ?? 0) / 1_000_000 +
    (summary.cache_read_tokens   ?? 0) * (target.cache_read_per_m  ?? 0) / 1_000_000 +
    (summary.cache_create_tokens ?? 0) * (target.cache_write_per_m ?? 0) / 1_000_000;
  const actual = summary.cost_usd ?? 0;
  const delta = simulatedCost - actual;
  const deltaPct = actual > 0 ? (delta / actual) * 100 : 0;
  return { simulatedCost, delta, deltaPct };
}

function fmtDelta(d: number) {
  if (d === 0) return '$ 0.00';
  const sign = d < 0 ? '−' : '+';
  return `${sign} $ ${Math.abs(d).toFixed(2)}`;
}

function fmtDeltaPct(p: number) {
  if (p === 0) return 'no change';
  const sign = p < 0 ? '−' : '+';
  return `${sign}${Math.abs(p).toFixed(1)}% vs actual`;
}

function SimBox({
  kicker,
  value,
  sub,
  tone,
}: {
  kicker: string;
  value: string;
  sub: string;
  tone?: 'positive' | 'destructive' | 'neutral';
}) {
  const Icon = tone === 'positive' ? ArrowDownRight : tone === 'destructive' ? ArrowUpRight : Minus;
  const toneClass =
    tone === 'positive' ? 'text-chart-2' :
    tone === 'destructive' ? 'text-destructive' :
    '';
  return (
    <div className="rounded-md border border-border/50 bg-card/40 px-3 py-2.5">
      <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-muted-foreground">
        {tone && <Icon className={`h-3 w-3 ${toneClass}`} />}
        <span className="truncate">{kicker}</span>
      </div>
      <div className={`num mt-1 text-base font-semibold ${toneClass}`}>{value}</div>
      <div className="num text-[11px] text-muted-foreground">{sub}</div>
    </div>
  );
}
