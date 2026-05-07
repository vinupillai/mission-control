import { useCallback, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2, Download, Loader2, Package, RefreshCw, Sparkles, XCircle,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { formatCost, formatRelativeTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import type {
  EngineerDependenciesResponse,
  EngineerDependencyEntry,
  EngineerInstallSdkResponse,
} from '@/lib/api';

/**
 * `<SynthesisPanel>` — reusable panel for any LLM-synthesis feature.
 *
 * The user pointed out that the SDK gate, the Generate / Regenerate
 * machinery, the cost-estimate buttons, and the loading / failed
 * state-machine were duplicated across Engineer 360° (the
 * SetupRequiredCard + estimate + retry pattern) and Cache Insights
 * (the same thing reimplemented inside ProjectCachePlanSection). If
 * we tweak any of that behaviour we'd have to change it in N places.
 *
 * This panel owns:
 *   * SDK gate — `<SDKSetupCard>` shown when deps.missing > 0; one-
 *     click Install Now via `/api/engineer-360/install-sdk` (the
 *     endpoint is runtime-level, not feature-specific). Auto-recheck
 *     on success.
 *   * State machine — loading / no-report / generating / ready / failed.
 *     Each branch renders the right CTA without a feature-specific
 *     code path.
 *   * Generate buttons — three preset buttons with optional inline
 *     cost-estimate pills. Same affordances on first generate, retry
 *     after failure, and regenerate after ready.
 *
 * The host provides:
 *   * `title` / `blurb` / `idleHeadline` — labels.
 *   * `report` / `fresh` / `loading` / `generating` — query state.
 *   * `estimate` — optional per-preset cost estimate; if absent, a
 *     generic price-range hint is shown.
 *   * `deps` / `depsRechecking` / `onRecheckDeps` — SDK gate state.
 *   * `onGenerate(preset)` — triggers the synthesis.
 *   * `renderReady(report)` — render-prop for the ready payload.
 *
 * No feature-specific assumptions about the payload shape; the host
 * decides what to draw when status === 'ready'.
 */

export type SynthesisPreset = 'premium' | 'balanced' | 'economy';

export type SynthesisReportLite = {
  status:        'generating' | 'ready' | 'failed';
  payload:       unknown;          // host renders via renderReady
  preset:        string;
  generated_at:  string | null;
  cost_usd:      number | null;
  corpus_summary: string | null;
  error:         string | null;
  /** Optional — feature-specific stage label (e.g. "synopsizing",
   *  "story", "patterns"). Drives the active pill in the pipeline
   *  strip. When undefined, the strip falls back to "in flight" on
   *  the first stage. */
  stage?:        string | null;
};

export type PipelineStage = {
  /** Stable id matched against `report.stage`. */
  id:    string;
  /** Display label on the pipeline pill. */
  label: string;
};

export type SynthesisEstimate = {
  presets: {
    premium:  { cost_usd: number };
    balanced: { cost_usd: number };
    economy:  { cost_usd: number };
  };
  sampled?:       number;
  session_count?: number;
};

export type SynthesisPanelProps = {
  /** Title shown above the panel (e.g. "Personalised cache insights"). */
  title: string;
  /** One-paragraph description shown when the panel is in idle state.
   *  Tells the user what the synthesis WILL do if they click Generate. */
  idleBlurb: ReactNode;
  /** Labels for the generate buttons — shared across idle / failed. */
  generateLabel?: string;
  /** Optional progress description shown while a generation runs. */
  generatingBlurb?: ReactNode;

  // ─── State ───────────────────────────────────────────────────────────
  report:     SynthesisReportLite | null;
  fresh:      boolean;
  loading:    boolean;
  estimate:   SynthesisEstimate | null;
  /** Generic per-preset cost ranges shown when no estimate is loaded
   *  yet. Falls back to "$0.05–0.20 / $0.30–1.00 / $0.01–0.05" if
   *  not provided. */
  costRangeHint?: string;

  // ─── SDK gate ────────────────────────────────────────────────────────
  /** Optional — when present, the panel renders the SDK gate. When
   *  the active runtime doesn't support synthesis at all (or the SDK
   *  isn't installed), the gate replaces the Generate UI entirely. */
  deps?:           EngineerDependenciesResponse | null;
  depsRechecking?: boolean;
  onRecheckDeps?:  () => void;

  // ─── Actions ─────────────────────────────────────────────────────────
  onGenerate: (preset: SynthesisPreset) => void | Promise<void>;
  /** Optional explicit error string — shown above the Generate
   *  buttons. Useful for validation errors that aren't inside the
   *  report itself (e.g. SDK-missing surfaced from a 400 response). */
  genError?: string | null;

  // ─── Pipeline (optional) ─────────────────────────────────────────────
  /** Stages this synthesis runs through. Each consumer defines their
   *  own pipeline — Cache Insights has one stage; Engineer 360 has
   *  seven. When provided, the panel renders a stage-pill strip in
   *  the generating state with the active pill highlighted via
   *  `report.stage`. Omit for single-stage features that don't need
   *  a strip. */
  pipelineStages?: PipelineStage[];

  // ─── Per-state slots (optional) ──────────────────────────────────────
  /** Content rendered below the pipeline strip in the generating state.
   *  Engineer 360 uses this for the per-stage progress bar
   *  (synopsizing 23/47) and the cost-range / "navigate-away" hint. */
  generatingExtras?: ReactNode;
  /** Content rendered between the error message and the retry buttons
   *  in the failed state. Engineer 360 uses this for the rich
   *  diagnosis (what / why / fix), the cost-estimate strip, and the
   *  preset picker. When the host provides its own retry CTAs inside
   *  this slot, set `suppressDefaultGenerate` to avoid double UI. */
  failedExtras?: ReactNode;
  /** When true, the panel skips rendering its own three-preset retry
   *  buttons in the failed state (and the same buttons in the idle
   *  state). The host owns the CTA inside `failedExtras`. */
  suppressDefaultGenerate?: boolean;

  // ─── Render-prop ─────────────────────────────────────────────────────
  /** Renders the structured payload when status === 'ready'.
   *  Receives the full report so the host can use generated_at /
   *  cost / corpus_summary if it wants. Return `null` when the host
   *  draws the ready state outside the panel — the panel will hide
   *  its meta-footer wrapper too. */
  renderReady: (report: SynthesisReportLite) => ReactNode;
};

export function SynthesisPanel({
  title, idleBlurb, generatingBlurb, generateLabel = 'Generate',
  report, fresh, loading, estimate, costRangeHint,
  deps, depsRechecking, onRecheckDeps,
  pipelineStages,
  generatingExtras, failedExtras, suppressDefaultGenerate,
  onGenerate, genError, renderReady,
}: SynthesisPanelProps) {
  // SDK gate fires first — when missing, the rest of the UI doesn't
  // matter (Generate would just 400). When unsupported, we tell the
  // user the runtime doesn't support synthesis at all.
  if (deps && !deps.engineer360_supported) {
    return <SDKRuntimeUnsupported reason={deps.reason ?? 'Runtime not yet supported.'} />;
  }
  if (deps && deps.missing.length > 0) {
    return (
      <SDKSetupCard
        missing={deps.missing}
        rechecking={!!depsRechecking}
        onRecheck={() => onRecheckDeps?.()}
        title={title}
      />
    );
  }

  // Loading the latest report (no data yet, but we know SDK is fine).
  if (loading && !report) {
    return (
      <div className="rounded-md border bg-muted/20 p-4 text-[11px] text-muted-foreground">
        Loading {title.toLowerCase()}…
      </div>
    );
  }

  // Generation in flight.
  if (report?.status === 'generating') {
    return (
      <div className="rounded-md border border-chart-1/30 bg-chart-1/[0.04] p-4 space-y-3">
        <div className="flex items-center gap-2 text-[12px] font-semibold text-chart-1">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          Generating {title.toLowerCase()}…
        </div>
        {generatingBlurb ? (
          <div className="text-[11px] leading-snug text-muted-foreground">{generatingBlurb}</div>
        ) : null}
        {pipelineStages && pipelineStages.length > 0 ? (
          <PipelineStrip stages={pipelineStages} active={report.stage ?? null} />
        ) : null}
        {generatingExtras ? <div>{generatingExtras}</div> : null}
      </div>
    );
  }

  // Failed — show error + retry.
  if (report?.status === 'failed') {
    return (
      <div className="rounded-md border border-destructive/40 bg-destructive/[0.05] p-4 space-y-2.5">
        <div className="flex items-center gap-2 text-[12px] font-semibold text-destructive">
          {title} failed
        </div>
        <p className="text-[11px] leading-snug text-muted-foreground">
          {report.error || 'Unknown error.'}
        </p>
        {failedExtras ? <div>{failedExtras}</div> : null}
        {!suppressDefaultGenerate ? (
          <div>
            <GenerateButtons
              estimate={estimate}
              onGenerate={onGenerate}
              primaryLabel={`Retry · balanced`}
              primaryIcon={<RefreshCw className="mr-1.5 h-3 w-3" />}
              costRangeHint={costRangeHint}
            />
          </div>
        ) : null}
        {genError ? <ErrorBox text={genError} /> : null}
      </div>
    );
  }

  // Ready — host renders the payload; we render the meta footer with
  // freshness + Regenerate.
  if (report?.status === 'ready') {
    return (
      <div className="space-y-3">
        <div className="rounded-md border border-chart-2/40 bg-chart-2/[0.05] p-4">
          <div className="flex items-baseline justify-between gap-2">
            <div className="flex items-center gap-2 text-[12px] font-semibold text-chart-2">
              <Sparkles className="h-3.5 w-3.5" />
              {title}
            </div>
            <div className="flex items-center gap-2">
              <span className={cn(
                'num rounded-full px-2 py-0.5 text-[10px] font-medium',
                fresh ? 'bg-chart-2/15 text-chart-2' : 'bg-muted text-muted-foreground',
              )}>
                {fresh ? 'fresh' : 'stale'}
              </span>
              {report.generated_at ? (
                <span className="num text-[10px] text-muted-foreground">
                  {formatRelativeTime(report.generated_at)}
                </span>
              ) : null}
            </div>
          </div>

          {/* Host-rendered payload */}
          <div className="mt-2">
            {renderReady(report)}
          </div>

          <div className="mt-3 flex items-center justify-between border-t border-chart-2/20 pt-2 text-[10px] text-muted-foreground">
            <span className="num">
              {report.preset} · {report.cost_usd != null ? formatCost(report.cost_usd) : '—'}
              {report.corpus_summary ? ` · ${report.corpus_summary}` : ''}
            </span>
            <Button size="sm" variant="ghost" onClick={() => onGenerate(report.preset as SynthesisPreset)}>
              <RefreshCw className="mr-1.5 h-3 w-3" />
              Regenerate
            </Button>
          </div>
        </div>
        {genError ? <ErrorBox text={genError} /> : null}
      </div>
    );
  }

  // Idle — no report yet. Show the Generate CTA.
  return (
    <div className="rounded-md border-2 border-dashed border-chart-2/40 bg-chart-2/[0.04] p-4">
      <div className="flex items-center gap-2 text-[13px] font-semibold text-chart-2">
        <Sparkles className="h-4 w-4" />
        {title}
      </div>
      <div className="mt-1.5 text-[11.5px] leading-snug text-muted-foreground">{idleBlurb}</div>
      {!suppressDefaultGenerate ? (
        <div className="mt-3">
          <GenerateButtons
            estimate={estimate}
            onGenerate={onGenerate}
            primaryLabel={`${generateLabel} · balanced`}
            primaryIcon={<Sparkles className="mr-1.5 h-3 w-3" />}
            costRangeHint={costRangeHint}
          />
        </div>
      ) : null}
      {genError ? <ErrorBox text={genError} /> : null}
    </div>
  );
}

// ─── Generate buttons — shared across idle / failed states ────────────────

function GenerateButtons({
  estimate, onGenerate, primaryLabel, primaryIcon, costRangeHint,
}: {
  estimate: SynthesisEstimate | null;
  onGenerate: (preset: SynthesisPreset) => void | Promise<void>;
  primaryLabel: string;
  primaryIcon: ReactNode;
  costRangeHint?: string;
}) {
  const sampledNote = estimate?.sampled != null
    ? `Estimates use ${estimate.sampled} session${estimate.sampled === 1 ? '' : 's'} of history. Actual cost may vary ±30%.`
    : null;
  const fallbackHint = costRangeHint
    ?? 'Balanced: ~$0.05–0.20 · Premium (Opus): ~$0.30–1.00 · Economy (Haiku): ~$0.01–0.05';
  return (
    <>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={() => onGenerate('balanced')}>
          {primaryIcon}
          {primaryLabel}
          {estimate ? (
            <span className="num ml-1.5 rounded bg-foreground/15 px-1 py-0.5 text-[10px] tabular-nums">
              {formatCost(estimate.presets.balanced.cost_usd)}
            </span>
          ) : null}
        </Button>
        <Button size="sm" variant="outline" onClick={() => onGenerate('premium')}>
          Premium
          {estimate ? (
            <span className="num ml-1.5 rounded bg-foreground/10 px-1 py-0.5 text-[10px] tabular-nums">
              {formatCost(estimate.presets.premium.cost_usd)}
            </span>
          ) : null}
        </Button>
        <Button size="sm" variant="outline" onClick={() => onGenerate('economy')}>
          Economy
          {estimate ? (
            <span className="num ml-1.5 rounded bg-foreground/10 px-1 py-0.5 text-[10px] tabular-nums">
              {formatCost(estimate.presets.economy.cost_usd)}
            </span>
          ) : null}
        </Button>
      </div>
      <p className="mt-2 text-[10px] text-muted-foreground">
        {sampledNote ?? fallbackHint}
      </p>
    </>
  );
}

/** Pipeline strip — one pill per stage. The active stage glows; stages
 *  before it render as "done" (filled chart-2); stages after it as
 *  "queued" (muted). When `active` is null the first stage is shown
 *  as in-flight. */
function PipelineStrip({ stages, active }: { stages: PipelineStage[]; active: string | null }) {
  const activeIdx = active ? stages.findIndex((s) => s.id === active) : 0;
  return (
    <div className="flex flex-wrap items-center gap-1">
      {stages.map((s, i) => {
        const isActive = i === activeIdx;
        const isDone   = i < activeIdx;
        return (
          <span
            key={s.id}
            className={cn(
              'num inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] tabular-nums',
              isActive && 'border-chart-1/60 bg-chart-1/15 text-chart-1',
              isDone   && 'border-chart-2/40 bg-chart-2/[0.08] text-chart-2',
              !isActive && !isDone && 'border-muted-foreground/30 bg-muted/30 text-muted-foreground',
            )}
          >
            <span>{i + 1}</span>
            <span className="normal-case tracking-normal">{s.label}</span>
            {isActive ? <Loader2 className="h-2.5 w-2.5 animate-spin" /> : null}
          </span>
        );
      })}
    </div>
  );
}

function ErrorBox({ text }: { text: string }) {
  return (
    <p className="rounded-md border border-destructive/30 bg-destructive/[0.05] px-2 py-1.5 text-[11px] text-destructive">
      {text}
    </p>
  );
}

// ─── SDK gate cards ────────────────────────────────────────────────────────

function SDKSetupCard({
  missing, rechecking, onRecheck, title,
}: {
  missing: EngineerDependencyEntry[];
  rechecking: boolean;
  onRecheck: () => void;
  title: string;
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
      const res: EngineerInstallSdkResponse = await api.engineer360InstallSdk();
      setInstallLog(res.log || '');
      if (res.ok) {
        setInstalledOk(true);
        // Engineer 360 + cache insights both watch the same deps key.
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
    <div className="rounded-md border border-chart-1/40 bg-chart-1/[0.04] p-4 space-y-3">
      <div className="flex items-baseline gap-2 text-[12px] font-semibold text-chart-1">
        <Package className="h-4 w-4 self-center" />
        {title} needs one Python package
      </div>
      <p className="text-[11.5px] leading-snug text-muted-foreground">
        Mission Control's synthesis features talk to Claude directly (for prompt caching + tool-use
        schema enforcement), so they need the{' '}
        <code className="num rounded bg-muted px-1 font-mono text-[10px]">anthropic</code>{' '}
        SDK. It's an optional dependency — your other hubs work without it.
      </p>
      {missing.map((m) => (
        <div key={m.module} className="space-y-1.5">
          <div className="text-[11px] leading-snug text-muted-foreground">
            <span className="font-semibold text-foreground">{m.package}</span> · {m.purpose}
          </div>
          <pre className="num overflow-auto rounded bg-muted/60 p-2 text-[10.5px]">
{m.install_cmd}
          </pre>
        </div>
      ))}
      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={onInstall} disabled={installing || installedOk} size="sm">
          {installing ? (
            <><Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />Installing…</>
          ) : installedOk ? (
            <><CheckCircle2 className="mr-2 h-3.5 w-3.5" />Installed</>
          ) : (
            <><Download className="mr-2 h-3.5 w-3.5" />Install now</>
          )}
        </Button>
        <Button onClick={onRecheck} disabled={rechecking || installing} size="sm" variant="outline">
          {rechecking ? (
            <><Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />Re-checking…</>
          ) : (
            <><RefreshCw className="mr-2 h-3.5 w-3.5" />Re-check</>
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
              Server picks up the freshly-installed module on the next call. No restart needed.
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
    </div>
  );
}

function SDKRuntimeUnsupported({ reason }: { reason: string }) {
  return (
    <div className="rounded-md border border-muted-foreground/30 bg-muted/30 p-4">
      <div className="text-[12px] font-semibold">
        LLM synthesis isn't supported on this runtime yet
      </div>
      <p className="mt-1.5 text-[11px] leading-snug text-muted-foreground">{reason}</p>
    </div>
  );
}
