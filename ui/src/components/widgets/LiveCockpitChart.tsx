import { useMemo, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Activity, AlertOctagon, AlertTriangle, CheckCircle2, ChevronRight,
  HelpCircle, Hourglass, RefreshCw,
} from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { ChartLegend } from '@/components/charts/ChartLegend';
import { StatBox, type StatTone } from '@/components/widgets/StatBox';
import {
  useCockpitBaseline,
  useHealth,
  useLiveSessions,
  useNowPulse,
  usePersonalEnvelope,
  useLiveSessionsRolling,
} from '@/hooks/useApi';
import { api } from '@/lib/api';
import { useManifest } from '@/lib/runtime';
import { recommend, severityTone, type CockpitAlert } from '@/lib/cockpit-recommend';
import { openFixSheet } from '@/lib/fix-sheet-store';
import { cn } from '@/lib/utils';
import { formatCount, shortCwd } from '@/lib/format';
import type { LiveRollingResponse, LiveSession, PersonalEnvelopeResponse } from '@/lib/api';

// Per-session colour palette. Reserved hues (do NOT collide):
//   chart-2 (160° green) — envelope band + P50 line
//   chart-3 ( 30° orange)— P25 floor (dotted)
//   chart-5 (340° pink)  — now-dot pulse
// Sessions get hues spaced ≥60° from each other AND from reserved tokens.
// Lightness pushed up (≥58%) so lines pop on dark backgrounds; saturation
// high (≥75%) so colours don't read as muted.
const SESSION_PALETTE = [
  { stroke: 'hsl(220 85% 62%)',  label: 'azure'     }, // session 1 — bright blue
  { stroke: 'hsl(285 80% 70%)',  label: 'violet'    }, // session 2 — bright purple
  { stroke: 'hsl(180 85% 58%)',  label: 'turquoise' }, // session 3 — cyan/teal
  { stroke: 'hsl( 50 95% 62%)',  label: 'gold'      }, // session 4 — gold/yellow
] as const;
const MAX_LIVE_LINES = SESSION_PALETTE.length;

/** Live cockpit — judges THIS session against YOUR personal envelope.
 *
 *  Distinct from /context/decay (the retrospective workshop chart) in three
 *  axiom-level ways: (1) y-axis is anchored to *global* median latency, not
 *  a per-session bucket-0 baseline — so the curve doesn't have to start at
 *  1.00 by construction; (2) the envelope is recency-weighted P25/P50/P75,
 *  so workflow drift gets absorbed automatically; (3) the live line is the
 *  *current* session, so the predictor is YOU vs YOU, not you vs a cohort. */
export function LiveCockpitChart() {
  const { data: liveData, isLoading: liveLoading } = useLiveSessions();
  const allSessions: LiveSession[] = liveData?.items ?? [];

  // Cap the chart at MAX_LIVE_LINES sessions (palette + readability ceiling).
  // The order of liveData.items reflects most-recent-activity first per the
  // /api/sessions/live contract — we keep that, so the freshest sessions win
  // visualisation slots and overflow becomes a "+N more" chip.
  const visibleSessions = allSessions.slice(0, MAX_LIVE_LINES);
  const overflowCount = Math.max(0, allSessions.length - visibleSessions.length);
  const sessionIds = visibleSessions.map((s) => s.session_id);

  const { data: envelope, isLoading: envLoading } = usePersonalEnvelope('30d');
  const rollingResults = useLiveSessionsRolling(sessionIds);

  const isLoading = liveLoading || envLoading
    || (sessionIds.length > 0 && rollingResults.some((r) => r.isLoading));

  if (isLoading) {
    return (
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Live cockpit</CardTitle>
        </CardHeader>
        <CardContent>
          <Skeleton className="h-56 w-full" />
        </CardContent>
      </Card>
    );
  }

  if (visibleSessions.length === 0) {
    return <NoSessionCard envelope={envelope} />;
  }

  // Pair each session with its rolling response (filter out failed fetches).
  // `isActive` = a tool call landed in the last IDLE_THRESHOLD_MS. Sessions
  // outside that window are still shown (the user opened them and might
  // resume), but the chart greys them out: dimmed line, no head-dot pulse,
  // no now-marker. Without this, three open-but-stalled sessions all
  // simulate "live activity" and the cockpit lies.
  const now = Date.now();
  const liveLines: LiveLine[] = visibleSessions
    .map((s, i): LiveLine | null => {
      const rolling = rollingResults[i].data;
      if (!rolling) return null;
      const lastTs = s.last_activity ? new Date(s.last_activity).getTime() : 0;
      const idleMs = lastTs > 0 ? Math.max(0, now - lastTs) : Infinity;
      const isActive = idleMs < IDLE_THRESHOLD_MS;
      return {
        id: s.session_id,
        label: s.project ?? shortCwd(s.cwd) ?? s.session_id.slice(0, 8),
        rolling,
        color: SESSION_PALETTE[i].stroke,
        isActive,
        idleMs,
      };
    })
    .filter((x: LiveLine | null): x is LiveLine => x != null);

  if (liveLines.length === 0) {
    return <NoSessionCard envelope={envelope} />;
  }

  return (
    <CockpitInner
      envelope={envelope ?? null}
      lines={liveLines}
      overflowCount={overflowCount}
      sessions={visibleSessions}
    />
  );
}

export type LiveLine = {
  id: string;
  label: string;
  rolling: LiveRollingResponse;
  color: string;
  isActive: boolean;  // tool call within IDLE_THRESHOLD_MS
  idleMs: number;     // ms since last tool call (Infinity if never)
};

// 60 seconds: any longer and the user has stopped working; pulsing the head
// dot at that point would lie about activity.
const IDLE_THRESHOLD_MS = 60_000;

// ─── No-session state ─────────────────────────────────────────────────────
//
// We still surface the envelope when no session is live — it's useful in
// itself ("here's how I usually decay") and previews what a live run would
// look like overlaid.

/** Minimum sessions before P25/P50/P75 split apart meaningfully. With one
 *  session the three percentiles all collapse to that session's value, so
 *  the chart renders as a single overlapping line — looks broken even
 *  though the math is correct. We gate the envelope render on this and
 *  show an explicit "1 of 2 sessions" empty state until the user has
 *  enough data for a real spread. */
const MIN_SESSIONS_FOR_ENVELOPE = 2;

function NoSessionCard({ envelope }: { envelope: PersonalEnvelopeResponse | undefined }) {
  const { manifest } = useManifest();
  const agentPronoun = manifest?.vocab.agent_pronoun ?? 'agent';
  const runtimeBrand = manifest?.vocab.runtime_brand ?? 'this runtime';
  const sessionsUsed = envelope?.sessions_used ?? 0;
  const window = envelope?.window ?? 50;
  const positionsReady = !!(envelope && envelope.positions.length > 0);
  const enoughSessions = sessionsUsed >= MIN_SESSIONS_FOR_ENVELOPE;

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-sm">
          <Activity className="h-3.5 w-3.5 text-chart-2" />
          Live cockpit · Pace vs your personal envelope
        </CardTitle>
        <CardDescription className="text-xs">
          No live session — the envelope below is your personal P25 / P50 / P75
          rolling-{window} Pace over the last{' '}
          {sessionsUsed} sessions. Start a {agentPronoun} session to see
          its rolling line draw against this band.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {positionsReady && enoughSessions ? (
          <Svg envelope={envelope!} lines={[]} focusedId={null} baselineMs={envelope!.baseline_latency_ms} />
        ) : positionsReady && !enoughSessions ? (
          // Single-session degenerate case: P25 = P50 = P75 because there's
          // only one sample to compute percentiles from. Rather than
          // rendering three identical overlapping lines (looks broken),
          // explain what's missing.
          <div className="rounded-md border border-dashed border-border/60 px-4 py-6 text-center text-xs text-muted-foreground">
            <div className="font-medium text-foreground">
              {sessionsUsed} of {MIN_SESSIONS_FOR_ENVELOPE} {runtimeBrand} sessions ready
            </div>
            <div className="mt-1">
              The envelope splits into P25 / P50 / P75 once you have at least{' '}
              {MIN_SESSIONS_FOR_ENVELOPE} sessions with {window}+ tool calls each.
              With a single session the three percentiles collapse to one line.
            </div>
          </div>
        ) : (
          <div className="rounded-md border border-dashed border-border/60 px-3 py-6 text-center text-xs text-muted-foreground">
            Not enough history yet — at least one {runtimeBrand} session with{' '}
            {window}+ tool calls is needed to build your envelope.
          </div>
        )}
        <Legend lines={[]} />
      </CardContent>
    </Card>
  );
}

// ─── Active-session card ──────────────────────────────────────────────────

function CockpitInner({
  envelope, lines, overflowCount, sessions,
}: {
  envelope: PersonalEnvelopeResponse | null;
  lines: LiveLine[];
  overflowCount: number;
  sessions: LiveSession[];
}) {
  // Focus state — which session drives the StatBox + insight + scrubber tone.
  // Defaults to the first (most recent activity) but is user-selectable.
  const [focusedId, setFocusedId] = useState<string>(lines[0].id);
  const focused = lines.find((l) => l.id === focusedId) ?? lines[0];
  const focusedSession = sessions.find((s) => s.session_id === focused.id) ?? null;

  const judged = useMemo(() => judge(envelope, focused.rolling), [envelope, focused.rolling]);
  const tone = toneFor(judged.zone);

  // Per-session zone judgements for the chip strip — each chip carries its
  // own dot/tone so the user sees ALL sessions' status at a glance.
  const lineZones = useMemo(
    () => lines.map((l) => ({ ...l, judged: judge(envelope, l.rolling) })),
    [lines, envelope],
  );

  return (
    <Card id="live-cockpit" className={cn('overflow-hidden scroll-mt-4', borderFor(judged.zone))}>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <CardTitle className="flex items-center gap-2 text-sm">
              <ZoneIcon zone={judged.zone} />
              Live cockpit
              <Tooltip>
                <TooltipTrigger asChild>
                  <HelpCircle className="h-3 w-3 cursor-help text-muted-foreground/60" />
                </TooltipTrigger>
                <TooltipContent side="bottom" className="max-w-sm space-y-1.5 text-[11px]">
                  <div className="font-medium">What this measures (and what it doesn't)</div>
                  <div className="text-muted-foreground">
                    The y-axis is <strong className="text-foreground">Speed Index</strong> —
                    a rolling-{focused.rolling.window} ratio of "your tool-call latency" to
                    "your typical tool-call latency over 30d", with errors zeroing out
                    the window. <strong className="text-foreground">It captures speed
                    and errors only.</strong> It does NOT capture quality of LLM output,
                    token spend, or context-window fill. Use the alert callout above the
                    chart for those signals — speed alone isn't the same as money saved.
                  </div>
                  <div className="font-medium pt-1">What the bands mean</div>
                  <div className="text-muted-foreground">
                    Each line is a percentile of YOUR past Speed Index at the same
                    call-position:
                  </div>
                  <ul className="space-y-1 text-muted-foreground">
                    <li>
                      <strong className="text-chart-2">P75 ceiling</strong> — 3 of every
                      4 past sessions sat <em>below</em> this line. Reaching above it
                      means you're in your <strong className="text-foreground">top 25%</strong>.
                    </li>
                    <li>
                      <strong className="text-chart-2">P50 typical</strong> — your median
                      run. Half your past sat below, half above.
                    </li>
                    <li>
                      <strong className="text-chart-3">P25 floor</strong> — only 1 of every
                      4 past sessions sat below this line. Falling under it puts you
                      in your <strong className="text-foreground">bottom 25%</strong>.
                    </li>
                  </ul>
                  <div className="font-medium pt-1">How to read your live position</div>
                  <ul className="space-y-0.5 text-muted-foreground">
                    <li>≥ P75 → top quartile (better than 3 of 4 past runs)</li>
                    <li>P50 to P75 → above median, not yet top quartile</li>
                    <li>P25 to P50 → below median, still above floor</li>
                    <li>&lt; P25 → bottom quartile (worse than 3 of 4 past runs)</li>
                  </ul>
                  <div className="text-muted-foreground pt-1">
                    Each session is one coloured line. Click a chip below to
                    focus a session in the StatBox + insight footer; other
                    sessions stay drawn for comparison.
                  </div>
                </TooltipContent>
              </Tooltip>
            </CardTitle>
            <CardDescription className="flex items-center gap-2 text-xs">
              <span className="num">
                {lines.length} live session{lines.length === 1 ? '' : 's'}
                {overflowCount > 0 && <> · +{overflowCount} more not charted</>}
                {' · '}envelope from {envelope?.sessions_used ?? 0} past sessions
              </span>
              <SyncFreshness />
            </CardDescription>
          </div>
          <CockpitStat
            warming={focused.rolling.warming_up}
            currentEff={focused.rolling.current_eff}
            judged={judged}
            tone={tone}
          />
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        <SmartAlert
          focused={focused}
          judged={judged}
          contextFillPct={focusedSession?.context_fill_pct ?? null}
          model={focusedSession?.model ?? null}
        />
        <SessionChips lines={lineZones} focusedId={focusedId} onFocus={setFocusedId} />
        <Svg envelope={envelope} lines={lines} focusedId={focusedId}
          baselineMs={envelope?.baseline_latency_ms ?? focused.rolling.baseline_latency_ms} />
        <Legend lines={lines} />
      </CardContent>
    </Card>
  );
}

// ─── Smart alert (inline, in-card) ───────────────────────────────────────
//
// Recommendation banner above the chart. Uses the shared `recommend()` so
// the inline alert and the global side-fly-in alert deliver the same
// headline + primary action — the inline version exposes all CTAs (you're
// in the cockpit, ready to act) while the global version exposes a single
// "Open cockpit" CTA (action belongs in the cockpit context).

function SmartAlert({
  focused, judged, contextFillPct, model,
}: {
  focused: LiveLine;
  judged: Judgement;
  contextFillPct: number | null;
  model: string | null;
}) {
  const { data: pulse } = useNowPulse({
    sessionId: focused.id,
    model,
  });
  const { data: baseline } = useCockpitBaseline('30d', model);
  const alert = useMemo(() => recommend({
    sessionLabel: focused.label,
    isActive: focused.isActive,
    zone: judged.zone,
    callsBelowFloor: judged.consecutiveBelowP25,
    p25: judged.p25,
    p50: judged.p50,
    p75: judged.p75,
    currentEff: focused.rolling.current_eff,
    currentCallPosition: focused.rolling.current_pos,
    contextFillPct,
    baseline: baseline ? {
      loop_lengths: baseline.loop_lengths,
      session_lengths: baseline.session_lengths,
      per_tool_latency: baseline.per_tool_latency,
      sample_size: baseline.sample_size,
    } : undefined,
    risk: pulse?.risk ?? {},
  }), [focused, judged, contextFillPct, pulse]);

  if (alert) return <AlertCard alert={alert} sessionId={focused.id} />;

  // No alert from recommend() — render a slim factual state line instead.
  // This keeps the top of the cockpit as the single source of truth: when
  // there's nothing to act on, you still see WHERE you are. The bottom-of-
  // chart Insight footer used to do this — we removed it to stop the
  // repetition the user pointed out.
  return <SlimStateLine focused={focused} judged={judged} />;
}

function SlimStateLine({
  focused, judged,
}: {
  focused: LiveLine;
  judged: Judgement;
}) {
  // Healthy / warming / no-envelope states only get here. Render a single
  // line that names the zone + cites the actual numbers, with a tone-tinted
  // border that matches what's on the chart.
  if (judged.zone === 'warming' || judged.zone === 'no-envelope') {
    return (
      <div className="rounded-md border border-border/60 bg-muted/15 px-3 py-1.5 text-[11.5px] text-muted-foreground">
        <span className="font-medium text-foreground">{focused.label}</span>
        {' · '}
        {judged.zone === 'warming'
          ? <>warming up · {focused.rolling.calls_until_warm} more calls until score lands</>
          : <>building envelope — need a past session with {focused.rolling.window}+ tool calls</>}
      </div>
    );
  }

  const eff = focused.rolling.current_eff ?? 0;
  const p25 = judged.p25 ?? 0;
  const p50 = judged.p50 ?? 0;
  const p75 = judged.p75 ?? 0;

  if (judged.zone === 'top-quartile') {
    return (
      <div className="rounded-md border border-chart-2/45 bg-chart-2/5 px-3 py-1.5 text-[11.5px]">
        <span className="font-medium text-foreground">{focused.label}</span>
        <span className="text-muted-foreground"> · top quartile · </span>
        <span className="num font-semibold text-chart-2">{eff.toFixed(2)}</span>
        <span className="text-muted-foreground"> ≥ P75 (<span className="num">{p75.toFixed(2)}</span>) — faster than 3 of 4 past runs at this depth.</span>
      </div>
    );
  }
  if (judged.zone === 'above-typical') {
    return (
      <div className="rounded-md border border-chart-2/30 bg-chart-2/5 px-3 py-1.5 text-[11.5px]">
        <span className="font-medium text-foreground">{focused.label}</span>
        <span className="text-muted-foreground"> · above your median · </span>
        <span className="num font-semibold text-chart-2/85">{eff.toFixed(2)}</span>
        <span className="text-muted-foreground"> between P50 (<span className="num">{p50.toFixed(2)}</span>) and P75 (<span className="num">{p75.toFixed(2)}</span>).</span>
      </div>
    );
  }
  // below-typical or any other zone that recommend() didn't surface
  return (
    <div className="rounded-md border border-border/60 bg-muted/15 px-3 py-1.5 text-[11.5px] text-muted-foreground">
      <span className="font-medium text-foreground">{focused.label}</span>
      {' · '}
      <span className="num font-semibold text-foreground">{eff.toFixed(2)}</span>
      {' '}vs P25 <span className="num">{p25.toFixed(2)}</span>{' '}/ P50 <span className="num">{p50.toFixed(2)}</span>{' '}/ P75 <span className="num">{p75.toFixed(2)}</span>
    </div>
  );
}

function AlertCard({ alert, sessionId }: { alert: CockpitAlert; sessionId: string }) {
  const tone = severityTone(alert.severity);
  const Icon = alert.severity === 'critical' ? AlertOctagon
             : alert.severity === 'warn'     ? AlertTriangle
             : Activity;
  // Brief title-only card. Fix opens the AppShell-scoped sheet via the
  // global store — so the sheet survives alert churn (polling-driven
  // re-renders of this component no longer destroy the sheet mid-read).
  return (
    <div className={cn(
      'rounded-md border px-3 py-2.5 text-[12px]',
      tone.border, tone.bg,
    )}>
      <div className="flex items-center gap-2">
        <Icon className={cn('h-4 w-4 shrink-0', tone.text)} />
        <div className="min-w-0 flex-1 truncate font-semibold text-foreground leading-tight">
          {alert.title}
        </div>
        <button
          type="button"
          onClick={() => openFixSheet(alert, sessionId)}
          className={cn(
            'inline-flex shrink-0 items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors',
            alert.severity === 'critical' ? 'border-destructive bg-destructive text-destructive-foreground hover:bg-destructive/90'
            : alert.severity === 'warn'   ? 'border-chart-1 bg-chart-1 text-foreground hover:bg-chart-1/90'
            : 'border-foreground/40 bg-popover text-foreground hover:bg-muted',
          )}
        >
          <span>Fix</span>
          <ChevronRight className="h-3 w-3" />
        </button>
      </div>
    </div>
  );
}

function ActionButtonInline({
  action, primary, tone, sessionId,
}: {
  action: AlertAction;
  primary: boolean;
  tone: 'critical' | 'warn' | 'info';
  sessionId: string;
}) {
  const [pending, setPending] = useState(false);
  const [done, setDone] = useState<string | null>(null);

  async function onClick() {
    setPending(true);
    try {
      const result = await runAction(action.kind, { sessionId });
      if (result) setDone(result);
      setTimeout(() => setDone(null), 2400);
    } finally {
      setPending(false);
    }
  }

  return (
    <button
      type="button"
      onClick={onClick}
      disabled={pending}
      title={action.hint}
      className={cn(
        'inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] transition-colors',
        primary
          ? tone === 'critical' ? 'border-destructive bg-destructive text-destructive-foreground hover:bg-destructive/90'
          : tone === 'warn'     ? 'border-chart-1 bg-chart-1 text-foreground hover:bg-chart-1/90'
          : 'border-foreground/40 bg-popover text-foreground hover:bg-muted'
          : 'border-border/60 bg-popover/60 text-muted-foreground hover:border-border hover:text-foreground',
        pending && 'opacity-50',
      )}
    >
      {actionIcon(action.kind)}
      <span>{done ?? action.label}</span>
    </button>
  );
}

function actionIcon(kind: AlertAction['kind']): React.ReactNode {
  switch (kind) {
    case 'compact':         return <Copy className="h-3 w-3" />;
    case 'fresh-session':   return <PlayCircle className="h-3 w-3" />;
    case 'view-decay':      return <Eye className="h-3 w-3" />;
    case 'review-errors':   return <AlertTriangle className="h-3 w-3" />;
    case 'pause-session':   return <PauseOctagon className="h-3 w-3" />;
    case 'set-alert-hook':  return <RefreshCw className="h-3 w-3" />;
    case 'open-cockpit':    return <ChevronRight className="h-3 w-3" />;
  }
}

// Side-effect dispatch. Most actions still need backend wiring; for now
// we stub the most useful one (`compact` → clipboard) + return a "done"
// label to confirm. The remaining navigations will be wired through
// router.navigate or window.open in the global banner.
async function runAction(kind: AlertAction['kind']): Promise<string | null> {
  if (kind === 'compact') {
    try {
      await navigator.clipboard.writeText('/compact');
      return 'copied · paste into session';
    } catch {
      return 'copy /compact manually';
    }
  }
  if (kind === 'view-decay') {
    window.location.href = '/context?tab=degradation';
    return null;
  }
  if (kind === 'review-errors') {
    window.location.href = '/activity?tab=errors';
    return null;
  }
  if (kind === 'open-cockpit') {
    window.location.href = '/live?tab=now';
    return null;
  }
  if (kind === 'set-alert-hook') {
    // Honest: not yet wired end-to-end. The /api/actions/add-hook endpoint
    // exists but doesn't dedupe — clicking this multiple times would
    // create duplicate hooks in ~/.claude/settings.json. Until idempotency
    // lands, surface this as "not yet implemented" rather than fake-success.
    return 'not yet implemented';
  }
  if (kind === 'fresh-session') {
    return 'open new claude session in cwd';
  }
  if (kind === 'pause-session') {
    return 'press Esc in the session terminal';
  }
  return null;
}

// Per-session chip strip. Each chip = a session, with zone dot + label +
// current call-count. Click switches focus. The chip's left edge gets the
// session's exact stroke colour so chip↔line correspondence is unambiguous.
function SessionChips({
  lines, focusedId, onFocus,
}: {
  lines: (LiveLine & { judged: Judgement })[];
  focusedId: string;
  onFocus: (id: string) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {lines.map((l) => {
        const isFocus = l.id === focusedId;
        const t = toneFor(l.judged.zone);
        return (
          <button
            key={l.id}
            type="button"
            onClick={() => onFocus(l.id)}
            className={cn(
              'group relative flex items-center gap-2 rounded-full border px-2.5 py-1 text-[11px] transition-all',
              isFocus
                ? 'border-foreground/40 bg-popover text-foreground shadow-sm'
                : 'border-border/50 bg-muted/20 text-muted-foreground hover:border-border hover:text-foreground',
              !l.isActive && 'opacity-55',
            )}
            aria-pressed={isFocus}
          >
            {/* Coloured dot — solid + soft halo when active, hollow ring + no
                halo when idle, so a glance separates "live" from "open but
                stalled". */}
            {l.isActive ? (
              <span
                aria-hidden
                className="block h-2.5 w-2.5 rounded-full"
                style={{ backgroundColor: l.color, boxShadow: isFocus ? `0 0 0 2px ${l.color}33` : undefined }}
              />
            ) : (
              <span
                aria-hidden
                className="block h-2.5 w-2.5 rounded-full border"
                style={{ borderColor: l.color, opacity: 0.6 }}
              />
            )}
            <span className="max-w-[200px] truncate font-medium">{l.label}</span>
            <span className="num text-[10px] text-muted-foreground">
              {formatCount(l.rolling.current_pos)}
            </span>
            {l.isActive ? (
              <ZoneDot tone={t} />
            ) : (
              <span className="num text-[10px] text-muted-foreground">
                idle {formatIdle(l.idleMs)}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

function formatIdle(ms: number): string {
  if (!isFinite(ms)) return 'no calls yet';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

// Small "synced Ns ago — refresh" pill. Closes the sync-latency feedback
// gap: when a brand-new session starts, the user might wait up to one sync
// interval (10s by default) before its tool_calls land in the DB and show
// up as a chart line. The pill makes that delay visible and gives the user
// a manual hammer to force a sync immediately.
function SyncFreshness() {
  const { data: health } = useHealth();
  const qc = useQueryClient();
  const lastAt = health?.last_sync?.at ?? null;
  const [, force] = useState(0);
  // Tick every 5s so "Ns ago" stays accurate without spamming.
  useMemo(() => {
    const id = setInterval(() => force((n) => n + 1), 5000);
    return () => clearInterval(id);
  }, []);

  const ageSec = useMemo(() => {
    if (!lastAt) return null;
    const t = new Date(lastAt).getTime();
    return Math.max(0, Math.round((Date.now() - t) / 1000));
  }, [lastAt]);

  const sync = useMutation({
    mutationFn: () => api.syncNow(),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['health'] });
      qc.invalidateQueries({ queryKey: ['live-sessions'] });
      qc.invalidateQueries({ queryKey: ['live-session-rolling'] });
      qc.invalidateQueries({ queryKey: ['personal-envelope'] });
    },
  });

  const ageLabel = ageSec == null ? '—'
    : ageSec < 60 ? `${ageSec}s ago`
    : `${Math.floor(ageSec / 60)}m ${ageSec % 60}s ago`;
  const stale = ageSec != null && ageSec > 30;

  return (
    <button
      type="button"
      onClick={() => sync.mutate()}
      disabled={sync.isPending}
      title="Force JSONL→DB sync now"
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] transition-colors',
        stale
          ? 'border-chart-1/50 bg-chart-1/10 text-chart-1 hover:bg-chart-1/15'
          : 'border-border/60 bg-muted/30 text-muted-foreground hover:bg-muted/50',
        sync.isPending && 'opacity-60',
      )}
    >
      <RefreshCw className={cn('h-3 w-3', sync.isPending && 'animate-spin')} />
      <span className="num">synced {ageLabel}</span>
      {stale && <span className="text-[9px] uppercase tracking-wider">refresh</span>}
    </button>
  );
}

function ZoneDot({ tone }: { tone: StatTone }) {
  const cls =
    tone === 'positive'    ? 'bg-chart-2' :
    tone === 'warn'        ? 'bg-chart-1' :
    tone === 'destructive' ? 'bg-destructive' :
    'bg-muted-foreground/50';
  return <span aria-hidden className={cn('h-1.5 w-1.5 rounded-full', cls)} />;
}

// ─── Header stat ───────────────────────────────────────────────────────────

function CockpitStat({
  warming, currentEff, judged, tone,
}: {
  warming: boolean;
  currentEff: number | null;
  judged: Judgement;
  tone: StatTone;
}) {
  if (warming) {
    return (
      <StatBox
        kicker="warming up"
        value={`${judged.callsUntilWarm}`}
        sub="more calls until score lands"
        tone="muted"
      />
    );
  }
  if (currentEff == null) {
    return <StatBox kicker="pace" value="—" sub="no data" tone="muted" />;
  }
  return (
    <StatBox
      kicker="speed index"
      value={currentEff.toFixed(2)}
      sub={zoneSub(judged)}
      tone={tone}
    />
  );
}

function zoneSub(j: Judgement): string {
  if (j.zone === 'no-envelope')   return 'no envelope yet';
  if (j.zone === 'warming')       return 'warming up';
  if (j.zone === 'top-quartile')  return `top quartile · faster than 3 of 4 past`;
  if (j.zone === 'above-typical') return `above your median (${j.p50?.toFixed(2)})`;
  if (j.zone === 'below-typical') return `below median, above floor (${j.p25?.toFixed(2)})`;
  return `below floor · slower than 3 of 4 past`;
}

// ─── SVG ──────────────────────────────────────────────────────────────────
//
// Three layered visual stories:
//   1. *Where you usually live* — P25/P50/P75 envelope (faded green band +
//      dotted P25 floor + solid P50 typical line). Three distinguishable
//      strokes so a glance separates "floor" from "typical."
//   2. *Where you are NOW* — live line in chart-1, drawn from call 10 (with
//      partial-window opacity ramp until call 50), pulsing head dot at the
//      true current_pos.
//   3. *Why* — inline axis annotations: y=1.0 = "as fast as your typical
//      call (X ms)", y=0.5 = "half speed", x=window = "score locks in",
//      x=current = "now". A hover crosshair lets you read any past
//      call-position.

// Larger viewport so the chart reads as the cockpit centrepiece, not a
// supplementary tile. SVG scales to container width via w-full; the CSS
// height (set on the <svg>) is what dictates the on-screen vertical size.
const W = 1200;
const H = 420;
const PAD_L = 64;
const PAD_R = 24;
const PAD_T = 24;
const PAD_B = 44;
const Y_FLOOR = 1.5;  // never less than this — keeps the 1.0 reference comfortably mid-chart
const Y_HARD_CEIL = 3.0; // matches the backend efficiency clamp
// Single radius for every "current point" dot — focused/non-focused, active
// /idle. The pulse aura on focused-active is separate from this dot. Keeping
// dots uniform means inactive sessions don't visually shrink (which would
// imply "less important"); they read as "stopped, not minor".
const CURRENT_POINT_R = 4.5;

// Single stroke thickness for every session line (active, idle, focused,
// non-focused, partial-window dashed). Differentiation comes from colour
// (session hue vs muted-foreground), opacity, and the focused-active glow
// filter — never from thickness. Uniform thickness keeps multi-session
// charts readable; varying widths read as "this session matters more".
const SESSION_LINE_WIDTH = 2;

type HoverLineValue = { id: string; label: string; color: string; eff: number; partial: boolean };
type HoverState = {
  pos: number;
  x: number;
  values: HoverLineValue[];   // per-session live values at the hovered position
  p25: number;
  p50: number;
  p75: number;
};

function Svg({
  envelope, lines, focusedId, baselineMs,
}: {
  envelope: PersonalEnvelopeResponse | null;
  lines: LiveLine[];
  focusedId: string | null;
  baselineMs: number;
}) {

  const innerW = W - PAD_L - PAD_R;
  const innerH = H - PAD_T - PAD_B;
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [hover, setHover] = useState<HoverState | null>(null);

  const focusedLine = lines.find((l) => l.id === focusedId) ?? lines[0] ?? null;

  const xMax = useMemo(() => {
    const candidates: number[] = [];
    if (envelope?.positions?.length) candidates.push(envelope.positions[envelope.positions.length - 1]);
    for (const l of lines) {
      if (l.rolling.current_pos) candidates.push(l.rolling.current_pos);
      const last = l.rolling.positions[l.rolling.positions.length - 1];
      if (last != null) candidates.push(last);
    }
    const m = Math.max(...candidates, 200);
    return Math.ceil(m / 50) * 50;
  }, [envelope, lines]);

  // Adaptive Y ceiling: snap to the next 0.5 above max(envelope.p75, live)
  // so bursts above 1.5 stay visible. Never below Y_FLOOR (1.5) so charts
  // with mostly-sub-1.0 data still anchor to the same reference. Capped at
  // the backend clamp (Y_HARD_CEIL = 3.0).
  const yMax = useMemo(() => {
    let m = 0;
    if (envelope) {
      for (const v of envelope.p75) if (v > m) m = v;
    }
    for (const l of lines) {
      for (const v of l.rolling.efficiency) if (v > m) m = v;
    }
    const padded = Math.ceil((m * 1.1) / 0.5) * 0.5;
    return Math.max(Y_FLOOR, Math.min(Y_HARD_CEIL, padded || Y_FLOOR));
  }, [envelope, lines]);

  const xAt = (pos: number) => PAD_L + (pos / xMax) * innerW;
  const yAt = (eff: number) => {
    const c = Math.max(0, Math.min(yMax, eff));
    return PAD_T + (1 - c / yMax) * innerH;
  };

  // Envelope band: P75 left→right, P25 right→left, closed.
  const envBand = useMemo(() => {
    if (!envelope || envelope.positions.length === 0) return null;
    const top = envelope.positions
      .map((p, i) => `${i === 0 ? 'M' : 'L'}${xAt(p).toFixed(1)},${yAt(envelope.p75[i]).toFixed(1)}`)
      .join(' ');
    const bot = [...envelope.positions]
      .reverse()
      .map((p, i) => {
        const idx = envelope.positions.length - 1 - i;
        return `L${xAt(p).toFixed(1)},${yAt(envelope.p25[idx]).toFixed(1)}`;
      })
      .join(' ');
    return `${top} ${bot} Z`;
  }, [envelope, xMax]); // eslint-disable-line react-hooks/exhaustive-deps

  const envP50Path = useMemo(() => {
    if (!envelope || envelope.positions.length === 0) return null;
    return envelope.positions
      .map((p, i) => `${i === 0 ? 'M' : 'L'}${xAt(p).toFixed(1)},${yAt(envelope.p50[i]).toFixed(1)}`)
      .join(' ');
  }, [envelope, xMax]); // eslint-disable-line react-hooks/exhaustive-deps

  const envP25Path = useMemo(() => {
    if (!envelope || envelope.positions.length === 0) return null;
    return envelope.positions
      .map((p, i) => `${i === 0 ? 'M' : 'L'}${xAt(p).toFixed(1)},${yAt(envelope.p25[i]).toFixed(1)}`)
      .join(' ');
  }, [envelope, xMax]); // eslint-disable-line react-hooks/exhaustive-deps

  // Extrapolated tail. When any session has run past the envelope's last
  // computed position, hold the last reliable p25/p50/p75 values flat from
  // there to the furthest live position. Rendered faded + dashed so it reads
  // as "no fresh past evidence here" instead of "your typical session was
  // also in this band". The honest "past data ends" marker labels the seam.
  const extrapolated = useMemo(() => {
    if (!envelope || envelope.positions.length === 0) return null;
    const lastIdx = envelope.positions.length - 1;
    const endPos = envelope.positions[lastIdx];
    let liveMaxPos = endPos;
    for (const l of lines) {
      const cp = l.rolling.current_pos
        ?? l.rolling.positions[l.rolling.positions.length - 1]
        ?? 0;
      if (cp > liveMaxPos) liveMaxPos = cp;
    }
    if (liveMaxPos <= endPos) return null;
    const x0 = xAt(endPos);
    const x1 = xAt(liveMaxPos);
    const yP25 = yAt(envelope.p25[lastIdx]);
    const yP50 = yAt(envelope.p50[lastIdx]);
    const yP75 = yAt(envelope.p75[lastIdx]);
    return {
      band: `M${x0.toFixed(1)},${yP75.toFixed(1)} L${x1.toFixed(1)},${yP75.toFixed(1)} L${x1.toFixed(1)},${yP25.toFixed(1)} L${x0.toFixed(1)},${yP25.toFixed(1)} Z`,
      p50:  `M${x0.toFixed(1)},${yP50.toFixed(1)} L${x1.toFixed(1)},${yP50.toFixed(1)}`,
      p25:  `M${x0.toFixed(1)},${yP25.toFixed(1)} L${x1.toFixed(1)},${yP25.toFixed(1)}`,
    };
  }, [envelope, lines, xMax]); // eslint-disable-line react-hooks/exhaustive-deps

  // Per-session live path data — split at the partial→full boundary so the
  // warming-up prefix can render dashed/faded while the locked-in suffix is
  // bold + glowing. Each session keeps its own split + head independently.
  const linesGeometry = useMemo(() => {
    return lines.map((l) => {
      const r = l.rolling;
      if (r.positions.length === 0) return { line: l, partial: null, full: null, bridge: null, head: null };
      const partialIdx: number[] = [];
      const fullIdx: number[] = [];
      r.positions.forEach((_, i) => {
        if (r.partial_window?.[i]) partialIdx.push(i);
        else fullIdx.push(i);
      });
      const build = (idxs: number[]) => idxs.length === 0 ? null :
        idxs.map((i, j) => `${j === 0 ? 'M' : 'L'}${xAt(r.positions[i]).toFixed(1)},${yAt(r.efficiency[i]).toFixed(1)}`).join(' ');
      let bridge: string | null = null;
      if (partialIdx.length && fullIdx.length) {
        const a = partialIdx[partialIdx.length - 1];
        const b = fullIdx[0];
        bridge = `M${xAt(r.positions[a]).toFixed(1)},${yAt(r.efficiency[a]).toFixed(1)} L${xAt(r.positions[b]).toFixed(1)},${yAt(r.efficiency[b]).toFixed(1)}`;
      }
      const lastIdx = r.positions.length - 1;
      const head = { x: xAt(r.positions[lastIdx]), y: yAt(r.efficiency[lastIdx]) };
      return {
        line: l,
        partial: build(partialIdx),
        full: build(fullIdx),
        bridge,
        head,
      };
    });
  }, [lines, xMax]); // eslint-disable-line react-hooks/exhaustive-deps

  // Tick density: at most 6 ticks regardless of yMax. Step picked so 1.0
  // always lands on a tick (the load-bearing reference line).
  const yTicks = useMemo(() => {
    const step = yMax >= 2.5 ? 0.5 : yMax >= 1.75 ? 0.5 : 0.25;
    const out: number[] = [];
    for (let v = step; v <= yMax + 1e-9; v += step) out.push(Number(v.toFixed(2)));
    return out;
  }, [yMax]);
  const xTickStep = xMax >= 800 ? 200 : xMax >= 400 ? 100 : 50;
  const xTicks: number[] = [];
  for (let v = 0; v <= xMax; v += xTickStep) xTicks.push(v);

  function onMove(e: React.MouseEvent<SVGRectElement>) {
    if (!svgRef.current) return;
    const pt = svgRef.current.createSVGPoint();
    pt.x = e.clientX; pt.y = e.clientY;
    const ctm = svgRef.current.getScreenCTM();
    if (!ctm) return;
    const local = pt.matrixTransform(ctm.inverse());
    const xClamped = Math.max(PAD_L, Math.min(W - PAD_R, local.x));
    const pos = Math.round(((xClamped - PAD_L) / innerW) * xMax);
    if (!envelope) return;
    const p25 = interpAt(envelope.positions, envelope.p25, pos);
    const p50 = interpAt(envelope.positions, envelope.p50, pos);
    const p75 = interpAt(envelope.positions, envelope.p75, pos);
    const values: HoverLineValue[] = lines
      .filter((l) => l.rolling.positions.length > 0 && pos <= l.rolling.current_pos)
      .map((l) => {
        const eff = interpAt(l.rolling.positions, l.rolling.efficiency, pos);
        const idx = nearestIndex(l.rolling.positions, pos);
        const partial = !!l.rolling.partial_window?.[idx];
        return { id: l.id, label: l.label, color: l.color, eff, partial };
      });
    setHover({ pos, x: xAt(pos), values, p25, p50, p75 });
  }

  function onLeave() { setHover(null); }

  // Score-locks-in marker is shared (the window length is global), but the
  // now-marker belongs to the focused session only — drawing all sessions'
  // now-lines simultaneously creates visual chaos.
  const focusedRolling = focusedLine?.rolling;
  const scoringX = focusedRolling?.scoring_locks_at != null && focusedRolling.scoring_locks_at <= xMax
    ? xAt(focusedRolling.scoring_locks_at)
    : null;

  // Envelope-cutoff marker. The personal envelope is computed up to the
  // longest session in the trailing window; if any live session has run
  // longer than that, the green band stops mid-chart and the live lines
  // continue into a no-comparison zone. Without a marker that reads as
  // "the chart broke". With it, the user sees an honest "no past data
  // beyond this call" boundary.
  const envelopeEndPos = envelope?.positions?.length
    ? envelope.positions[envelope.positions.length - 1]
    : null;
  const livePastEnvelope = envelopeEndPos != null && lines.some((l) => {
    const last = l.rolling.current_pos ?? l.rolling.positions[l.rolling.positions.length - 1];
    return last != null && last > envelopeEndPos;
  });
  const envelopeEndX = livePastEnvelope && envelopeEndPos != null && envelopeEndPos < xMax
    ? xAt(envelopeEndPos)
    : null;

  return (
    <div className="space-y-1.5">
      {/* Scrubber strip — always visible, sits ABOVE the chart so it never
          overlaps any curve. Empty / instructional when not hovering; fills
          with the hovered call-position's values when the cursor is inside
          the plot area. Layout doesn't shift between states. */}
      <Scrubber hover={hover} focusedId={focusedId} />
      <div className="relative">
      <svg
        ref={svgRef}
        viewBox={`0 0 ${W} ${H}`}
        className="block w-full select-none"
        style={{ aspectRatio: `${W} / ${H}`, minHeight: '380px', maxHeight: '640px' }}
        role="img"
        aria-label="Live cockpit chart"
      >
        <defs>
          <linearGradient id="cockpit-band-grad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%"  stopColor="hsl(var(--chart-2))" stopOpacity="0.22" />
            <stop offset="100%" stopColor="hsl(var(--chart-2))" stopOpacity="0.08" />
          </linearGradient>
          <filter id="cockpit-live-glow" x="-20%" y="-20%" width="140%" height="140%">
            <feGaussianBlur stdDeviation="2" result="b" />
            <feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge>
          </filter>
        </defs>

        {/* Y gridlines + labels. y=1.0 carries an inline anchor label that
            teaches what the unit means — "= as fast as your typical call". */}
        {yTicks.map((t) => (
          <g key={`y${t}`}>
            <line
              x1={PAD_L} x2={W - PAD_R}
              y1={yAt(t)} y2={yAt(t)}
              stroke="hsl(var(--muted-foreground))"
              strokeOpacity={t === 1.0 ? 0.45 : 0.1}
              strokeDasharray={t === 1.0 ? '0' : '2 4'}
              strokeWidth={t === 1.0 ? 1 : 0.75}
            />
            <text
              x={PAD_L - 8} y={yAt(t) + 3}
              textAnchor="end" fontSize={10}
              fill="hsl(var(--muted-foreground))"
              className="num"
            >
              {t.toFixed(t % 1 === 0 ? 1 : 2)}
            </text>
          </g>
        ))}
        {/* Inline anchor: y=1.0 = your typical call latency */}
        <text
          x={W - PAD_R - 4} y={yAt(1.0) - 4}
          textAnchor="end" fontSize={9.5}
          fill="hsl(var(--muted-foreground))"
        >
          1.0 = as fast as your typical call ({baselineMs.toFixed(0)} ms)
        </text>
        {/* Inline anchor: y=0.5 = half speed */}
        <text
          x={W - PAD_R - 4} y={yAt(0.5) - 4}
          textAnchor="end" fontSize={9}
          fill="hsl(var(--muted-foreground))"
          opacity={0.6}
        >
          0.5 = half speed
        </text>

        {/* X tick labels */}
        {xTicks.map((t) => (
          <text
            key={`x${t}`}
            x={xAt(t)} y={H - 18}
            textAnchor="middle" fontSize={10}
            fill="hsl(var(--muted-foreground))"
            className="num"
          >
            {formatCount(t)}
          </text>
        ))}
        <text
          x={W - PAD_R} y={H - 4}
          textAnchor="end" fontSize={9.5}
          fill="hsl(var(--muted-foreground))"
        >
          call-position →
        </text>

        {/* Envelope band */}
        {envBand && (
          <motion.path
            d={envBand}
            fill="url(#cockpit-band-grad)"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.45 }}
          />
        )}
        {/* Extrapolated band tail — held flat at the last reliable p25/p75,
            faded so it reads as "uncharted" rather than evidence. */}
        {extrapolated && (
          <path
            d={extrapolated.band}
            fill="url(#cockpit-band-grad)"
            opacity={0.35}
          />
        )}
        {/* P25 floor — DOTTED, in chart-3 (orange) so the warning line
            doesn't blur into the green envelope. "Don't drop below this." */}
        {envP25Path && (
          <motion.path
            d={envP25Path}
            fill="none"
            stroke="hsl(var(--chart-3))"
            strokeOpacity={0.85}
            strokeWidth={1.25}
            strokeDasharray="1 4"
            strokeLinecap="round"
            initial={{ pathLength: 0, opacity: 0 }}
            animate={{ pathLength: 1, opacity: 1 }}
            transition={{ duration: 0.7, delay: 0.1, ease: 'easeOut' }}
          />
        )}
        {/* P50 typical — SOLID, stronger. Visually: "the line you're being
            judged against." */}
        {envP50Path && (
          <motion.path
            d={envP50Path}
            fill="none"
            stroke="hsl(var(--chart-2))"
            strokeOpacity={0.85}
            strokeWidth={1.5}
            strokeLinecap="round"
            initial={{ pathLength: 0, opacity: 0 }}
            animate={{ pathLength: 1, opacity: 1 }}
            transition={{ duration: 0.8, delay: 0.2, ease: 'easeOut' }}
          />
        )}
        {/* Extrapolated p25 + p50 tails — held flat, dashed + low opacity
            so the seam at the "past data ends" marker reads as visual
            uncertainty rather than fresh evidence. */}
        {extrapolated && (
          <>
            <path
              d={extrapolated.p25}
              fill="none"
              stroke="hsl(var(--chart-3))"
              strokeOpacity={0.35}
              strokeWidth={1.25}
              strokeDasharray="1 4"
              strokeLinecap="round"
            />
            <path
              d={extrapolated.p50}
              fill="none"
              stroke="hsl(var(--chart-2))"
              strokeOpacity={0.4}
              strokeWidth={1.5}
              strokeDasharray="3 4"
              strokeLinecap="round"
            />
          </>
        )}

        {/* Score-locks-in marker on x-axis (call = window) */}
        {scoringX != null && (
          <g>
            <line
              x1={scoringX} x2={scoringX}
              y1={PAD_T} y2={H - PAD_B}
              stroke="hsl(var(--muted-foreground))"
              strokeOpacity={0.35}
              strokeDasharray="2 3"
              strokeWidth={0.75}
            />
            <text
              x={scoringX + 4} y={PAD_T + 10}
              fontSize={9.5}
              fill="hsl(var(--muted-foreground))"
            >
              score locks in
            </text>
          </g>
        )}

        {/* Envelope-cutoff marker — drawn only when at least one session
            has run past the envelope's last computed position. Tells the
            user the green band ends here because past data doesn't extend
            further, not because the chart broke. */}
        {envelopeEndX != null && (
          <g>
            <line
              x1={envelopeEndX} x2={envelopeEndX}
              y1={PAD_T} y2={H - PAD_B}
              stroke="hsl(var(--muted-foreground))"
              strokeOpacity={0.45}
              strokeDasharray="3 4"
              strokeWidth={0.75}
            />
            <text
              x={envelopeEndX - 4} y={PAD_T + 10}
              fontSize={9.5}
              textAnchor="end"
              fill="hsl(var(--muted-foreground))"
            >
              past data ends · {envelopeEndPos}
            </text>
          </g>
        )}

        {/* Per-session live lines. Render NON-FOCUSED first so the focused
            line draws on top. Rules:
              - Non-focused active: full-colour line in session hue, dot at head.
              - Non-focused idle:   NO line (would be visual noise); just the
                                    endpoint dot in session colour. The grey
                                    trail is reserved for the focused-idle
                                    session — that's the one the user is
                                    inspecting and wants the trajectory for. */}
        {linesGeometry
          .filter((g) => g.line.id !== focusedId)
          .map((g, idx) => {
            const active = g.line.isActive;
            return (
              <g key={`bg-${g.line.id}`}>
                {active && g.partial && (
                  <path d={g.partial} fill="none"
                    stroke={g.line.color}
                    strokeOpacity={0.6}
                    strokeWidth={SESSION_LINE_WIDTH}
                    strokeDasharray="3 3"
                    strokeLinecap="round"
                    opacity={0.55} />
                )}
                {active && g.bridge && (
                  <path d={g.bridge} fill="none"
                    stroke={g.line.color}
                    strokeOpacity={0.7}
                    strokeWidth={SESSION_LINE_WIDTH}
                    opacity={0.55} />
                )}
                {active && g.full && (
                  <motion.path
                    d={g.full} fill="none"
                    stroke={g.line.color}
                    strokeWidth={SESSION_LINE_WIDTH}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    opacity={0.55}
                    initial={{ pathLength: 0 }}
                    animate={{ pathLength: 1 }}
                    transition={{ duration: 0.5, delay: 0.3 + idx * 0.08 }}
                  />
                )}
                {/* Endpoint dot in session colour — for both active and idle.
                    Idle sessions show ONLY this dot (no line above), making
                    them read as "session X stopped at this point" without
                    cluttering the chart with a stale trail. */}
                {g.head && Number.isFinite(g.head.x) && Number.isFinite(g.head.y) && (
                  <>
                    <circle cx={g.head.x} cy={g.head.y} r={CURRENT_POINT_R}
                      fill={g.line.color}
                      stroke="hsl(var(--background))" strokeWidth={1.5}
                      opacity={active ? 1 : 0.9} />
                    {!active && (
                      <text x={g.head.x} y={g.head.y - 9}
                        textAnchor="middle" fontSize={9}
                        fill="hsl(var(--muted-foreground))"
                        className="num">
                        idle · {formatIdle(g.line.idleMs)}
                      </text>
                    )}
                  </>
                )}
              </g>
            );
          })}

        {/* Focused line. Active: full session colour + glow + pulse + now-
            marker. Idle: ghost trail in muted-foreground + coloured endpoint
            dot — same convention as non-focused, just slightly bolder so the
            focused-session-is-idle case still reads as "this is the one
            you're inspecting". */}
        {linesGeometry
          .filter((g) => g.line.id === focusedId)
          .map((g) => {
            const active = g.line.isActive;
            const lineStroke = active ? g.line.color : 'hsl(var(--muted-foreground))';
            const lineOpacity = active ? 1 : 0.4;
            return (
              <g key={`focus-${g.line.id}`}>
                {g.partial && (
                  <motion.path d={g.partial} fill="none"
                    stroke={lineStroke}
                    strokeOpacity={0.65}
                    strokeWidth={SESSION_LINE_WIDTH}
                    strokeDasharray="3 3"
                    strokeLinecap="round"
                    opacity={lineOpacity}
                    initial={{ pathLength: 0 }}
                    animate={{ pathLength: 1 }}
                    transition={{ duration: 0.5, delay: 0.3 }}
                  />
                )}
                {g.bridge && (
                  <path d={g.bridge} fill="none"
                    stroke={lineStroke} strokeOpacity={0.8} strokeWidth={SESSION_LINE_WIDTH}
                    opacity={lineOpacity} />
                )}
                {g.full && (
                  <motion.path d={g.full} fill="none"
                    stroke={lineStroke}
                    strokeWidth={SESSION_LINE_WIDTH}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    filter={active ? 'url(#cockpit-live-glow)' : undefined}
                    opacity={lineOpacity}
                    initial={{ pathLength: 0 }}
                    animate={{ pathLength: 1 }}
                    transition={{ duration: 0.6, delay: 0.4, ease: 'easeOut' }}
                  />
                )}
                {g.head && active && Number.isFinite(g.head.x) && Number.isFinite(g.head.y) && (
                  <>
                    <line x1={g.head.x} x2={g.head.x}
                      y1={PAD_T} y2={H - PAD_B}
                      stroke="hsl(var(--chart-5))"
                      strokeOpacity={0.35}
                      strokeDasharray="3 3"
                      strokeWidth={0.75} />
                    <motion.circle cx={g.head.x} cy={g.head.y} r={6}
                      fill="hsl(var(--chart-5))"
                      fillOpacity={0.4}
                      initial={false}
                      animate={{ r: [6, 11, 6], opacity: [0.5, 0, 0.5] }}
                      transition={{ duration: 2, repeat: Infinity, ease: 'easeInOut' }} />
                    <motion.circle
                      initial={{ cx: g.head.x, cy: g.head.y }}
                      animate={{ cx: g.head.x, cy: g.head.y }}
                      transition={{ type: 'tween', duration: 0.4, ease: 'easeOut' }}
                      r={CURRENT_POINT_R}
                      fill="hsl(var(--chart-5))"
                      stroke="hsl(var(--background))"
                      strokeWidth={1.5} />
                    <text
                      x={g.head.x} y={Math.max(PAD_T + 12, g.head.y - 10)}
                      textAnchor="middle" fontSize={10}
                      fill="hsl(var(--chart-5))"
                      className="num font-medium"
                    >
                      now · call {formatCount(g.line.rolling.current_pos)}
                    </text>
                  </>
                )}
                {g.head && !active && Number.isFinite(g.head.x) && Number.isFinite(g.head.y) && (
                  <>
                    {/* Endpoint in SESSION colour, slightly larger than the
                        non-focused idle dot, no pulse. Label below carries
                        idle duration. */}
                    <circle cx={g.head.x} cy={g.head.y} r={CURRENT_POINT_R}
                      fill={g.line.color}
                      stroke="hsl(var(--background))" strokeWidth={1.5} />
                    <text
                      x={g.head.x} y={Math.max(PAD_T + 12, g.head.y - 10)}
                      textAnchor="middle" fontSize={9.5}
                      fill="hsl(var(--muted-foreground))"
                      className="num"
                    >
                      idle · {formatIdle(g.line.idleMs)}
                    </text>
                  </>
                )}
              </g>
            );
          })}

        {/* Hover crosshair — vertical line + envelope dots + per-session live dots */}
        {hover && Number.isFinite(hover.x) && (
          <g pointerEvents="none">
            <line
              x1={hover.x} x2={hover.x}
              y1={PAD_T} y2={H - PAD_B}
              stroke="hsl(var(--foreground))"
              strokeOpacity={0.35}
              strokeWidth={0.75}
            />
            {/* Guard each circle individually — a hover frame can land
                between data points where p50 / p25 / per-session eff are
                undefined; rendering a circle with cy=undefined throws SVG
                attribute errors in the console. Skip rather than draw. */}
            {Number.isFinite(hover.p50) && (
              <circle cx={hover.x} cy={yAt(hover.p50)} r={2.5}
                fill="hsl(var(--chart-2))" stroke="hsl(var(--background))" strokeWidth={1} />
            )}
            {Number.isFinite(hover.p25) && (
              <circle cx={hover.x} cy={yAt(hover.p25)} r={2.5}
                fill="hsl(var(--chart-3))" stroke="hsl(var(--background))" strokeWidth={1} />
            )}
            {hover.values.map((v) => (
              Number.isFinite(v.eff) ? (
                <circle key={v.id} cx={hover.x} cy={yAt(v.eff)} r={3}
                  fill={v.color} stroke="hsl(var(--background))" strokeWidth={1} />
              ) : null
            ))}
          </g>
        )}

        {/* Frame */}
        <line x1={PAD_L} x2={PAD_L} y1={PAD_T} y2={H - PAD_B}
          stroke="hsl(var(--border))" strokeOpacity={0.6} />
        <line x1={PAD_L} x2={W - PAD_R} y1={H - PAD_B} y2={H - PAD_B}
          stroke="hsl(var(--border))" strokeOpacity={0.6} />
        <text
          x={16} y={PAD_T + innerH / 2}
          textAnchor="middle" fontSize={10}
          fill="hsl(var(--muted-foreground))"
          transform={`rotate(-90 16 ${PAD_T + innerH / 2})`}
        >
          Speed Index (your-call ÷ typical-call)
        </text>

        {/* Hover capture rect — last so it sits on top of everything */}
        <rect
          x={PAD_L} y={PAD_T} width={innerW} height={innerH}
          fill="transparent"
          onMouseMove={onMove}
          onMouseLeave={onLeave}
        />
      </svg>
      </div>
    </div>
  );
}

// ─── Scrubber strip ───────────────────────────────────────────────────────
//
// Sits above the chart, never over the data. When idle: shows a hint and a
// snapshot of the latest values so the strip carries information at rest
// too. When hovering: shows the values at the hovered call-position with a
// delta vs P50.

function Scrubber({ hover, focusedId }: { hover: HoverState | null; focusedId: string | null }) {
  // One-row layout. Idle = instructional placeholder. Hover = call-position
  // + P75/P50/P25 left, focused session's live value pinned to the right
  // edge. Other sessions' values still readable via their on-chart hover
  // dots in their session colour, just not duplicated as text rows.
  if (!hover) {
    return (
      <div className="flex h-7 items-center gap-2 rounded-md border border-dashed border-border/50 bg-muted/15 px-2.5 text-[10.5px] text-muted-foreground">
        <span className="font-medium">hover the chart</span>
        <span aria-hidden>·</span>
        <span>read live Pace vs P25 / P50 / P75 at any past call-position</span>
      </div>
    );
  }

  const focused = hover.values.find((v) => v.id === focusedId) ?? null;
  let focusedDelta: { tone: 'positive-strong' | 'positive' | 'warn' | 'alert'; label: string } | null = null;
  if (focused) {
    const tone: 'positive-strong' | 'positive' | 'warn' | 'alert' =
      focused.eff >= hover.p75 ? 'positive-strong' :
      focused.eff >= hover.p50 ? 'positive' :
      focused.eff >= hover.p25 ? 'warn' :
      'alert';
    const label = focused.eff >= hover.p25
      ? `${focused.eff - hover.p50 >= 0 ? '+' : ''}${(focused.eff - hover.p50).toFixed(2)} vs P50`
      : `${(focused.eff - hover.p25).toFixed(2)} below P25`;
    focusedDelta = { tone, label };
  }

  return (
    <div className="flex h-7 flex-wrap items-center gap-x-3 gap-y-0 rounded-md border border-border/60 bg-popover/95 px-2.5 text-[11px]">
      <span className="num font-medium text-foreground">call {formatCount(hover.pos)}</span>
      <span aria-hidden className="text-muted-foreground/50">·</span>
      <span className="inline-flex items-center gap-1">
        <span className="text-muted-foreground">P75</span>
        <span className="num text-foreground/85">{hover.p75.toFixed(2)}</span>
      </span>
      <span className="inline-flex items-center gap-1">
        <span className="text-chart-2">P50</span>
        <span className="num text-foreground/95">{hover.p50.toFixed(2)}</span>
      </span>
      <span className="inline-flex items-center gap-1">
        <span className="text-chart-3">P25</span>
        <span className="num text-foreground/85">{hover.p25.toFixed(2)}</span>
      </span>
      {focused && (
        <span className="ml-auto inline-flex items-center gap-1.5" style={{ color: focused.color }}>
          <svg aria-hidden width={14} height={4} className="block">
            <line x1={0} y1={2} x2={14} y2={2}
              stroke="currentColor" strokeWidth={2.25} strokeLinecap="round" />
          </svg>
          <span className="max-w-[140px] truncate font-medium">{focused.label}</span>
          <span className="num font-semibold text-foreground">{focused.eff.toFixed(2)}</span>
          {focused.partial && <span className="text-[10px] text-muted-foreground">(partial)</span>}
          {focusedDelta && (
            <span className={cn(
              'num text-[10px]',
              focusedDelta.tone === 'positive-strong' && 'text-chart-2',
              focusedDelta.tone === 'positive'        && 'text-chart-2/80',
              focusedDelta.tone === 'warn'            && 'text-chart-1',
              focusedDelta.tone === 'alert'           && 'text-destructive',
            )}>
              {focusedDelta.label}
            </span>
          )}
        </span>
      )}
    </div>
  );
}

function interpAt(xs: number[], ys: number[], x: number): number {
  if (xs.length === 0) return 0;
  if (x <= xs[0]) return ys[0];
  if (x >= xs[xs.length - 1]) return ys[ys.length - 1];
  for (let i = 0; i < xs.length - 1; i++) {
    if (x >= xs[i] && x <= xs[i + 1]) {
      const t = (x - xs[i]) / Math.max(1e-9, xs[i + 1] - xs[i]);
      return ys[i] + t * (ys[i + 1] - ys[i]);
    }
  }
  return ys[ys.length - 1];
}

function nearestIndex(xs: number[], x: number): number {
  if (xs.length === 0) return 0;
  let lo = 0, hi = xs.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (xs[mid] < x) lo = mid + 1; else hi = mid;
  }
  if (lo > 0 && Math.abs(xs[lo - 1] - x) < Math.abs(xs[lo] - x)) return lo - 1;
  return lo;
}

// ─── Insight strip ────────────────────────────────────────────────────────
//
// FACTUAL state summary — ALWAYS visible below the chart. Tells you where
// you sit in your envelope, in plain language, with the actual numbers.
//
// What it deliberately does NOT do:
//   - Recommend any action (compact / fresh session / pause / etc.). All
//     recommendations live in `SmartAlert` above the chart, where they're
//     gated by magnitude + corroboration. Showing "Consider /compact" here
//     unconditionally on a 1% dip — as the previous version did — created
//     false alarms and contradicted SmartAlert's own (correct) advice.
//   - Use alarming language for marginal dips. "Below floor by 0.01"
//     reads as "boundary noise", not "your worst band".
//
// Magnitude tiers (used to tune wording, not to recommend action):
//   marginal  — current ≥ 0.92 × P25   (tiny dip, basically at the floor)
//   moderate  — current ≥ 0.85 × P25   (real but small fall)
//   deep      — current  < 0.85 × P25  (significant)

function Insight({
  rolling, envelope, judged, focusedLabel,
}: {
  rolling: LiveRollingResponse;
  envelope: PersonalEnvelopeResponse | null;
  judged: Judgement;
  focusedLabel: string;
}) {
  if (!envelope || envelope.positions.length === 0) {
    return (
      <Footer>
        Building your personal envelope — at least one past session with{' '}
        {rolling.window}+ tool calls is needed before P25 / P50 / P75 can be
        scored.
      </Footer>
    );
  }
  if (judged.zone === 'warming') {
    return (
      <Footer>
        <strong className="text-foreground">Score lands at call {rolling.window}.</strong>{' '}
        Each point on the live line is a rolling-{rolling.window} window —
        we need {judged.callsUntilWarm} more calls before scoring kicks in.
      </Footer>
    );
  }

  const eff = rolling.current_eff ?? 0;
  const p25 = judged.p25 ?? 0;
  const p50 = judged.p50 ?? 0;
  const p75 = judged.p75 ?? 0;
  const callsBelow = judged.consecutiveBelowP25;

  const sample = (n: number) => `${n} ${n === 1 ? 'sample' : 'samples'}`;

  if (judged.zone === 'top-quartile') {
    return (
      <Footer tone="positive-strong">
        <strong className="text-foreground">{focusedLabel} · Top quartile.</strong>{' '}
        Speed Index <span className="num font-semibold text-foreground">{eff.toFixed(2)}</span>{' '}
        is at or above your P75 line of <span className="num">{p75.toFixed(2)}</span>.{' '}
        <span className="text-muted-foreground">In plain terms:</span>{' '}
        about <strong className="text-foreground">3 of every 4</strong> of your past sessions
        ran slower than you are now at the same depth.
      </Footer>
    );
  }
  if (judged.zone === 'above-typical') {
    return (
      <Footer tone="positive">
        <strong className="text-foreground">{focusedLabel} · Above your median.</strong>{' '}
        Speed Index <span className="num font-semibold text-foreground">{eff.toFixed(2)}</span>{' '}
        sits between P50 ({p50.toFixed(2)}) and P75 ({p75.toFixed(2)}).{' '}
        <span className="text-muted-foreground">In plain terms:</span>{' '}
        faster than your typical past run, not yet in your top quartile.
      </Footer>
    );
  }
  if (judged.zone === 'below-typical') {
    return (
      <Footer tone="warn">
        <strong className="text-foreground">{focusedLabel} · Below your median.</strong>{' '}
        Speed Index <span className="num font-semibold text-foreground">{eff.toFixed(2)}</span>{' '}
        sits between P25 ({p25.toFixed(2)}) and P50 ({p50.toFixed(2)}).{' '}
        <span className="text-muted-foreground">In plain terms:</span>{' '}
        more than half of your past runs were faster at this depth, but you're
        still above your floor.
      </Footer>
    );
  }

  // below-floor — tone scales with magnitude. Marginal dips are NOT alarming.
  const dipRatio = p25 > 0 ? eff / p25 : 1;
  const dipPct = (1 - dipRatio) * 100;
  const tier: 'marginal' | 'moderate' | 'deep' =
    dipRatio >= 0.92 ? 'marginal' :
    dipRatio >= 0.85 ? 'moderate' :
    'deep';

  if (tier === 'marginal') {
    return (
      <Footer>
        <strong className="text-foreground">{focusedLabel} · Just under your floor.</strong>{' '}
        Speed Index <span className="num font-semibold text-foreground">{eff.toFixed(2)}</span>{' '}
        is <span className="num">{(p25 - eff).toFixed(2)}</span> below P25 ({p25.toFixed(2)}) —
        a <span className="num">{dipPct.toFixed(1)}%</span> dip, basically at the boundary.{' '}
        <span className="text-muted-foreground">In plain terms:</span>{' '}
        slightly more than 75% of your past runs were faster, but the gap is small.
        {callsBelow >= 2 && <> Below floor for {sample(callsBelow)}.</>}
      </Footer>
    );
  }

  if (tier === 'moderate') {
    return (
      <Footer tone="warn">
        <strong className="text-foreground">{focusedLabel} · Below your floor.</strong>{' '}
        Speed Index <span className="num font-semibold text-foreground">{eff.toFixed(2)}</span>{' '}
        is <span className="num">{(p25 - eff).toFixed(2)}</span> below P25 ({p25.toFixed(2)}),
        a <span className="num">{dipPct.toFixed(0)}%</span> fall.{' '}
        <span className="text-muted-foreground">In plain terms:</span>{' '}
        at this depth, more than 3 of every 4 of your past sessions were faster.
        {callsBelow >= 2 && <> Below floor for {sample(callsBelow)}.</>}
      </Footer>
    );
  }

  // deep
  return (
    <Footer tone="alert">
      <strong className="text-foreground">{focusedLabel} · Significantly below your floor.</strong>{' '}
      Speed Index <span className="num font-semibold text-foreground">{eff.toFixed(2)}</span>{' '}
      is <span className="num">{(p25 - eff).toFixed(2)}</span> below P25 ({p25.toFixed(2)}) —
      a <span className="num">{dipPct.toFixed(0)}%</span> drop, well past boundary noise.{' '}
      <span className="text-muted-foreground">In plain terms:</span>{' '}
      far slower than 3 of every 4 of your past sessions at this depth.
      {callsBelow >= 2 && <> Below floor for {sample(callsBelow)} in a row.</>}
    </Footer>
  );
}

function Footer({
  children, tone,
}: {
  children: React.ReactNode;
  tone?: 'positive-strong' | 'positive' | 'warn' | 'alert';
}) {
  return (
    <div
      className={cn(
        'rounded-md border px-3 py-2 text-[11px] leading-relaxed',
        tone === 'positive-strong' && 'border-chart-2/65 bg-chart-2/10 text-foreground',
        tone === 'positive'        && 'border-chart-2/40 bg-chart-2/5 text-foreground/90',
        tone === 'warn'            && 'border-chart-1/40 bg-chart-1/5 text-foreground/90',
        tone === 'alert'           && 'border-destructive/40 bg-destructive/5 text-foreground/90',
        !tone && 'border-border/60 bg-muted/30 text-muted-foreground',
      )}
    >
      {children}
    </div>
  );
}

function Legend({ lines }: { lines: LiveLine[] }) {
  // Two-row legend. Row 1: envelope semantics (band, P50, P25). Row 2:
  // per-session lines (variable count, each with its own colour).
  const sessionItems = lines.map((l) => ({
    kind: 'series' as const,
    label: l.label,
    // Inline style override — palette HSLs are not all chart-N tokens, so we
    // can't rely on `text-chart-N`. The Swatch's SVG line uses currentColor;
    // setting `style.color` on the wrapper drives that.
    style: { color: l.color },
  }));
  return (
    <div className="space-y-1">
      <ChartLegend
        items={[
          { kind: 'band',          label: 'P25–P75 envelope · your usual range', colorClass: 'text-chart-2' },
          { kind: 'series',        label: 'P50 typical',          colorClass: 'text-chart-2' },
          { kind: 'series-dotted', label: 'P25 floor',            colorClass: 'text-chart-3' },
          { kind: 'now',           label: 'now (focused session)' },
        ]}
      />
      {/* Second row — always rendered so the legend layout is identical
          regardless of whether any session is live. Empty state shows
          "none right now" so the row reads as quiet, not absent.  */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-muted-foreground">
        <span className="text-[10px] uppercase tracking-wider text-muted-foreground/70">live sessions</span>
        {lines.length === 0 ? (
          <span className="italic text-muted-foreground/70">none right now</span>
        ) : (
          lines.map((l) => {
            // Idle sessions render in muted-foreground (matching their on-chart
            // grey treatment) so the legend doesn't claim a colour the session
            // doesn't actually use right now. Active = full hue.
            const colour = l.isActive ? l.color : 'hsl(var(--muted-foreground))';
            return (
              <span
                key={l.id}
                className={cn('inline-flex items-center gap-1.5', !l.isActive && 'opacity-70')}
                style={{ color: colour }}
              >
                <svg aria-hidden width={20} height={6} className="block overflow-visible">
                  <line x1={0} y1={3} x2={20} y2={3}
                    stroke="currentColor"
                    strokeWidth={SESSION_LINE_WIDTH}
                    strokeLinecap="round"
                  />
                </svg>
                <span className="truncate max-w-[180px]">{l.label}</span>
                {!l.isActive && (
                  <span className="text-[10px] text-muted-foreground">(idle)</span>
                )}
              </span>
            );
          })
        )}
        <span className="inline-flex items-center gap-1.5 text-muted-foreground">
          <svg aria-hidden width={20} height={6} className="block overflow-visible">
            <line x1={0} y1={3} x2={20} y2={3}
              stroke="currentColor" strokeOpacity={0.5} strokeWidth={1.5}
              strokeDasharray="3 3" strokeLinecap="round" />
          </svg>
          <span>warming up (any session)</span>
        </span>
      </div>
    </div>
  );
}

// ─── Zone judgement ───────────────────────────────────────────────────────

type Zone =
  | 'no-envelope'
  | 'warming'
  | 'top-quartile'   // live ≥ P75 — faster than ≥75% of past runs
  | 'above-typical'  // P50 ≤ live < P75 — faster than 50–75%
  | 'below-typical'  // P25 ≤ live < P50 — slower than 50–75%
  | 'below-floor';   // live < P25 — slower than ≥75%

type Judgement = {
  zone: Zone;
  p25: number | null;
  p50: number | null;
  p75: number | null;
  callsUntilWarm: number;
  consecutiveBelowP25: number;
};

function judge(env: PersonalEnvelopeResponse | null, roll: LiveRollingResponse): Judgement {
  if (roll.warming_up) {
    return {
      zone: 'warming', p25: null, p50: null, p75: null,
      callsUntilWarm: roll.calls_until_warm, consecutiveBelowP25: 0,
    };
  }
  if (!env || env.positions.length === 0 || roll.current_eff == null) {
    return {
      zone: 'no-envelope', p25: null, p50: null, p75: null,
      callsUntilWarm: 0, consecutiveBelowP25: 0,
    };
  }
  const p25 = interpAt(env.positions, env.p25, roll.current_pos);
  const p50 = interpAt(env.positions, env.p50, roll.current_pos);
  const p75 = interpAt(env.positions, env.p75, roll.current_pos);
  const eff = roll.current_eff;
  const zone: Zone =
    eff >= p75 ? 'top-quartile' :
    eff >= p50 ? 'above-typical' :
    eff >= p25 ? 'below-typical' :
    'below-floor';

  // Count consecutive recent live samples below their position-matched P25.
  let belowCount = 0;
  for (let i = roll.positions.length - 1; i >= 0; i--) {
    const p = roll.positions[i];
    const e = roll.efficiency[i];
    const floorAt = interpAt(env.positions, env.p25, p);
    if (e < floorAt) belowCount += 1;
    else break;
  }
  return { zone, p25, p50, p75, callsUntilWarm: 0, consecutiveBelowP25: belowCount };
}

function toneFor(zone: Zone): StatTone {
  switch (zone) {
    case 'top-quartile':  return 'positive';
    case 'above-typical': return 'positive';
    case 'below-typical': return 'warn';
    case 'below-floor':   return 'destructive';
    case 'warming':       return 'muted';
    case 'no-envelope':   return 'muted';
  }
}

function borderFor(zone: Zone): string {
  switch (zone) {
    case 'top-quartile':  return 'border-chart-2/55';
    case 'above-typical': return 'border-chart-2/30';
    case 'below-typical': return 'border-chart-1/40';
    case 'below-floor':   return 'border-destructive/40';
    case 'warming':       return 'border-border/60';
    case 'no-envelope':   return 'border-border/60';
  }
}

function ZoneIcon({ zone }: { zone: Zone }) {
  switch (zone) {
    case 'top-quartile':  return <CheckCircle2 className="h-3.5 w-3.5 text-chart-2" />;
    case 'above-typical': return <CheckCircle2 className="h-3.5 w-3.5 text-chart-2/70" />;
    case 'below-typical': return <Activity className="h-3.5 w-3.5 text-chart-1" />;
    case 'below-floor':   return <AlertTriangle className="h-3.5 w-3.5 text-destructive" />;
    case 'warming':       return <Hourglass className="h-3.5 w-3.5 text-muted-foreground" />;
    case 'no-envelope':   return <Activity className="h-3.5 w-3.5 text-muted-foreground" />;
  }
}
