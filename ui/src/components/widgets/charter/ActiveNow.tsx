import { Radio, MessageCircle, AlertCircle, ArrowRight } from 'lucide-react';
import { useDrillNav } from '@/lib/use-drill-nav';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { LoadingState } from '@/components/widgets/charter/loading-states';
import { useLiveSessions, usePendingDecisions, useAttention } from '@/hooks/useApi';
import { formatCount, formatRelativeTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { LiveSession, PendingDecision, AttentionItem } from '@/lib/api';

/**
 * Three live monitor cards in a row — what's happening *right now* in the
 * harness. When all three are quiet, collapses to a single "nothing demanding
 * attention" card so the row doesn't read as broken.
 */
export function ActiveNow() {
  const { data: live } = useLiveSessions();
  const { data: pending } = usePendingDecisions();
  const { data: att } = useAttention();

  // Each card resolves on its own hook — render shells while their data flies.
  if (!live || !pending || !att) {
    return (
      <div className="grid grid-cols-1 items-stretch gap-3 md:grid-cols-3">
        {live ? (
          <LiveSessionsCard sessions={live.items ?? []} />
        ) : (
          <LoadingState label="Live sessions…" height="h-[120px]" />
        )}
        {pending ? (
          <PendingDecisionsCard decisions={pending.items ?? []} />
        ) : (
          <LoadingState label="Pending decisions…" height="h-[120px]" />
        )}
        {att ? (
          <AttentionCard items={(att.items ?? []).filter((a) => a.severity !== 'info')} />
        ) : (
          <LoadingState label="Attention…" height="h-[120px]" />
        )}
      </div>
    );
  }

  const sessions = live.items ?? [];
  const decisions = pending.items ?? [];
  const attentionItems = (att.items ?? []).filter((a) => a.severity !== 'info');

  if (sessions.length === 0 && decisions.length === 0 && attentionItems.length === 0) {
    return (
      <Card>
        <CardContent className="flex items-center justify-between gap-3 py-3">
          <div className="flex items-center gap-2">
            <span className="h-2 w-2 rounded-full bg-chart-2/70" aria-hidden />
            <span className="text-xs font-medium">Quiet</span>
            <span className="text-[11px] text-muted-foreground">
              — nothing demanding attention right now.
            </span>
          </div>
          <span className="text-[10px] uppercase tracking-wider text-muted-foreground">live</span>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="grid grid-cols-1 items-stretch gap-3 md:grid-cols-3">
      <LiveSessionsCard sessions={sessions} />
      <PendingDecisionsCard decisions={decisions} />
      <AttentionCard items={attentionItems} />
    </div>
  );
}

// ─── Card A — Live sessions ────────────────────────────────────────────────

function LiveSessionsCard({ sessions }: { sessions: LiveSession[] }) {
  const drillNav = useDrillNav();
  const top = sessions.slice(0, 3);

  return (
    <Card className="flex h-full flex-col">
      <CardContent className="flex flex-1 flex-col gap-2 p-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-muted-foreground">
            <Radio className={cn('h-3 w-3', sessions.length > 0 ? 'text-chart-5' : 'text-muted-foreground/60')} />
            Live sessions
          </div>
          <span className={cn('num text-lg font-semibold tabular-nums', sessions.length > 0 ? 'text-chart-5' : 'text-muted-foreground')}>
            {formatCount(sessions.length)}
          </span>
        </div>
        {sessions.length === 0 ? (
          <p className="flex-1 text-[11px] italic text-muted-foreground">
            No sessions running right now.
          </p>
        ) : (
          <ul className="flex-1 space-y-1">
            {top.map((s) => (
              <li key={s.session_id}>
                <button
                  type="button"
                  data-anchor-id={`activenow-session-${s.session_id}`}
                  onClick={() =>
                    drillNav(
                      `/session/${s.session_id}`,
                      `Session · ${s.project ?? s.session_id.slice(0, 6)}`,
                    )
                  }
                  className="flex w-full items-baseline justify-between gap-2 text-left text-[11px] hover:text-foreground"
                >
                  <span className="truncate text-foreground/85">
                    {s.project ?? '—'} · {s.model ?? '—'}
                  </span>
                  <span className="num shrink-0 text-[10px] text-muted-foreground">
                    {formatRelativeTime(s.started_at ?? s.last_activity)}
                  </span>
                </button>
              </li>
            ))}
            {sessions.length > top.length && (
              <li className="text-[10px] text-muted-foreground">
                +{formatCount(sessions.length - top.length)} more
              </li>
            )}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

// ─── Card B — Pending decisions ────────────────────────────────────────────

function PendingDecisionsCard({ decisions }: { decisions: PendingDecision[] }) {
  const drillNav = useDrillNav();
  const top = decisions.slice(0, 3);

  return (
    <Card className="flex h-full flex-col">
      <CardContent className="flex flex-1 flex-col gap-2 p-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-muted-foreground">
            <MessageCircle className={cn('h-3 w-3', decisions.length > 0 ? 'text-chart-1' : 'text-muted-foreground/60')} />
            Pending decisions
          </div>
          <span className={cn('num text-lg font-semibold tabular-nums', decisions.length > 0 ? 'text-chart-1' : 'text-muted-foreground')}>
            {formatCount(decisions.length)}
          </span>
        </div>
        {decisions.length === 0 ? (
          <p className="flex-1 text-[11px] italic text-muted-foreground">
            No decisions waiting.
          </p>
        ) : (
          <ul className="flex-1 space-y-1">
            {top.map((d) => (
              <li key={d.id}>
                <button
                  type="button"
                  data-anchor-id={`activenow-decision-${d.id}`}
                  onClick={() =>
                    drillNav(
                      `/decision/${d.id}`,
                      `Decision · ${d.prompt ? d.prompt.slice(0, 32) : d.id}`,
                    )
                  }
                  className="group flex w-full items-baseline justify-between gap-2 text-left text-[11px]"
                >
                  <span className="truncate text-foreground/85">{d.prompt || 'Awaiting reply'}</span>
                  <span className="inline-flex shrink-0 items-center gap-0.5 text-[10px] text-muted-foreground group-hover:text-foreground">
                    answer
                    <ArrowRight className="h-3 w-3" />
                  </span>
                </button>
              </li>
            ))}
            {decisions.length > top.length && (
              <li className="text-[10px] text-muted-foreground">
                +{formatCount(decisions.length - top.length)} more
              </li>
            )}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

// ─── Card C — Attention ────────────────────────────────────────────────────

function AttentionCard({ items }: { items: AttentionItem[] }) {
  const top = items.slice(0, 3);
  const hasCritical = items.some((i) => i.severity === 'critical');

  return (
    <Card className="flex h-full flex-col">
      <CardContent className="flex flex-1 flex-col gap-2 p-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-muted-foreground">
            <AlertCircle className={cn('h-3 w-3', hasCritical ? 'text-chart-5' : items.length > 0 ? 'text-chart-1' : 'text-muted-foreground/60')} />
            Attention
          </div>
          <span className={cn('num text-lg font-semibold tabular-nums', hasCritical ? 'text-chart-5' : items.length > 0 ? 'text-chart-1' : 'text-muted-foreground')}>
            {formatCount(items.length)}
          </span>
        </div>
        {items.length === 0 ? (
          <p className="flex-1 text-[11px] italic text-muted-foreground">
            All quiet on the harness.
          </p>
        ) : (
          <ul className="flex-1 space-y-1">
            {top.map((a, i) => (
              <li key={i} className="flex items-start gap-1.5 text-[11px] leading-snug">
                <Badge
                  variant="outline"
                  className={cn(
                    'h-4 shrink-0 px-1 py-0 text-[9px] uppercase',
                    a.severity === 'critical'
                      ? 'border-chart-5/40 text-chart-5'
                      : 'border-chart-1/40 text-chart-1',
                  )}
                >
                  {a.severity}
                </Badge>
                <span className="flex-1 text-foreground/85">{a.message}</span>
              </li>
            ))}
            {items.length > top.length && (
              <li className="text-[10px] text-muted-foreground">
                +{formatCount(items.length - top.length)} more
              </li>
            )}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
