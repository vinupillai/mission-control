/**
 * First-run welcome / autodiscovery + ingest screen.
 *
 * Visible at /onboarding. Three sections, top-to-bottom:
 *   1. Discovery — one card per registered runtime showing presence,
 *      version, substrate path, last activity, and what capabilities it
 *      supports.
 *   2. Ingest — live counts after the most recent rescan: sessions
 *      written, tool calls indexed, errors. Per-runtime so multi-runtime
 *      installs see exactly what each adapter contributed.
 *   3. Actions — Rescan all runtimes (force-clear the sync_state cursor
 *      so every JSONL is re-parsed); Continue to the dashboard.
 *
 * Reachable in three ways:
 *   - First-run redirect: when total session count across all runtimes is
 *     zero AND the user hasn't dismissed onboarding, the app shell sends
 *     them here.
 *   - Settings → Rescan all runtimes (explicit user action).
 *   - Direct URL bookmark: /onboarding always renders, even after first
 *     run, so the user can re-discover (e.g. after installing a new
 *     runtime CLI).
 */
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle, ArrowRight, Box, CheckCircle2, Circle, Clock, Cpu, Layers, Loader2, Pause,
  Play, Plus, RefreshCw, Sparkles, Trash2, XCircle,
} from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Progress } from '@/components/ui/progress';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import {
  Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle,
} from '@/components/ui/sheet';
import { useHealth, useRuntimes, useRuntimeManifest, useRuntimePreview } from '@/hooks/useApi';
import { api } from '@/lib/api';
import { formatRelativeTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { RuntimeInfo, RuntimeLifecycleAction, RuntimeRemoveResponse, SyncResponse } from '@/lib/api';

const ONBOARDING_DISMISSED_KEY = 'mc:onboarding:dismissed';

export function OnboardingPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { data: runtimes, isLoading: runtimesLoading, refetch: refetchRuntimes } = useRuntimes();
  const { data: health } = useHealth();

  // Local copy of the most recent sync result so we render counts after
  // the rescan even when /api/health hasn't refetched yet.
  const [lastSync, setLastSync] = useState<SyncResponse['last_sync'] | null>(null);

  // Hydrate from /api/health on first load so the user sees what was
  // ingested at boot time (the lifespan loop already ran an eager pass).
  useEffect(() => {
    if (health?.last_sync && !lastSync) {
      setLastSync(health.last_sync as SyncResponse['last_sync']);
    }
    // Only on first arrival; rescan mutations write directly into lastSync.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [health?.last_sync]);

  // Per-runtime rescan tracking — when a single runtime is being rescanned
  // we stamp its id here so the matching card can render its own progress
  // affordance (vs. the page-level "Rescan all" which lights up the full
  // ingest section).
  const [activeRuntimeRescan, setActiveRuntimeRescan] = useState<string | null>(null);

  const rescan = useMutation({
    mutationFn: (opts: { force: boolean; runtime?: string }) => {
      if (opts.runtime) setActiveRuntimeRescan(opts.runtime);
      return api.syncNow({ force: opts.force, runtime: opts.runtime });
    },
    onSettled: () => {
      setActiveRuntimeRescan(null);
    },
    onSuccess: (res) => {
      setLastSync(res.last_sync);
      // Invalidate every cached query so dashboards reflect the fresh data.
      void queryClient.invalidateQueries();
      void refetchRuntimes();
    },
  });

  // Lifecycle mutations (Add / Activate / Deactivate). Each one mutates a
  // single row in runtime_lifecycle and the activate path additionally
  // fires a server-side scoped ingest. On success we invalidate every
  // cached query (the workspace switcher might have just gained a runtime,
  // KPIs might be about to show new data) and refetch the registry so the
  // card flips state immediately.
  const lifecycle = useMutation({
    mutationFn: (opts: { id: string; action: RuntimeLifecycleAction }) =>
      api.runtimeLifecycle(opts.id, opts.action),
    onSuccess: () => {
      void queryClient.invalidateQueries();
      void refetchRuntimes();
    },
  });

  // Removal — wipes the runtime's data and lifecycle row. Happens behind a
  // type-to-confirm sheet, so the mutation itself is a one-liner. Toast
  // copy + count summary lives in the sheet's onSuccess handler.
  const [removeTarget, setRemoveTarget] = useState<RuntimeInfo | null>(null);
  const [removeResult, setRemoveResult] = useState<RuntimeRemoveResponse | null>(null);
  const removeMutation = useMutation({
    mutationFn: (id: string) => api.runtimeRemove(id),
    onSuccess: (res) => {
      setRemoveResult(res);
      void queryClient.invalidateQueries();
      void refetchRuntimes();
    },
  });

  const totalSessions = health?.sessions_indexed ?? 0;
  const isFirstRun = totalSessions === 0 && !localStorage.getItem(ONBOARDING_DISMISSED_KEY);

  const handleContinue = () => {
    localStorage.setItem(ONBOARDING_DISMISSED_KEY, '1');
    navigate({ to: '/today' });
  };

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-6">
      <Header isFirstRun={isFirstRun} />

      <DiscoverySection
        runtimes={runtimes?.items ?? []}
        loading={runtimesLoading}
        activeRuntimeRescan={activeRuntimeRescan}
        onRescanRuntime={(rid) => rescan.mutate({ force: true, runtime: rid })}
        anyRescanning={rescan.isPending}
        onLifecycle={(id, action) => lifecycle.mutate({ id, action })}
        lifecyclePendingId={lifecycle.isPending ? lifecycle.variables?.id ?? null : null}
        onRequestRemove={(rt) => { setRemoveResult(null); setRemoveTarget(rt); }}
      />

      <RemoveRuntimeSheet
        target={removeTarget}
        result={removeResult}
        pending={removeMutation.isPending}
        error={removeMutation.error?.message ?? null}
        onConfirm={(id) => removeMutation.mutate(id)}
        onClose={() => {
          setRemoveTarget(null);
          setRemoveResult(null);
          removeMutation.reset();
        }}
      />

      <IngestSection
        lastSync={lastSync}
        rescanning={rescan.isPending}
        rescanningRuntime={activeRuntimeRescan}
        rescanError={rescan.error?.message ?? null}
      />

      <ActionsSection
        rescanning={rescan.isPending}
        canContinue={(runtimes?.items.length ?? 0) > 0 && !rescan.isPending}
        onRescan={() => rescan.mutate({ force: true })}
        onContinue={handleContinue}
      />
    </div>
  );
}

// ─── Header ─────────────────────────────────────────────────────────────────

function Header({ isFirstRun }: { isFirstRun: boolean }) {
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-[10px] uppercase tracking-wider text-muted-foreground">
        <Sparkles className="h-3 w-3 text-chart-2" />
        {isFirstRun ? 'Welcome' : 'Discovery'}
      </div>
      <h1 className="text-xl sm:text-2xl font-semibold tracking-tight">
        {isFirstRun ? 'Welcome to Mission Control' : 'Runtime discovery'}
      </h1>
      <p className="max-w-2xl text-sm text-muted-foreground">
        {isFirstRun
          ? 'We scan your machine for installed AI coding runtimes — Claude Code, Codex, and others — and ingest their session histories so the dashboard has data to work with. This screen is reachable any time from the sidebar.'
          : 'Re-detect installed runtimes and re-ingest their session histories. Useful after installing a new runtime CLI or upgrading an existing one.'}
      </p>
    </div>
  );
}

// ─── Discovery — runtime cards ──────────────────────────────────────────────

function DiscoverySection({
  runtimes, loading, activeRuntimeRescan, onRescanRuntime, anyRescanning,
  onLifecycle, lifecyclePendingId, onRequestRemove,
}: {
  runtimes: RuntimeInfo[];
  loading: boolean;
  /** Id of the runtime currently being rescanned (single-runtime mode), or null. */
  activeRuntimeRescan: string | null;
  /** Triggers a force-rescan for one runtime — wired to the per-card button. */
  onRescanRuntime: (id: string) => void;
  /** True while ANY rescan is in flight (single or all). Disables every per-card
   *  button so the user can't kick off concurrent passes that fight over
   *  sync_state. */
  anyRescanning: boolean;
  /** Add / activate / deactivate a runtime — wired to the per-card lifecycle CTAs. */
  onLifecycle: (id: string, action: RuntimeLifecycleAction) => void;
  /** Id of runtime whose lifecycle mutation is in flight, or null. */
  lifecyclePendingId: string | null;
  /** Open the type-to-confirm Remove sheet for this runtime. */
  onRequestRemove: (runtime: RuntimeInfo) => void;
}) {
  return (
    <section className="space-y-3">
      <SectionHeader
        kicker="Discovered runtimes"
        subtitle="What we found on your machine. Detection runs every poll cycle, so newly-installed runtimes appear automatically. Add a runtime to start tracking it; pause to keep its data without ingesting; remove to wipe it."
      />
      {loading ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {[0, 1].map((i) => <Skeleton key={i} className="h-32" />)}
        </div>
      ) : runtimes.length === 0 ? (
        <Alert>
          <AlertTitle>No runtimes detected.</AlertTitle>
          <AlertDescription className="text-muted-foreground">
            Install Claude Code (<code className="font-mono text-[11px]">npm install -g @anthropic-ai/claude-code</code>) or Codex
            (<code className="font-mono text-[11px]">npm install -g @openai/codex</code>) and reload this page.
          </AlertDescription>
        </Alert>
      ) : (
        // Parent grid declares the four anatomy rows ONCE — header /
        // capabilities / helper / footer. Each child Card uses
        // `[grid-template-rows:subgrid]` to inherit these row tracks, so
        // every slot in every card lands on the exact same y-line. The
        // tallest content in any slot (e.g. Claude's 4-row capabilities
        // wrap) defines that row's height; shorter content (Codex's
        // 2-row wrap) gets centred whitespace below. Result: all four
        // edges of the card anatomy align across peers, regardless of
        // intrinsic content size — CLAUDE.md rule 20e enforced
        // structurally rather than by hand-tuned min-heights.
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 md:[grid-template-rows:auto_auto_1fr_auto]">
          {runtimes.map((r) => (
            <RuntimeCard
              key={r.id}
              runtime={r}
              rescanning={activeRuntimeRescan === r.id}
              disabled={anyRescanning && activeRuntimeRescan !== r.id}
              lifecyclePending={lifecyclePendingId === r.id}
              onRescan={() => onRescanRuntime(r.id)}
              onLifecycle={(action) => onLifecycle(r.id, action)}
              onRequestRemove={() => onRequestRemove(r)}
            />
          ))}
        </div>
      )}
    </section>
  );
}

// Visual + copy variants for the lifecycle states. Centralising them here
// keeps the card body's branching shallow — every state shares the same
// shell (header / capabilities / footer slot), only the badge tone,
// helper line, and footer CTAs change.
//
// `ingesting` is a transient overlay rather than a true lifecycle state:
// it's set when an adapter.ingest() call is in-flight for the runtime,
// and cleared when it returns. The visual layer treats it as a 5th
// variant that supersedes whatever lifecycle state the runtime is
// otherwise in (almost always `active`, since only active runtimes
// participate in the ingest loop).
type CardVisualState = RuntimeInfo['lifecycle_status'] | 'ingesting';

type LifecycleVariant = {
  badgeLabel: string;
  badgeTone: string;          // Tailwind colour token
  cardTone: string;           // border / background classes
  statusDot: string;          // bottom-right dot colour
  pulse?: boolean;             // when true, dot animate-pulse
};

const VARIANTS: Record<CardVisualState, LifecycleVariant> = {
  active: {
    badgeLabel: 'tracking',
    badgeTone: 'text-chart-2',
    cardTone: 'border-chart-2/30 bg-chart-2/[0.03]',
    statusDot: 'fill-chart-2 text-chart-2',
  },
  ingesting: {
    badgeLabel: 'ingesting',
    badgeTone: 'text-chart-1',
    cardTone: 'border-chart-1/40 bg-chart-1/[0.04]',
    statusDot: 'fill-chart-1 text-chart-1',
    pulse: true,
  },
  inactive: {
    badgeLabel: 'paused',
    badgeTone: 'text-amber-500 dark:text-amber-400',
    cardTone: 'border-amber-500/25 bg-amber-500/[0.04]',
    statusDot: 'fill-amber-500 text-amber-500',
  },
  discovered: {
    badgeLabel: 'detected',
    badgeTone: 'text-foreground/70',
    cardTone: 'border-dashed border-foreground/30 bg-muted/20',
    statusDot: 'fill-foreground/50 text-foreground/50',
  },
  not_detected: {
    badgeLabel: 'not installed',
    badgeTone: 'text-muted-foreground',
    cardTone: 'border-dashed border-border/60',
    statusDot: 'fill-muted-foreground/40 text-muted-foreground/40',
  },
};

function RuntimeCard({
  runtime, rescanning, disabled, lifecyclePending,
  onRescan, onLifecycle, onRequestRemove,
}: {
  runtime: RuntimeInfo;
  rescanning: boolean;
  disabled: boolean;
  lifecyclePending: boolean;
  onRescan: () => void;
  onLifecycle: (action: RuntimeLifecycleAction) => void;
  onRequestRemove: () => void;
}) {
  // Per-card manifest fetch — the discovery card lists ALL runtimes whether
  // present or not, and each one's onboarding instruction (`Run X once to
  // create Y`) reads its dispatcher CLI and session-log path off the
  // manifest. Cheap: a single GET per registered runtime.
  const { data: manifest } = useRuntimeManifest(runtime.id);
  const dispatcherCli = manifest?.vocab.dispatcher_cli ?? runtime.id;
  const substrateHome = manifest?.substrate.home ?? '~/';

  // Defensive lookup — if an older server hasn't been redeployed yet and
  // the registry response is missing lifecycle_status, derive a sensible
  // default from `present` so the card still renders. A future server
  // restart populates the real status; until then the user sees the
  // pre-lifecycle UX (detected vs not installed) instead of a crash.
  const status: RuntimeInfo['lifecycle_status'] =
    runtime.lifecycle_status ?? (runtime.present ? 'discovered' : 'not_detected');

  // Visual state — `ingesting` overrides the steady-state lifecycle
  // status so the card renders the pulsating "Ingesting" treatment for
  // as long as the server reports an in-flight ingest. As soon as
  // `ingesting` flips back to false the card returns to its lifecycle
  // tone (almost always `active`).
  const visualState: CardVisualState = runtime.ingesting ? 'ingesting' : status;

  // Substrate peek — runs only when there's a chance the user will Add
  // (discovered). For active / inactive the runtime is already in the DB
  // and the count + last activity come from there.
  const wantsPreview = status === 'discovered';
  const { data: preview } = useRuntimePreview(runtime.id, wantsPreview);

  const variant = VARIANTS[visualState];
  const busy = lifecyclePending || disabled;

  // Subgrid card anatomy: 4 direct children map onto the parent grid's 4
  // declared rows (auto / auto / 1fr / auto). With md:[grid-template-rows:
  // subgrid] the card inherits those tracks rather than computing its own
  // — so the kicker, capabilities row, helper paragraph, and footer all
  // land on the same y-lines as their peer card's matching slot. The 1fr
  // row absorbs any leftover height, so peers grow together rather than
  // one stretching past the other.
  //
  // Below the md breakpoint there's only one card per row, so subgrid is a
  // no-op and the card lays out as a normal grid sized to its own content.
  return (
    <div
      className={cn(
        'grid grid-rows-[auto_auto_1fr_auto] rounded-xl border bg-card text-card-foreground shadow transition-colors',
        'md:row-span-4 md:[grid-template-rows:subgrid]',
        variant.cardTone,
      )}
    >
      {/* Slot 1 — kicker. Mirrors the original CardHeader spacing exactly
          (p-6 pb-3) so visual rhythm matches the rest of the dashboard. */}
      <div className="p-6 pb-3">
        <div className="flex items-start gap-3">
          <div className="relative flex aspect-square size-10 items-center justify-center rounded-md border bg-muted/40">
            <Box className="h-5 w-5 text-foreground/70" />
            <Circle
              aria-hidden
              className={cn(
                'absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-card',
                variant.statusDot,
                variant.pulse && 'animate-pulse',
              )}
            />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 text-base font-semibold leading-none tracking-tight">
              {runtime.label}
              <Badge
                variant="outline"
                className={cn(
                  'flex items-center gap-1 text-[10px] uppercase tracking-wider',
                  variant.badgeTone,
                )}
              >
                {visualState === 'ingesting' && <Loader2 className="h-3 w-3 animate-spin" />}
                {variant.badgeLabel}
              </Badge>
            </div>
            <div className="num mt-1.5 text-xs text-muted-foreground">
              {runtime.version ? `v${runtime.version}` : 'version unknown'}
              {runtime.last_activity && (
                <> · last active {formatRelativeTime(runtime.last_activity)}</>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Slot 2 — capabilities. Sized by the tallest peer's content thanks
          to subgrid. Single flex-wrap row with the label inline. */}
      <div className="px-6">
        {runtime.capabilities.length > 0 && (
          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[11px] text-muted-foreground">
            <Layers className="h-3 w-3 shrink-0" />
            <span className="shrink-0">Capabilities:</span>
            {runtime.capabilities.map((c) => (
              <Badge key={c} variant="outline" className="font-mono text-[9px] uppercase tracking-wider">
                {c}
              </Badge>
            ))}
          </div>
        )}
      </div>

      {/* Slot 3 — helper paragraph. The 1fr row grows when peer slot 2 is
          taller, keeping the helper paragraph centred in available space.
          flex items-start anchors text to the top so wraps stay aligned. */}
      <div className="flex items-start px-6 pt-3">
        {status === 'not_detected' && (
          <p className="text-[11px] text-muted-foreground">
            Run <code className="font-mono text-[10px]">{dispatcherCli}</code> once to create{' '}
            <code className="font-mono text-[10px]">{substrateHome}/</code>, then refresh.
          </p>
        )}
        {status === 'discovered' && (
          <p className="text-[11px] text-muted-foreground">
            {preview && preview.file_count > 0 ? (
              <>
                <span className="num text-foreground/85">{preview.file_count}</span>{' '}
                session file{preview.file_count === 1 ? '' : 's'} found in{' '}
                <code className="font-mono text-[10px]">{substrateHome}</code>
                {preview.total_bytes > 0 && (
                  <> · ~{formatBytes(preview.total_bytes)}</>
                )}
                . Adding will index them on the next ingest pass.
              </>
            ) : (
              <>
                Detected on this machine, but no session files yet. Run{' '}
                <code className="font-mono text-[10px]">{dispatcherCli}</code> once,
                then come back and Add it.
              </>
            )}
          </p>
        )}
        {status === 'inactive' && (
          <p className="text-[11px] text-muted-foreground">
            Tracking paused
            {runtime.deactivated_at && (
              <> {formatRelativeTime(runtime.deactivated_at)}</>
            )}
            . Existing data is preserved; ingest is skipped until you resume.
          </p>
        )}
        {status === 'active' && !runtime.ingesting && (
          <p className="text-[11px] text-muted-foreground">
            Mission Control is ingesting this runtime every 10 s. Use Rescan
            to force a full re-parse.
          </p>
        )}
        {runtime.ingesting && (
          <p className="flex items-center gap-1.5 text-[11px] text-chart-1">
            <Loader2 className="h-3 w-3 animate-spin" />
            Ingest in progress · session files are being parsed and written.
            The runtime will return to <span className="text-chart-2">tracking</span>{' '}
            as soon as the pass finishes.
          </p>
        )}
      </div>

      {/* Slot 4 — footer. Auto-height row pinned to the bottom by the
          subgrid's 1fr above. Buttons declare a `min-w` so the action
          column has a stable shape (no jitter when "Pause" → "Pausing…"). */}
      <div className="flex items-center justify-between gap-2 border-t border-border/40 px-6 py-3">
        <RuntimeFooterMeta runtime={runtime} />
        <div className="flex items-center gap-1.5">
          {status === 'discovered' && (
            <Button
              size="sm"
              onClick={() => onLifecycle('add')}
              disabled={busy}
              className="h-7 min-w-[78px] gap-1 px-2 text-[11px]"
            >
              <Plus className="h-3 w-3" />
              {lifecyclePending ? 'Adding…' : 'Add'}
            </Button>
          )}
          {status === 'inactive' && (
            <>
              <Button
                size="sm"
                onClick={() => onLifecycle('activate')}
                disabled={busy}
                className="h-7 min-w-[92px] gap-1 px-2 text-[11px]"
              >
                <Play className="h-3 w-3" />
                {lifecyclePending ? 'Resuming…' : 'Resume'}
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={onRequestRemove}
                disabled={busy}
                className="h-7 min-w-[92px] gap-1 px-2 text-[11px] text-destructive hover:text-destructive"
              >
                <Trash2 className="h-3 w-3" />
                Remove
              </Button>
            </>
          )}
          {status === 'active' && (
            <>
              <Button
                size="sm"
                variant="outline"
                onClick={onRescan}
                disabled={busy}
                className="h-7 min-w-[92px] gap-1 px-2 text-[11px]"
              >
                <RefreshCw className={cn('h-3 w-3', rescanning && 'animate-spin')} />
                {rescanning ? 'Rescanning…' : 'Rescan'}
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => onLifecycle('deactivate')}
                disabled={busy}
                className="h-7 min-w-[88px] gap-1 px-2 text-[11px]"
              >
                <Pause className="h-3 w-3" />
                {lifecyclePending ? 'Pausing…' : 'Pause'}
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={onRequestRemove}
                disabled={busy}
                className="h-7 min-w-[92px] gap-1 px-2 text-[11px] text-destructive hover:text-destructive"
              >
                <Trash2 className="h-3 w-3" />
                Remove
              </Button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function RuntimeFooterMeta({ runtime }: { runtime: RuntimeInfo }) {
  const status = runtime.lifecycle_status
    ?? (runtime.present ? 'discovered' : 'not_detected');
  if (status === 'discovered') {
    return (
      <span className="text-[10.5px] text-muted-foreground">
        Add to start tracking · paused state preserves data
      </span>
    );
  }
  if (status === 'inactive') {
    return (
      <span className="text-[10.5px] text-muted-foreground">
        Resume to start ingesting again · Remove to wipe
      </span>
    );
  }
  if (status === 'active') {
    return (
      <span className="num text-[10.5px] text-muted-foreground">
        {runtime.added_at && <>Added {formatRelativeTime(runtime.added_at)}</>}
      </span>
    );
  }
  return null;
}

// Bytes formatter sized for the substrate peek — files range from a few KB
// (a one-turn session) to several hundred MB (heavy users). Avoids a full
// units library; format.ts has currency / percent / counts but no bytes.
function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

// Type-to-confirm sheet for runtime removal. Two-step UX gate per CLAUDE.md
// — destructive operations need explicit confirmation, not a one-click
// destructive button. The user types the runtime label exactly to enable
// the destructive button. After success the sheet flips to a results
// view ("X sessions cleared, Y tool calls cleared, …") and the user
// dismisses it.
function RemoveRuntimeSheet({
  target, result, pending, error, onConfirm, onClose,
}: {
  target: RuntimeInfo | null;
  result: RuntimeRemoveResponse | null;
  pending: boolean;
  error: string | null;
  onConfirm: (id: string) => void;
  onClose: () => void;
}) {
  const [typed, setTyped] = useState('');
  // Reset the typed buffer on every open so a previous confirm doesn't
  // pre-arm a fresh removal.
  useEffect(() => { if (target) setTyped(''); }, [target?.id]);
  const open = target !== null;
  const isMatch = target ? typed.trim() === target.label : false;
  return (
    <Sheet open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <SheetContent side="right" className="flex w-full flex-col gap-4 sm:max-w-md">
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-destructive" />
            {result ? `Removed ${target?.label}` : `Remove ${target?.label}?`}
          </SheetTitle>
          <SheetDescription>
            {result
              ? 'The runtime\'s data has been wiped from Mission Control. Session log files on disk were not touched.'
              : 'This permanently deletes everything Mission Control has ingested for this runtime. The session log files on disk are not touched — re-adding the runtime later rebuilds from JSONL. This cannot be undone from inside the dashboard.'}
          </SheetDescription>
        </SheetHeader>

        {target && !result && (
          <div className="space-y-3 text-xs text-muted-foreground">
            <div className="space-y-1.5 rounded-md border bg-muted/15 p-3">
              <div className="text-[10.5px] uppercase tracking-wider text-muted-foreground">
                What gets wiped
              </div>
              <ul className="list-disc space-y-0.5 pl-4 text-foreground/85">
                <li>Every ingested session for this runtime</li>
                <li>Every tool call belonging to those sessions</li>
                <li>Every per-session × date × model token delta</li>
                <li>Every action in the audit log tagged to this runtime</li>
                <li>The ingest cursor (so re-adding does a full re-parse)</li>
              </ul>
            </div>
            <div className="space-y-1.5">
              <label htmlFor="confirm-runtime-name" className="text-foreground">
                Type <span className="font-mono text-foreground">{target.label}</span> to confirm:
              </label>
              <Input
                id="confirm-runtime-name"
                autoFocus
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                placeholder={target.label}
                disabled={pending}
                className="font-mono"
              />
            </div>
            {error && (
              <Alert variant="destructive">
                <AlertTitle>Removal failed</AlertTitle>
                <AlertDescription className="num text-[11.5px]">{error}</AlertDescription>
              </Alert>
            )}
          </div>
        )}

        {result && (
          <ul className="num divide-y divide-border/60 rounded-md border text-[12.5px]">
            {[
              ['sessions cleared',          result.counts.sessions_deleted],
              ['tool calls cleared',        result.counts.tool_calls_deleted],
              ['token deltas cleared',      result.counts.session_token_deltas_deleted],
              ['actions log entries cleared', result.counts.actions_log_deleted],
            ].map(([k, v]) => (
              <li key={k as string} className="flex items-center justify-between gap-3 px-3 py-2.5">
                <span className="text-muted-foreground">{k}</span>
                <span className="font-medium text-foreground">{(v as number).toLocaleString()}</span>
              </li>
            ))}
          </ul>
        )}

        <SheetFooter className="mt-auto flex-row justify-end gap-2">
          {result ? (
            <Button onClick={onClose}>Close</Button>
          ) : (
            <>
              <Button variant="outline" onClick={onClose} disabled={pending}>Cancel</Button>
              <Button
                variant="destructive"
                disabled={!isMatch || pending}
                onClick={() => target && onConfirm(target.id)}
              >
                {pending ? 'Removing…' : 'Remove and clear data'}
              </Button>
            </>
          )}
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

// ─── Ingest progress ────────────────────────────────────────────────────────

function IngestSection({
  lastSync, rescanning, rescanningRuntime, rescanError,
}: {
  lastSync: SyncResponse['last_sync'] | null;
  rescanning: boolean;
  /** Set when the rescan is scoped to a single runtime; null = all-runtimes. */
  rescanningRuntime: string | null;
  rescanError: string | null;
}) {
  const perRuntime = lastSync?.per_runtime ?? {};
  const runtimeIds = Object.keys(perRuntime);

  // Aggregate top-line numbers across runtimes for a single hero stat.
  const totals = useMemo(() => {
    let sessions = 0;
    for (const r of Object.values(perRuntime)) {
      const c = r.counts ?? {};
      sessions += Number(c['sessions_written'] ?? c['sessions_updated'] ?? 0);
    }
    return { sessions };
  }, [perRuntime]);

  return (
    <section className="space-y-3">
      <SectionHeader
        kicker="Ingest"
        subtitle={
          rescanning
            ? 'Re-parsing every session file end-to-end. This takes a few seconds for typical workspaces.'
            : 'Sessions written by the most recent ingest pass. The lifespan loop runs an incremental pass every 10 seconds; clicking Rescan forces a full re-parse.'
        }
      />
      <Card>
        <CardContent className="space-y-3 p-5">
          {rescanError && (
            <Alert variant="destructive">
              <XCircle className="h-4 w-4" />
              <AlertTitle>Rescan failed</AlertTitle>
              <AlertDescription className="num text-[11.5px]">{rescanError}</AlertDescription>
            </Alert>
          )}
          {rescanning ? (
            <RescanProgress
              runtimes={
                rescanningRuntime
                  ? [rescanningRuntime]
                  : runtimeIds.length > 0
                    ? runtimeIds
                    : ['claude_code', 'codex']
              }
              scope={rescanningRuntime ? 'single' : 'all'}
            />
          ) : !lastSync ? (
            <p className="text-sm text-muted-foreground">
              No ingest pass has reported in yet. The first one runs at server boot.
            </p>
          ) : (
            <>
              <div className="flex items-baseline gap-3">
                <span className="num text-2xl sm:text-3xl font-semibold tracking-tight text-chart-2">
                  {totals.sessions}
                </span>
                <span className="text-sm text-muted-foreground">
                  session{totals.sessions === 1 ? '' : 's'} written across {runtimeIds.length} runtime{runtimeIds.length === 1 ? '' : 's'}
                </span>
              </div>

              {runtimeIds.length > 0 && (
                <ul className="divide-y divide-border/60 rounded-md border">
                  {runtimeIds.map((rid) => (
                    <RuntimeIngestRow key={rid} runtimeId={rid} entry={perRuntime[rid]!} />
                  ))}
                </ul>
              )}

              {lastSync.at && (
                <p className="num text-[11px] text-muted-foreground">
                  Last pass at {formatRelativeTime(lastSync.at)} · total {lastSync.duration_ms} ms
                </p>
              )}
            </>
          )}
        </CardContent>
      </Card>
    </section>
  );
}

/**
 * Rescan progress block. Re-parsing every JSONL takes several seconds for
 * typical workspaces; the `/api/sync` POST doesn't stream progress, so we
 * approximate with a simulated indeterminate bar (shadcn `Progress`
 * cycling 0→100 every ~2.4 s) plus a per-runtime stepper that highlights
 * "currently scanning" in rotation. Both primitives are project-standard
 * shadcn (Progress + Skeleton + Card) so this surface inherits the same
 * theme, transitions, and dark-mode behaviour as the rest of the app.
 */
function RescanProgress({
  runtimes, scope = 'all',
}: {
  runtimes: string[];
  /** 'single' tightens copy + skips the "currently scanning" rotation
   *  (only one runtime, no rotation to do). */
  scope?: 'single' | 'all';
}) {
  // Look up runtime labels from the registry (the manifest's `label` field).
  // Avoids duplicating the id→label mapping anywhere in the UI.
  const { data: registry } = useRuntimes();
  const labelFor = (id: string) =>
    registry?.items.find((r) => r.id === id)?.label ?? id;

  // Simulated indeterminate cycle: drive Progress.value 0→100 on a fixed
  // tick. shadcn's Progress is "determinate" by API but accepts any
  // value — animating it gives the same visual signal as a CSS
  // indeterminate bar while staying inside the project's primitive set.
  const [pct, setPct] = useState(0);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => {
      setPct((p) => (p >= 100 ? 0 : p + 8));
      setTick((t) => t + 1);
    }, 200);
    return () => window.clearInterval(id);
  }, []);

  // Highlight one runtime at a time — pure UI hint, we don't know which
  // adapter the server is actually executing. Cycles roughly every 1.6s.
  // For single-runtime scope there's nothing to rotate; the lone runtime
  // is always "active".
  const activeIdx = scope === 'single'
    ? 0
    : Math.floor(tick / 8) % Math.max(runtimes.length, 1);

  const headline =
    scope === 'single'
      ? `Rescanning ${labelFor(runtimes[0] ?? '')}…`
      : 'Rescanning all runtimes…';

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 text-sm">
        <RefreshCw className="h-4 w-4 animate-spin text-chart-2" />
        <span>{headline}</span>
        <span className="num text-[11px] text-muted-foreground">
          this can take several seconds for large workspaces
        </span>
      </div>

      <Progress value={pct} className="h-1.5 [&>div]:bg-chart-2" />

      <ul className="divide-y divide-border/60 rounded-md border bg-muted/15">
        {runtimes.map((rid, i) => {
          const isActive = i === activeIdx;
          return (
            <li
              key={rid}
              className="flex items-center justify-between gap-3 px-3 py-2.5 text-[12.5px]"
            >
              <div className="flex items-center gap-2">
                <Cpu className={cn('h-3.5 w-3.5', isActive ? 'text-chart-2' : 'text-muted-foreground/60')} />
                <span className={cn('font-medium', !isActive && 'text-muted-foreground')}>{labelFor(rid)}</span>
                {isActive && (
                  <span className="num text-[10px] uppercase tracking-wider text-chart-2">
                    in progress
                  </span>
                )}
              </div>
              <Skeleton className={cn('h-2 transition-all', isActive ? 'w-32' : 'w-16 opacity-50')} />
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function RuntimeIngestRow({
  runtimeId, entry,
}: {
  runtimeId: string;
  entry: { counts: Record<string, unknown> | null; duration_ms: number };
}) {
  const counts = entry.counts ?? {};
  const sessionsWritten = Number(counts['sessions_written'] ?? counts['sessions_updated'] ?? 0);
  const lines = Number(counts['lines_parsed'] ?? 0);
  const errors = Number(counts['errors'] ?? 0);

  // Label comes from the registry (the manifest's `label`) — same source as
  // the workspace switcher uses, no per-id branching.
  const { data: registry } = useRuntimes();
  const label = registry?.items.find((r) => r.id === runtimeId)?.label ?? runtimeId;

  return (
    <li className="flex items-center justify-between gap-3 px-3 py-2.5 text-[12.5px]">
      <div className="flex items-center gap-2">
        <Cpu className="h-3.5 w-3.5 text-muted-foreground" />
        <span className="font-medium">{label}</span>
        {errors === 0
          ? <CheckCircle2 className="h-3.5 w-3.5 text-chart-2" />
          : <XCircle className="h-3.5 w-3.5 text-destructive" />}
      </div>
      <div className="num text-[11px] text-muted-foreground">
        <span className="text-foreground">{sessionsWritten}</span> sessions
        {lines > 0 && <> · {lines.toLocaleString()} lines</>}
        {errors > 0 && <span className="text-destructive"> · {errors} errors</span>}
        <span className="ml-2">{entry.duration_ms} ms</span>
      </div>
    </li>
  );
}

// ─── Actions ─────────────────────────────────────────────────────────────────

function ActionsSection({
  rescanning, canContinue, onRescan, onContinue,
}: {
  rescanning: boolean;
  canContinue: boolean;
  onRescan: () => void;
  onContinue: () => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-md border bg-muted/15 p-4">
      <div className="space-y-0.5 text-[12px] text-muted-foreground">
        <p className="flex items-center gap-1.5">
          <Clock className="h-3.5 w-3.5" />
          Rescan re-parses every session file end-to-end. Use it after installing a new runtime or upgrading.
        </p>
      </div>
      <div className="flex items-center gap-2">
        <Button variant="outline" size="sm" onClick={onRescan} disabled={rescanning} className="gap-1.5">
          <RefreshCw className={cn('h-3.5 w-3.5', rescanning && 'animate-spin')} />
          {rescanning ? 'Rescanning…' : 'Rescan all runtimes'}
        </Button>
        <Button size="sm" onClick={onContinue} disabled={!canContinue} className="gap-1.5">
          Continue to dashboard
          <ArrowRight className="h-3.5 w-3.5" />
        </Button>
      </div>
    </div>
  );
}

// ─── Section header ─────────────────────────────────────────────────────────

function SectionHeader({ kicker, subtitle }: { kicker: string; subtitle: string }) {
  return (
    <div className="space-y-0.5">
      <h2 className="text-[10.5px] uppercase tracking-wider text-muted-foreground">
        {kicker}
      </h2>
      <p className="text-[11.5px] text-muted-foreground/85">{subtitle}</p>
    </div>
  );
}
