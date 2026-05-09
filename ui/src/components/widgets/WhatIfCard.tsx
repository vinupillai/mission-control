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
 * What-if cost simulator on Today.
 *
 * Question: "If I'd run today's tokens on a different model, what would
 * I have paid?" The math is honest — every per-bucket token count for
 * today is already in `/api/summary?range=today`, and every available
 * rate is in `/api/rates/models?scope=provider` for the active runtime.
 * The card multiplies one against the other and shows the delta.
 *
 * Caveats deliberately surfaced (footer):
 *   * Pricing-only — no latency/quality counterfactual. A run on Haiku
 *     wouldn't just be cheaper; it would also produce different output,
 *     potentially needing more turns. We don't model that here.
 *   * Cache hit rate held constant. In reality, switching models can
 *     change how often the prompt cache is reused. The simulation
 *     assumes the same input/output/cache_r/cache_c mix as today.
 *
 * Both are honest disclosures, not bugs — the user can make a decision
 * with the cost number plus those caveats.
 */
export function WhatIfCard() {
  const navigate = useNavigate();
  const { id: runtimeId, metadata } = useActiveRuntime();
  const { data: summary, isLoading: summaryLoading } = useSummary('today');
  const { data: ratesData, isLoading: ratesLoading } = useRatesModels({
    scope: 'provider',
    runtime: runtimeId,
  });

  const models = useMemo(() => {
    const items = ratesData?.items ?? [];
    // Strip date-stamped aliases (claude-opus-4-7-20260416,
    // gpt-4o-2024-08-06, etc.) — those are duplicate rows for the same
    // model under a calendar id. The version-only canonical name
    // (claude-opus-4-7) already represents the same rate. Keeps the
    // dropdown short without losing any actual option.
    return items
      .filter((r) =>
        !/-\d{4}-\d{2}-\d{2}$/.test(r.model) &&
        !/-\d{8}$/.test(r.model)
      )
      .sort((a, b) => {
        // Group by family first so Opus / Sonnet / Haiku appear in
        // contiguous blocks. Within a family, sort descending so the
        // latest version (e.g. claude-opus-4-7) lands at the top of
        // its group — the most-likely default for "what would I have
        // paid on the current generation?".
        const fa = a.family ?? a.model;
        const fb = b.family ?? b.model;
        if (fa !== fb) return fa.localeCompare(fb);
        return b.model.localeCompare(a.model);
      });
  }, [ratesData]);

  // Group by family for the dropdown UI so the user sees Opus / Sonnet /
  // Haiku as distinct sections rather than one flat list.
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
  // Default to the latest version of the family the user is most active
  // in. We don't have a per-runtime "active model" pointer, so use the
  // session-count winner from the rates response — that's "the model
  // you've used most across all-time", which is a sensible anchor for
  // "what if today went different".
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
              Pricing-only — no latency or quality simulation. Useful for
              "could I have used Sonnet for this?" decisions, not for
              committing to a switch sight unseen.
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
      <CardContent className="space-y-3">
        {isLoading ? (
          <Skeleton className="h-28 w-full" />
        ) : models.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            No rates available for the active runtime. Open{' '}
            <button onClick={() => navigate({ to: '/rates' })} className="underline">
              /rates
            </button>{' '}
            to check.
          </p>
        ) : !summary || (summary.cost_usd ?? 0) === 0 ? (
          <p className="text-xs text-muted-foreground">
            No spend on {metadata?.label ?? runtimeId} today — nothing to simulate.
          </p>
        ) : (
          <>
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
              <strong>Disclaimer:</strong> token counts held constant. A real
              switch to a different model can change how often the prompt cache
              hits, how many turns the agent needs, and whether tasks need
              retries. Use this number as an upper-bound estimate, not a
              promise.
            </div>
          </>
        )}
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
