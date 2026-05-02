import { useNavigate } from '@tanstack/react-router';
import {
  ArrowUpRight, CheckCheck, Clock, MessageSquare, Sparkles, Terminal,
} from 'lucide-react';
import { useDrillNav } from '@/lib/use-drill-nav';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { LoadingState } from '@/components/widgets/charter/loading-states';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useLiveSessions, usePendingDecisions } from '@/hooks/useApi';
import { cn } from '@/lib/utils';
import { formatCount, formatCountUnit, formatDuration, formatRelativeTime, shortCwd } from '@/lib/format';
import type { LiveSession, PendingDecision } from '@/lib/api';

/** /live?tab=decisions — pending HITL questions surfaced by the dispatcher's
 *  `DECISION:` marker parser. Uses card + urgency-meter visual so it doesn't
 *  duplicate the Now waveform or the Signals scatter. */
export function LiveDecisionsTab() {
  const decisions = usePendingDecisions();
  const live = useLiveSessions();

  if (decisions.isLoading) return <Loading />;

  const items = decisions.data?.items ?? [];
  if (items.length === 0) {
    return <CalmEmpty liveSessions={live.data?.items ?? []} />;
  }

  // Oldest first — the card the user must answer right now sits at the top
  // of the rail. Age drives the urgency tier already; the sort makes the
  // visual order match the priority order.
  const sorted = [...items].sort(
    (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime(),
  );

  return (
    <div className="space-y-4">
      <Header count={sorted.length} />
      <div className="space-y-3">
        {sorted.map((d) => (
          <DecisionCard
            key={d.id}
            d={d}
            session={live.data?.items.find((s) => s.session_id === d.session_id) ?? null}
          />
        ))}
      </div>
    </div>
  );
}

function Loading() {
  return (
    <div className="space-y-3">
      <LoadingState label="Checking pending decisions…" height="h-20" />
      <LoadingState label="Loading session context…" height="h-28" />
    </div>
  );
}

// ─── Empty state ────────────────────────────────────────────────────────────
//
// The /live?tab=decisions surface is empty 99% of the time. Don't waste the
// canvas — surface the things that matter when there's nothing waiting:
// (1) reassurance that the parser is watching, (2) the live sessions a
// DECISION marker could come *from*, (3) a path back to the queue composer.

function CalmEmpty({ liveSessions }: { liveSessions: LiveSession[] }) {
  const navigate = useNavigate();

  return (
    <Card className="overflow-hidden border-chart-2/40 bg-gradient-to-br from-chart-2/[0.04] via-card to-card">
      <CardContent className="grid gap-8 px-8 py-12 lg:grid-cols-[1fr_auto] lg:items-center">
        <div className="space-y-4">
          <div className="flex items-center gap-3">
            <span className="relative inline-flex h-10 w-10 items-center justify-center rounded-full border border-chart-2/30 bg-chart-2/10">
              <CheckCheck className="h-5 w-5 text-chart-2" />
            </span>
            <div>
              <p className="text-base font-semibold">No pending decisions</p>
              <p className="text-xs text-muted-foreground">
                Parser is watching <span className="num">{formatCountUnit(liveSessions.length, 'live session')}</span> for
                {' '}<code className="rounded bg-muted px-1 font-mono text-[10px]">DECISION:</code> markers.
              </p>
            </div>
          </div>

          <p className="max-w-md text-sm text-muted-foreground">
            Stream-mode tasks pause when the model emits a {' '}
            <code className="rounded bg-muted px-1 font-mono text-[11px]">DECISION:</code>
            {' '}line. Each pause becomes a card here with the prompt, the session, and a
            reply box. While the queue is quiet, the dispatcher is idle.
          </p>

          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => navigate({ to: '/compose' })}
              className="gap-1.5"
            >
              <Sparkles className="h-3.5 w-3.5" />
              Queue a task
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => navigate({ to: '/live', search: { tab: 'now' } as never })}
              className="gap-1.5 text-muted-foreground"
            >
              See what's running now
              <ArrowUpRight className="h-3 w-3" />
            </Button>
          </div>
        </div>

        <SessionsAtRisk sessions={liveSessions} />
      </CardContent>
    </Card>
  );
}

// Sister panel inside the empty state — three live sessions whose next pause
// could land here. Uses a different visual grammar from PulseTile (compact
// rows) to avoid copying the Now tab.
function SessionsAtRisk({ sessions }: { sessions: LiveSession[] }) {
  const drillNav = useDrillNav();
  if (sessions.length === 0) {
    return (
      <div className="hidden w-72 lg:block">
        <div className="rounded-md border border-dashed border-border/60 bg-muted/10 px-4 py-6 text-center">
          <Terminal className="mx-auto h-4 w-4 text-muted-foreground/50" />
          <p className="num mt-2 text-[11px] text-muted-foreground">
            No live sessions
          </p>
        </div>
      </div>
    );
  }
  const top = sessions.slice(0, 3);
  return (
    <div className="w-full lg:w-72">
      <p className="mb-2 text-[10px] uppercase tracking-wider text-muted-foreground">
        Watching
      </p>
      <div className="space-y-1.5">
        {top.map((s) => (
          <button
            key={s.session_id}
            type="button"
            onClick={() =>
              drillNav(
                `/session/${s.session_id}`,
                `Session · ${s.project ?? s.session_id.slice(0, 6)}`,
              )
            }
            className="flex w-full items-center gap-2 rounded-md border bg-card px-3 py-2 text-left transition-colors hover:border-foreground/20 hover:bg-accent/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="relative inline-flex h-1.5 w-1.5 shrink-0">
              <span className="absolute inset-0 animate-ping rounded-full bg-chart-2/60" />
              <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-chart-2" />
            </span>
            <span className="min-w-0 flex-1 truncate text-[12px] font-medium">
              {s.project ?? s.session_id.slice(0, 8)}
            </span>
            <span className="num text-[10px] text-muted-foreground">
              {formatRelativeTime(s.last_activity)}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

// ─── Filled state ──────────────────────────────────────────────────────────

function Header({ count }: { count: number }) {
  return (
    <Card className="border-chart-5/40 bg-gradient-to-br from-chart-5/[0.06] via-card to-card">
      <CardHeader className="py-4">
        <div className="flex items-baseline justify-between gap-3">
          <div>
            <CardTitle className="flex items-center gap-2 text-sm text-chart-5">
              <MessageSquare className="h-4 w-4" />
              {formatCountUnit(count, 'pending decision')}
            </CardTitle>
            <CardDescription className="text-xs">
              Stream-mode tasks waiting on a reply · refreshes 15s
            </CardDescription>
          </div>
          <span className="num text-3xl font-semibold tracking-tight text-chart-5">
            {formatCount(count)}
          </span>
        </div>
      </CardHeader>
    </Card>
  );
}

function DecisionCard({
  d, session,
}: {
  d: PendingDecision;
  session: LiveSession | null;
}) {
  const drillNav = useDrillNav();
  const ageMs = Date.now() - new Date(d.created_at).getTime();
  // Urgency tiers: <2 min = green, <10 min = warn, >10 min = critical.
  const tier = ageMs < 2 * 60_000 ? 'fresh'
    : ageMs < 10 * 60_000 ? 'warm'
      : 'stale';
  const meta = {
    fresh:    { tone: 'border-chart-2/40', bar: 'bg-chart-2',     label: 'fresh' },
    warm:     { tone: 'border-chart-1/40', bar: 'bg-chart-1',     label: 'waiting' },
    stale:    { tone: 'border-chart-5/40', bar: 'bg-chart-5',     label: 'stale' },
  }[tier];

  // Urgency meter — visualises minutes elapsed against a 30-min ceiling.
  const meterPct = Math.min(100, (ageMs / (30 * 60_000)) * 100);

  return (
    <Card className={cn('flex flex-col', meta.tone)}>
      <CardContent className="grid gap-4 px-5 py-4 lg:grid-cols-[1fr_auto] lg:items-center">
        <div className="space-y-2">
          {/* Session + urgency badge */}
          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            {session?.project && (
              <Badge variant="outline" className="font-mono text-[10px]">
                {session.project}
              </Badge>
            )}
            {session?.model && (
              <Badge variant="outline" className="font-mono text-[10px]">
                {session.model.replace('claude-', '')}
              </Badge>
            )}
            <span className="num inline-flex items-center gap-1 text-muted-foreground">
              <Clock className="h-3 w-3" />
              waiting {formatDuration(ageMs)}
            </span>
            <Badge variant="outline" className={cn('text-[10px]', meta.tone)}>
              {meta.label}
            </Badge>
          </div>

          {/* The actual prompt */}
          <p className="text-sm leading-snug">{d.prompt}</p>

          {/* Cwd if known */}
          {session?.cwd && (
            <p className="num truncate text-[10px] text-muted-foreground">
              {shortCwd(session.cwd)}
            </p>
          )}

          {/* Urgency meter — distinct from "context fill" battery */}
          <Tooltip>
            <TooltipTrigger asChild>
              <div className="relative h-1 w-full max-w-md cursor-help overflow-hidden rounded-full bg-muted">
                <div
                  className={cn('absolute inset-y-0 left-0 rounded-full transition-all', meta.bar)}
                  style={{ width: `${meterPct}%` }}
                />
              </div>
            </TooltipTrigger>
            <TooltipContent side="top" className="text-[11px]">
              {tier === 'stale'
                ? `Older than 10 minutes — reply soon to unblock the run`
                : tier === 'warm'
                  ? `Waiting ${formatDuration(ageMs)} — still fresh, stale at 10 min`
                  : `Just arrived ${formatRelativeTime(d.created_at)}`}
            </TooltipContent>
          </Tooltip>
        </div>

        <div className="flex flex-col gap-1.5">
          <Button
            size="sm"
            onClick={() =>
              drillNav(
                `/decision/${d.id}`,
                `Decision · ${d.session_id?.slice(0, 6) ?? d.id}`,
              )
            }
            className="gap-1.5"
          >
            Reply
            <ArrowUpRight className="h-3 w-3" />
          </Button>
          {d.session_id && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() =>
                drillNav(
                  `/session/${d.session_id}`,
                  `Session · ${session?.project ?? d.session_id!.slice(0, 6)}`,
                )
              }
              className="num gap-1 text-[11px] text-muted-foreground"
            >
              Open session
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
