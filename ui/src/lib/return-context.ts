/** Cross-context return-trail store.
 *
 * When a user drills out of one Mission Control context into another via an
 * explicit drillTo, we save their original location + drill state to
 * sessionStorage and pass a short key in the URL. The destination renders a
 * <ReturnBanner> reading that key; clicking it restores the prior context
 * including the drill sheet that was open.
 *
 * Keys live in sessionStorage so they survive route changes within the same
 * tab session but vanish on tab close. Entries auto-expire after 1h. */

const STORAGE_KEY = 'mc:return-trail';
const TTL_MS = 60 * 60 * 1000;

export type ReturnContext = {
  /** Human-readable label for the back banner — e.g. "Anomaly · cache-bust" */
  label: string;
  /** Source URL to navigate back to — e.g. '/harness?tab=overview' */
  to: string;
  /** Optional drill state to restore on return */
  drill?: { kind: string; id: string; [k: string]: unknown };
  /** Page scroll position (px) at drill time. Restored on return so the user
   *  lands where they were looking, not at the top. */
  scrollY?: number;
  /** CSS selector for the element that triggered the drill (auto-derived
   *  from `document.activeElement` or the click event's currentTarget at
   *  drill time). On return, useFocusReturn scrolls this element into
   *  view and pulses it briefly so the user can re-anchor. */
  anchor?: string;
  /** Captured at — for TTL */
  ts: number;
};

function readAll(): Record<string, ReturnContext> {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function writeAll(obj: Record<string, ReturnContext>) {
  try { sessionStorage.setItem(STORAGE_KEY, JSON.stringify(obj)); } catch {
    /* sessionStorage may be disabled — tolerate silently. */
  }
}

function prune(obj: Record<string, ReturnContext>): Record<string, ReturnContext> {
  const now = Date.now();
  const fresh: Record<string, ReturnContext> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (now - v.ts < TTL_MS) fresh[k] = v;
  }
  return fresh;
}

export function pushReturnContext(ctx: Omit<ReturnContext, 'ts'>): string {
  const key = `r${Math.random().toString(36).slice(2, 10)}`;
  const all = prune(readAll());
  all[key] = { ...ctx, ts: Date.now() };
  writeAll(all);
  return key;
}

export function getReturnContext(key: string | undefined | null): ReturnContext | null {
  if (!key) return null;
  const all = prune(readAll());
  return all[key] ?? null;
}
