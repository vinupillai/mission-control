/**
 * Computes the highest-severity cockpit alert across ALL currently-live
 * sessions, for the global side fly-in to render on every page.
 *
 * This is the cross-page eyes for the cockpit: when the user is on /activity
 * or /library, the cockpit chart isn't mounted but degradation can still be
 * happening. This hook polls the same endpoints the cockpit does (envelope,
 * per-session rolling, now-pulse, live sessions) and runs the shared
 * `recommend()` per session, returning the WORST alert.
 *
 * "Worst" ordering: critical > warn > info, ties broken by recency of last
 * activity (most-recently-active session wins). That keeps the banner
 * focused on the session you're most likely actively working in.
 */

import { useMemo } from 'react';
import { useLiveSessions, useNowPulse, usePersonalEnvelope, useLiveSessionsRolling } from './useApi';
import { recommend, type CockpitAlert, type AlertSeverity } from '@/lib/cockpit-recommend';
import type { LiveSession } from '@/lib/api';

const SEVERITY_RANK: Record<AlertSeverity, number> = { critical: 3, warn: 2, info: 1 };
const IDLE_THRESHOLD_MS = 60_000;

export type GlobalAlertEntry = { alert: CockpitAlert; sessionId: string };

export type GlobalAlertResult = {
  /** Highest-severity alert across all live sessions, or null if none. */
  alert: CockpitAlert | null;
  /** Session id the top alert belongs to. */
  sessionId: string | null;
  /** All active alerts across all sessions, ordered by severity (worst first). */
  alerts: GlobalAlertEntry[];
  /** Count of sessions with any active alert. Used by the sidebar bell badge. */
  activeCount: number;
};

export function useGlobalCockpitAlert(): GlobalAlertResult {
  const { data: live } = useLiveSessions();
  const { data: envelope } = usePersonalEnvelope('30d');
  const { data: pulse } = useNowPulse();

  const allSessions: LiveSession[] = live?.items ?? [];
  // Cap at 4 like the cockpit — alert only on the same set we'd chart.
  const sessions = allSessions.slice(0, 4);
  const sessionIds = sessions.map((s) => s.session_id);
  const rollingResults = useLiveSessionsRolling(sessionIds);

  return useMemo<GlobalAlertResult>(() => {
    if (sessions.length === 0 || !envelope) {
      return { alert: null, sessionId: null, alerts: [], activeCount: 0 };
    }

    const now = Date.now();
    type Entry = { alert: CockpitAlert; sessionId: string; lastActivityMs: number };
    const collected: Entry[] = [];

    sessions.forEach((s, i) => {
      const rolling = rollingResults[i]?.data;
      if (!rolling) return;
      const lastTs = s.last_activity ? new Date(s.last_activity).getTime() : 0;
      const idleMs = lastTs > 0 ? Math.max(0, now - lastTs) : Infinity;
      const isActive = idleMs < IDLE_THRESHOLD_MS;

      // Local copy of the cockpit's judge logic — kept in sync with that
      // file's Zone definitions. Pulled inline rather than imported to
      // avoid a circular dep through the chart component.
      const cur = rolling.current_eff;
      const pos = rolling.current_pos;
      let zone: 'top-quartile' | 'above-typical' | 'below-typical' | 'below-floor' | 'warming' | 'no-envelope';
      let p25: number | null = null;
      let p50: number | null = null;
      let p75: number | null = null;
      let consecutiveBelow = 0;

      if (rolling.warming_up) {
        zone = 'warming';
      } else if (cur == null || envelope.positions.length === 0) {
        zone = 'no-envelope';
      } else {
        p25 = interpAt(envelope.positions, envelope.p25, pos);
        p50 = interpAt(envelope.positions, envelope.p50, pos);
        p75 = interpAt(envelope.positions, envelope.p75, pos);
        zone =
          cur >= p75 ? 'top-quartile' :
          cur >= p50 ? 'above-typical' :
          cur >= p25 ? 'below-typical' :
          'below-floor';
        for (let j = rolling.positions.length - 1; j >= 0; j--) {
          const p = rolling.positions[j];
          const e = rolling.efficiency[j];
          const floor = interpAt(envelope.positions, envelope.p25, p);
          if (e < floor) consecutiveBelow += 1;
          else break;
        }
      }

      const sessionLabel = s.project ?? s.cwd ?? s.session_id.slice(0, 8);
      const alert = recommend({
        sessionLabel,
        isActive,
        zone,
        callsBelowFloor: consecutiveBelow,
        p25, p50, p75,
        currentEff: cur,
        currentCallPosition: pos,
        contextFillPct: s.context_fill_pct,
        // Risk signals from now-pulse are window-wide, not per session — we
        // attach them to ALL sessions. Rare false-positive: a loop in
        // session A might bias session B's alert, but in practice a 60s
        // cross-session loop signal only fires when the dominant session
        // is the one looping anyway.
        risk: pulse?.risk ?? {},
      });
      if (!alert) return;
      // Sidebar fly-in surfaces only ACTIVE sessions. An idle session may
      // still hold a below-floor alert from when it was running, but firing
      // a side-panel notification on a session the user isn't actively
      // working in is noise — they aren't watching it and can't act on it.
      // The per-session inline alert in the cockpit chart still renders
      // (it's tied to its own card), so historic state isn't hidden — it's
      // just kept out of the cross-page banner.
      if (!isActive) return;
      collected.push({ alert, sessionId: s.session_id, lastActivityMs: idleMs });
    });

    // Sort: severity desc; ties broken by most-recent activity (smaller idleMs).
    collected.sort((a, b) => {
      const sa = SEVERITY_RANK[a.alert.severity];
      const sb = SEVERITY_RANK[b.alert.severity];
      if (sb !== sa) return sb - sa;
      return a.lastActivityMs - b.lastActivityMs;
    });

    const top = collected[0] ?? null;
    return {
      alert: top?.alert ?? null,
      sessionId: top?.sessionId ?? null,
      alerts: collected.map((e) => ({ alert: e.alert, sessionId: e.sessionId })),
      activeCount: collected.length,
    };
  }, [sessions, envelope, pulse, rollingResults]);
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
