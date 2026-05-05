import { useMemo } from 'react';
import { ArrowRight, Sparkles } from 'lucide-react';
import { useDrillNav } from '@/lib/use-drill-nav';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { formatCost, formatPercent, formatTokens } from '@/lib/format';
import type { ContextHealth } from '@/lib/api';

type RecTone = 'good' | 'warn' | 'note';
type Cta = { label: string; to: string; drillLabel: string } | null;
type Rec = { tone: RecTone; text: string; detail?: string; cta?: Cta };

/** Each recommendation aims to be actionable: when we can name a session or
 *  project, attach a one-click drill (`<DrillNavLink>`). Generic doctrine is
 *  retained only when no specific entity is identifiable. */
export function Recommendations({ data }: { data: ContextHealth }) {
  const drillNav = useDrillNav();
  const s = data.summary;

  // Worst leakers — named so the user can drill instead of "look around".
  const worstSession = useMemo(
    () => [...data.sessions].sort((a, b) => b.leak_usd - a.leak_usd)[0] ?? null,
    [data.sessions],
  );
  const worstProject = useMemo(() => {
    const map = new Map<string, { project: string; leak: number; billable: number; sessions: number }>();
    for (const sess of data.sessions) {
      const k = sess.project ?? '(no project)';
      const cur = map.get(k) ?? { project: k, leak: 0, billable: 0, sessions: 0 };
      cur.leak += sess.leak_usd;
      cur.billable += sess.billable_tokens;
      cur.sessions += 1;
      map.set(k, cur);
    }
    return [...map.values()].sort((a, b) => b.leak - a.leak)[0] ?? null;
  }, [data.sessions]);

  const recs: Rec[] = [];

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
      cta: worstProject && worstProject.project !== '(no project)' ? {
        label: `Drill into ${worstProject.project}`,
        to: `/project/${encodeURIComponent(worstProject.project)}`,
        drillLabel: `Project · ${worstProject.project}`,
      } : null,
    });
  } else {
    recs.push({
      tone: 'note',
      text: `${formatPercent(s.fresh_share)} fresh — close to the 5% target.`,
      detail: 'Look for noisy injected context (file reads, mtimes, tool descriptions) that change between turns.',
    });
  }

  // Named single worst leak source — most-actionable signal.
  if (worstSession && worstSession.leak_usd > 0.05) {
    recs.push({
      tone: 'warn',
      text: `Worst session: ${worstSession.project ?? worstSession.session_id.slice(0, 8)} leaked ${formatCost(worstSession.leak_usd)}.`,
      detail: `${formatTokens(worstSession.input_tokens)} fresh input · ${formatPercent(worstSession.fresh_share)} of session billable.`,
      cta: {
        label: 'Open session',
        to: `/session/${worstSession.session_id}`,
        drillLabel: `Session · ${worstSession.project ?? worstSession.session_id.slice(0, 6)}`,
      },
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
          Auto-derived from the metrics above · click named sessions or projects to drill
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
                  {r.cta && (
                    <button
                      type="button"
                      data-anchor-id={`context-rec-${i}`}
                      onClick={() => r.cta && drillNav(r.cta.to, r.cta.drillLabel)}
                      className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-chart-1 hover:underline focus:outline-none focus:underline"
                    >
                      {r.cta.label}
                      <ArrowRight className="h-3 w-3" />
                    </button>
                  )}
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
