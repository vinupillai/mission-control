import { Sparkles } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { CharterPrimitive } from '@/lib/api';

// ─── Same plain-English mapping as CellSheet ──────────────────────────────
//
// Charter primitives carry compact taxonomy identifiers (`context × sensor`)
// that don't read for users who don't know the doctrine. The hero card kicker
// shows the friendly label, and the per-card stat noun matches the
// control-type ("0 detections this week" / "0 interventions" etc.) instead of
// the generic "0 fires".

const COMPONENT_LABEL: Record<string, string> = {
  'agent-loop':    'Reasoning loop',
  'tools':         'Tool use',
  'permissions':   'Permissions',
  'context':       'Context management',
  'extensibility': 'Customisation',
  'persistence':   'Memory across sessions',
  'sub-agents':    'Sub-agent dispatch',
};

const CONTROL_TYPE_LABEL: Record<string, string> = {
  guide:  'Guidance',
  sensor: 'Detection',
  action: 'Auto-action',
  audit:  'Audit trail',
};

const ACTION_KIND_LABELS: Record<string, string> = {
  'add-hook':         'Adds a hook',
  'create-skill':     'Adds a skill',
  'create-agent':     'Adds a sub-agent',
  'enrich-memory':    'Saves a memory',
  'append-claude-md': 'Updates project memory',
  'create-command':   'Adds a slash command',
};

const ACTION_KIND_TONE: Record<string, string> = {
  'create-skill':     'border-chart-1/30 bg-chart-1/10 text-chart-1',
  'add-hook':         'border-chart-2/30 bg-chart-2/10 text-chart-2',
  'create-agent':     'border-chart-4/30 bg-chart-4/10 text-chart-4',
  'enrich-memory':    'border-chart-5/30 bg-chart-5/10 text-chart-5',
  'append-claude-md': 'border-chart-3/30 bg-chart-3/10 text-chart-3',
  'create-command':   'border-primary/30 bg-primary/10 text-primary',
};

function eventNoun(controlType: string): string {
  switch (controlType) {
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

export function HeroStrip({
  hero,
  onApply,
}: {
  hero: CharterPrimitive[];
  onApply: (primitive: CharterPrimitive) => void;
}) {
  // No priority gaps → render a single compact "all-quiet" card. This avoids
  // the prior triple-wallpaper anti-pattern (3 identical quote cards).
  if (hero.length === 0) {
    return (
      <Card className="border-dashed bg-muted/10">
        <CardContent className="flex items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-2 text-[11px]">
            <Sparkles className="h-3 w-3 text-chart-2" />
            <span className="font-medium text-foreground">Nothing urgent</span>
            <span className="text-muted-foreground">
              No high-priority gaps right now — your harness is reading quiet.
            </span>
          </div>
          <span className="text-[10px] italic text-muted-foreground/60">
            "Find the simplest solution; only increase complexity when needed." — Anthropic
          </span>
        </CardContent>
      </Card>
    );
  }

  // N priority gaps → render exactly N cards in an N-column grid. Cards always
  // span the available width so spacing rhythm survives any count.
  const cols = hero.length === 1 ? 'md:grid-cols-1'
             : hero.length === 2 ? 'md:grid-cols-2'
             :                     'md:grid-cols-3';
  return (
    <div className={cn('grid grid-cols-1 gap-3', cols)}>
      {hero.map((p) => (
        <PriorityCard key={p.id} primitive={p} onApply={onApply} />
      ))}
    </div>
  );
}

function PriorityCard({ primitive, onApply }: { primitive: CharterPrimitive; onApply: (p: CharterPrimitive) => void }) {
  const actionLabel = ACTION_KIND_LABELS[primitive.action.kind] ?? `Adds ${primitive.action.kind}`;
  const actionTone = ACTION_KIND_TONE[primitive.action.kind] ?? 'border-border/60 bg-muted/30 text-muted-foreground';
  const effortLabel = primitive.effort_minutes < 30 ? 'under 30 min'
                    : primitive.effort_minutes <= 60 ? '~1 hour'
                    : 'half-day project';

  // Friendly slice header — "Context management · Detection" instead of
  // "context × sensor". Falls back to the raw identifiers for components
  // we don't yet have a label for.
  const compLabel = COMPONENT_LABEL[primitive.component] ?? primitive.component;
  const ctLabel = CONTROL_TYPE_LABEL[primitive.control_type] ?? primitive.control_type;

  // Pain intensity from pain_norm (0..1) — chart-2 quiet → chart-1 mid → chart-5 hot.
  // The bar acts as a sparkline-equivalent for the rolled-up pain count; the
  // verbal summary below it carries the actual numbers.
  const intensityClass =
    primitive.pain_norm >= 0.75 ? 'bg-chart-5'
    : primitive.pain_norm >= 0.4 ? 'bg-chart-1'
    : primitive.pain_norm > 0    ? 'bg-chart-2'
    :                              'bg-muted-foreground/30';

  // Per-cell event noun — "detections" for sensor, "interventions" for
  // action, etc. Falls back to "events" for the catch-all.
  const noun = eventNoun(primitive.control_type);
  const activitySummary =
    primitive.pain === 0
      ? 'No signal yet — this would start measuring once installed.'
      : primitive.pain_norm >= 0.75
        ? `${primitive.pain} ${plural(noun, primitive.pain)} this week — frequent enough to warrant the install.`
        : primitive.pain_norm >= 0.4
          ? `${primitive.pain} ${plural(noun, primitive.pain)} this week — fires regularly.`
          : `${primitive.pain} ${plural(noun, primitive.pain)} this week.`;

  return (
    <Card className="flex h-full flex-col">
      <CardContent className="flex flex-1 flex-col gap-2 p-4">
        <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
          {compLabel} · {ctLabel}
        </div>
        <div className="text-sm font-medium leading-tight">{primitive.title}</div>
        <p className="line-clamp-2 text-[11px] leading-snug text-muted-foreground">
          {primitive.description}
        </p>
        <div className="flex-1 space-y-1.5">
          <div className="flex items-baseline gap-2">
            <span className="num text-xl sm:text-2xl font-semibold tracking-tight">{primitive.pain}</span>
            <span className="text-[10px] text-muted-foreground">{plural(noun, primitive.pain)} · this week</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span aria-hidden className={cn('h-1.5 w-12 rounded-full', intensityClass)} />
            <span className="text-[10px] text-muted-foreground">{activitySummary}</span>
          </div>
        </div>
        <div className="mt-auto flex items-center justify-between">
          <span className={cn('rounded-md border px-1.5 py-0.5 text-[10px]', actionTone)}>
            {actionLabel} · {effortLabel}
          </span>
          <Button size="sm" onClick={() => onApply(primitive)}>
            Install →
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
