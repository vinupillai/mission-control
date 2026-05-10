import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { cn } from '@/lib/utils';
import { formatCost, formatTokens } from '@/lib/format';
import type { ContextHealth } from '@/lib/api';
import { StatBox } from '../StatBox';
import { Takeaway } from '../charter/Takeaway';
import { BarRow, Segment } from './shared';

/** Amortization — are your cache investments paying back?
 *  Approximation, since Anthropic doesn't expose per-prefix-id stats:
 *    reads_per_create   = cache_read_tokens / cache_create_tokens
 *    payback_per_dollar = (15 − 1.5) × reads / (18.75 × creates)
 *                       = $13.50/M saved per cached read vs $18.75/M paid per create
 *    ratio > 1 = creates earn back their cost. >5 = healthy. >10 = elite. */
export function AmortizationCard({ data }: { data: ContextHealth }) {
  const s = data.summary;
  const readsPerCreate = s.cache_create_tokens > 0
    ? s.cache_read_tokens / s.cache_create_tokens : 0;
  const invested = s.cache_create_cost;
  const returned = s.cache_read_tokens * 13.5 / 1_000_000;
  const payback = invested > 0 ? returned / invested : 0;

  const tone = payback >= 5 ? 'text-chart-2'
    : payback >= 1 ? 'text-chart-1'
    : 'text-destructive';
  const verdict = payback >= 10 ? 'elite — keep this prompt structure'
    : payback >= 5 ? 'healthy — creates are paying back well'
    : payback >= 1 ? 'positive but thin — room to amortise more'
    : "losing money — creates aren't serving enough reads";

  const max = Math.max(invested, returned, 0.01);
  const investedPct = (invested / max) * 100;
  const returnedPct = (returned / max) * 100;

  return (
    <Card className="lg:row-span-4 lg:[grid-template-rows:subgrid]">
      <CardHeader className="pb-3">
        <div className="flex items-baseline justify-between gap-2">
          <div className="min-w-0">
            <CardTitle className="text-sm">Cache amortization</CardTitle>
            <CardDescription className="text-xs">
              Are your cache investments paying back? · approximation from read/create ratio
            </CardDescription>
          </div>
          <span className="flex shrink-0 items-baseline gap-1.5 whitespace-nowrap">
            <span className={cn('num text-2xl md:text-3xl font-semibold tracking-tight', tone)}>
              {payback.toFixed(1)}×
            </span>
            <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
              payback
            </span>
          </span>
        </div>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col gap-4">
        <p className="text-xs text-muted-foreground">
          Each <span className="num text-foreground">$1</span> spent on cache-create returned{' '}
          <span className={cn('num font-semibold', tone)}>{formatCost(payback)}</span>{' '}
          in read savings · <span className="text-foreground">{verdict}</span>.
        </p>

        <div className="space-y-3">
          <BarRow
            kicker="Invested · cache create"
            total={formatCost(invested)}
            sub={`${formatTokens(s.cache_create_tokens)} @ 18.75 USD/M`}
          >
            <Segment
              widthPct={investedPct}
              colorClass="bg-chart-1"
              tooltip={`Invested · ${formatCost(invested)} on ${formatTokens(s.cache_create_tokens)} cache-create`}
            />
          </BarRow>
          <BarRow
            kicker="Returned · saved by reads"
            total={formatCost(returned)}
            sub={`${formatTokens(s.cache_read_tokens)} read at 1.5 USD/M instead of 15 USD/M`}
          >
            <Segment
              widthPct={returnedPct}
              colorClass="bg-chart-2"
              tooltip={`Returned · ${formatCost(returned)} = ${formatTokens(s.cache_read_tokens)} × (15 − 1.5) USD/M`}
            />
          </BarRow>
        </div>

        <div className="grid grid-cols-3 gap-3">
          <StatBox
            kicker="reads / create"
            value={`${readsPerCreate >= 100 ? readsPerCreate.toFixed(0) : readsPerCreate.toFixed(1)}×`}
            tone={readsPerCreate >= 50 ? 'positive' : 'muted'}
            className="px-2 py-1.5"
          />
          <StatBox kicker="created" value={formatTokens(s.cache_create_tokens)} tone="muted" className="px-2 py-1.5" />
          <StatBox kicker="read"    value={formatTokens(s.cache_read_tokens)}   tone="muted" className="px-2 py-1.5" />
        </div>
        {invested > 0 ? (
          <Takeaway>
            {payback >= 5
              ? <>Each cache-create earned back {payback.toFixed(1)}× — your prefix structure is stable.</>
              : payback >= 1
              ? <>{payback.toFixed(1)}× payback is positive but thin — read/create ratio of {readsPerCreate.toFixed(1)}× says creates aren't being amortised long enough.</>
              : <>Creates are losing money — only {readsPerCreate.toFixed(1)} reads per create. Either prefix is changing too often or sessions are too short to amortise.</>}
          </Takeaway>
        ) : null}
      </CardContent>
    </Card>
  );
}
