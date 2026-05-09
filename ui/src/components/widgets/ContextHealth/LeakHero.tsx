import { useMemo } from 'react';
import { ArrowDownToLine, ArrowRight } from 'lucide-react';
import { useDrillNav } from '@/lib/use-drill-nav';
import { Card, CardContent } from '@/components/ui/card';
import { cn } from '@/lib/utils';
import { formatCost, formatTokens, formatPercent } from '@/lib/format';
import type { ContextHealth } from '@/lib/api';
import { StatBox } from '../StatBox';
import { Takeaway } from '../charter/Takeaway';
import { BarRow, Segment, Swatch } from './shared';

/** Counterfactual segmented bar: one row for ACTUAL (you-paid, segmented by
 *  component), one row for IDEAL (95% reuse, much shorter). The visible
 *  width gap between them = the leak. Big $ leak number is the focal point.
 *  Adds a named-leakers strip so the user can see *which* sessions are at fault
 *  and drill straight in (DNA owl-lens specificity + action). */
export function LeakHero({ data }: { data: ContextHealth }) {
  const drillNav = useDrillNav();
  const s = data.summary;
  const topLeakers = useMemo(
    () => [...data.sessions]
      .filter((sess) => sess.leak_usd > 0.01)
      .sort((a, b) => b.leak_usd - a.leak_usd)
      .slice(0, 3),
    [data.sessions],
  );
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
      <CardContent className="grid gap-6 p-6 lg:grid-cols-[280px_1fr]">
        <div className="flex flex-col gap-3">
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
            barClassName="w-1/2"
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
            barClassName="w-1/2"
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

          {!optimized && topLeakers.length > 0 && (
            <div className="mt-3 flex flex-col gap-1.5 border-t border-border/50 pt-3">
              <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
                Top leakers · click to drill
              </span>
              <ul className="flex flex-col gap-1">
                {topLeakers.map((sess) => (
                  <li key={sess.session_id}>
                    <button
                      type="button"
                      data-anchor-id={`leak-hero-session-${sess.session_id}`}
                      onClick={() => drillNav(
                        `/session/${sess.session_id}`,
                        `Session · ${sess.project ?? sess.session_id.slice(0, 6)}`,
                      )}
                      className="group flex w-full items-baseline justify-between gap-3 rounded-md px-2 py-1 text-left text-xs transition-colors hover:bg-muted/40 focus:bg-muted/40 focus:outline-none"
                    >
                      <span className="min-w-0 flex-1 truncate font-mono text-foreground">
                        {sess.project ?? sess.session_id.slice(0, 8)}
                      </span>
                      <span className="num shrink-0 text-muted-foreground">
                        {formatTokens(sess.input_tokens)} fresh
                      </span>
                      <span className="num shrink-0 font-semibold text-chart-5">
                        {formatCost(sess.leak_usd)}
                      </span>
                      <ArrowRight className="h-3 w-3 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-foreground" />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {optimized ? (
            <Takeaway>
              You spent {formatCost(s.actual_cost)} but would have paid {formatCost(uncachedCost)} uncached — caching is doing its job.
            </Takeaway>
          ) : topLeakers.length > 0 ? (
            <Takeaway>
              {topLeakers[0].project ?? topLeakers[0].session_id.slice(0, 8)} alone leaked{' '}
              {formatCost(topLeakers[0].leak_usd)} — fixing the worst-3 above recovers{' '}
              {formatCost(topLeakers.reduce((sum, t) => sum + t.leak_usd, 0))} of the total leak.
            </Takeaway>
          ) : (
            <Takeaway>
              Leak is {formatCost(s.leak)} but no single session dominates — chase the steady drip in <span className="font-mono">Composition · Daily input</span>.
            </Takeaway>
          )}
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
      <span className={cn('num text-5xl font-semibold tracking-tight whitespace-nowrap', tone)}>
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
        <span className={cn('num text-lg font-semibold whitespace-nowrap', tone)}>{value}</span>
      </div>
      <span className="text-[11px] text-muted-foreground">{sub}</span>
    </div>
  );
}
