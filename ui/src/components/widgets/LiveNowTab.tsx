import { useMemo } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useDrillNav } from '@/lib/use-drill-nav';
import {
  Activity, AlertTriangle, ArrowUpRight, BatteryFull, BatteryLow, BatteryMedium, BatteryWarning,
  Clock, Cpu, Folder, Radio, Terminal,
} from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useAttention, useByTool, useCacheInsights, useLiveSessions, usePendingDecisions, useSummary } from '@/hooks/useApi';
import { LiveCockpitChart } from '@/components/widgets/LiveCockpitChart';
import { cn } from '@/lib/utils';
import {
  formatCount, formatCountUnit, formatDuration, formatPercent, formatPercentRaw,
  formatRelativeTime, formatTokens, shortCwd,
} from '@/lib/format';
import type { AttentionItem, LiveSession, PendingDecision } from '@/lib/api';

/** /live?tab=now — what needs your attention right now.
 *  Hero = AttentionPanel (sessions/system items wanting action).
 *  Mid = LiveCockpitChart (efficiency vs personal envelope, per session).
 *  Below = per-session pulse tiles (richer than LiveSessionCard on Today). */
export function LiveNowTab() {
  return (
    <div className="space-y-6">
      <AttentionPanel />
      <LiveCockpitChart />
      <LiveSessionPulse />
    </div>
  );
}

// ─── Hero — Attention panel ────────────────────────────────────────────────
//
// Replaces the old 60-second waveform. The waveform showed "is anything
// happening" — a question the per-session pulse tiles below already answer
// in attributable detail. The panel answers "what needs me" — sorted rows
// of sessions / system items that warrant action, each with a one-click
// destination. Quiet state by design: empty when nothing is wrong.

const STALL_THRESHOLD_MS = 5 * 60 * 1000;
const CTX_FILL_THRESHOLD = 0.85;

type Severity = 'critical' | 'warn' | 'info';
const SEVERITY_RANK: Record<Severity, number> = { critical: 0, warn: 1, info: 2 };

type AttentionRow = {
  id: string;
  severity: Severity;
  reason: string;
  detail?: string;
  /** Sort tiebreak — most-recent timestamp wins within a severity tier. */
  sortMs: number;
  cta: { label: string; to: string; isHubSwitch?: boolean };
  /** Optional urgency meter (0..100) — rendered as a thin bar under the
   *  row. Migrated from the deleted Decisions tab so the user can still
   *  read "how stale is this?" at a glance. */
  meterPct?: number;
  meterTone?: 'fresh' | 'warm' | 'stale';
};

const SEV_ICON: Record<Severity, typeof AlertTriangle> = {
  critical: AlertTriangle,
  warn:     Clock,
  info:     Activity,
};
const SEV_TONE: Record<Severity, string> = {
  critical: 'border-destructive/40 bg-destructive/10 text-destructive',
  warn:     'border-chart-1/40 bg-chart-1/10 text-chart-1',
  info:     'border-border/60 bg-muted/15 text-muted-foreground',
};

function AttentionPanel() {
  const navigate = useNavigate();
  const drillNav = useDrillNav();
  const { data: liveData, isLoading: loadingLive } = useLiveSessions();
  const { data: pendingData } = usePendingDecisions();
  const { data: attentionData } = useAttention();
  // Top error-bearing tool — used to make a generic `errors` system item
  // resolve to a specific tool drill instead of dumping the user on signals.
  const { data: byToolData } = useByTool('today', 8);
  const topErrTool = (byToolData?.items ?? [])
    .filter((t) => t.errors > 0)
    .sort((a, b) => b.errors - a.errors)[0]?.tool_name ?? null;
  // Cache regression + today error-rate signals — migrated from the deleted
  // Signals tab. They can't be expressed as a per-session row (they're
  // workspace-wide), so they ride alongside the system attention items.
  const { data: cacheData } = useCacheInsights('7d');
  const { data: todayData } = useSummary('today');

  const sessions = liveData?.items ?? [];
  const liveCount = sessions.length;
  const pending = pendingData?.items ?? [];
  const sysItems = (attentionData?.items ?? []).filter((a) => a.severity !== 'info');

  const rows = useMemo<AttentionRow[]>(() => {
    const out: AttentionRow[] = [];
    const now = Date.now();
    const sessionById = new Map(sessions.map((s) => [s.session_id, s]));

    // Per-session reasons. One row per attention-worthy session — pick the
    // worst single reason so a session never appears twice in the panel.
    for (const s of sessions) {
      const reason = pickSessionReason(s, pending, now);
      if (!reason) continue;
      out.push(reason);
    }

    // Pending decisions whose session_id isn't currently live (or is null).
    // These still need a human reply — surface them even when the agent
    // process exited.
    for (const d of pending) {
      if (d.session_id && sessionById.has(d.session_id)) continue;
      const ageMs = now - parseTs(d.created_at);
      const { pct, tone } = decisionUrgency(ageMs);
      out.push({
        id: `decision:${d.id}`,
        severity: 'critical',
        reason: `Pending decision · ${formatDuration(ageMs)}`,
        detail: d.prompt ? truncate(d.prompt, 80) : undefined,
        sortMs: parseTs(d.created_at),
        cta: { label: 'Answer', to: `/decision/${d.id}` },
        meterPct: pct,
        meterTone: tone,
      });
    }

    // System-level attention items.
    for (const a of sysItems) {
      out.push({
        id: `sys:${a.kind}:${a.message.slice(0, 40)}`,
        severity: a.severity,
        reason: titleCase(a.kind),
        detail: a.message,
        sortMs: now,  // server items don't carry a timestamp; rank as "just now"
        cta: resolveSystemCta(a, topErrTool),
      });
    }

    // Cache regression — today vs trailing 7d average. Only fires when the
    // gap is meaningful (≥5pp) and today is below target. Migrated from
    // the deleted Signals tab.
    if (cacheData?.summary) {
      const t = cacheData.summary.today_hit_rate;
      const avg = cacheData.summary.overall_hit_rate;
      const target = cacheData.summary.target_hit_rate;
      if (t > 0 && avg > 0 && t < avg - 0.05 && t < target) {
        out.push({
          id: 'sys:cache-regression',
          severity: 'warn',
          reason: `Cache hit ${formatPercent(t)} today`,
          detail: `Down from trailing ${formatPercent(avg)} · target ${formatPercent(target)}. Stable system prompts will recover the rate.`,
          sortMs: now,
          cta: { label: 'Open cache', to: '/context?tab=cache', isHubSwitch: true },
        });
      }
    }

    // Today's error rate — fleet-wide, complementary to per-tool counts.
    // Migrated from the deleted Signals tab.
    if (todayData) {
      const calls = todayData.tool_calls;
      const errs = todayData.errors;
      if (calls > 50 && errs / calls >= 0.1) {
        out.push({
          id: 'sys:error-rate',
          severity: errs / calls >= 0.2 ? 'critical' : 'warn',
          reason: `Error rate ${formatPercent(errs / calls)} today`,
          detail: `${formatCount(errs)} errors across ${formatCount(calls)} tool calls — investigate the offending tools.`,
          sortMs: now,
          cta: topErrTool
            ? { label: `Open ${topErrTool}`, to: `/tool-detail/${encodeURIComponent(topErrTool)}` }
            : { label: 'Open settings', to: '/settings', isHubSwitch: true },
        });
      }
    }

    out.sort((a, b) => {
      const sev = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
      return sev !== 0 ? sev : b.sortMs - a.sortMs;
    });
    return out;
  }, [sessions, pending, sysItems, topErrTool, cacheData, todayData]);

  const visible = rows.slice(0, 10);
  const overflow = Math.max(0, rows.length - visible.length);

  return (
    <Card className="overflow-hidden border-chart-2/40">
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <div className="min-w-0">
            <CardTitle className="flex items-center gap-2 text-sm">
              <span className="relative inline-flex h-2 w-2">
                <span className={cn(
                  'absolute inset-0 rounded-full',
                  liveCount > 0 ? 'animate-ping bg-chart-2' : 'bg-muted-foreground/40',
                )} />
                <span className={cn(
                  'relative inline-flex h-2 w-2 rounded-full',
                  liveCount > 0 ? 'bg-chart-2' : 'bg-muted-foreground/40',
                )} />
              </span>
              Wants your attention
            </CardTitle>
            <CardDescription className="text-xs">
              Live sessions or system items needing action — ranked, capped at 10. Quiet when there's nothing to do.
            </CardDescription>
          </div>
          <div className="num text-[11px] text-muted-foreground">
            <span className="text-base font-semibold text-foreground">
              {formatCount(rows.length)}
            </span>{' '}
            of {formatCountUnit(liveCount, 'live session')}
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-2">
        {loadingLive ? (
          <Skeleton className="h-24 w-full" />
        ) : visible.length === 0 ? (
          <div className="rounded-md border border-border/60 bg-muted/10 px-4 py-6 text-center">
            <p className="text-sm font-medium">No sessions need attention right now.</p>
            <p className="text-xs text-muted-foreground">
              {liveCount === 0
                ? 'No live sessions.'
                : `${formatCountUnit(liveCount, 'session')} running cleanly.`}
            </p>
          </div>
        ) : (
          <ul className="space-y-1.5">
            {visible.map((r) => (
              <AttentionRowItem
                key={r.id}
                row={r}
                onClick={() => {
                  if (r.cta.isHubSwitch) navigate({ to: r.cta.to as never });
                  else drillNav(r.cta.to, r.cta.label);
                }}
              />
            ))}
            {overflow > 0 && (
              <li className="px-1 pt-1 text-[10px] text-muted-foreground">
                + {formatCount(overflow)} more attention {overflow === 1 ? 'item' : 'items'}
              </li>
            )}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function AttentionRowItem({ row, onClick }: { row: AttentionRow; onClick: () => void }) {
  const Icon = SEV_ICON[row.severity];
  const meterBar = row.meterTone === 'fresh' ? 'bg-chart-2'
    : row.meterTone === 'warm' ? 'bg-chart-1'
    : row.meterTone === 'stale' ? 'bg-chart-5'
    : 'bg-muted-foreground/40';
  return (
    <li>
      <button
        type="button"
        data-anchor-id={`attention-${row.id}`}
        onClick={onClick}
        className={cn(
          'group flex w-full min-w-0 items-center gap-3 rounded-md border px-3 py-2 text-left transition-colors hover:bg-muted/30',
          SEV_TONE[row.severity],
        )}
      >
        <Icon className="h-4 w-4 shrink-0" />
        <div className="min-w-0 flex-1">
          <div className="truncate text-xs font-medium text-foreground">{row.reason}</div>
          {row.detail && (
            <div className="truncate text-[11px] text-muted-foreground">{row.detail}</div>
          )}
          {row.meterPct != null && (
            <div className="mt-1.5 h-0.5 w-full overflow-hidden rounded-full bg-muted">
              <div
                className={cn('h-full rounded-full transition-[width]', meterBar)}
                style={{ width: `${row.meterPct}%` }}
                aria-hidden
              />
            </div>
          )}
        </div>
        <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border/40 bg-card/60 px-2 py-1 text-[10px] font-medium text-foreground transition-colors group-hover:border-foreground/40">
          {row.cta.label}
          <ArrowUpRight className="h-3 w-3" />
        </span>
      </button>
    </li>
  );
}

// 30-minute ceiling for the urgency meter — same threshold the deleted
// Decisions tab used. Past 30m a row is fully "stale" on the meter; the
// numeric age in `detail` continues to grow.
const URGENCY_CEILING_MS = 30 * 60 * 1000;

function decisionUrgency(ageMs: number): { pct: number; tone: 'fresh' | 'warm' | 'stale' } {
  const pct = Math.min(100, (ageMs / URGENCY_CEILING_MS) * 100);
  const tone = ageMs < 2 * 60_000 ? 'fresh' : ageMs < 10 * 60_000 ? 'warm' : 'stale';
  return { pct, tone };
}

function pickSessionReason(
  s: LiveSession,
  pending: PendingDecision[],
  now: number,
): AttentionRow | null {
  // Worst-first cascade. A session emits at most one row.
  const decision = pending.find((d) => d.session_id === s.session_id);
  if (decision) {
    const ageMs = now - parseTs(decision.created_at);
    const { pct, tone } = decisionUrgency(ageMs);
    return {
      id: `sess:${s.session_id}:decision`,
      severity: 'critical',
      reason: `${s.project ?? 'session'} · decision waiting · ${formatDuration(ageMs)}`,
      detail: decision.prompt ? truncate(decision.prompt, 80) : 'Awaiting your reply',
      sortMs: parseTs(decision.created_at),
      cta: { label: 'Answer', to: `/decision/${decision.id}` },
      meterPct: pct,
      meterTone: tone,
    };
  }
  if (s.context_fill_pct != null && s.context_fill_pct >= CTX_FILL_THRESHOLD) {
    return {
      id: `sess:${s.session_id}:ctx`,
      severity: 'warn',
      reason: `${s.project ?? 'session'} · context near full`,
      detail: `${formatPercent(s.context_fill_pct)} of window · ${formatTokens(s.current_input_tokens ?? 0)} in flight`,
      sortMs: parseTs(s.last_activity),
      cta: { label: 'Open session', to: `/session/${s.session_id}` },
    };
  }
  const lastMs = parseTs(s.last_activity);
  const idleMs = now - lastMs;
  if (idleMs > STALL_THRESHOLD_MS && s.tools_recent === 0) {
    // Stall meter — start filling once past the threshold, full at +25 min.
    const stallExtraMs = idleMs - STALL_THRESHOLD_MS;
    const { pct, tone } = decisionUrgency(stallExtraMs);
    return {
      id: `sess:${s.session_id}:stall`,
      severity: 'info',
      reason: `${s.project ?? 'session'} · stalled`,
      detail: `last tool ${formatRelativeTime(s.last_activity)} · ${formatDuration(idleMs)} idle`,
      sortMs: lastMs,
      cta: { label: 'Open session', to: `/session/${s.session_id}` },
      meterPct: pct,
      meterTone: tone,
    };
  }
  return null;
}

function resolveSystemCta(
  item: AttentionItem,
  topErrTool: string | null,
): AttentionRow['cta'] {
  if (item.kind === 'errors' && topErrTool) {
    return { label: `Open ${topErrTool}`, to: `/tool-detail/${encodeURIComponent(topErrTool)}` };
  }
  if (item.kind === 'stale') {
    return { label: 'Open settings', to: '/settings', isHubSwitch: true };
  }
  // No specific drill — the AttentionPanel itself is already the
  // canonical surface for these system items, so don't synthesise a CTA
  // that just points back at the panel the user is currently reading.
  return { label: 'Open settings', to: '/settings', isHubSwitch: true };
}

function parseTs(iso: string | null | undefined): number {
  if (!iso) return 0;
  const t = new Date(iso).getTime();
  return Number.isFinite(t) ? t : 0;
}
function truncate(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}
function titleCase(s: string): string {
  if (!s) return s;
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// ─── Live session pulse cards ──────────────────────────────────────────────
//
// These add three dimensions LiveSessionCard doesn't show on the Today hub:
//   1. Elapsed runtime since `started_at`.
//   2. The literal sequence of recent tool calls as a "tape" strip.
//   3. Cwd path (full short form) and model tier badge.
// Sessions are tiles, not rows — visual paradigm shift from the Today card.

function LiveSessionPulse() {
  const drillNav = useDrillNav();
  const { data, isLoading } = useLiveSessions();
  const sessions = data?.items ?? [];

  if (isLoading) {
    return (
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Live sessions</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 md:grid-cols-2">
          <Skeleton className="h-32 w-full" />
          <Skeleton className="h-32 w-full" />
        </CardContent>
      </Card>
    );
  }

  if (sessions.length === 0) {
    return (
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-sm">
            <Radio className="h-4 w-4 text-muted-foreground" />
            No sessions running
          </CardTitle>
          <CardDescription className="text-xs">
            Start a session in any project. The strip above will pulse the moment a tool fires.
          </CardDescription>
        </CardHeader>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-baseline justify-between gap-3">
          <div>
            <CardTitle className="flex items-center gap-2 text-sm">
              <Activity className="h-4 w-4 text-chart-2" />
              {formatCountUnit(sessions.length, 'session')} live
            </CardTitle>
            <CardDescription className="text-xs">
              Click any tile to open the session detail · refreshes 5s
            </CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {sessions.map((s) => (
          <PulseTile
            key={s.session_id}
            s={s}
            onClick={() =>
              drillNav(
                `/session/${s.session_id}`,
                `Session · ${s.project ?? s.session_id.slice(0, 6)}`,
              )
            }
          />
        ))}
      </CardContent>
    </Card>
  );
}

function PulseTile({ s, onClick }: { s: LiveSession; onClick: () => void }) {
  const elapsed = s.started_at
    ? Date.now() - new Date(s.started_at).getTime()
    : null;
  const sinceLast = Date.now() - new Date(s.last_activity).getTime();
  // Idle = no tool fired in last 90s. Live = under 10s.
  const isIdle = sinceLast > 90_000;
  const isHot  = sinceLast < 10_000;

  return (
    <button
      type="button"
      data-anchor-id={`live-pulse-${s.session_id}`}
      onClick={onClick}
      className={cn(
        'group flex flex-col gap-3 rounded-md border bg-card px-4 py-3 text-left transition-all',
        'hover:border-chart-2/60 hover:bg-accent/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        isHot ? 'border-chart-2/50' : isIdle ? 'border-border' : 'border-border',
      )}
    >
      {/* row 1 — pulse, project, model */}
      <div className="flex items-center gap-2">
        <span className="relative inline-flex h-2 w-2 shrink-0">
          {isHot && (
            <span className="absolute inset-0 animate-ping rounded-full bg-chart-2/70" aria-hidden />
          )}
          <span className={cn(
            'relative inline-flex h-2 w-2 rounded-full',
            isHot ? 'bg-chart-2' : isIdle ? 'bg-muted-foreground/50' : 'bg-chart-2/70',
          )} aria-hidden />
        </span>
        <span className="truncate text-sm font-medium">
          {s.project ?? s.session_id.slice(0, 8)}
        </span>
        {s.model && (
          <Badge variant="outline" className="ml-auto font-mono text-[10px]">
            {s.model.replace('claude-', '')}
          </Badge>
        )}
      </div>

      {/* row 2 — cwd */}
      <div className="num flex items-center gap-1.5 text-[11px] text-muted-foreground">
        <Folder className="h-3 w-3 shrink-0" />
        <span className="truncate">{shortCwd(s.cwd) || '—'}</span>
      </div>

      {/* row 3 — three stat micro-tiles: elapsed / last / context */}
      <div className="grid grid-cols-3 gap-2 text-[10px]">
        <Stat
          icon={<Clock className="h-3 w-3" />}
          label="elapsed"
          value={elapsed != null ? formatDuration(elapsed) : '—'}
        />
        <Stat
          icon={<Activity className="h-3 w-3" />}
          label="last call"
          value={formatRelativeTime(s.last_activity)}
          tone={isHot ? 'chart-2' : isIdle ? 'muted' : undefined}
        />
        <ContextStat
          pct={s.context_fill_pct}
          current={s.current_input_tokens}
          max={s.max_context_tokens}
        />
      </div>

      {/* row 4 — tool tape: most recent tool sequence */}
      <ToolTape last={s.last_tool} count={s.tools_recent} />
    </button>
  );
}

function Stat({
  icon, label, value, tone,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  tone?: 'chart-2' | 'muted';
}) {
  return (
    <div className="flex flex-col gap-0.5 rounded border bg-muted/20 px-2 py-1.5">
      <span className="flex items-center gap-1 text-[9px] uppercase tracking-wider text-muted-foreground">
        {icon}
        {label}
      </span>
      <span className={cn(
        'num text-[11px] font-semibold',
        tone === 'chart-2' && 'text-chart-2',
        tone === 'muted' && 'text-muted-foreground',
      )}>
        {value}
      </span>
    </div>
  );
}

function ContextStat({
  pct, current, max,
}: {
  pct: number | null;
  current: number | null;
  max: number;
}) {
  if (pct == null || current == null) {
    return (
      <div className="flex flex-col gap-0.5 rounded border bg-muted/20 px-2 py-1.5">
        <span className="text-[9px] uppercase tracking-wider text-muted-foreground">context</span>
        <span className="num text-[11px] font-semibold text-muted-foreground">—</span>
      </div>
    );
  }
  const tier = pct < 50 ? 'safe' : pct < 80 ? 'warm' : pct < 95 ? 'warn' : 'critical';
  const Icon = tier === 'safe' ? BatteryFull
    : tier === 'warm' ? BatteryMedium
      : tier === 'warn' ? BatteryLow
        : BatteryWarning;
  const toneClass = {
    safe:     'text-chart-2',
    warm:     'text-chart-1',
    warn:     'text-chart-5',
    critical: 'text-destructive',
  }[tier];
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div className="flex cursor-help flex-col gap-0.5 rounded border bg-muted/20 px-2 py-1.5">
          <span className="flex items-center gap-1 text-[9px] uppercase tracking-wider text-muted-foreground">
            <Icon className="h-3 w-3" />
            context
          </span>
          <span className={cn('num text-[11px] font-semibold', toneClass)}>
            {formatPercentRaw(pct)}
          </span>
        </div>
      </TooltipTrigger>
      <TooltipContent side="top" className="space-y-0.5 text-[11px]">
        <div className="font-medium">Context window fill</div>
        <div className="num text-muted-foreground">
          {formatTokens(current)} of {formatTokens(max)} input tokens
        </div>
      </TooltipContent>
    </Tooltip>
  );
}

function ToolTape({ last, count }: { last: string | null; count: number }) {
  // The /api/sessions/live endpoint returns last_tool + tools_recent only.
  // Visual: a row of N small pills (capped at 8) representing recent tool
  // calls, with the last one highlighted. This isn't real per-call history
  // but it expresses "rate" without re-using a sparkline.
  const visible = Math.min(count, 8);
  const overflow = Math.max(count - 8, 0);
  return (
    <div className="flex items-center gap-1 border-t border-border/60 pt-2.5">
      <Terminal className="h-3 w-3 shrink-0 text-muted-foreground" />
      <div className="flex flex-1 items-center gap-0.5 overflow-hidden">
        {Array.from({ length: visible }).map((_, i) => {
          const isLast = i === visible - 1;
          return (
            <span
              key={i}
              aria-hidden
              className={cn(
                'h-1.5 rounded-full',
                isLast ? 'w-3 bg-chart-2' : 'w-1.5 bg-chart-2/40',
              )}
            />
          );
        })}
        {overflow > 0 && (
          <span className="num ml-1 text-[10px] text-muted-foreground">
            +{overflow}
          </span>
        )}
        {visible === 0 && (
          <span className="num text-[10px] text-muted-foreground">no calls in last minute</span>
        )}
      </div>
      <span className="num inline-flex items-center gap-1 truncate text-[10px] text-muted-foreground">
        <Cpu className="h-3 w-3" />
        {last ?? '—'}
      </span>
    </div>
  );
}
