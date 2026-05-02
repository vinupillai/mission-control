import { Sparkles } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { formatCost, formatPercent } from '@/lib/format';
import type { ContextHealth } from '@/lib/api';

type RecTone = 'good' | 'warn' | 'note';

export function Recommendations({ data }: { data: ContextHealth }) {
  const s = data.summary;
  const recs: { tone: RecTone; text: string; detail?: string }[] = [];

  if (s.fresh_share === 0) {
    recs.push({ tone: 'note', text: 'No input yet — no signal to recommend on.' });
  } else if (s.fresh_share <= 0.05) {
    recs.push({
      tone: 'good',
      text: `Cache reuse is excellent — only ${formatPercent(s.fresh_share)} of input is fresh.`,
      detail: 'Every prefix breakpoint is paying off. Keep prompt structure stable.',
    });
  } else if (s.fresh_share > 0.2) {
    recs.push({
      tone: 'warn',
      text: `${formatPercent(s.fresh_share)} of input is fresh — leaking ${formatCost(s.leak)} this ${data.range}.`,
      detail: 'Stabilise system prompt + tool definitions; add a cache breakpoint after them.',
    });
  } else {
    recs.push({
      tone: 'note',
      text: `${formatPercent(s.fresh_share)} fresh — close to the 5% target.`,
      detail: 'Look for noisy injected context (file reads, mtimes, tool descriptions) that change between turns.',
    });
  }

  if (data.daily.length >= 6) {
    const recent = data.daily.slice(-3);
    const earlier = data.daily.slice(-6, -3);
    const avg = (xs: typeof data.daily) => xs.reduce((a, d) => a + d.fresh_share, 0) / xs.length;
    const r = avg(recent), e = avg(earlier);
    if (e > 0 && r > e + 0.05) {
      recs.push({
        tone: 'warn',
        text: 'Fresh-input share is climbing over the last 3 days.',
        detail: `Recent ${formatPercent(r)} vs prior ${formatPercent(e)}. Look for a recent prompt change.`,
      });
    }
  }

  if (s.cache_create_tokens > s.cache_read_tokens && s.cache_create_tokens > 50_000) {
    recs.push({
      tone: 'note',
      text: 'Cache writes exceed cache reads in this range.',
      detail: "Either you reset the prefix recently or the prompt structure isn't stable enough to amortise.",
    });
  }

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-sm">
          <Sparkles className="h-3.5 w-3.5 text-chart-2" />
          Recommendations
        </CardTitle>
        <CardDescription className="text-xs">
          Auto-derived from the metrics above
        </CardDescription>
      </CardHeader>
      <CardContent>
        {recs.length === 0 ? (
          <p className="text-sm text-muted-foreground">No suggestions.</p>
        ) : (
          <ul className="space-y-2.5">
            {recs.map((r, i) => (
              <li key={i} className="flex items-start gap-3">
                <Badge variant="outline" className={badgeClass(r.tone)}>
                  {toneLabel(r.tone)}
                </Badge>
                <div className="min-w-0 flex-1">
                  <p className="text-sm">{r.text}</p>
                  {r.detail && <p className="text-xs text-muted-foreground">{r.detail}</p>}
                </div>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function toneLabel(t: RecTone): string {
  return t === 'good' ? 'good' : t === 'warn' ? 'watch' : 'note';
}
function badgeClass(t: RecTone): string {
  if (t === 'good') return 'border-chart-2/50 text-chart-2';
  if (t === 'warn') return 'border-destructive/50 text-destructive';
  return 'border-border text-muted-foreground';
}
