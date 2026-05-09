import { useIsLive } from '@/hooks/useApi';
import { cn } from '@/lib/utils';

/**
 * "Currently Live" pill rendered on per-session detail pages while the
 * viewed session is still streaming. Driven entirely by `useIsLive` —
 * disappears automatically once the session goes idle.
 *
 * Pulsating dot reuses the canonical pattern (relative inline-flex h-2 w-2
 * + animate-ping rounded-full bg-chart-2) shared with LiveSessionCard,
 * DailyBriefingCard, LiveNowTab so liveness reads identically across
 * every surface that surfaces it.
 */
export function LiveChip({
  sessionId,
  className,
}: {
  sessionId: string | null;
  className?: string;
}) {
  const live = useIsLive(sessionId);
  if (!live) return null;
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border border-chart-2/40 bg-chart-2/10 px-2 py-0.5 text-[10.5px] font-medium text-chart-2',
        className,
      )}
      title="This session is currently in-flight — every card on this page refetches every ~5 s."
      aria-label="Currently live session"
    >
      <span className="relative inline-flex h-2 w-2">
        <span className="absolute inset-0 animate-ping rounded-full bg-chart-2" />
        <span className="relative inline-flex h-2 w-2 rounded-full bg-chart-2" />
      </span>
      Currently Live
    </span>
  );
}
