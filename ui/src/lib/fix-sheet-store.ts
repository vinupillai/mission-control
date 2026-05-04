/**
 * Tiny global store for the cockpit Fix sheet.
 *
 * Why this exists: the Fix sheet was originally embedded inside AlertCard
 * (inline cockpit) and FlyinCard (global). Both of those components churn
 * on every alert poll — recommend() returns a fresh object, AnimatePresence
 * remounts on title-key change, etc. Each remount destroyed the sheet, even
 * if the user was actively reading it.
 *
 * Solution: hoist the sheet to AppShell scope. Open/close via this store.
 * Sheet snapshots the alert at the moment of opening and ignores subsequent
 * prop churn — the user reads the analysis they asked for, even as the
 * underlying live alert shifts. Closing returns to live state.
 */

import { useEffect, useState } from 'react';
import type { CockpitAlert } from './cockpit-recommend';

type SheetState = {
  open: boolean;
  alert: CockpitAlert | null;
  sessionId: string | null;
};

let state: SheetState = { open: false, alert: null, sessionId: null };
const listeners = new Set<() => void>();

function notify() {
  for (const fn of listeners) fn();
}

export function openFixSheet(alert: CockpitAlert, sessionId: string): void {
  state = { open: true, alert, sessionId };
  notify();
}

export function closeFixSheet(): void {
  // Keep the snapshot data on close so the closing animation doesn't see
  // null mid-transition. New `openFixSheet` call replaces it cleanly.
  state = { ...state, open: false };
  notify();
}

export function useFixSheetState(): SheetState {
  const [snapshot, setSnapshot] = useState(state);
  useEffect(() => {
    const listener = () => setSnapshot({ ...state });
    listeners.add(listener);
    listener();  // sync initial
    return () => { listeners.delete(listener); };
  }, []);
  return snapshot;
}
