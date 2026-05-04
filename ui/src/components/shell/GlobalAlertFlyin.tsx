/**
 * Side fly-in alert mounted at AppShell scope. Shows on every page EXCEPT
 * /live when a cockpit signal at warn/critical level is firing for any
 * live session.
 *
 * Per product direction:
 *   - Title-only card. NO Fix button on the flyin (Fix lives on the
 *     cockpit). One primary action: "Go to cockpit". Plus dismiss X.
 *   - Severity-aware auto-dismiss: WARN dismisses itself after 45s of dwell;
 *     CRITICAL persists until manually dismissed or the underlying alert
 *     clears.
 *   - INFO-severity alerts never reach the flyin — they're "this is noise,
 *     don't act" advisories. Flyin = elevated only.
 *   - Bell on sidebar handles the "remind me persistently" job; flyin is
 *     the immediate poke.
 *
 * Suppression rules:
 *   - On /live: never shown (cockpit's inline alert is the canonical surface).
 *   - Dismissed: stays dismissed unless severity escalates higher than
 *     when dismissed.
 *   - Auto-dismiss: WARN dismisses itself after WARN_AUTO_DISMISS_MS.
 *     CRITICAL stays put until something happens.
 */

import { useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Activity, AlertOctagon, AlertTriangle, ChevronRight, X,
} from 'lucide-react';
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { useGlobalCockpitAlert } from '@/hooks/useGlobalCockpitAlert';
import { severityTone, type CockpitAlert } from '@/lib/cockpit-recommend';
import { cn } from '@/lib/utils';

const SEVERITY_RANK = { info: 1, warn: 2, critical: 3 } as const;
const WARN_AUTO_DISMISS_MS = 45_000;

type Dismissed = { sessionId: string; title: string; severityScore: number };

export function GlobalAlertFlyin() {
  const { alert, sessionId } = useGlobalCockpitAlert();
  const navigate = useNavigate();
  const router = useRouterState();
  const onCockpit = router.location.pathname.startsWith('/live');
  const [dismissed, setDismissed] = useState<Dismissed | null>(null);

  // Auto-elevate on severity escalation: a critical that arrives after the
  // user dismissed a warn should still poke them.
  useEffect(() => {
    if (!alert || !dismissed) return;
    const score = SEVERITY_RANK[alert.severity];
    if (score > dismissed.severityScore) setDismissed(null);
  }, [alert, dismissed]);

  // Globally surface only WARN + CRITICAL.
  const isElevated = alert && (alert.severity === 'warn' || alert.severity === 'critical');

  const visible = !!(isElevated && sessionId && !onCockpit
    && !(dismissed
      && dismissed.sessionId === sessionId
      && dismissed.title === alert!.title
      && dismissed.severityScore >= SEVERITY_RANK[alert!.severity]));

  // Severity-aware auto-dismiss timer. WARN auto-dismisses; CRITICAL doesn't.
  // Reset whenever a new alert key (sessionId+title) becomes visible.
  const alertKey = visible && alert && sessionId ? `${sessionId}|${alert.title}|${alert.severity}` : null;
  useEffect(() => {
    if (!alertKey || !alert || !sessionId) return;
    if (alert.severity !== 'warn') return;
    const timer = setTimeout(() => {
      setDismissed({
        sessionId,
        title: alert.title,
        severityScore: SEVERITY_RANK[alert.severity],
      });
    }, WARN_AUTO_DISMISS_MS);
    return () => clearTimeout(timer);
  }, [alertKey, alert, sessionId]);

  return (
    <AnimatePresence>
      {visible && alert && sessionId && (
        <motion.div
          key={`${sessionId}-${alert.title}`}
          initial={{ x: 'calc(100% + 24px)', opacity: 0 }}
          animate={{ x: 0, opacity: 1 }}
          exit={{ x: 'calc(100% + 24px)', opacity: 0 }}
          transition={{ type: 'spring', stiffness: 320, damping: 32 }}
          className="fixed bottom-6 right-6 z-50 w-[min(calc(100vw-3rem),26rem)]"
        >
          <FlyinCard
            alert={alert}
            onOpenCockpit={() => {
              navigate({ to: '/live', search: { tab: 'now' } as any });
              // After router commits and the page renders, scroll the cockpit
              // chart into view. We can't rely on the route mount alone — Live
              // has the Now Pulse card above the cockpit, so landing at the
              // top means the user has to scroll. Two retry windows handle
              // both fast (cached route) and slow (lazy chunk) loads.
              const scrollToCockpit = () => {
                const el = document.getElementById('live-cockpit');
                if (el) {
                  el.scrollIntoView({ behavior: 'smooth', block: 'start' });
                  return true;
                }
                return false;
              };
              setTimeout(() => { if (!scrollToCockpit()) setTimeout(scrollToCockpit, 400); }, 80);
            }}
            onDismiss={() => setDismissed({
              sessionId,
              title: alert.title,
              severityScore: SEVERITY_RANK[alert.severity],
            })}
          />
        </motion.div>
      )}
    </AnimatePresence>
  );
}

function FlyinCard({
  alert, onOpenCockpit, onDismiss,
}: {
  alert: CockpitAlert;
  onOpenCockpit: () => void;
  onDismiss: () => void;
}) {
  const tone = severityTone(alert.severity);
  const Icon = alert.severity === 'critical' ? AlertOctagon
             : alert.severity === 'warn'     ? AlertTriangle
             : Activity;

  return (
    <div className={cn(
      'relative overflow-hidden rounded-lg border bg-popover/95 shadow-2xl backdrop-blur',
      tone.border,
    )}>
      {/* Severity stripe down the left edge — peripheral-vision cue */}
      <div className={cn(
        'absolute inset-y-0 left-0 w-1',
        alert.severity === 'critical' ? 'bg-destructive'
        : alert.severity === 'warn'   ? 'bg-chart-1'
        : 'bg-muted-foreground/40',
      )} />

      <div className="space-y-2.5 pl-4 pr-3 py-3">
        {/* Row 1: severity badge + label + dismiss X */}
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-muted-foreground">
            <Icon className={cn('h-3.5 w-3.5', tone.text)} />
            <span className={cn(
              'rounded-full px-1.5 py-0.5 font-medium',
              alert.severity === 'critical' ? 'bg-destructive/15 text-destructive'
              : alert.severity === 'warn'   ? 'bg-chart-1/15 text-chart-1'
              : 'bg-muted/40 text-muted-foreground',
            )}>{alert.severity}</span>
            <span>cockpit alert</span>
          </div>
          <button
            type="button"
            onClick={onDismiss}
            className="-mr-1 -mt-0.5 rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            aria-label="Dismiss alert"
            title="Dismiss"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Row 2: full title (wraps, no truncation). The session label is
            already in the title (e.g. "mission-control · context bloat
            suspected"), so we let it wrap to two lines if needed. */}
        <div className="text-[13.5px] font-semibold leading-snug text-foreground">
          {alert.title}
        </div>

        {/* Row 3: ONE-LINE plain-language description. The "what is this
            alert for?" sentence the user actually wants to read. */}
        <div className="text-[11.5px] leading-relaxed text-muted-foreground">
          {alert.summary}
        </div>

        {/* Row 4: primary action — Go to cockpit */}
        <div className="flex justify-end pt-0.5">
          <button
            type="button"
            onClick={onOpenCockpit}
            className={cn(
              'inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11.5px] font-medium transition-colors',
              alert.severity === 'critical' ? 'border-destructive bg-destructive text-destructive-foreground hover:bg-destructive/90'
              : alert.severity === 'warn'   ? 'border-chart-1 bg-chart-1 text-foreground hover:bg-chart-1/90'
              : 'border-foreground/40 bg-popover text-foreground hover:bg-muted',
            )}
            title="Go to the cockpit to see full analysis and act on this alert"
          >
            <span>Go to cockpit</span>
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}
