import { useHasLiveSessions, useIsLive } from '@/hooks/useApi';
import { cn } from '@/lib/utils';

/**
 * "Currently Live" pill — three modes, one component:
 *
 *   • <LiveChip sessionId={id} />   — per-session, driven by useIsLive
 *   • <LiveChip watchAny />         — runtime-wide, driven by useHasLiveSessions
 *                                     (Context hub tabs, Today aggregates)
 *   • <LiveChip live={bool} />      — explicit override for callers that
 *                                     have already computed liveness elsewhere
 *
 * Pulsating dot reuses the canonical pattern (relative inline-flex h-2 w-2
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

  if (!live) return null;

  const label = props.label ?? 'Currently Live';
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border border-chart-2/40 bg-chart-2/10 px-2 py-0.5 text-[10.5px] font-medium text-chart-2',
        props.className,
      )}
      title={
        'sessionId' in props
          ? 'This session is currently in-flight — every card on this page refetches every ~5 s.'
          : 'A session is in-flight on this runtime — these aggregates refresh every ~10 s while activity continues.'
      }
      aria-label={label}
    >
      <span className="relative inline-flex h-2 w-2">
        <span className="absolute inset-0 animate-ping rounded-full bg-chart-2" />
        <span className="relative inline-flex h-2 w-2 rounded-full bg-chart-2" />
      </span>
      {label}
    </span>
  );
}
