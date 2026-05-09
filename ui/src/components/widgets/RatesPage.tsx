import { useMemo, useState } from 'react';
import { ArrowRight, Database, ExternalLink, History, RefreshCw, Tag } from 'lucide-react';
import { SmartBack } from '@/components/shell/SmartBack';
import { useNavigate, useRouter } from '@tanstack/react-router';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useRatesHistory, useRatesModels } from '@/hooks/useApi';
import { formatRelativeTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { RateModel, RateHistoryRow } from '@/lib/api';

type ProviderFilter = 'all' | 'anthropic' | 'openai';

export function RatesPage() {
  const navigate = useNavigate();
  const router = useRouter();
  const [filter, setFilter] = useState<ProviderFilter>('all');

  const goBack = () => {
    if (window.history.length > 1) router.history.back();
    else navigate({ to: '/today' });
  };

  // Page renders one source-of-truth view; both panels share the same
  // upstream/cache metadata, so we always pass the unfiltered query and
  // do client-side narrowing — keeps the cache panel stable when the
  // user toggles between Anthropic and OpenAI.
  const { data: ratesData, isLoading: ratesLoading } = useRatesModels(undefined);
  const { data: historyData, isLoading: historyLoading } = useRatesHistory(200);

  const rows = useMemo(() => {
    const items = ratesData?.items ?? [];
    return filter === 'all' ? items : items.filter((r) => r.provider === filter);
  }, [ratesData, filter]);

  const historyRows = useMemo(() => {
    const items = historyData?.items ?? [];
    return filter === 'all' ? items : items.filter((r) => r.provider === filter);
  }, [historyData, filter]);

  const cacheState = ratesData?.cache_state ?? '—';
  const upstream = ratesData?.upstream ?? '—';
  const lastRefresh = ratesData?.last_refresh;
  const cacheAge = ratesData?.cache_age_seconds ?? null;

  return (
    <div className="space-y-6">
      <SmartBack fallback={goBack} />

      <div className="space-y-1">
        <div className="flex items-center gap-2">
          <Tag className="h-4 w-4 text-chart-1" />
          <Badge variant="outline" className="text-[10px] uppercase tracking-wider">
            Pricing & rates
          </Badge>
        </div>
        <h1 className="text-2xl font-semibold tracking-tight">Pricing & rates</h1>
        <p className="text-xs text-muted-foreground">
          Per-million-token rates the dashboard uses to compute every cost number on every screen.
          Sourced verbatim from upstream — Mission Control never hardcodes a price. The history
          table records every detected rate change so already-consumed sessions keep the rate they
          were billed at.
        </p>
      </div>

      {/* Sources card — the chain that derives every $ on the dashboard */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-sm">
            <Database className="h-3.5 w-3.5 text-chart-2" />
            Where rates come from
          </CardTitle>
          <CardDescription className="text-xs">
            <code className="num">upstream URL</code> →{' '}
            <code className="num">~/.mission-control/rates.cache.json</code> →{' '}
            <code className="num">rate_history</code> table → cost computation. Each step is
            transparent; no value enters this chain except via the upstream JSON.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-2 text-xs text-muted-foreground">
          <SourceRow label="Active upstream">
            <a
              href={upstream}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-1 truncate text-foreground/90 hover:text-chart-1 num"
            >
              <span className="truncate">{upstream}</span>
              <ExternalLink className="h-3 w-3 shrink-0" />
            </a>
          </SourceRow>
          <SourceRow label="Override env">
            <code className="num text-foreground/80">LITELLM_PRICING_URL</code>
          </SourceRow>
          <SourceRow label="Cache state">
            <CacheBadge state={cacheState} />
          </SourceRow>
          <SourceRow label="Last fetch">
            <span className="num text-foreground/90">
              {lastRefresh?.at ? formatRelativeTime(lastRefresh.at) : 'never'}
              {lastRefresh?.duration_ms != null && (
                <span className="ml-2 text-muted-foreground">
                  ({lastRefresh.duration_ms} ms · {lastRefresh.skipped ? 'skipped' : lastRefresh.ok ? 'ok' : 'error'})
                </span>
              )}
            </span>
          </SourceRow>
          <SourceRow label="Cache age">
            <span className="num text-foreground/90">{formatAge(cacheAge)}</span>
          </SourceRow>
          {lastRefresh?.error && (
            <SourceRow label="Last error">
              <span className="text-destructive">{lastRefresh.error}</span>
            </SourceRow>
          )}
        </CardContent>
      </Card>

      {/* Provider filter strip */}
      <div className="flex items-center gap-2 text-xs">
        <span className="text-muted-foreground">Provider:</span>
        {(['all', 'anthropic', 'openai'] as ProviderFilter[]).map((p) => (
          <Button
            key={p}
            size="sm"
            variant={filter === p ? 'default' : 'outline'}
            className="h-7 px-2 text-xs"
            onClick={() => setFilter(p)}
          >
            {p}
            {p !== 'all' && ratesData && (
              <span className="num ml-1.5 text-[10px] text-muted-foreground">
                {ratesData.items.filter((r) => r.provider === p).length}
              </span>
            )}
          </Button>
        ))}
      </div>

      {/* Current rates */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-sm">
            <RefreshCw className="h-3.5 w-3.5 text-chart-2" />
            Current rates ({rows.length})
          </CardTitle>
          <CardDescription className="text-xs">
            The latest <code className="num">effective_from</code> row per (provider, model) — what
            cost computation actually uses for sessions ingested today. Older sessions resolve
            against whichever row was in effect on their start date.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {ratesLoading ? (
            <Skeleton className="h-64 w-full" />
          ) : (
            <CurrentRatesTable rows={rows} />
          )}
        </CardContent>
      </Card>

      {/* Change log */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-sm">
            <History className="h-3.5 w-3.5 text-chart-2" />
            Change log ({historyRows.length})
          </CardTitle>
          <CardDescription className="text-xs">
            Every row the fetcher has ever inserted, latest first.{' '}
            <Badge variant="outline" className="ml-0.5 text-[10px]">
              seed
            </Badge>{' '}
            rows are first-sight backdated to <code className="num">1970-01-01</code> so existing
            sessions resolve;{' '}
            <Badge variant="outline" className="ml-0.5 text-[10px]">
              change
            </Badge>{' '}
            rows are real upstream rate changes detected by the diff.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {historyLoading ? (
            <Skeleton className="h-64 w-full" />
          ) : (
            <HistoryTable rows={historyRows} />
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-sm">
            <ArrowRight className="h-3.5 w-3.5 text-chart-2" />
            Refresh manually
          </CardTitle>
          <CardDescription className="text-xs">
            The lifespan loop refreshes upstream rates on a 24-hour cadence (override via{' '}
            <code className="num">MC_RATES_REFRESH_S</code>). To force a fetch right now, use the
            CLI: <code className="num">mc rates --refresh --force</code>, or hit{' '}
            <code className="num">POST /api/rates/refresh?force=true</code>. After the fetch, any
            detected rate change appears in the log above as a{' '}
            <code className="num">change</code> row.
          </CardDescription>
        </CardHeader>
      </Card>
    </div>
  );
}

function CurrentRatesTable({ rows }: { rows: RateModel[] }) {
  if (rows.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">
        No rates loaded. Network may be unreachable; check the cache state above.
      </p>
    );
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-xs num">
        <thead>
          <tr className="border-b border-border/50 text-left text-[11px] uppercase tracking-wide text-muted-foreground">
            <th className="py-2 pr-3 font-medium">provider</th>
            <th className="py-2 pr-3 font-medium">model</th>
            <th className="py-2 pr-3 font-medium text-right">input / M</th>
            <th className="py-2 pr-3 font-medium text-right">output / M</th>
            <th className="py-2 pr-3 font-medium text-right">cache_read / M</th>
            <th className="py-2 pr-3 font-medium text-right">cache_write / M</th>
            <th className="py-2 pr-3 font-medium text-right">context</th>
            <th className="py-2 pr-3 font-medium">since</th>
            <th className="py-2 pr-0 font-medium">source</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={`${r.provider}/${r.model}`} className="border-b border-border/30 hover:bg-accent/40">
              <td className="py-1.5 pr-3 text-muted-foreground">{r.provider}</td>
              <td className="py-1.5 pr-3 font-medium">{r.model}</td>
              <td className="py-1.5 pr-3 text-right">{fmtRate(r.input_per_m)}</td>
              <td className="py-1.5 pr-3 text-right">{fmtRate(r.output_per_m)}</td>
              <td className="py-1.5 pr-3 text-right">{fmtRate(r.cache_read_per_m)}</td>
              <td className="py-1.5 pr-3 text-right">{fmtRate(r.cache_write_per_m)}</td>
              <td className="py-1.5 pr-3 text-right text-muted-foreground">
                {r.context_window ? r.context_window.toLocaleString() : '—'}
              </td>
              <td className="py-1.5 pr-3 text-muted-foreground">{r.effective_from}</td>
              <td className="py-1.5 pr-0">
                <SourceTag value={r.source} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function HistoryTable({ rows }: { rows: RateHistoryRow[] }) {
  if (rows.length === 0) {
    return <p className="text-xs text-muted-foreground">No history rows yet.</p>;
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-xs num">
        <thead>
          <tr className="border-b border-border/50 text-left text-[11px] uppercase tracking-wide text-muted-foreground">
            <th className="py-2 pr-3 font-medium">effective_from</th>
            <th className="py-2 pr-3 font-medium">kind</th>
            <th className="py-2 pr-3 font-medium">provider</th>
            <th className="py-2 pr-3 font-medium">model</th>
            <th className="py-2 pr-3 font-medium text-right">input</th>
            <th className="py-2 pr-3 font-medium text-right">output</th>
            <th className="py-2 pr-3 font-medium text-right">cache_read</th>
            <th className="py-2 pr-3 font-medium text-right">cache_write</th>
            <th className="py-2 pr-0 font-medium">source</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr
              key={`${r.provider}/${r.model}/${r.effective_from}/${r.recorded_at ?? ''}`}
              className="border-b border-border/30 hover:bg-accent/40"
            >
              <td className="py-1.5 pr-3 text-muted-foreground">{r.effective_from}</td>
              <td className="py-1.5 pr-3">
                <KindBadge kind={r.kind} />
              </td>
              <td className="py-1.5 pr-3 text-muted-foreground">{r.provider}</td>
              <td className="py-1.5 pr-3 font-medium">{r.model}</td>
              <td className="py-1.5 pr-3 text-right">
                <Delta value={r.input_per_m} prev={r.previous?.input_per_m ?? null} />
              </td>
              <td className="py-1.5 pr-3 text-right">
                <Delta value={r.output_per_m} prev={r.previous?.output_per_m ?? null} />
              </td>
              <td className="py-1.5 pr-3 text-right">
                <Delta value={r.cache_read_per_m} prev={r.previous?.cache_read_per_m ?? null} />
              </td>
              <td className="py-1.5 pr-3 text-right">
                <Delta value={r.cache_write_per_m} prev={r.previous?.cache_write_per_m ?? null} />
              </td>
              <td className="py-1.5 pr-0">
                <SourceTag value={r.source} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SourceRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-border/30 pb-1.5 last:border-0 last:pb-0">
      <span className="shrink-0">{label}</span>
      <span className="min-w-0 flex-1 text-right">{children}</span>
    </div>
  );
}

function CacheBadge({ state }: { state: string }) {
  const tone =
    state === 'cache' ? 'border-chart-2/40 text-chart-2' :
    state === 'empty' ? 'border-destructive/40 text-destructive' :
    'border-muted text-muted-foreground';
  return (
    <Badge variant="outline" className={cn('text-[10px] uppercase tracking-wider', tone)}>
      {state}
    </Badge>
  );
}

function KindBadge({ kind }: { kind: 'seed' | 'change' }) {
  const tone =
    kind === 'change' ? 'border-chart-1/40 text-chart-1' :
    'border-muted text-muted-foreground';
  return (
    <Badge variant="outline" className={cn('text-[10px] uppercase tracking-wider', tone)}>
      {kind}
    </Badge>
  );
}

function SourceTag({ value }: { value: string }) {
  return (
    <Badge variant="outline" className="text-[10px] uppercase tracking-wider text-muted-foreground">
      {value}
    </Badge>
  );
}

function Delta({ value, prev }: { value: number | null; prev: number | null }) {
  if (value == null) return <span className="text-muted-foreground">—</span>;
  if (prev == null || Math.abs(prev - value) < 1e-9) {
    return <span className="text-foreground/90">{fmtRate(value)}</span>;
  }
  const tone = value > prev ? 'text-destructive' : 'text-chart-2';
  return (
    <span className="inline-flex items-baseline gap-1.5">
      <span className="text-muted-foreground line-through">{fmtRate(prev)}</span>
      <span className={tone}>{fmtRate(value)}</span>
    </span>
  );
}

function fmtRate(v: number | null | undefined): string {
  if (v == null) return '—';
  // Rates are per million tokens; formatting with up to 4 decimal places
  // captures Haiku-tier values (e.g. 0.03/M) without showing trailing
  // zeros for round numbers.
  const rounded = Math.round(v * 10000) / 10000;
  const text = rounded === Math.floor(rounded)
    ? `$ ${rounded.toFixed(2)}`
    : `$ ${rounded.toFixed(rounded < 0.1 ? 4 : rounded < 1 ? 3 : 2)}`;
  return text;
}

function formatAge(s: number | null): string {
  if (s == null) return '—';
  if (s < 60) return `${Math.floor(s)} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 86400) return `${(s / 3600).toFixed(1)} h`;
  return `${(s / 86400).toFixed(1)} d`;
}
