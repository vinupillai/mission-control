import { useEffect, useState } from 'react';
import { onActionHistoryChange, recentlyTaken } from '@/lib/action-history';
import type { AlertActionKind } from '@/lib/cockpit-recommend';

/** Reactive hook over the action-history store. Re-renders when an action
 *  is recorded (in this tab via custom event, or another tab via storage
 *  event). Used by SmartAlert + GlobalAlertFlyin to filter out actions the
 *  user has just tried. */
export function useRecentlyTakenActions(sessionId: string | null | undefined): Set<AlertActionKind> {
  const [taken, setTaken] = useState<Set<AlertActionKind>>(
    () => sessionId ? recentlyTaken(sessionId) : new Set(),
  );
  useEffect(() => {
    if (!sessionId) {
      setTaken(new Set());
      return;
    }
    const update = () => setTaken(recentlyTaken(sessionId));
    update();
    return onActionHistoryChange(update);
  }, [sessionId]);
  // Refresh every 30s so cooldown expirations propagate without an explicit event.
  useEffect(() => {
    if (!sessionId) return;
    const id = setInterval(() => setTaken(recentlyTaken(sessionId)), 30_000);
    return () => clearInterval(id);
  }, [sessionId]);
  return taken;
}
