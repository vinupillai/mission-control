import { ArrowDownToLine } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { cn } from '@/lib/utils';
import { formatCost, formatTokens, formatPercent } from '@/lib/format';
import type { ContextHealth } from '@/lib/api';
import { StatBox } from '../StatBox';
import { BarRow, Segment, Swatch } from './shared';

/** Counterfactual segmented bar: one row for ACTUAL (you-paid, segmented by
 *  component), one row for IDEAL (95% reuse, much shorter). The visible
 *  width gap between them = the leak. Big $ leak number is the focal point. */
export function LeakHero({ data }: { data: ContextHealth }) {
  const s = data.summary;
  const uncachedCost = (s.billable_tokens * 15) / 1_000_000;
  const savings = Math.max(uncachedCost - s.actual_cost, 0);
  const max = Math.max(uncachedCost, 0.01);
  const readPct   = (s.cache_read_cost   / max) * 100;
  const createPct = (s.cache_create_cost / max) * 100;
  const freshPct  = (s.fresh_input_cost  / max) * 100;
  const uncachedPct = 100;

  // Optimized state: leak < $1/day AND fresh share < 1%. Lead with savings.
  const optimized = s.leak_per_day < 1 && s.fresh_share < 0.01;

  return (
    <Card className={cn(
      'overflow-hidden bg-gradient-to-br via-card to-card',
      optimized
        ? 'border-chart-2/40 from-chart-2/[0.06]'
        : 'border-chart-5/40 from-chart-5/[0.06]',
    )}>
      <CardContent className="grid gap-6 p-6 lg:grid-cols-[auto_1fr]">
        <div className="flex flex-col gap-3 lg:min-w-[260px]">
          {optimized ? (
            <>
              <HeroFigure
                kicker="Saved by caching"
                value={formatCost(savings)}
                tone="text-chart-2"
                sub="vs. paying for every billable token at 15 USD/M"
              />
              <HeroFigureSmall
                kicker="Still leaking"
                value={formatCost(s.leak)}
                tone="text-chart-5"
                sub={`only ${formatPercent(s.fresh_share)} fresh — near-perfect`}
              />
            </>
          ) : (
            <>
              <HeroFigure
                kicker="Money on the table"
                value={formatCost(s.leak)}
                tone="text-chart-5"
                sub={`${formatPercent(s.fresh_share)} fresh input · cacheable with prompt stability`}
                icon={<ArrowDownToLine className="h-3 w-3" />}
              />
              <HeroFigureSmall
                kicker="Saved by caching"
                value={formatCost(savings)}
                tone="text-chart-2"
                sub="vs. every token billed at 15 USD/M"
              />
            </>
          )}
          <div className="mt-1 grid grid-cols-3 gap-2">
            <StatBox
              kicker={optimized ? 'per day saved' : 'per day leak'}
              value={formatCost(optimized ? savings / Math.max(s.active_days, 1) : s.leak_per_day)}
              tone="muted"
              className="px-2 py-1.5"
            />
            <StatBox
              kicker={optimized ? 'per hour saved' : 'per hour leak'}
              value={formatCost(
                optimized
                  ? savings / Math.max(s.hours_worked, 0.01)
                  : s.leak_per_hour,
              )}
              tone="muted"
              className="px-2 py-1.5"
            />
            <StatBox
              kicker="annualised"
              value={formatCost(
                optimized
                  ? (savings / Math.max(data.daily.length, 1)) * 365
                  : s.leak_annualized,
              )}
              tone={optimized ? 'positive' : 'warn'}
              className="px-2 py-1.5"
            />
          </div>
        </div>

        <div className="flex flex-col gap-3">
          <BarRow
            kicker="You paid"
            total={formatCost(s.actual_cost)}
            sub={`${formatTokens(s.billable_tokens)} billable input`}
          >
            <Segment
              widthPct={readPct}
              colorClass="bg-chart-2"
              tooltip={`Cache read · ${formatCost(s.cache_read_cost)} · ${formatTokens(s.cache_read_tokens)} @ 1.5 USD/M`}
            />
            <Segment
              widthPct={createPct}
              colorClass="bg-chart-1"
              tooltip={`Cache create · ${formatCost(s.cache_create_cost)} · ${formatTokens(s.cache_create_tokens)} @ 18.75 USD/M`}
            />
            <Segment
              widthPct={freshPct}
              colorClass="bg-chart-5"
              tooltip={`Fresh input (the leak) · ${formatCost(s.fresh_input_cost)} · ${formatTokens(s.input_tokens)} @ 15 USD/M`}
            />
          </BarRow>

          <BarRow
            kicker="Without cache"
            total={formatCost(uncachedCost)}
            sub="Every billable token at fresh-input rate · the counterfactual ceiling"
          >
            <Segment
              widthPct={uncachedPct}
              colorClass={cn(
                'bg-chart-5/25',
                'bg-[repeating-linear-gradient(45deg,hsl(var(--chart-5)/0.28)_0_6px,transparent_6px_12px)]',
              )}
              tooltip={`Hypothetical leak ceiling · ${formatCost(uncachedCost)} = ${formatTokens(s.billable_tokens)} × 15 USD/M`}
            />
          </BarRow>

          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[10px] text-muted-foreground">
            <Swatch colorClass="bg-chart-2" label="cache read · 1.5/M" />
            <Swatch colorClass="bg-chart-1" label="cache create · 18.75/M" />
            <Swatch colorClass="bg-chart-5" label="fresh input · 15/M (the leak)" />
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

function HeroFigure({
  kicker, value, tone, sub, icon,
}: {
  kicker: string;
  value: string;
  tone: string;
  sub: string;
  icon?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1">
      <span className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-muted-foreground">
        {icon}
        {kicker}
      </span>
      <span className={cn('num text-5xl font-semibold tracking-tight', tone)}>
        {value}
      </span>
      <span className="text-sm text-muted-foreground">{sub}</span>
    </div>
  );
}

function HeroFigureSmall({
  kicker, value, tone, sub,
}: {
  kicker: string;
  value: string;
  tone: string;
  sub: string;
}) {
  return (
    <div className="flex items-baseline gap-3 border-t border-border/60 pt-2">
      <div className="flex flex-col">
        <span className="text-[9px] uppercase tracking-wider text-muted-foreground">{kicker}</span>
        <span className={cn('num text-lg font-semibold', tone)}>{value}</span>
      </div>
      <span className="text-[11px] text-muted-foreground">{sub}</span>
    </div>
  );
}
