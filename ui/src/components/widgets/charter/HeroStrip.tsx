import { Sparkles } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { formatCountUnit } from '@/lib/format';
import type { CharterPrimitive } from '@/lib/api';

const KIND_TONE: Record<string, string> = {
  'create-skill':     'bg-chart-1/15 text-chart-1 border-chart-1/30',
  'add-hook':         'bg-chart-2/15 text-chart-2 border-chart-2/30',
  'create-agent':     'bg-chart-4/15 text-chart-4 border-chart-4/30',
  'enrich-memory':    'bg-chart-5/15 text-chart-5 border-chart-5/30',
  'append-claude-md': 'bg-chart-3/15 text-chart-3 border-chart-3/30',
  'create-command':   'bg-primary/15 text-primary border-primary/30',
};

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
            <span className="font-medium text-foreground">Charter healthy</span>
            <span className="text-muted-foreground">
              no priority gaps right now — your harness reads quiet at the doctrine level.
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
  const kindBadgeClass = KIND_TONE[primitive.action.kind] ?? 'bg-muted/40';
  const effortLabel = primitive.effort_minutes < 30 ? '<30m'
                    : primitive.effort_minutes <= 60 ? '~1h'
                    : '~half-day';

  // Pain intensity from pain_norm (0..1) — chart-2 quiet → chart-1 mid → chart-5 hot.
  // The charter API only exposes a single roll-up, not a per-day series, so this
  // surfaces the single value honestly instead of fabricating a 7-bar shape.
  const intensityClass =
    primitive.pain_norm >= 0.75 ? 'bg-chart-5'
    : primitive.pain_norm >= 0.4 ? 'bg-chart-1'
    : primitive.pain_norm > 0    ? 'bg-chart-2'
    :                              'bg-muted-foreground/30';
  const intensityLabel =
    primitive.pain_norm >= 0.75 ? 'hot'
    : primitive.pain_norm >= 0.4 ? 'mid'
    : primitive.pain_norm > 0    ? 'low'
    :                              'quiet';

  return (
    <Card className="flex h-full flex-col">
      <CardContent className="flex flex-1 flex-col gap-2 p-4">
        <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
          {primitive.component} × {primitive.control_type}
        </div>
        <div className="text-sm font-medium leading-tight">{primitive.title}</div>
        <div className="flex-1 space-y-1.5">
          <div className="flex items-baseline gap-2">
            <span className="num text-2xl font-semibold tracking-tight">
              {primitive.pain}
            </span>
            <span className="text-[10px] text-muted-foreground">{formatCountUnit(primitive.pain, 'fire')} · this week</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span aria-hidden className={cn('h-1.5 w-12 rounded-full', intensityClass)} />
            <span className="text-[10px] text-muted-foreground">{intensityLabel} intensity</span>
          </div>
        </div>
        <div className="flex items-center gap-1.5 text-[10px]">
          {primitive.charter.axiom != null && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
                  Axiom {primitive.charter.axiom}
                </Badge>
              </TooltipTrigger>
              <TooltipContent>Charter axiom — see ~/dna/harness-engineering-charter.md</TooltipContent>
            </Tooltip>
          )}
          {primitive.charter.improvement != null && (
            <Badge variant="outline" className="px-1.5 py-0 text-[10px]">Imp #{primitive.charter.improvement}</Badge>
          )}
        </div>
        <div className="mt-auto flex items-center justify-between">
          <span className={`rounded-md border px-1.5 py-0.5 text-[10px] ${kindBadgeClass}`}>
            {primitive.action.kind} · {effortLabel}
          </span>
          <Button size="sm" onClick={() => onApply(primitive)}>
            Install →
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
