import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from '@/components/ui/sheet';
import { LoadingState } from '@/components/widgets/charter/loading-states';
import { Separator } from '@/components/ui/separator';
import { Button } from '@/components/ui/button';
import { MiniBars } from '@/components/charts/MiniBars';
import { useCharterCell } from '@/hooks/useApi';
import { formatCount } from '@/lib/format';
import { useDrillNav } from '@/lib/use-drill-nav';
import { ArrowUpRight, Check, Trash2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { CharterPrimitive } from '@/lib/api';

// ─── Plain-English mapping for charter taxonomy ───────────────────────────
//
// The charter API speaks in compact identifiers (`context × sensor`) that
// only make sense once you know the doctrine. Surface labels + 1-line
// blurbs make the cell self-explanatory: a user opening the sheet learns
// what this slice of the harness is for and what kind of work lives here.

const COMPONENT_META: Record<string, { label: string; blurb: string }> = {
  'agent-loop':    { label: 'Reasoning loop',         blurb: 'How the agent thinks step-by-step — turns, retries, when it stops.' },
  'tools':         { label: 'Tool use',               blurb: 'The toolkit the agent reaches for — read, edit, search, shell, MCP servers.' },
  'permissions':   { label: 'Permissions',            blurb: 'Which actions the agent runs without asking, and which require your confirmation.' },
  'context':       { label: 'Context management',     blurb: 'How much memory the agent carries between turns — token budget, what to keep, what to drop.' },
  'extensibility': { label: 'Customisation',          blurb: 'How you tailor the agent — hooks, skills, plugins, MCP servers.' },
  'persistence':   { label: 'Memory across sessions', blurb: 'What the agent remembers when you start a new session — project notes, learned preferences.' },
  'sub-agents':    { label: 'Sub-agent dispatch',     blurb: 'Spawning child agents to handle sub-tasks while the parent stays focused.' },
};

const CONTROL_TYPE_META: Record<string, { label: string; blurb: string }> = {
  guide:  { label: 'Guidance',    blurb: 'Tells the agent how to behave — skills, system prompts, project rules.' },
  sensor: { label: 'Detection',   blurb: 'Watches what the agent does and flags patterns — observers that don\'t intervene.' },
  action: { label: 'Auto-action', blurb: 'Steps in automatically when something happens — hooks that intervene, allow-list rules.' },
  audit:  { label: 'Audit trail', blurb: 'Records evidence for later review — action history, journals, logs.' },
};

const EXTENSION_TIER_META: Record<string, { label: string; blurb: string }> = {
  hook:        { label: 'Hooks',                blurb: 'Small settings entries that fire on tool calls — cheap, run in-process.' },
  skill:       { label: 'Skills',               blurb: 'Discoverable behaviour patterns the agent reaches for by description.' },
  plugin:      { label: 'Plugins',              blurb: 'Multi-file extension packages — bigger surface, broader effect.' },
  mcp:         { label: 'MCP servers',          blurb: 'External tool servers — run out-of-process, ship their tool schemas to every prompt.' },
  agent:       { label: 'Sub-agent personas',   blurb: 'Specialised agents the parent can dispatch for sub-tasks.' },
  'claude-md': { label: 'Project memory notes', blurb: 'Notes in CLAUDE.md / AGENTS.md — long-lived, loaded on every session.' },
  command:     { label: 'Slash commands',       blurb: 'Reusable / commands you invoke by name.' },
};

// Charter API uses verb-form action kinds in `inv.action.kind` ('add-hook',
// 'create-skill', etc.) — different from the noun form on `ActionRequest`.
// Map both shapes to friendly labels so the user sees "Adds a hook" rather
// than the verb identifier.
const ACTION_KIND_LABELS: Record<string, string> = {
  'add-hook':         'Adds a hook',
  'create-skill':     'Adds a skill',
  'create-agent':     'Adds a sub-agent',
  'enrich-memory':    'Saves a memory',
  'append-claude-md': 'Updates project memory',
  'create-command':   'Adds a slash command',
  // Noun forms, in case any caller passes them through unmapped:
  hook: 'Adds a hook', skill: 'Adds a skill', agent: 'Adds a sub-agent',
  memory: 'Saves a memory', claude_md: 'Updates project memory', command: 'Adds a slash command',
};

// Word for "the thing being detected/done" tuned per control-type — used
// in pluralised "{N} signals in 7d" copy below the investment cards.
function eventNoun(axisVal: string | null): string {
  switch (axisVal) {
    case 'sensor': return 'detection';
    case 'action': return 'intervention';
    case 'audit':  return 'event logged';
    case 'guide':  return 'guidance hit';
    default:       return 'event';
  }
}

function plural(noun: string, n: number): string {
  if (n === 1) return noun;
  if (noun.endsWith('y')) return noun.slice(0, -1) + 'ies';
  return noun + 's';
}

export function CellSheet({
  open,
  onOpenChange,
  component,
  lens,
  axisVal,
  onApply,
  onUninstall,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  component: string | null;
  lens: string | null;
  axisVal: string | null;
  onApply: (p: CharterPrimitive) => void;
  onUninstall: (actionId: number) => void;
}) {
  const drillNav = useDrillNav();
  const { data, isLoading } = useCharterCell(component, lens, axisVal);

  // Plain-English title + intro paragraph derived from the lookup tables.
  const compMeta = component ? COMPONENT_META[component] : null;
  const axisMeta = lens === 'control_types'
    ? (axisVal ? CONTROL_TYPE_META[axisVal] : null)
    : (axisVal ? EXTENSION_TIER_META[axisVal] : null);
  const friendlyTitle = compMeta && axisMeta
    ? `${compMeta.label} · ${axisMeta.label}`
    : `${component} × ${axisVal}`;
  const intro = compMeta && axisMeta
    ? `${compMeta.blurb} ${axisMeta.blurb}`
    : '';

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-[600px] sm:max-w-[600px]">
        <SheetHeader>
          <SheetTitle>{friendlyTitle}</SheetTitle>
          {intro ? (
            <SheetDescription className="text-xs leading-relaxed">{intro}</SheetDescription>
          ) : null}
        </SheetHeader>

        {isLoading || !data ? (
          <div className="mt-4 space-y-4">
            <LoadingState label="Loading cell summary…" height="h-32" />
            <LoadingState label="Loading recommendations…" height="h-48" />
          </div>
        ) : (
          <div className="mt-4 max-h-[calc(100vh-120px)] space-y-5 overflow-y-auto pr-2">
            <CellOverview
              deployedCount={data.summary.deployed_count}
              mapped={data.summary.mapped}
              peakPerDay={data.summary.peak_per_day}
              painTrend={data.pain_trend}
              eventLabel={eventNoun(axisVal)}
            />

            <Separator />

            {/* What you can add — renamed from "Investments". The user reads
                this as "concrete additions to your harness", not "leverage
                rankings". Sort order still respects the API's leverage
                ordering (highest first); we just don't expose the word. */}
            <div>
              <p className="mb-2 text-xs font-medium">What you can add</p>
              <p className="mb-3 text-[11px] text-muted-foreground">
                Highest-impact additions are listed first. Each one is a single install action — review the dry-run diff before it writes anything.
              </p>
              <div className="space-y-2">
                {data.investments.length === 0 && (
                  <p className="text-[11px] italic text-muted-foreground">
                    Nothing to add — every recommendation for this slice is already in place.
                  </p>
                )}
                {data.investments.map((inv) => (
                  <InvestmentRow
                    key={inv.id}
                    investment={inv}
                    eventNoun={eventNoun(axisVal)}
                    onApply={() => onApply(inv)}
                  />
                ))}
              </div>
            </div>

            {data.deployed.length > 0 ? (
              <>
                <Separator />
                <div>
                  <p className="mb-2 text-xs font-medium">What's already running</p>
                  <p className="mb-3 text-[11px] text-muted-foreground">
                    Items already installed in this slice. The outcome reflects whether the underlying signal got better, worse, or stayed the same in the 14 days after install.
                  </p>
                  <ul className="space-y-2">
                    {data.deployed.map((d) => (
                      <DeployedRow
                        key={d.id}
                        item={d}
                        eventNoun={eventNoun(axisVal)}
                        onUninstall={onUninstall}
                      />
                    ))}
                  </ul>
                </div>
              </>
            ) : null}

            <Separator />

            <button
              type="button"
              data-anchor-id={`charter-cell-${component}-${axisVal}`}
              onClick={() =>
                drillNav(
                  `/harness/charter/${component}/${axisVal}`,
                  `Charter · ${friendlyTitle}`,
                )
              }
              className="flex items-center gap-1 text-[11px] text-primary hover:underline"
            >
              View the full page for this slice
              <ArrowUpRight className="h-3 w-3" />
            </button>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

// ─── Top-of-sheet overview — coverage + recent activity ───────────────────

function CellOverview({
  deployedCount, mapped, peakPerDay, painTrend, eventLabel,
}: {
  deployedCount: number;
  mapped: number;
  peakPerDay: number;
  painTrend: { date: string; count: number }[];
  eventLabel: string;
}) {
  const totalEvents = painTrend.reduce((s, t) => s + t.count, 0);
  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
      {/* Coverage — telemetry on the catalogue side ("X of Y") replaces
          the donut. Tighter, more readable at a glance. */}
      <div className="rounded-md border bg-muted/20 p-3">
        <p className="text-[10px] uppercase tracking-wider text-muted-foreground">Coverage</p>
        <div className="mt-1 flex items-baseline gap-2">
          <span className="num text-xl sm:text-2xl font-semibold text-chart-2">{formatCount(deployedCount)}</span>
          <span className="num text-sm text-muted-foreground">of {formatCount(mapped)} in place</span>
        </div>
        <p className="mt-1 text-[11px] text-muted-foreground">
          {mapped === 0
            ? 'No recommendations in this slice yet.'
            : deployedCount === mapped
              ? 'Every recommendation here is installed.'
              : `${formatCount(mapped - deployedCount)} ${plural('recommendation', mapped - deployedCount)} not yet installed.`}
        </p>
      </div>

      {/* Recent activity — was "Pain trend". Shows actual event count over
          30 days; renamed using the per-cell event noun so the user sees
          "detections" / "interventions" / "events logged" depending on
          which slice they're inspecting. */}
      <div className="rounded-md border bg-muted/20 p-3">
        <p className="text-[10px] uppercase tracking-wider text-muted-foreground">
          Recent activity · 30 days
        </p>
        <MiniBars
          height={48}
          bars={painTrend.map((t) => ({ label: t.date, value: t.count }))}
        />
        <p className="mt-1 text-[11px] text-muted-foreground">
          {totalEvents === 0
            ? `No ${plural(eventLabel, 0)} recorded in the last 30 days.`
            : `${formatCount(totalEvents)} ${plural(eventLabel, totalEvents)} · peak ${formatCount(peakPerDay)} on the busiest day.`}
        </p>
      </div>
    </div>
  );
}

// ─── A single recommendation card ─────────────────────────────────────────

type Investment = {
  id: string;
  title: string;
  description: string;
  pain: number;
  action: { kind: string };
  charter: { axiom: number | null; component: number | null; improvement: number | null };
};

function InvestmentRow({
  investment, eventNoun, onApply,
}: {
  investment: Investment;
  eventNoun: string;
  onApply: () => void;
}) {
  const actionLabel = ACTION_KIND_LABELS[investment.action.kind] ?? `Adds ${investment.action.kind}`;
  return (
    <div className="rounded-md border p-3 transition-colors hover:bg-muted/20">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-xs font-medium">{investment.title}</span>
        <span className="num text-[10px] text-muted-foreground">
          {investment.pain > 0
            ? `${formatCount(investment.pain)} ${plural(eventNoun, investment.pain)} · last 7 days`
            : 'No recent signal yet'}
        </span>
      </div>
      <p className="mt-1 line-clamp-2 text-[11px] text-muted-foreground">{investment.description}</p>
      <div className="mt-2 flex items-center justify-between gap-2">
        <span className="rounded-md border bg-muted/30 px-2 py-0.5 text-[10px] uppercase tracking-wider text-muted-foreground">
          {actionLabel}
        </span>
        <Button size="sm" variant="outline" onClick={onApply}>Install →</Button>
      </div>
    </div>
  );
}

// ─── A single deployed item with outcome and uninstall ────────────────────

type Deployed = {
  id: string;
  title: string;
  outcome: string;
  action_id: number | null;
  pain_pre: number;
  pain_post: number;
};

function DeployedRow({
  item, eventNoun, onUninstall,
}: {
  item: Deployed;
  eventNoun: string;
  onUninstall: (actionId: number) => void;
}) {
  const summary = describeOutcome(item, eventNoun);
  return (
    <li className="group rounded-md border p-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-[11px] font-medium">
          <Check className="h-3 w-3 text-chart-2" />
          {item.title}
        </span>
        {item.action_id != null ? (
          <button
            type="button"
            aria-label="Uninstall"
            className="opacity-0 transition-opacity hover:text-destructive group-hover:opacity-100"
            onClick={() => onUninstall(item.action_id!)}
            title="Uninstall this item"
          >
            <Trash2 className="h-3 w-3" />
          </button>
        ) : null}
      </div>
      <p className={cn('mt-1 text-[11px] leading-snug', summary.tone)}>
        {summary.text}
      </p>
    </li>
  );
}

// Outcome → plain-English sentence with the per-cell event noun. The
// number-heavy pre/post stat boxes were jargony — a single readable line
// carries the same information ("fires dropped from 24 to 8 over 14 days").
function describeOutcome(
  item: Deployed,
  eventNoun: string,
): { text: string; tone: string } {
  const noun = plural(eventNoun, item.pain_pre);
  const nounPost = plural(eventNoun, item.pain_post);
  if (item.action_id == null) {
    return {
      text: 'Detected from your existing setup — no install record to measure against.',
      tone: 'text-muted-foreground',
    };
  }
  const totalSignal = item.pain_pre + item.pain_post;
  if (totalSignal === 0) {
    return {
      text: 'Installed but nothing has fired yet — no measurable effect either way.',
      tone: 'text-muted-foreground',
    };
  }
  const delta = item.pain_post - item.pain_pre;
  if (item.outcome === 'effective' || (delta < 0 && Math.abs(delta) >= 1)) {
    return {
      text: `Working — ${noun} dropped from ${formatCount(item.pain_pre)} to ${formatCount(item.pain_post)} over 14 days (${formatCount(Math.abs(delta))} fewer).`,
      tone: 'text-chart-2',
    };
  }
  if (item.outcome === 'regression' || delta > 0) {
    return {
      text: `Got noisier — ${nounPost} climbed from ${formatCount(item.pain_pre)} to ${formatCount(item.pain_post)} over 14 days. Worth investigating.`,
      tone: 'text-destructive',
    };
  }
  return {
    text: `Holding steady — ${formatCount(item.pain_pre)} ${noun} before, ${formatCount(item.pain_post)} after.`,
    tone: 'text-muted-foreground',
  };
}
