import { useCallback, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import {
  Sparkles, ShieldCheck, Loader2, AlertCircle, Calendar, ChevronRight,
  CheckCircle2, AlertTriangle, FileText, RefreshCw, Package, Ban,
  Download, XCircle, StopCircle,
} from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { useManifest } from '@/lib/runtime';
import { useEngineer360Dependencies, useEngineer360Estimate, useEngineer360Status } from '@/hooks/useApi';
import { api } from '@/lib/api';
import type { ApiError, EngineerDependencyEntry, EngineerEstimateResponse, EngineerPresetName, EngineerReportSummary, EngineerStatusResponse } from '@/lib/api';
import { formatCost, formatCount } from '@/lib/format';
import { cn } from '@/lib/utils';

/**
 * Engineer 360° — index view.
 *
 *   1. Date-range picker (presets + custom)
 *   2. Estimate-then-consent gate (no LLM until user confirms)
 *   3. List of past reports — links to the report-detail infographic
 *   4. Pending generations show a spinner row; complete ones link out
 *
 * The actual infographic lives at /engineer-360/$id (ReportView). This
 * page is purely the launchpad + history.
 */

type Phase = 'idle' | 'estimating' | 'estimated' | 'generating' | 'error';

export function Engineer360Hub() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { manifest } = useManifest();
  const { data: status } = useEngineer360Status();
  const { data: deps, refetch: recheckDeps, isFetching: depsRechecking } = useEngineer360Dependencies();

  // Default window: last 30 days (today minus 30 → today)
  const defaults = useMemo(() => {
    const end = new Date();
    const start = new Date(end.getTime() - 30 * 86_400_000);
    return {
      start: toIsoDateOnly(start),
      end:   toIsoDateOnly(end),
      label: monthLabel(start, end),
    };
  }, []);
  const [periodStart, setPeriodStart] = useState(defaults.start);
  const [periodEnd, setPeriodEnd] = useState(defaults.end);
  const [phase, setPhase] = useState<Phase>('idle');
  const [estimate, setEstimate] = useState<EngineerEstimateResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Selected model preset — drives the per-stage model choices on /generate.
  // Default to balanced; user can switch to economy or premium in the consent panel.
  const [preset, setPreset] = useState<EngineerPresetName>('balanced');

  const periodLabel = useMemo(
    () => monthLabel(new Date(periodStart), new Date(periodEnd)),
    [periodStart, periodEnd],
  );

  const handlePreset = useCallback((days: number) => {
    const end = new Date();
    const start = new Date(end.getTime() - days * 86_400_000);
    setPeriodStart(toIsoDateOnly(start));
    setPeriodEnd(toIsoDateOnly(end));
    setPhase('idle');
    setEstimate(null);
  }, []);

  const handleLastMonth = useCallback(() => {
    const now = new Date();
    const start = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const end = new Date(now.getFullYear(), now.getMonth(), 1);
    setPeriodStart(toIsoDateOnly(start));
    setPeriodEnd(toIsoDateOnly(end));
    setPhase('idle');
    setEstimate(null);
  }, []);

  const onEstimate = useCallback(async () => {
    setPhase('estimating');
    setError(null);
    try {
      const res = await api.engineer360Estimate({
        period_start: periodStart + 'T00:00:00',
        period_end:   periodEnd + 'T00:00:00',
      });
      setEstimate(res);
      setPhase('estimated');
    } catch (e) {
      setError((e as Error).message || 'estimate failed');
      setPhase('error');
    }
  }, [periodStart, periodEnd]);

  const setupCardRef = useRef<HTMLDivElement | null>(null);

  // If a /generate call comes back with our structured `sdk_missing` /
  // `runtime_unsupported` error, refresh the deps query (so the
  // SetupRequiredCard renders / updates) and scroll the hub to it. This
  // turns a doomed retry into "you need this — install it first".
  const handleGenerateError = useCallback((e: unknown): string => {
    const detail = (e as Partial<ApiError> | undefined)?.detail;
    const code = (detail && typeof detail === 'object' && 'code' in detail)
      ? (detail as { code?: string }).code
      : undefined;
    if (code === 'sdk_missing' || code === 'runtime_unsupported') {
      qc.invalidateQueries({ queryKey: ['engineer-360-deps'] });
      // Scroll-to-card on the next tick so the user sees what's blocking.
      requestAnimationFrame(() => {
        setupCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
      const msg = (detail as { message?: string }).message;
      return msg ?? 'Setup required — see the card above.';
    }
    return (e as Error).message || 'generation failed';
  }, [qc]);

  // Retry a failed report — re-fires generation with the EXACT same
  // window. Optimistic-updates the list so the new generating row shows
  // up immediately, then navigates to the new report's detail page.
  const [retryingId, setRetryingId] = useState<number | null>(null);
  const onRetryRow = useCallback(async (r: EngineerReportSummary) => {
    setRetryingId(r.id);
    setError(null);
    try {
      const res = await api.engineer360Generate({
        period_start: r.period_start,
        period_end:   r.period_end,
        period_label: r.period_label,
        budget_usd:   2.0,
      });
      qc.setQueryData(['engineer-360-status'], (old: EngineerStatusResponse | undefined) => {
        const newItem: EngineerReportSummary = {
          id: res.id,
          period_label: res.period_label,
          period_start: res.period_start,
          period_end: res.period_end,
          status: 'generating',
          generated_at: null,
          cost_usd: null,
          viewed_at: null,
          error: null,
        };
        return {
          items: [newItem, ...(old?.items ?? [])],
          pending: (old?.pending ?? 0) + 1,
          unviewed_ready: old?.unviewed_ready ?? 0,
        };
      });
      qc.invalidateQueries({ queryKey: ['engineer-360-status'] });
      navigate({ to: '/engineer-360/$id', params: { id: String(res.id) } });
    } catch (e) {
      setError(handleGenerateError(e));
      setPhase('error');
      setRetryingId(null);
    }
  }, [navigate, qc, handleGenerateError]);

  const onConfirm = useCallback(async () => {
    setPhase('generating');
    setError(null);
    try {
      const res = await api.engineer360Generate({
        period_start:  periodStart + 'T00:00:00',
        period_end:    periodEnd + 'T00:00:00',
        period_label:  periodLabel,
        budget_usd:    2.0,
        model_preset:  preset,
      });
      // Optimistic update so the new "generating" row appears INSTANTLY
      // — without this the user has to wait for the next status poll
      // (or worse, refresh the page) to see their click registered.
      qc.setQueryData(['engineer-360-status'], (old: EngineerStatusResponse | undefined) => {
        const newItem: EngineerReportSummary = {
          id: res.id,
          period_label: res.period_label,
          period_start: res.period_start,
          period_end: res.period_end,
          status: 'generating',
          generated_at: null,
          cost_usd: null,
          viewed_at: null,
          error: null,
        };
        return {
          items: [newItem, ...(old?.items ?? [])],
          pending: (old?.pending ?? 0) + 1,
          unviewed_ready: old?.unviewed_ready ?? 0,
        };
      });
      // Also kick a real refetch so the row flips to authoritative server
      // data within a couple of seconds.
      qc.invalidateQueries({ queryKey: ['engineer-360-status'] });
      setEstimate(null);
      // Navigate FIRST, then drop the phase. This avoids a flicker where
      // the consent panel collapses to empty between transitions.
      navigate({ to: '/engineer-360/$id', params: { id: String(res.id) } });
      setPhase('idle');
    } catch (e) {
      setError(handleGenerateError(e));
      setPhase('error');
    }
  }, [periodStart, periodEnd, periodLabel, preset, navigate, qc, handleGenerateError]);

  const items = status?.items ?? [];
  const vendorName = manifest?.vocab?.vendor_name ?? 'the runtime vendor';
  const cliLabel = manifest?.vocab?.dispatcher_cli ?? 'runtime CLI';

  return (
    <div className="space-y-6">
      <Header />

      <div ref={setupCardRef}>
        {deps && !deps.engineer360_supported ? (
          <RuntimeUnsupportedCard reason={deps.reason ?? 'Runtime not yet supported.'} />
        ) : deps && deps.missing.length > 0 ? (
          <SetupRequiredCard
            missing={deps.missing}
            rechecking={depsRechecking}
            onRecheck={() => recheckDeps()}
          />
        ) : null}
      </div>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-sm">
            <Calendar className="h-4 w-4 text-chart-1" />
            Pick a window
          </CardTitle>
          <CardDescription className="text-xs">
            One ceremonial report per window — Opus + extended-thinking for premium analysis quality.
            Cost typically $0.30–$1.50 (depending on window size); seatbelt caps at $2.
            Runs ~60–180s. You can navigate away — the sidebar notifies you when it's ready.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <PresetButton onClick={handleLastMonth}>Last calendar month</PresetButton>
            <PresetButton onClick={() => handlePreset(7)}>Last 7d</PresetButton>
            <PresetButton onClick={() => handlePreset(30)}>Last 30d</PresetButton>
            <PresetButton onClick={() => handlePreset(90)}>Last 90d</PresetButton>
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <DateField label="From" value={periodStart} onChange={setPeriodStart} />
            <DateField label="To"   value={periodEnd}   onChange={setPeriodEnd} />
            <div className="flex-1" />
            <Button onClick={onEstimate} disabled={phase === 'estimating' || phase === 'generating'} size="sm">
              {phase === 'estimating' ? (
                <>
                  <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />
                  Counting tokens…
                </>
              ) : (
                <>
                  <Sparkles className="mr-2 h-3.5 w-3.5" />
                  Estimate cost
                </>
              )}
            </Button>
          </div>

          {phase === 'estimated' && estimate ? (
            <ConsentPanel
              estimate={estimate}
              periodLabel={periodLabel}
              vendorName={vendorName}
              cliLabel={cliLabel}
              preset={preset}
              onPresetChange={setPreset}
              onConfirm={onConfirm}
              onCancel={() => { setPhase('idle'); setEstimate(null); }}
            />
          ) : null}

          {phase === 'error' ? (
            <div className="flex items-start gap-2 rounded-md border border-chart-1/40 bg-chart-1/[0.05] p-3 text-[12px]">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-chart-1" />
              <div className="flex-1">
                <div className="font-semibold text-chart-1">Couldn't proceed</div>
                <div className="text-muted-foreground">{error}</div>
              </div>
            </div>
          ) : null}
        </CardContent>
      </Card>

      <PastReports items={items} onRetry={onRetryRow} retryingId={retryingId} />
    </div>
  );
}

function Header() {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <div>
        <p className="text-xs uppercase tracking-wider text-muted-foreground">Hub</p>
        <h1 className="mt-1 text-xl sm:text-2xl font-semibold tracking-tight">Engineer 360°</h1>
        <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
          Ceremonial monthly reports — a magazine read of how you actually operated. Generated on
          demand, archived to your DNA folder, and reusable forever (numbers + insights persist
          per-report so future views never re-pay the LLM).
        </p>
      </div>
    </div>
  );
}

function SetupRequiredCard({
  missing, rechecking, onRecheck,
}: {
  missing: EngineerDependencyEntry[];
  rechecking: boolean;
  onRecheck: () => void;
}) {
  const qc = useQueryClient();
  const [installing, setInstalling] = useState(false);
  const [installLog, setInstallLog] = useState<string | null>(null);
  const [installError, setInstallError] = useState<string | null>(null);
  const [installedOk, setInstalledOk] = useState(false);

  const onInstall = useCallback(async () => {
    setInstalling(true);
    setInstallLog(null);
    setInstallError(null);
    setInstalledOk(false);
    try {
      const res = await api.engineer360InstallSdk();
      setInstallLog(res.log || '');
      if (res.ok) {
        setInstalledOk(true);
        // Push the fresh dependency check straight into the cache so the
        // card re-renders without waiting for the next poll.
        await qc.invalidateQueries({ queryKey: ['engineer-360-deps'] });
      } else {
        setInstallError(res.error || res.message || 'pip install failed.');
      }
    } catch (e) {
      setInstallError(e instanceof Error ? e.message : 'Install request failed.');
    } finally {
      setInstalling(false);
    }
  }, [qc]);

  return (
    <Card className="border-chart-1/40 bg-chart-1/[0.04]">
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-sm text-chart-1">
          <Package className="h-4 w-4" />
          Engineer 360° needs one Python package
        </CardTitle>
        <CardDescription className="text-xs">
          You're on Claude Code, so Mission Control needs the{' '}
          <code className="num rounded bg-muted px-1 font-mono text-[10px]">anthropic</code>{' '}
          SDK to talk to Claude with prompt caching + tool-use schema enforcement. It's an
          optional dependency — your other hubs (Today / Live / Context / Harness / Library)
          don't need it.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {missing.map((m) => (
          <div key={m.module} className="space-y-2">
            <div className="text-[11.5px] leading-snug text-muted-foreground">
              <span className="font-semibold text-foreground">{m.package}</span> · {m.purpose}
            </div>
            <pre className="num overflow-auto rounded bg-muted/60 p-2 text-[11px]">
{m.install_cmd}
            </pre>
          </div>
        ))}

        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={onInstall} disabled={installing || installedOk} size="sm">
            {installing ? (
              <>
                <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />
                Installing…
              </>
            ) : installedOk ? (
              <>
                <CheckCircle2 className="mr-2 h-3.5 w-3.5" />
                Installed
              </>
            ) : (
              <>
                <Download className="mr-2 h-3.5 w-3.5" />
                Install now
              </>
            )}
          </Button>
          <Button onClick={onRecheck} disabled={rechecking || installing} size="sm" variant="outline">
            {rechecking ? (
              <>
                <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />
                Re-checking…
              </>
            ) : (
              <>
                <RefreshCw className="mr-2 h-3.5 w-3.5" />
                Re-check
              </>
            )}
          </Button>
          <span className="text-[10.5px] text-muted-foreground">
            Runs <code className="num rounded bg-muted px-1 font-mono">pip install</code> on the
            server — no terminal needed.
          </span>
        </div>

        {installedOk ? (
          <div className="flex items-start gap-2 rounded-md border border-emerald-500/40 bg-emerald-500/[0.06] p-2 text-[11.5px]">
            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-500" />
            <div>
              <div className="font-semibold text-emerald-600 dark:text-emerald-400">
                Installed — you can hit Generate now.
              </div>
              <div className="text-muted-foreground">
                The server picks up the freshly-installed module on the next call. No restart needed.
              </div>
            </div>
          </div>
        ) : null}

        {installError ? (
          <div className="flex items-start gap-2 rounded-md border border-chart-1/40 bg-chart-1/[0.05] p-2 text-[11.5px]">
            <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-chart-1" />
            <div className="flex-1">
              <div className="font-semibold text-chart-1">Install failed</div>
              <div className="text-muted-foreground">{installError}</div>
              <div className="mt-1 text-[10.5px] text-muted-foreground">
                You can also run the command above in a terminal yourself, then hit Re-check.
              </div>
            </div>
          </div>
        ) : null}

        {installLog ? (
          <details className="group">
            <summary className="cursor-pointer text-[10.5px] text-muted-foreground hover:text-foreground">
              Install log ({installLog.split('\n').length} lines)
            </summary>
            <pre className="num mt-2 max-h-64 overflow-auto rounded bg-muted/60 p-2 text-[10.5px] leading-snug">
{installLog}
            </pre>
          </details>
        ) : null}
      </CardContent>
    </Card>
  );
}

function RuntimeUnsupportedCard({ reason }: { reason: string }) {
  return (
    <Card className="border-muted-foreground/30 bg-muted/20">
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-sm">
          <Ban className="h-4 w-4 text-muted-foreground" />
          Engineer 360° not yet available for this runtime
        </CardTitle>
        <CardDescription className="text-xs">{reason}</CardDescription>
      </CardHeader>
      <CardContent>
        <p className="text-[11.5px] leading-snug text-muted-foreground">
          Switch your active runtime to Claude Code via the workspace switcher in the sidebar
          to use Engineer 360 today. Codex / OpenAI synthesis is on the roadmap and will land
          via the same map-reduce pipeline.
        </p>
      </CardContent>
    </Card>
  );
}

function PresetButton({ children, onClick }: { children: React.ReactNode; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className="num rounded-full border bg-card px-3 py-1 text-[11px] text-muted-foreground transition hover:border-chart-1/50 hover:bg-chart-1/[0.05] hover:text-foreground"
    >
      {children}
    </button>
  );
}

function DateField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</span>
      <input
        type="date"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="num rounded-md border bg-background px-2 py-1 text-[12px]"
      />
    </label>
  );
}

function ConsentPanel({
  estimate,
  periodLabel,
  vendorName,
  cliLabel,
  onConfirm,
  onCancel,
  preset,
  onPresetChange,
}: {
  estimate: EngineerEstimateResponse;
  periodLabel: string;
  vendorName: string;
  cliLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
  preset: EngineerPresetName;
  onPresetChange: (p: EngineerPresetName) => void;
}) {
  const tooBig = estimate.exceeds_safe_budget;
  const noKey = !estimate.anthropic_key_set;
  const blocked = tooBig || noKey;
  const selectedEstimate = estimate.presets?.[preset];
  const headlineCost = selectedEstimate?.cost_usd ?? estimate.cost.cost_usd;
  return (
    <div className={cn(
      'rounded-md border p-3',
      blocked ? 'border-chart-1/40 bg-chart-1/[0.05]' : 'border-chart-2/40 bg-chart-2/[0.05]',
    )}>
      <div className="flex items-baseline justify-between gap-3">
        <div className="flex items-center gap-2">
          {blocked ? (
            <AlertTriangle className="h-4 w-4 text-chart-1" />
          ) : (
            <ShieldCheck className="h-4 w-4 text-chart-2" />
          )}
          <div className="text-[13px] font-semibold">
            {noKey ? 'Setup required'
              : tooBig ? 'Window too large for safe budget'
              : 'Confirm before sending'}
          </div>
        </div>
        <div className="text-[11px] text-muted-foreground num">{periodLabel}</div>
      </div>

      <div className="mt-3 grid grid-cols-2 gap-2 md:grid-cols-4">
        <Stat kicker="Sessions"  value={formatCount(estimate.session_count)} />
        <Stat kicker="Prompts"   value={formatCount(estimate.prompt_count)} />
        <Stat kicker="Tokens"    value={formatCount(estimate.token_estimate)} />
        <Stat kicker="Estimate"  value={formatCost(headlineCost)} primary />
      </div>

      {/* Model preset picker — three radios. Each shows model alias mix,
          token count, and live-pricing cost so the user picks deliberately. */}
      {estimate.presets && !blocked ? (
        <div className="mt-3 space-y-2">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
            Model preset · pick cost vs quality
          </div>
          <div className="grid grid-cols-1 gap-2 md:grid-cols-3">
            {(['economy', 'balanced', 'premium'] as EngineerPresetName[]).map((name) => {
              const e = estimate.presets[name];
              if (!e) return null;
              const active = preset === name;
              const models = Array.from(new Set(e.breakdown.map((b) => b.model)));
              return (
                <button
                  key={name}
                  type="button"
                  onClick={() => onPresetChange(name)}
                  className={cn(
                    'flex flex-col items-start gap-1 rounded-md border p-2.5 text-left transition',
                    active
                      ? 'border-chart-2/60 bg-chart-2/[0.08]'
                      : 'border-border bg-card hover:border-chart-2/30',
                  )}
                >
                  <div className="flex w-full items-baseline justify-between">
                    <span className="text-[12px] font-semibold capitalize text-foreground">
                      {name}
                    </span>
                    <span className={cn('num text-[12px] font-semibold tabular-nums', active && 'text-chart-2')}>
                      {formatCost(e.cost_usd)}
                    </span>
                  </div>
                  <div className="num text-[10px] text-muted-foreground">
                    {models.join(' + ')} · {formatCount(e.input_tokens)} in / {formatCount(e.output_tokens)} out
                  </div>
                  <div className="text-[10.5px] leading-snug text-muted-foreground">
                    {e.blurb}
                  </div>
                </button>
              );
            })}
          </div>
          {/* Per-stage breakdown for the selected preset */}
          {selectedEstimate ? (
            <div className="rounded-md border bg-card/60 p-2.5">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                {preset} · per-stage breakdown
              </div>
              <table className="num mt-1.5 w-full text-[10.5px] tabular-nums">
                <thead>
                  <tr className="text-left text-muted-foreground">
                    <th className="font-medium">stage</th>
                    <th className="font-medium">model</th>
                    <th className="font-medium">effort</th>
                    <th className="font-medium text-right">in</th>
                    <th className="font-medium text-right">out</th>
                    <th className="font-medium text-right">cost</th>
                  </tr>
                </thead>
                <tbody>
                  {selectedEstimate.breakdown.map((b) => (
                    <tr key={b.stage} className="border-t border-border/60">
                      <td className="py-0.5 font-medium text-foreground">{b.stage}</td>
                      <td>{b.model}</td>
                      <td>{b.effort}</td>
                      <td className="text-right">{formatCount(b.input_tokens)}</td>
                      <td className="text-right">{formatCount(b.output_tokens)}</td>
                      <td className="text-right">{formatCost(b.cost_usd)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="mt-1.5 text-[9.5px] text-muted-foreground">
                Pricing pulled from your local rate cache (~/.mission-control/rates.cache.json).
                Refreshes every 24h.
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {noKey ? (
        <div className="mt-3 space-y-2 rounded-md border border-chart-1/30 bg-chart-1/[0.04] p-2.5 text-[11.5px] leading-snug">
          <p className="font-semibold text-foreground">
            Add ANTHROPIC_API_KEY to <code className="num rounded bg-muted px-1 font-mono text-[10px]">mission-control/.env</code>
          </p>
          <p className="text-muted-foreground">
            For predictable cost, synthesis runs in{' '}
            <span className="num font-semibold text-foreground">--bare</span> mode (skips CLAUDE.md, plugins,
            MCP) — which requires{' '}
            <code className="num rounded bg-muted px-1 font-mono text-[10px]">ANTHROPIC_API_KEY</code>{' '}
            for auth (OAuth / keychain are not supported in --bare).
          </p>
          <pre className="num overflow-auto rounded bg-muted/60 p-2 text-[10.5px]">
{`echo 'ANTHROPIC_API_KEY=sk-ant-...' >> mission-control/.env
chmod 600 mission-control/.env`}
          </pre>
          <p className="text-muted-foreground">
            Get a key at{' '}
            <a href="https://console.anthropic.com/" target="_blank" rel="noreferrer" className="underline-offset-2 hover:underline">
              console.anthropic.com
            </a>
            . The .env is gitignored and re-read every call — no server restart needed.
          </p>
        </div>
      ) : tooBig ? (
        <p className="mt-3 text-[11.5px] leading-snug text-muted-foreground">
          Estimated cost exceeds the $2.00 budget seatbelt. Narrow the window.
        </p>
      ) : (
        <p className="mt-3 text-[11.5px] leading-snug text-muted-foreground">
          Sent to {vendorName} via{' '}
          <span className="num font-semibold text-foreground">{cliLabel}</span> in{' '}
          <span className="num font-semibold text-foreground">--bare</span> mode with{' '}
          <span className="num font-semibold text-foreground">--effort high</span> (Opus + extended thinking)
          and a{' '}
          <span className="num font-semibold text-foreground">--max-budget-usd 2.0</span> seatbelt.
          User prompts only — no tool calls, no responses, no system reminders. Subprocess gets a minimal env dict
          (only the API key + PATH), nothing else from the server's environment.
        </p>
      )}

      <div className="mt-3 flex items-center gap-2">
        <Button onClick={onConfirm} disabled={blocked} size="sm">
          <Sparkles className="mr-2 h-3.5 w-3.5" />
          Generate · <span className="num ml-1">{formatCost(headlineCost)}</span>
          <span className="ml-1 text-muted-foreground/80">· {preset}</span>
        </Button>
        <Button onClick={onCancel} variant="ghost" size="sm">Cancel</Button>
      </div>
    </div>
  );
}

function Stat({ kicker, value, primary }: { kicker: string; value: string; primary?: boolean }) {
  return (
    <div className="flex flex-col gap-0.5 rounded-md border bg-card p-2.5">
      <div className="text-[9px] uppercase tracking-wider text-muted-foreground">{kicker}</div>
      <div className={cn('num text-base font-semibold tabular-nums tracking-tight', primary && 'text-chart-2')}>
        {value}
      </div>
    </div>
  );
}

// ─── Reports — grouped by window (period_start, period_end) ────────────────
//
// Each unique window is one group. A retry of a failed report adds another
// iteration to the SAME group; the group's headline status flips to the
// new latest. Iterations are listed under the group when expanded so the
// user sees the full history of attempts for that window.

type ReportGroup = {
  key: string;            // `${period_start}|${period_end}`
  period_label: string;
  period_start: string;
  period_end: string;
  iterations: EngineerReportSummary[]; // newest first
  latest: EngineerReportSummary;
};

function groupReports(items: EngineerReportSummary[]): ReportGroup[] {
  const map = new Map<string, EngineerReportSummary[]>();
  for (const r of items) {
    const key = `${r.period_start}|${r.period_end}`;
    const arr = map.get(key) ?? [];
    arr.push(r);
    map.set(key, arr);
  }
  const groups: ReportGroup[] = [];
  for (const [key, arr] of map.entries()) {
    // Sort iterations newest-first by id (ids are autoincrement)
    arr.sort((a, b) => b.id - a.id);
    const first = arr[0];
    groups.push({
      key,
      period_label: first.period_label,
      period_start: first.period_start,
      period_end:   first.period_end,
      iterations:   arr,
      latest:       first,
    });
  }
  // Sort groups by latest iteration's id (newest first)
  groups.sort((a, b) => b.latest.id - a.latest.id);
  return groups;
}

function PastReports({
  items, onRetry, retryingId,
}: {
  items: EngineerReportSummary[];
  onRetry: (r: EngineerReportSummary) => void;
  retryingId: number | null;
}) {
  if (items.length === 0) {
    return (
      <Card>
        <CardContent className="py-10 text-center text-[12px] text-muted-foreground">
          No reports yet. Pick a window above and generate your first one.
        </CardContent>
      </Card>
    );
  }

  const groups = groupReports(items);
  const active  = groups.filter((g) => g.latest.status === 'generating');
  const past    = groups.filter((g) => g.latest.status !== 'generating');

  return (
    <div className="space-y-4">
      {active.length > 0 && (
        <Card className="border-chart-1/40 bg-chart-1/[0.03]">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-sm text-chart-1">
              <Loader2 className="h-4 w-4 animate-spin" />
              In progress · {active.length}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="flex flex-col gap-2">
              {active.map((g) => <ReportGroupRow key={g.key} group={g} onRetry={onRetry} retryingId={retryingId} />)}
            </ul>
          </CardContent>
        </Card>
      )}

      {past.length > 0 && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-sm">
              <FileText className="h-4 w-4" />
              Past reports
            </CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="flex flex-col gap-2">
              {past.map((g) => <ReportGroupRow key={g.key} group={g} onRetry={onRetry} retryingId={retryingId} />)}
            </ul>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function ReportGroupRow({
  group, onRetry, retryingId,
}: {
  group: ReportGroup;
  onRetry: (r: EngineerReportSummary) => void;
  retryingId: number | null;
}) {
  const qc = useQueryClient();
  const r = group.latest;
  const hasIterations = group.iterations.length > 1;
  const [expanded, setExpanded] = useState(hasIterations && r.status !== 'ready');
  const failed = r.status === 'failed';
  const generating = r.status === 'generating';
  const retryingThis = retryingId === r.id || group.iterations.some((it) => it.id === retryingId);
  const { data: estimate } = useEngineer360Estimate(
    failed ? group.period_start : null,
    failed ? group.period_end   : null,
  );

  // Show Stop only when THIS generating row is itself a retry — i.e.,
  // it followed at least one prior failed iteration in the same group.
  // Per UX: don't put a Stop on a fresh first-time generation; only on
  // iterations that come after a failure (the "trying repeatedly" case).
  const isRetryIteration = generating && group.iterations.slice(1).some((it) => it.status === 'failed');
  const [cancelling, setCancelling] = useState(false);
  const onCancel = useCallback(async () => {
    setCancelling(true);
    try {
      await api.engineer360CancelReport(r.id);
      await qc.invalidateQueries({ queryKey: ['engineer-360-status'] });
    } catch (e) {
      console.error('cancel failed:', e);
    } finally {
      setCancelling(false);
    }
  }, [r.id, qc]);

  return (
    <li className="space-y-1.5">
      {/* Group headline row — links to the latest iteration */}
      <div
        className={cn(
          'flex items-center justify-between gap-3 rounded-md border bg-card px-3 py-2 transition',
          failed && 'border-chart-1/30 bg-chart-1/[0.04]',
          !failed && !generating && 'hover:border-chart-2/40 hover:bg-chart-2/[0.04]',
          generating && 'border-chart-1/30 bg-chart-1/[0.02]',
        )}
      >
        <Link
          to="/engineer-360/$id"
          params={{ id: String(r.id) }}
          className="flex flex-1 items-center gap-3"
        >
          <StatusGlyph status={r.status} unviewed={!r.viewed_at && r.status === 'ready'} />
          <div>
            <div className="flex items-baseline gap-2">
              <div className="text-[12.5px] font-semibold text-foreground">{group.period_label}</div>
              {hasIterations && (
                <span className="num rounded-full border bg-muted/40 px-1.5 py-px text-[9.5px] font-medium text-muted-foreground">
                  {group.iterations.length} iterations
                </span>
              )}
            </div>
            <div className="num text-[10.5px] text-muted-foreground">
              {group.period_start.slice(0, 10)} → {group.period_end.slice(0, 10)}
              {r.cost_usd != null ? ` · ${formatCost(r.cost_usd)}` : null}
              {r.generated_at ? ` · ${relativeAgo(r.generated_at)}` : null}
              {generating ? ' · in progress…' : null}
            </div>
            {failed && r.error ? (
              <div className="mt-1 max-w-md text-[10.5px] text-chart-1">
                latest attempt failed · {r.error}
              </div>
            ) : null}
          </div>
        </Link>
        <div className="flex items-center gap-2">
          {isRetryIteration && (
            <button
              type="button"
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                if (!cancelling) void onCancel();
              }}
              disabled={cancelling}
              title="Stop this retry — marks the row as cancelled. The pipeline drops out at the next stage checkpoint."
              className="inline-flex items-center gap-1 rounded-full border border-muted-foreground/40 bg-muted/30 px-2.5 py-1 text-[10px] font-medium text-muted-foreground transition hover:border-chart-1/40 hover:bg-chart-1/[0.08] hover:text-chart-1 disabled:opacity-60"
              aria-label="Stop this retry"
            >
              {cancelling ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <StopCircle className="h-3 w-3" />
              )}
              {cancelling ? 'Stopping…' : 'Stop'}
            </button>
          )}
          {failed && (
            <button
              type="button"
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                if (!retryingThis) onRetry(group.latest);
              }}
              disabled={retryingThis}
              title={
                estimate
                  ? `Estimated ${formatCount(estimate.token_estimate)} tokens · ${formatCost(estimate.cost.cost_usd)} · max 3 turns`
                  : 'Retry — adds a new iteration to this group'
              }
              className="inline-flex items-center gap-1 rounded-full border border-chart-1/40 bg-chart-1/[0.08] px-2.5 py-1 text-[10px] font-medium text-chart-1 transition hover:bg-chart-1/[0.15] disabled:opacity-60"
              aria-label="Retry this report"
            >
              {retryingThis ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <RefreshCw className="h-3 w-3" />
              )}
              {retryingThis
                ? 'Retrying…'
                : estimate
                  ? <>Retry · <span className="num">{formatCost(estimate.cost.cost_usd)}</span></>
                  : 'Retry'}
            </button>
          )}
          {hasIterations && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="inline-flex items-center justify-center rounded-md border bg-card px-1.5 py-1 text-muted-foreground transition hover:text-foreground"
              aria-label={expanded ? 'Hide iterations' : 'Show iterations'}
            >
              <ChevronRight className={cn('h-3.5 w-3.5 transition-transform', expanded && 'rotate-90')} />
            </button>
          )}
          {!hasIterations && <ChevronRight className="h-4 w-4 text-muted-foreground" />}
        </div>
      </div>

      {/* Iteration history — visible when group has >1 attempts AND expanded */}
      {hasIterations && expanded && (
        <ul className="ml-7 flex flex-col gap-1.5 border-l border-muted-foreground/30 pl-3">
          {group.iterations.map((it, i) => (
            <li key={it.id}>
              <Link
                to="/engineer-360/$id"
                params={{ id: String(it.id) }}
                className={cn(
                  'flex items-center justify-between gap-3 rounded-md border bg-card/60 px-3 py-1.5 transition hover:bg-card',
                  it.id === r.id && 'border-foreground/30',
                )}
              >
                <div className="flex items-center gap-2.5">
                  <StatusGlyph status={it.status} unviewed={!it.viewed_at && it.status === 'ready'} />
                  <div className="flex items-baseline gap-2">
                    <span className="num text-[10.5px] font-medium text-foreground">
                      iteration {group.iterations.length - i}
                    </span>
                    <span className="num text-[10px] text-muted-foreground">
                      #{it.id}
                      {it.cost_usd != null ? ` · ${formatCost(it.cost_usd)}` : ''}
                      {it.generated_at ? ` · ${relativeAgo(it.generated_at)}` : ''}
                      {it.status === 'generating' ? ' · in progress…' : ''}
                    </span>
                  </div>
                </div>
                {it.status === 'failed' && it.error ? (
                  <span className="max-w-[40ch] text-[10px] text-chart-1">
                    {it.error}
                  </span>
                ) : null}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}


function StatusGlyph({ status, unviewed }: { status: EngineerReportSummary['status']; unviewed: boolean }) {
  if (status === 'generating') {
    return <Loader2 className="h-4 w-4 animate-spin text-chart-1" />;
  }
  if (status === 'failed') {
    return <AlertCircle className="h-4 w-4 text-chart-1" />;
  }
  return (
    <div className="relative">
      <CheckCircle2 className="h-4 w-4 text-chart-2" />
      {unviewed ? (
        <span className="absolute -right-0.5 -top-0.5 h-1.5 w-1.5 rounded-full bg-chart-2 ring-2 ring-background" />
      ) : null}
    </div>
  );
}

// ─── Helpers ────────────────────────────────────────────────────────────────

function toIsoDateOnly(d: Date): string {
  const yr = d.getFullYear();
  const mo = String(d.getMonth() + 1).padStart(2, '0');
  const dy = String(d.getDate()).padStart(2, '0');
  return `${yr}-${mo}-${dy}`;
}

function monthLabel(start: Date, end: Date): string {
  const months = ['January','February','March','April','May','June','July','August','September','October','November','December'];
  // If the window aligns to a calendar month, show the month name only.
  if (start.getDate() === 1 && end.getDate() === 1 && (end.getMonth() - start.getMonth()) === 1) {
    return `${months[start.getMonth()]} ${start.getFullYear()}`;
  }
  // Otherwise: "Apr 14 → May 5, 2026"
  const sm = months[start.getMonth()].slice(0, 3);
  const em = months[end.getMonth()].slice(0, 3);
  return `${sm} ${start.getDate()} → ${em} ${end.getDate()}, ${end.getFullYear()}`;
}

function relativeAgo(iso: string): string {
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return '';
  const dms = Date.now() - t;
  const m = Math.floor(dms / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 7) return `${d}d ago`;
  if (d < 30) return `${Math.floor(d / 7)}w ago`;
  return `${Math.floor(d / 30)}mo ago`;
}
