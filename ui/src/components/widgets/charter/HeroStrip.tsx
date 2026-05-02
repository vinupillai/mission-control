import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { MiniBars } from '@/components/charts/MiniBars';
import { ChartLegend, INTENSITY_LEGEND } from '@/components/charts/ChartLegend';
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
  // Always render 3 slots — fill empty with wallpaper cards
  const slots: (CharterPrimitive | null)[] = [...hero, null, null, null].slice(0, 3);

  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
      {slots.map((p, i) =>
        p ? <PriorityCard key={p.id} primitive={p} onApply={onApply} /> : <WallpaperCard key={`empty-${i}`} />,
      )}
    </div>
  );
}

function PriorityCard({ primitive, onApply }: { primitive: CharterPrimitive; onApply: (p: CharterPrimitive) => void }) {
  const kindBadgeClass = KIND_TONE[primitive.action.kind] ?? 'bg-muted/40';
  const effortLabel = primitive.effort_minutes < 30 ? '<30m'
                    : primitive.effort_minutes <= 60 ? '~1h'
                    : '~half-day';
  const bars = [0, 0, 0, 0, 0, 0, primitive.pain].map((v, i) => ({
    label: `d${i + 1}`,
    value: v,
  }));

  return (
    <Card className="flex h-full flex-col">
      <CardContent className="flex flex-1 flex-col gap-2 p-4">
        <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
          {primitive.component} × {primitive.control_type}
        </div>
        <div className="text-sm font-medium leading-tight">{primitive.title}</div>
        <div className="flex-1">
          <MiniBars height={32} bars={bars} />
          <div className="flex items-baseline justify-between gap-2">
            <p className="num text-[10px] text-muted-foreground">
              {formatCountUnit(primitive.pain, 'fire')} · this week
            </p>
            <ChartLegend items={INTENSITY_LEGEND} className="text-[9px]" />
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

function WallpaperCard() {
  return (
    <Card className="flex h-full flex-col bg-muted/20">
      <CardContent className="flex flex-1 flex-col items-center justify-center gap-2 p-4 text-center">
        <p className="text-[10px] uppercase tracking-wider text-muted-foreground">harness · healthy</p>
        <p className="text-xs italic text-muted-foreground">
          "Find the simplest solution; only increase complexity when needed."
        </p>
      </CardContent>
    </Card>
  );
}
