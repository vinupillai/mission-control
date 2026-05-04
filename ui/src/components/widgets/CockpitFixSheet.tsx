/**
 * Cockpit Fix sheet — full analysis surface for a cockpit alert. Slides in
 * from the right when the user clicks Fix on a cockpit alert card.
 *
 * Mounted at AppShell scope (see <GlobalFixSheet />) so its lifecycle is
 * independent of the alert components: poll-driven re-renders of the
 * source alert never destroy the sheet mid-read. The sheet snapshots the
 * alert at open time and shows that snapshot until the user closes it.
 *
 * Sections (in order):
 *   1. Header             — severity, title, resolved-pill
 *   2. Observations       — bullet list (real numbers)
 *   3. Diagnosis          — cause + confidence + reasoning, fused into one card
 *   4. Recommended action — primary action, prominent
 *   5. Other options      — nav buttons + a "in your terminal" subgroup
 *                           (manual steps with copy)
 *
 * Design rules (from product direction):
 *   - Manual things (compact, fresh-session, pause-session) are TEXT with a
 *     copy button — never pretend buttons. They can't be performed from
 *     the dashboard; clicking would be dishonest.
 *   - Navigation things (view-decay, review-errors) ARE buttons.
 *   - Each option appears once. Deduplicate primary against alternatives.
 *   - No wordy text. Short sections, real numbers, no filler.
 */

import { useMemo, useState } from 'react';
import {
  Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle,
} from '@/components/ui/sheet';
import {
  Activity, AlertOctagon, AlertTriangle, CheckCircle2, ChevronRight, Copy, Eye,
  PauseOctagon, PlayCircle, Terminal,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import {
  severityTone,
  type AlertAction, type AlertActionKind, type CockpitAlert,
} from '@/lib/cockpit-recommend';
import { useGlobalCockpitAlert } from '@/hooks/useGlobalCockpitAlert';
import { useManifest } from '@/lib/runtime';

export function CockpitFixSheet({
  open, onOpenChange, alert, sessionId,
}: {
  open: boolean;
  onOpenChange: (next: boolean) => void;
  alert: CockpitAlert | null;
  sessionId: string;
}) {
  // Detect "alert resolved while user is reading the sheet". We compare
  // the snapshot (`alert`/`sessionId` props) against the current live
  // alerts. If no live alert matches the snapshot, show a resolved pill at
  // the top of the sheet — but keep the sheet open so the user can finish
  // reading.
  const live = useGlobalCockpitAlert();
  const snapshotStillActive = useMemo(() => {
    if (!alert || !sessionId) return true;
    return live.alerts.some(
      (e) => e.sessionId === sessionId && e.alert.title === alert.title,
    );
  }, [alert, sessionId, live.alerts]);

  if (!alert) return null;
  const tone = severityTone(alert.severity);

  // "Other options" excludes the primary (already shown in the Recommended
  // Action slot above) and `open-cockpit` (we're already in cockpit
  // context). Walk alternatives only, dedupe by kind. Without seeding `seen`
  // with the primary's kind, the same action surfaces twice — exactly the
  // "Inspect per-tool latency" repeat that screen fatigue surfaced.
  const seen = new Set<AlertActionKind>([alert.primary.kind]);
  const deduped: AlertAction[] = [];
  for (const a of alert.alternatives) {
    if (a.kind === 'open-cockpit') continue;
    if (seen.has(a.kind)) continue;
    seen.add(a.kind);
    deduped.push(a);
  }
  const navOptions    = deduped.filter((a) => isNav(a.kind));
  const manualOptions = deduped.filter((a) => isManual(a.kind));

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right"
        className="w-[min(640px,calc(100vw-2rem))] overflow-y-auto p-0">
        <Header alert={alert} tone={tone} resolved={!snapshotStillActive} />

        <div className="space-y-5 px-6 py-5">
          {/* Observations — the raw numbers from your live data. */}
          <Section kicker="Observations">
            <Observations items={alert.observations} />
          </Section>

          {/* Diagnosis — cause + confidence + reasoning, fused. The previous
              split into "what I think" and "why I'm recommending" duplicated
              the same thought across two sections; one consolidated card
              reads faster and prevents the user from re-anchoring twice. */}
          <Section kicker="Diagnosis">
            <Conclusion alert={alert} reasoning={alert.reasoning} />
          </Section>

          <Section kicker="Recommended action">
            <RecommendedActionCard
              action={alert.primary}
              severity={alert.severity}
              sessionId={sessionId}
              onNavigated={() => onOpenChange(false)}
            />
          </Section>

          {(navOptions.length > 0 || manualOptions.length > 0) && (
            <Section kicker="Other options">
              {navOptions.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {navOptions.map((a) => (
                    <NavOptionButton key={a.kind} action={a} sessionId={sessionId}
                      onNavigated={() => onOpenChange(false)} />
                  ))}
                </div>
              )}
              {manualOptions.length > 0 && (
                <div className={cn('space-y-2', navOptions.length > 0 && 'pt-1')}>
                  <p className="text-[10.5px] uppercase tracking-wider text-muted-foreground/70">
                    In your terminal
                  </p>
                  <div className="space-y-3">
                    {manualOptions.map((a) => (
                      <ManualOption key={a.kind} action={a} />
                    ))}
                  </div>
                </div>
              )}
            </Section>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}

// ─── Sections ─────────────────────────────────────────────────────────────

function Header({
  alert, tone, resolved,
}: {
  alert: CockpitAlert;
  tone: { border: string; bg: string; text: string };
  resolved: boolean;
}) {
  const Icon = alert.severity === 'critical' ? AlertOctagon
             : alert.severity === 'warn'     ? AlertTriangle
             : Activity;
  return (
    <div className={cn('relative border-b px-6 py-5', tone.border, tone.bg)}>
      <div className={cn(
        'absolute inset-y-0 left-0 w-1',
        alert.severity === 'critical' ? 'bg-destructive'
        : alert.severity === 'warn'   ? 'bg-chart-1'
        : 'bg-muted-foreground/40',
      )} />
      <SheetHeader className="space-y-2 pl-2 text-left">
        <div className="flex flex-wrap items-center gap-2 text-[10.5px] uppercase tracking-wider text-muted-foreground">
          <Icon className={cn('h-4 w-4', tone.text)} />
          <span className={cn(
            'rounded-full px-1.5 py-0.5 font-medium',
            alert.severity === 'critical' ? 'bg-destructive/15 text-destructive'
            : alert.severity === 'warn'   ? 'bg-chart-1/15 text-chart-1'
            : 'bg-muted/40 text-muted-foreground',
          )}>{alert.severity}</span>
          <span>cockpit fix</span>
          {resolved && (
            <span className="inline-flex items-center gap-1 rounded-full border border-chart-2/45 bg-chart-2/10 px-1.5 py-0.5 text-chart-2">
              <CheckCircle2 className="h-3 w-3" />
              <span>no longer active</span>
            </span>
          )}
        </div>
        <SheetTitle className="text-base font-semibold leading-tight">
          {alert.title}
        </SheetTitle>
        <SheetDescription className="sr-only">
          Detailed analysis and the options you can take for this alert.
        </SheetDescription>
      </SheetHeader>
    </div>
  );
}

function Section({
  kicker, children,
}: {
  kicker: string;
  children: React.ReactNode;
}) {
  return (
    <section className="space-y-2">
      <h3 className="text-[10.5px] uppercase tracking-wider text-muted-foreground">
        {kicker}
      </h3>
      {children}
    </section>
  );
}

function Observations({ items }: { items: string[] }) {
  if (items.length === 0) {
    return <p className="text-[12px] text-muted-foreground">No observations captured.</p>;
  }
  return (
    <ul className="space-y-1.5">
      {items.map((o, i) => (
        <li key={i} className="flex gap-2 rounded-md border border-border/40 bg-muted/15 px-3 py-1.5 text-[12.5px] leading-relaxed text-foreground/90">
          <span className="select-none text-muted-foreground/60">•</span>
          <span>{o}</span>
        </li>
      ))}
    </ul>
  );
}

function Conclusion({
  alert, reasoning,
}: {
  alert: CockpitAlert;
  reasoning: string;
}) {
  const conf = alert.confidencePct;
  const fillTone =
    conf >= 65 ? 'bg-destructive' :
    conf >= 40 ? 'bg-chart-1' :
    'bg-muted-foreground/60';
  const labelTone =
    conf >= 65 ? 'text-destructive' :
    conf >= 40 ? 'text-chart-1' :
    'text-muted-foreground';

  return (
    <div className="space-y-3 rounded-md border border-border/60 bg-muted/15 p-3">
      <div className="flex items-center justify-between gap-3">
        <div className="text-[12.5px] text-foreground/90">
          Most consistent with{' '}
          <strong className="text-foreground">{alert.causeName}</strong>.
        </div>
        <div className="num shrink-0 text-[11px] uppercase tracking-wider text-muted-foreground">
          confidence{' '}
          <span className={cn('font-semibold', labelTone)}>{conf}%</span>
        </div>
      </div>
      <div className="h-1 overflow-hidden rounded-full bg-muted/50">
        <div
          className={cn('h-full', fillTone)}
          style={{ width: `${Math.max(0, Math.min(100, conf))}%` }}
        />
      </div>
      {reasoning && (
        <p className="whitespace-pre-line border-t border-border/40 pt-3 text-[12.5px] leading-relaxed text-foreground/85">
          {reasoning}
        </p>
      )}
    </div>
  );
}

// ─── Recommended action card (prominent) ─────────────────────────────────

function RecommendedActionCard({
  action, severity, sessionId, onNavigated,
}: {
  action: AlertAction;
  severity: 'critical' | 'warn' | 'info';
  sessionId: string;
  onNavigated: () => void;
}) {
  const tone =
    severity === 'critical' ? 'border-destructive/55 bg-destructive/5' :
    severity === 'warn'     ? 'border-chart-1/55 bg-chart-1/5' :
    'border-border/60 bg-muted/15';

  // Render manual actions as "instruction + copy" inside the recommended
  // card; navigation actions as a button. Same rule as the All-Options
  // section below, applied to the prominent primary slot.
  const isManualKind = isManual(action.kind);
  const vocab = useManualDetailVocab();
  const detail = isManualKind ? manualDetail(action.kind, vocab) : null;

  return (
    <div className={cn('rounded-md border p-4', tone)}>
      {isManualKind && detail ? (
        <ManualOptionInner action={action} prominent />
      ) : (
        <NavOptionButton action={action} sessionId={sessionId}
          onNavigated={onNavigated} prominent severity={severity} />
      )}
    </div>
  );
}

// ─── Navigation option (real button) ──────────────────────────────────────

function NavOptionButton({
  action, sessionId, onNavigated, prominent, severity,
}: {
  action: AlertAction;
  sessionId: string;
  onNavigated: () => void;
  prominent?: boolean;
  severity?: 'critical' | 'warn' | 'info';
}) {
  function go() {
    if (action.kind === 'view-decay') {
      window.location.href = `/context?tab=degradation&session=${encodeURIComponent(sessionId)}`;
    } else if (action.kind === 'review-errors') {
      window.location.href = `/session/${encodeURIComponent(sessionId)}?errors=1`;
    } else if (action.kind === 'open-cockpit') {
      window.location.href = '/live?tab=now';
    }
    onNavigated();
  }

  const prominentClass = severity === 'critical'
    ? 'border-destructive bg-destructive text-destructive-foreground hover:bg-destructive/90'
    : severity === 'warn'
    ? 'border-chart-1 bg-chart-1 text-foreground hover:bg-chart-1/90'
    : 'border-foreground/40 bg-popover text-foreground hover:bg-muted';

  return (
    <button
      type="button"
      onClick={go}
      className={cn(
        'inline-flex items-center gap-1.5 rounded-md border text-[12px] font-medium transition-colors',
        prominent
          ? `px-3.5 py-2 ${prominentClass}`
          : 'border-border/70 bg-popover px-3 py-2 text-foreground hover:bg-muted',
      )}
    >
      {iconFor(action.kind)}
      <span>{action.label}</span>
      <ChevronRight className="h-3.5 w-3.5 opacity-70" />
    </button>
  );
}

// ─── Manual option (text + copy) ──────────────────────────────────────────

function ManualOption({ action }: { action: AlertAction }) {
  return <ManualOptionInner action={action} prominent={false} />;
}

function ManualOptionInner({
  action, prominent,
}: {
  action: AlertAction;
  prominent: boolean;
}) {
  const vocab = useManualDetailVocab();
  const detail = manualDetail(action.kind, vocab);
  const [copied, setCopied] = useState(false);

  async function copy() {
    if (!detail.copyable) return;
    try {
      await navigator.clipboard.writeText(detail.copyable);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard may be blocked; silently degrade */
    }
  }

  return (
    <div className={cn(
      !prominent && 'rounded-md border border-border/60 bg-muted/15 p-3',
    )}>
      <div className="flex items-start gap-2">
        {iconFor(action.kind, 'manual')}
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className={cn(
            'font-semibold text-foreground',
            prominent ? 'text-[13px] leading-tight' : 'text-[12.5px]',
          )}>
            {detail.title}
          </div>
          <div className="text-[11.5px] leading-relaxed text-muted-foreground">
            {detail.description}
          </div>
          {detail.copyable && (
            <div className="flex items-center gap-2 pt-1">
              <code className="rounded bg-popover px-2 py-1 text-[11.5px] text-foreground ring-1 ring-inset ring-border/60">
                {detail.copyable}
              </code>
              <button
                type="button"
                onClick={copy}
                className="inline-flex items-center gap-1 rounded-md border border-border/60 bg-popover px-2 py-1 text-[10.5px] text-muted-foreground transition-colors hover:border-border hover:text-foreground"
              >
                <Copy className="h-3 w-3" />
                <span>{copied ? 'copied' : 'copy'}</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ─── Helpers ──────────────────────────────────────────────────────────────

function isManual(kind: AlertActionKind): boolean {
  return kind === 'compact' || kind === 'fresh-session'
      || kind === 'pause-session' || kind === 'set-alert-hook';
}

function isNav(kind: AlertActionKind): boolean {
  return kind === 'view-decay' || kind === 'review-errors';
}

type ManualDetailVocab = {
  resetCommand: string;
  agentPronoun: string;
  dispatcherCli: string;
  settingsPath: string;
};

function useManualDetailVocab(): ManualDetailVocab {
  const { manifest } = useManifest();
  return {
    resetCommand: manifest?.vocab.reset_command || '/compact',
    agentPronoun: manifest?.vocab.agent_pronoun ?? 'agent',
    dispatcherCli: manifest?.vocab.dispatcher_cli ?? 'agent',
    settingsPath: manifest?.substrate.settings_path ?? 'the runtime settings file',
  };
}

function manualDetail(kind: AlertActionKind, vocab: ManualDetailVocab): {
  title: string;
  description: string;
  copyable?: string;
} {
  const { resetCommand, agentPronoun, dispatcherCli, settingsPath } = vocab;
  switch (kind) {
    case 'compact':
      return {
        title: `${resetCommand} this session`,
        description:
          `Type ${resetCommand} in your live ${agentPronoun} session. Summarises conversation history into a compact form, freeing context space. Invalidates your prompt cache — next few calls will be more expensive until cache rewarms.`,
        copyable: resetCommand,
      };
    case 'fresh-session':
      return {
        title: 'Start a fresh session',
        description:
          `Open a new terminal: cd into the same workspace and run ${dispatcherCli}. The current session can stay open in another tab if you want to refer back. Cleanest reset; tool/model setup carries over.`,
        copyable: dispatcherCli,
      };
    case 'pause-session':
      return {
        title: 'Pause and redirect',
        description:
          `Press Esc in the session terminal to interrupt the current model turn. Type a new instruction that breaks the loop pattern (e.g. "Stop. Let's try a different approach."). ${resetCommand} alone often fails for stuck loops.`,
      };
    case 'set-alert-hook':
      return {
        title: 'Install a personal alert hook',
        description:
          `Not yet wired end-to-end. /api/actions/add-hook exists but doesn't check for duplicates — installing this manually right now would create duplicate entries in ${settingsPath} on repeat clicks. Coming soon with idempotency.`,
      };
    default:
      return { title: kind, description: '' };
  }
}

function iconFor(kind: AlertActionKind, slot: 'manual' | 'nav' = 'nav'): React.ReactNode {
  const cls = slot === 'manual'
    ? 'mt-0.5 h-4 w-4 shrink-0 text-muted-foreground'
    : 'h-3.5 w-3.5 shrink-0';
  switch (kind) {
    case 'compact':         return <Terminal className={cls} />;
    case 'fresh-session':   return <PlayCircle className={cls} />;
    case 'pause-session':   return <PauseOctagon className={cls} />;
    case 'view-decay':      return <Eye className={cls} />;
    case 'review-errors':   return <AlertTriangle className={cls} />;
    case 'set-alert-hook':  return <CheckCircle2 className={cls} />;
    case 'open-cockpit':    return <ChevronRight className={cls} />;
  }
}
