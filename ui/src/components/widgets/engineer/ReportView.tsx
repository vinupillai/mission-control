import { useEffect, useState } from 'react';
import { useParams, useNavigate } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft, Loader2, ScrollText, Book, BookOpen, AlertCircle, RefreshCw,
  Maximize2, Minimize2,
} from 'lucide-react';
import { RichReportView } from './RichReportView';
import { DiaryView } from './DiaryView';
import { PREVIEW_REPORT } from './preview-data';
import { Button } from '@/components/ui/button';
import { useEngineer360Estimate, useEngineer360Report } from '@/hooks/useApi';
import { formatCost, formatCount } from '@/lib/format';
import { api } from '@/lib/api';
import type { ApiError, EngineerReport, EngineerStatusResponse, EngineerReportSummary, EngineerPresetName } from '@/lib/api';
import { cn } from '@/lib/utils';
import {
  SynthesisPanel,
  type PipelineStage,
  type SynthesisReportLite,
} from '../synthesis/SynthesisPanel';

/** Engineer 360°'s seven-stage pipeline. The id strings match the
 *  `stage` values the worker writes to the report row, so SynthesisPanel
 *  can highlight the active pill from `report.stage` directly. */
const ENGINEER_360_PIPELINE: PipelineStage[] = [
  { id: 'aggregating', label: 'Computing aggregates' },
  { id: 'assembling',  label: 'Filtering user prompts' },
  { id: 'synopsizing', label: 'Synopsizing sessions' },
  { id: 'story',       label: 'Writing the story arc' },
  { id: 'patterns',    label: 'Finding the patterns' },
  { id: 'forward',     label: 'Looking forward' },
];

/** Adapt an `EngineerReport` to the shape `<SynthesisPanel>` expects.
 *  `payload` is the full report so the host's renderReady (if used)
 *  can read whatever it needs. ReportView never actually renders the
 *  ready branch through the panel — magazine view is rendered outside —
 *  so renderReady can return null for status='ready'. */
function toLite(r: EngineerReport): SynthesisReportLite | null {
  // Generating / ready / failed are the only statuses SynthesisPanel
  // understands. EngineerReport status uses the same set.
  if (r.status !== 'generating' && r.status !== 'ready' && r.status !== 'failed') return null;
  return {
    status:         r.status,
    payload:        r,
    preset:         (r.model as string | null) ?? 'balanced',
    generated_at:   r.generated_at,
    cost_usd:       r.cost_usd,
    corpus_summary: null,
    error:          r.error,
    stage:          r.stage ?? null,
  };
}

/**
 * Engineer 360° — the report infographic.
 *
 * Magazine-style vertical scroll. Eight sections, each a different visual
 * paradigm so the page reads like a layout, not a dashboard:
 *
 *   1. Hero            — month, archetype, one hero stat
 *   2. The arc         — LLM-narrative paragraph (the "story")
 *   3. Hidden patterns — 5 mentor cards (the LLM payload)
 *   4. The numbers     — top projects/tools as small multiples
 *   5. Standouts       — longest, costliest, most diverse, most active
 *   6. Hour & weekday  — twin radial-style strips
 *   7. vs previous     — three deltas (only if previous report exists)
 *   8. Footer          — meta + DNA archive path
 */

export function ReportView() {
  const { id } = useParams({ strict: false }) as { id: string };
  const navigate = useNavigate();
  const qc = useQueryClient();
  const reportId = parseInt(id, 10);
  const { data: report, isLoading, refetch } = useEngineer360Report(
    Number.isFinite(reportId) ? reportId : null,
  );
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState<{ message: string; isSdk: boolean } | null>(null);
  // Preset for retry — defaults to balanced; user can switch in the
  // failed panel before clicking Retry.
  const [retryPreset, setRetryPreset] = useState<EngineerPresetName>('balanced');

  const onRetry = async (r: EngineerReport) => {
    setRetrying(true);
    setRetryError(null);
    try {
      const res = await api.engineer360Generate({
        period_start:  r.period_start,
        period_end:    r.period_end,
        period_label:  r.period_label,
        budget_usd:    2.0,
        model_preset:  retryPreset,
      });
      // Optimistic update so the new in-progress row appears instantly
      // in the past-reports list.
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
      // Surface failure inline; keep the user on the failed report.
      // If this is the structured `sdk_missing` 400 the server raises
      // when the provider SDK isn't installed, surface it as a setup
      // CTA rather than a generic retry error — the user needs to
      // install the SDK first, not click Retry harder.
      const detail = (e as Partial<ApiError> | undefined)?.detail;
      const code = (detail && typeof detail === 'object' && 'code' in detail)
        ? (detail as { code?: string }).code
        : undefined;
      if (code === 'sdk_missing' || code === 'runtime_unsupported') {
        const msg = (detail as { message?: string }).message ?? 'Setup required.';
        setRetryError({ message: msg, isSdk: true });
        // Refresh deps so the hub's SetupRequiredCard reflects reality
        // when the user navigates back.
        qc.invalidateQueries({ queryKey: ['engineer-360-deps'] });
      } else {
        setRetryError({ message: (e as Error).message || 'Retry failed.', isSdk: false });
      }
      setRetrying(false);
    }
  };
  // Single layout selector for the rich content. Rich and Diary are
  // two layouts of the same data; "Aggregate" is dropped (the deterministic
  // numbers it showed already live on Today / Live / Library).
  //   * 'scroll' — magazine scroll (continuous vertical layout)
  //   * 'single' — diary, one page at a time
  //   * 'spread' — diary, two pages at a time (book-style)
  const [layout, setLayout] = useState<'scroll' | 'single' | 'spread'>('spread');

  // Fullscreen — covers the whole viewport (including the app sidebar)
  // so the diary gets every available pixel. Esc exits.
  const [fullscreen, setFullscreen] = useState(false);
  useEffect(() => {
    if (!fullscreen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setFullscreen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    // Prevent body scroll while in overlay so background can't peek through.
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [fullscreen]);

  // Mark viewed on first sight of a ready report
  useEffect(() => {
    if (!report || report.status !== 'ready' || report.viewed_at) return;
    void api.engineer360MarkViewed(report.id).then(() => refetch());
  }, [report, refetch]);

  // Auto-poll while generating
  useEffect(() => {
    if (!report || report.status !== 'generating') return;
    const t = setInterval(() => { void refetch(); }, 8_000);
    return () => clearInterval(t);
  }, [report, refetch]);

  if (isLoading || !report) {
    return (
      <div className="flex flex-col items-center gap-3 py-24">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        <div className="text-sm text-muted-foreground">Loading report…</div>
      </div>
    );
  }

  const periodLabel = report.period_label || 'Sample period';

  return (
    <div className={cn(
      fullscreen
        ? 'fixed inset-0 z-50 flex flex-col gap-3 overflow-y-auto bg-background p-4'
        : 'space-y-3',
    )}>
      {/* Single consolidated toolbar — back link + period + diary page
          strip (slot, populated by DiaryView via portal) + layout selector.
          Doesn't shift between layouts. */}
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <BackBar onBack={() => navigate({ to: '/engineer-360' })} />
          <div className="hidden whitespace-nowrap text-[11px] uppercase tracking-[0.25em] text-muted-foreground md:block">
            360° Memory · {periodLabel}
          </div>
          {/* Page index strip slot — DiaryView portals into this id when
              in single/spread mode. Empty in scroll mode. */}
          <div id="diary-nav-slot" className="min-w-0 flex-1" />
        </div>
        <div className="flex shrink-0 items-center gap-1 rounded-full border bg-card p-0.5">
          <LayoutButton current={layout} kind="scroll" Icon={ScrollText} label="Scroll" onChange={setLayout} />
          <LayoutButton current={layout} kind="single" Icon={Book}       label="Single"  onChange={setLayout} />
          <LayoutButton current={layout} kind="spread" Icon={BookOpen}   label="Spread"  onChange={setLayout} />
        </div>
        <button
          type="button"
          onClick={() => setFullscreen((v) => !v)}
          aria-label={fullscreen ? 'Exit fullscreen (Esc)' : 'Open in fullscreen'}
          title={fullscreen ? 'Exit fullscreen (Esc)' : 'Open in fullscreen'}
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border bg-card text-muted-foreground transition hover:bg-accent hover:text-foreground"
        >
          {fullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
        </button>
      </div>

      {/* Body gates on report status:
            * generating → SynthesisPanel + stage-progress bar slot
            * failed     → SynthesisPanel + rich diagnosis slot
            * ready      → magazine view (RichReportView/DiaryView) —
                           rendered outside the panel because the
                           layout selector + fullscreen toolbar are
                           feature-specific. Falls back to PREVIEW_REPORT
                           for legacy reports that predate the rich-
                           schema generation path. */}
      {report.status === 'generating' ? (
        <SynthesisPanel
          title="Engineer 360° report"
          idleBlurb=""
          report={toLite(report)}
          fresh
          loading={false}
          estimate={null}
          deps={null}
          pipelineStages={ENGINEER_360_PIPELINE}
          generatingBlurb={
            <span className="num">
              {report.period_label} · ~$0.30–$1.00 total · navigate away whenever — the sidebar dot pings when ready.
            </span>
          }
          generatingExtras={<StageProgressBar report={report} />}
          onGenerate={() => { void onRetry(report); }}
          renderReady={() => null}
        />
      ) : report.status === 'failed' ? (
        <SynthesisPanel
          title="Engineer 360° report"
          idleBlurb=""
          report={toLite(report)}
          fresh={false}
          loading={false}
          estimate={null}
          deps={null}
          suppressDefaultGenerate
          failedExtras={
            <FailedDiagnosis
              report={report}
              retrying={retrying}
              retryError={retryError}
              preset={retryPreset}
              onPresetChange={setRetryPreset}
              onRetry={() => onRetry(report)}
              onNew={() => navigate({ to: '/engineer-360' })}
            />
          }
          onGenerate={() => { void onRetry(report); }}
          renderReady={() => null}
        />
      ) : layout === 'scroll' ? (
        <RichReportView
          report={report.rich_report ?? PREVIEW_REPORT}
          periodLabel={periodLabel}
          periodStart={report.period_start}
          periodEnd={report.period_end}
        />
      ) : (
        <DiaryView
          report={report.rich_report ?? PREVIEW_REPORT}
          layout={layout}
        />
      )}
    </div>
  );
}

// ─── Generating state — stage-progress slot ─────────────────────────────────
//
// SynthesisPanel owns the headline + pipeline pill strip. We only inject
// the per-stage progress bar (e.g. "synopsizing 23 / 47") when the
// worker has emitted progress counters. Most stages have no counter and
// this slot stays empty.

function StageProgressBar({ report }: { report: EngineerReport }) {
  const progress = report.stage_progress;
  if (!progress?.total) return null;
  const pct = Math.round(((progress.done ?? 0) / Math.max(progress.total, 1)) * 100);
  const label = progress.label
    ? progress.label.charAt(0).toUpperCase() + progress.label.slice(1)
    : 'Progress';
  return (
    <div>
      <div className="flex items-baseline justify-between gap-2 text-[11px]">
        <span className="font-medium text-foreground">{label}</span>
        <span className="num text-muted-foreground">
          {progress.done ?? 0} / {progress.total}
        </span>
      </div>
      <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-muted/40">
        <div
          className="h-full rounded-full bg-chart-1 transition-[width]"
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}

// ─── Failed state ──────────────────────────────────────────────────────────

type Diagnosis = {
  label: string;
  what: string;
  why: string[];
  fix: string[];
};

function diagnoseError(err: string | null): Diagnosis {
  const e = (err || '').toLowerCase();
  if (e.includes('error_max_turns')) {
    return {
      label: 'max-turns reached',
      what: 'The model used up its allowed conversation turns without producing JSON that passes the schema validator.',
      why: [
        'The window is too large — Opus + extended-thinking thrashes on >150K input tokens.',
        'The schema requires structures the corpus can\'t support (e.g. ≥3 chapters when only 2 sessions have substance).',
        'The prompt asks for evidence quotes that don\'t exist verbatim in the corpus.',
      ],
      fix: [
        'Try a 14- or 30-day window first instead of multi-month.',
        'If your activity is sparse, the rich schema may be too strict — we can soften it.',
        'Check that the redacted corpus still contains real prompts (no all-paths-stripped windows).',
      ],
    };
  }
  if (e.includes('error_max_budget_usd') || e.includes('max-budget')) {
    return {
      label: 'budget seatbelt fired',
      what: 'The CLI hit the --max-budget-usd ceiling mid-call and aborted.',
      why: [
        'The corpus expanded under tokenization more than the estimate predicted.',
        'Extended-thinking ran longer than the output-token estimate accounted for.',
      ],
      fix: [
        'Raise the budget to $3 or narrow the window.',
        'Switch to Sonnet (1/5th the cost) by setting model=sonnet on the next run.',
      ],
    };
  }
  if (e.includes('not logged in') || e.includes('anthropic_api_key')) {
    return {
      label: 'auth failed',
      what: 'The CLI couldn\'t authenticate. --bare mode requires ANTHROPIC_API_KEY in mission-control/.env.',
      why: [
        'The .env file is missing ANTHROPIC_API_KEY or the key is empty.',
        'The key is invalid or expired.',
      ],
      fix: [
        'echo \'ANTHROPIC_API_KEY=sk-ant-...\' >> mission-control/.env',
        'chmod 600 mission-control/.env',
        'Server re-reads .env per call — no restart needed.',
      ],
    };
  }
  if (e.includes('timed out')) {
    // Pull the actual timeout from the message — it now varies per stage
    // and per model (Opus + high gets 15 min; Sonnet gets 5 min).
    const m = (err || '').match(/after (\d+)s/);
    const seconds = m ? parseInt(m[1], 10) : 240;
    const minutes = Math.round(seconds / 60);
    return {
      label: 'timeout',
      what: `The CLI took longer than ${minutes} minutes (${seconds}s) on this stage and was killed. The --max-budget-usd seatbelt still capped your cost — you only paid for tokens used so far, not a runaway bill.`,
      why: [
        'Anthropic API was queued or slow during the call.',
        'Opus + high effort can legitimately need 8–15 minutes on patterns/story passes — when timeouts trigger, the prompt was likely larger than the time budget allowed.',
        'A 90-day window with 50+ sessions stresses the reduce stages more than the timeouts allow today.',
      ],
      fix: [
        'Retry — transient API slowness is the single most common cause.',
        'Switch to the Balanced preset (Sonnet across all stages) — finishes in ~3-5 min instead of 10+.',
        'Narrow the window to 30d or 14d so each reduce stage sees less material.',
        'Premium preset already gets 15-min budgets on the heavy stages; if it still times out, the API is genuinely degraded.',
      ],
    };
  }
  if (e.includes('no sessions')) {
    return {
      label: 'empty window',
      what: 'No sessions in the chosen period.',
      why: ['The date range has no recorded session activity for this runtime.'],
      fix: ['Pick a wider window or a period with known activity.'],
    };
  }
  return {
    label: 'unknown',
    what: 'The CLI returned an error we don\'t have a specific recipe for.',
    why: ['Check the raw error below for clues.'],
    fix: ['Try a smaller window first to rule out scale issues.'],
  };
}

function EstStat({ kicker, value, sub, primary }: { kicker: string; value: string; sub?: string; primary?: boolean }) {
  return (
    <div className="flex flex-col gap-0.5 rounded-md border bg-card px-3 py-2">
      <div className="text-[9.5px] font-semibold uppercase tracking-wider text-muted-foreground">{kicker}</div>
      <div className={cn('num text-base font-semibold tabular-nums tracking-tight', primary && 'text-chart-1')}>
        {value}
      </div>
      {sub ? <div className="text-[10px] text-muted-foreground">{sub}</div> : null}
    </div>
  );
}

function FailedDiagnosis({
  report, retrying, retryError, preset, onPresetChange, onRetry, onNew,
}: {
  report: { period_label: string; period_start: string; period_end: string; error: string | null };
  retrying: boolean;
  retryError: { message: string; isSdk: boolean } | null;
  preset: EngineerPresetName;
  onPresetChange: (p: EngineerPresetName) => void;
  onRetry: () => void;
  onNew: () => void;
}) {
  const dx = diagnoseError(report.error);
  // Pre-fetch the estimate so the user sees what the retry will cost
  // under each model preset.
  const { data: estimate } = useEngineer360Estimate(report.period_start, report.period_end);
  const selectedEstimate = estimate?.presets?.[preset];
  const headlineCost = selectedEstimate?.cost_usd ?? estimate?.cost.cost_usd ?? 0;
  return (
    <div className="flex items-start gap-3">
      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-destructive/80" />
      <div className="flex-1 space-y-3.5">
        <div className="text-[12.5px] font-semibold text-foreground">
          {dx.label}
          <span className="ml-2 text-[11px] font-normal text-muted-foreground">{report.period_label}</span>
        </div>

        <div>
          <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
            what happened
          </div>
          <p className="mt-1 text-[12px] leading-relaxed text-foreground">{dx.what}</p>
        </div>

        <div>
          <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
            likely causes
          </div>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-[12px] leading-relaxed text-foreground">
            {dx.why.map((w, i) => <li key={i}>{w}</li>)}
          </ul>
        </div>

        <div>
          <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
            try this
          </div>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-[12px] leading-relaxed text-foreground">
            {dx.fix.map((f, i) => <li key={i}><code className="font-mono text-[11.5px]">{f}</code></li>)}
          </ul>
        </div>

        <details className="rounded-md border border-destructive/30 bg-destructive/[0.04] p-2.5">
          <summary className="cursor-pointer text-[10px] font-semibold uppercase tracking-wider text-destructive">
            raw error
          </summary>
          <pre className="mt-2 whitespace-pre-wrap break-words font-mono text-[10.5px] leading-snug text-foreground">
            {report.error || 'Unknown error'}
          </pre>
        </details>

        <p className="text-[10.5px] text-muted-foreground">
          Cost is bounded by the <span className="num font-semibold">--max-budget-usd</span> seatbelt
          you set on Generate — overruns abort the call rather than continue billing.
        </p>

        {/* Estimate strip — numbers update with the selected preset. */}
        {estimate ? (
          <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
            <EstStat kicker="Sessions" value={formatCount(estimate.session_count)} />
            <EstStat kicker="Prompts"  value={formatCount(estimate.prompt_count)} />
            <EstStat
              kicker="Tokens"
              value={formatCount(selectedEstimate?.input_tokens ?? estimate.token_estimate)}
              sub={`input · ${formatCount(selectedEstimate?.output_tokens ?? 6000)} out`}
            />
            <EstStat
              kicker="Cost"
              value={formatCost(headlineCost)}
              sub={`${preset} · max 3 turns`}
              primary
            />
          </div>
        ) : (
          <div className="text-[11px] italic text-muted-foreground">Computing estimate…</div>
        )}

        {/* Model preset picker — same UX as the consent panel. */}
        {estimate?.presets ? (
          <div className="space-y-2">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              Pick a different preset before retrying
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
                    disabled={retrying}
                    className={cn(
                      'flex flex-col items-start gap-1 rounded-md border p-2.5 text-left transition disabled:opacity-60',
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
          </div>
        ) : null}

        <div className="flex flex-wrap gap-2">
          <Button onClick={onRetry} disabled={retrying || !estimate} size="sm">
            {retrying ? (
              <>
                <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />
                Retrying…
              </>
            ) : estimate ? (
              <>
                <RefreshCw className="mr-2 h-3.5 w-3.5" />
                Retry · <span className="num ml-1">{formatCost(headlineCost)}</span>
                <span className="ml-1 text-muted-foreground/80">· {preset}</span>
              </>
            ) : (
              <>
                <RefreshCw className="mr-2 h-3.5 w-3.5" />
                Retry — same window
              </>
            )}
          </Button>
          <Button onClick={onNew} variant="outline" size="sm" disabled={retrying}>
            Pick a new window
          </Button>
        </div>

        {retryError ? (
          <div className={cn(
            'rounded-md border p-3 text-[12px]',
            retryError.isSdk
              ? 'border-chart-1/40 bg-chart-1/[0.06]'
              : 'border-destructive/40 bg-destructive/[0.05]',
          )}>
            <div className={cn(
              'font-semibold',
              retryError.isSdk ? 'text-chart-1' : 'text-destructive',
            )}>
              {retryError.isSdk ? 'Setup needed before retry' : 'Retry blocked'}
            </div>
            <div className="mt-1 text-[11.5px] leading-snug text-muted-foreground">
              {retryError.message}
            </div>
            {retryError.isSdk ? (
              <div className="mt-2">
                <Button onClick={onNew} variant="outline" size="sm">
                  Go to setup card →
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function LayoutButton({
  current, kind, Icon, label, onChange,
}: {
  current: 'scroll' | 'single' | 'spread';
  kind: 'scroll' | 'single' | 'spread';
  Icon: React.ComponentType<{ className?: string }>;
  label: string;
  onChange: (m: 'scroll' | 'single' | 'spread') => void;
}) {
  const active = current === kind;
  return (
    <button
      onClick={() => onChange(kind)}
      className={cn(
        'inline-flex w-[88px] items-center justify-center gap-1.5 rounded-full px-3 py-1 text-[11px] transition',
        active ? 'bg-foreground text-background' : 'text-muted-foreground hover:text-foreground',
      )}
    >
      <Icon className="h-3 w-3" />
      {label}
    </button>
  );
}

// ─── Back / status bar ─────────────────────────────────────────────────────

function BackBar({ onBack }: { onBack: () => void }) {
  return (
    <Button variant="ghost" size="sm" onClick={onBack}>
      <ArrowLeft className="mr-2 h-3.5 w-3.5" />
      All reports
    </Button>
  );
}

