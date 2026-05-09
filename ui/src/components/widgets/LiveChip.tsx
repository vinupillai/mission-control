import { useHasLiveSessions, useIsLive } from '@/hooks/useApi';
import { cn } from '@/lib/utils';

/**
 * Liveness pill — three modes, one component, two visual states:
 *
 *   • <LiveChip sessionId={id} />   — per-session, driven by useIsLive
 *   • <LiveChip watchAny />         — runtime-wide, driven by useHasLiveSessions
 *                                     (Context hub tabs, Today aggregates)
 *   • <LiveChip live={bool} />      — explicit override for callers that
 *                                     have already computed liveness elsewhere
 *
 * The slot is ALWAYS occupied so the user can tell at a glance whether the
 * dashboard is currently observing activity:
 *   • Live  → chart-2 bg/border, pulsating dot, "Currently Live"
 *   • Idle  → muted bg/border, static dot,    "No Activity"
 *
 * Live state reuses the canonical pattern (relative inline-flex h-2 w-2
 * + animate-ping rounded-full bg-chart-2) shared with LiveSessionCard,
 * DailyBriefingCard, LiveNowTab so liveness reads identically across
 * every surface that surfaces it.
 */
type Props =
  | { sessionId: string | null; watchAny?: never; live?: never; className?: string; label?: string }
  | { sessionId?: never; watchAny: true; live?: never; className?: string; label?: string }
  | { sessionId?: never; watchAny?: never; live: boolean; className?: string; label?: string };

export function LiveChip(props: Props) {
  // Compute liveness in a stable order — every branch calls the same hooks
  // so React rules-of-hooks aren't violated by the prop variant.
  const sessionLive = useIsLive('sessionId' in props ? (props.sessionId ?? null) : null);
  const anyLive = useHasLiveSessions();

  let live: boolean;
  if ('live' in props && props.live !== undefined) live = props.live;
  else if ('watchAny' in props && props.watchAny) live = anyLive;
  else live = sessionLive;

  const label = props.label ?? (live ? 'Currently Live' : 'No Activity');

  const tooltip = live
    ? 'sessionId' in props
      ? 'This session is currently in-flight — every card on this page refetches every ~5 s.'
      : 'A session is in-flight on this runtime — these aggregates refresh every ~10 s while activity continues.'
    : 'No session is currently active. Cards refresh on a slow fallback cadence (60 s).';

  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10.5px] font-medium',
        live
          ? 'border-chart-2/40 bg-chart-2/10 text-chart-2'
          : 'border-border bg-muted/40 text-muted-foreground',
        props.className,
      )}
      title={tooltip}
      aria-label={label}
    >
      <span className="relative inline-flex h-2 w-2">
        {live && <span className="absolute inset-0 animate-ping rounded-full bg-chart-2" />}
        <span
          className={cn(
            'relative inline-flex h-2 w-2 rounded-full',
            live ? 'bg-chart-2' : 'bg-muted-foreground/50',
          )}
        />
      </span>
      {label}
    </span>
  );
}
