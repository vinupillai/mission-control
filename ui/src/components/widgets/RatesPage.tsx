import { useMemo, useState } from 'react';
import { AlertTriangle, ArrowRight, Database, ExternalLink, History, RefreshCw, ShieldCheck, Tag } from 'lucide-react';
import { SmartBack } from '@/components/shell/SmartBack';
import { useNavigate, useRouter } from '@tanstack/react-router';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useRatesHistory, useRatesModels } from '@/hooks/useApi';
import { useActiveRuntime } from '@/lib/runtime';
import { formatRelativeTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { RateModel, RateHistoryRow, RateScope } from '@/lib/api';

const SCOPE_LABELS: Record<RateScope, string> = {
  used:     'Yours',
  provider: 'All on this runtime',
  all:      'Every provider',
};
const SCOPE_BLURBS: Record<RateScope, string> = {
  used:     'Models you have actually consumed in the active runtime.',
  provider: "Every model under the active runtime's provider — useful when comparing what other models would cost.",
  all:      'Every (provider, model) row in the rate cache. Escape hatch only — most users want one of the above.',
};

export function RatesPage() {
  const navigate = useNavigate();
  const router = useRouter();
  const [scope, setScope] = useState<RateScope>('used');
  const { id: activeRuntimeId, metadata: activeRuntimeMeta } = useActiveRuntime();

  const goBack = () => {
    if (window.history.length > 1) router.history.back();
    else navigate({ to: '/today' });
  };

  // The current-rates table pivots on the active runtime: `used` and
  // `provider` both pass `runtime=<active>` so the server filters down
  // to that runtime's provider (claude_code → anthropic only,
  // codex → openai only). `all` is the explicit escape hatch — the
  // user opts in to seeing every provider. The change-log panel always
  // pulls the full history; we narrow client-side to the active
  // runtime's provider unless the user is on `all`.
  const runtimeForQuery = scope === 'all' ? undefined : activeRuntimeId;
  const { data: ratesData, isLoading: ratesLoading } =
    useRatesModels({ scope, runtime: runtimeForQuery });
  const { data: historyData, isLoading: historyLoading } = useRatesHistory(200);

  const rows = ratesData?.items ?? [];
  const missingRates = ratesData?.missing_rates ?? [];

  // Active runtime → provider mapping used to narrow the change log.
  // Defaults to whatever the rates table already returned (covers both
  // claude_code and codex without hardcoding the mapping client-side).
  const activeProvider = useMemo(() => {
    if (scope === 'all') return null;
    const item = rows.find((r) => r.provider);
    return item?.provider ?? null;
  }, [rows, scope]);

  const historyRows = useMemo(() => {
    const items = historyData?.items ?? [];
    if (!activeProvider) return items;
    return items.filter((r) => r.provider === activeProvider);
  }, [historyData, activeProvider]);

  const cacheState = ratesData?.cache_state ?? '—';
  const upstream = ratesData?.upstream ?? '—';
  const upstreamLabel = ratesData?.upstream_label ?? 'machine-readable mirror';
  const vendorUrls = ratesData?.vendor_pricing_urls ?? {};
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
        <h1 className="text-xl sm:text-2xl font-semibold tracking-tight">Pricing & rates</h1>
        <p className="text-xs text-muted-foreground">
          Per-million-token rates the dashboard uses to compute every cost number on every screen.
          Sourced verbatim from upstream — Mission Control never hardcodes a price. The history
          table records every detected rate change so already-consumed sessions keep the rate they
          were billed at.
        </p>
      </div>

      {/* Authoritative sources — the vendor pricing pages the dashboard's
          numbers should match. HTML pages, not machine-readable. */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-sm">
            <ShieldCheck className="h-3.5 w-3.5 text-chart-2" />
            Authoritative sources
          </CardTitle>
          <CardDescription className="text-xs">
            Vendor pricing pages — the canonical source of truth. Neither
            Anthropic nor OpenAI publishes a machine-readable feed, so these
            URLs are HTML. Click through to verify any rate on this page.
            If you spot a discrepancy, see "Manual override" below.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-2 text-xs text-muted-foreground">
          {Object.entries(vendorUrls).length === 0 ? (
            <p className="italic">No vendor URLs configured.</p>
          ) : (
            Object.entries(vendorUrls).map(([provider, url]) => (
              <SourceRow key={provider} label={provider}>
                <a
                  href={url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-1 truncate text-foreground/90 hover:text-chart-1 num"
                >
                  <span className="truncate">{url}</span>
                  <ExternalLink className="h-3 w-3 shrink-0" />
                </a>
              </SourceRow>
            ))
          )}
          <SourceRow label="Override env">
            <code className="num text-foreground/80">
              MC_PRICING_URL_&lt;PROVIDER&gt;
            </code>
          </SourceRow>
        </CardContent>
      </Card>

      {/* Machine-readable mirror — what the fetcher actually pulls from. */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-sm">
            <Database className="h-3.5 w-3.5 text-chart-2" />
            Machine-readable mirror
          </CardTitle>
          <CardDescription className="text-xs">
            The auto-fetch source. <strong>Not</strong> a different vendor —
            LiteLLM is a proxy library, not an LLM provider; their JSON is
            a community-maintained transcription of the vendor pricing pages
            above. The chain:{' '}
            <code className="num">mirror URL</code> →{' '}
            <code className="num">~/.mission-control/rates.cache.json</code> →{' '}
            <code className="num">rate_history</code> → cost computation.
            Risk is transcription delay or typo — verify against the
            authoritative source above when in doubt.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-2 text-xs text-muted-foreground">
          <SourceRow label="Mirror">
            <span className="block truncate text-foreground/70 italic">{upstreamLabel}</span>
          </SourceRow>
          <SourceRow label="URL">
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

      {/* Scope mode strip — pivots on the active runtime. The runtime
          itself is selected via the workspace switcher in the sidebar;
          this surface respects that choice. */}
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="text-muted-foreground">
          Scope <span className="text-foreground/70">({activeRuntimeMeta?.label ?? activeRuntimeId})</span>:
        </span>
        {(['used', 'provider', 'all'] as RateScope[]).map((s) => (
          <Button
            key={s}
            size="sm"
            variant={scope === s ? 'default' : 'outline'}
            className="h-7 px-2 text-xs"
            onClick={() => setScope(s)}
            title={SCOPE_BLURBS[s]}
          >
            {SCOPE_LABELS[s]}
          </Button>
        ))}
        <span className="ml-2 hidden text-muted-foreground sm:inline">
          {SCOPE_BLURBS[scope]}
        </span>
      </div>

      {/* Missing-rate warning — surfaces when the user has consumed a
          model that has no row in rate_history (cost would compute as 0). */}
      {scope === 'used' && missingRates.length > 0 && (
        <Card className="border-destructive/30 bg-destructive/5">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-sm text-destructive">
              <AlertTriangle className="h-3.5 w-3.5" />
              Models you've used with no rate on file ({missingRates.length})
            </CardTitle>
            <CardDescription className="text-xs">
              These models appear in your sessions but aren't covered by any
              row in <code className="num">rate_history</code>. Cost for any
              session on these models computes as <code className="num">$0</code>.
              Either trigger a rate refresh (<code className="num">mc rates --refresh --force</code>)
              or set a manual override (<code className="num">mc rates set ...</code>).
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-xs num">
                <thead>
                  <tr className="border-b border-border/50 text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                    <th className="py-1.5 pr-3 font-medium">provider</th>
                    <th className="py-1.5 pr-3 font-medium">model</th>
                    <th className="py-1.5 pr-3 font-medium text-right">sessions</th>
                    <th className="py-1.5 pr-0 font-medium">last used</th>
                  </tr>
                </thead>
                <tbody>
                  {missingRates.map((m) => (
                    <tr key={`${m.provider}/${m.model}`} className="border-b border-border/30">
                      <td className="py-1.5 pr-3 text-muted-foreground">{m.provider}</td>
                      <td className="py-1.5 pr-3 font-medium">{m.model}</td>
                      <td className="py-1.5 pr-3 text-right">{m.session_count}</td>
                      <td className="py-1.5 pr-0 text-muted-foreground">
                        {m.last_used_at ? formatRelativeTime(m.last_used_at) : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Current rates */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-sm">
            <RefreshCw className="h-3.5 w-3.5 text-chart-2" />
            Current rates ({rows.length})
          </CardTitle>
          <CardDescription className="text-xs">
            {scope === 'used' && (
              <>Models you've actually consumed in the active runtime, sorted by session count.
              Each row is the latest <code className="num">effective_from</code> rate that cost
              computation uses for new sessions.</>
            )}
            {scope === 'provider' && (
              <>Every model under the active runtime's provider — useful when you're considering
              switching models and want to compare rates side by side.</>
            )}
            {scope === 'all' && (
              <>Every (provider, model) row currently in the rate cache. Most users will only consume
              a handful of these — switch to <strong>Yours</strong> to see just yours.</>
            )}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {ratesLoading ? (
            <Skeleton className="h-64 w-full" />
          ) : (
            <CurrentRatesTable rows={rows} scope={scope} />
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

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-sm">
            <Tag className="h-3.5 w-3.5 text-chart-2" />
            Manual override
          </CardTitle>
          <CardDescription className="text-xs">
            When LiteLLM's transcription disagrees with a vendor's
            authoritative pricing page, you can override individual rate
            rows. The override sticks — subsequent cache fetches skip that
            (provider, model) pair until you remove it. The override is
            logged with a{' '}
            <Badge variant="outline" className="ml-0.5 text-[10px]">
              manual
            </Badge>{' '}
            source tag in both tables above so the chain stays auditable.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-2 text-xs text-muted-foreground">
          <p>
            <code className="num text-foreground/80">
              mc rates set --provider anthropic --model claude-opus-4-7 --cache-write 7.50
            </code>
          </p>
          <p className="text-[11px]">
            Missing fields inherit from the most recent existing row, so a partial
            update (single bucket) works. Use{' '}
            <code className="num text-foreground/80">--effective-from YYYY-MM-DD</code>{' '}
            to backdate.
          </p>
          <p>
            <code className="num text-foreground/80">
              mc rates unset --provider anthropic --model claude-opus-4-7
            </code>
          </p>
          <p className="text-[11px]">
            Removes every manual row for that key — cache fetches resume control.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}

function CurrentRatesTable({ rows, scope }: { rows: RateModel[]; scope: RateScope }) {
  if (rows.length === 0) {
    if (scope === 'used') {
      return (
        <p className="text-xs text-muted-foreground">
          You haven't consumed any model yet. Switch scope to <strong>Active runtime</strong> or{' '}
          <strong>All providers</strong> to browse rates.
        </p>
      );
    }
    return (
      <p className="text-xs text-muted-foreground">
        No rates loaded. Network may be unreachable; check the cache state above.
      </p>
    );
  }
  const showUsage = scope === 'used';
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-xs num">
        <thead>
          <tr className="border-b border-border/50 text-left text-[11px] uppercase tracking-wide text-muted-foreground">
            <th className="py-2 pr-3 font-medium">runtime</th>
            <th className="py-2 pr-3 font-medium">family</th>
            <th className="py-2 pr-3 font-medium">model</th>
            {showUsage && <th className="py-2 pr-3 font-medium text-right">sessions</th>}
            {showUsage && <th className="py-2 pr-3 font-medium">last used</th>}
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
          {rows.map((r) => {
            // Family-expansion rows (you didn't use this version, but used a
            // sibling) get a slightly dimmer tone — visible context, not noise.
            const dim = scope === 'used' && (r.session_count ?? 0) === 0;
            return (
              <tr
                key={`${r.provider}/${r.model}`}
                className={cn(
                  'border-b border-border/30 hover:bg-accent/40',
                  dim && 'opacity-70',
                )}
              >
                <td className="py-1.5 pr-3 text-muted-foreground">
                  {(r.runtimes ?? []).length > 0 ? (
                    <span className="num text-[11px]">{(r.runtimes ?? []).join(', ')}</span>
                  ) : (
                    <span className="italic">—</span>
                  )}
                </td>
                <td className="py-1.5 pr-3 text-muted-foreground">{r.family ?? '—'}</td>
                <td className="py-1.5 pr-3 font-medium">{r.model}</td>
                {showUsage && (
                  <td className="py-1.5 pr-3 text-right">
                    {r.session_count ? (
                      r.session_count.toLocaleString()
                    ) : (
                      <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
                        family
                      </span>
                    )}
                  </td>
                )}
                {showUsage && (
                  <td className="py-1.5 pr-3 text-muted-foreground">
                    {r.last_used_at ? formatRelativeTime(r.last_used_at) : '—'}
                  </td>
                )}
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
            );
          })}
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
