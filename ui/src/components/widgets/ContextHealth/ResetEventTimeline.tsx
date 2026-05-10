import { useMemo } from 'react';
import { useDrillNav } from '@/lib/use-drill-nav';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { formatCost, formatTokens, formatPercent } from '@/lib/format';
import { Takeaway } from '../charter/Takeaway';
import type { ContextHealth } from '@/lib/api';

/** "Reset event" = session whose cache_create / billable ratio > 5%, signalling
 *  significant prefix rebuilding. Plotted on a horizontal time axis spanning
 *  the range. Bar height ∝ cache_create_tokens. Click → open the session. */
export function ResetEventTimeline({ data }: { data: ContextHealth }) {
  const drillNav = useDrillNav();
  const events = useMemo(() => {
    return data.sessions
      .map((s) => ({
        ...s,
        createShare: s.billable_tokens > 0
          ? s.cache_create_tokens / s.billable_tokens
          : 0,
        ts: s.started_at ? new Date(s.started_at).getTime() : null,
      }))
      .filter((s) => s.createShare > 0.05 && s.ts != null && s.cache_create_tokens > 0)
      .sort((a, b) => (a.ts ?? 0) - (b.ts ?? 0));
  }, [data.sessions]);

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-baseline justify-between gap-2">
          <div>
            <CardTitle className="text-sm">Cache reset events</CardTitle>
            <CardDescription className="text-xs">
              Sessions with &gt; 5% cache-create share · likely prefix rebuild moments · click any bar to drill
            </CardDescription>
          </div>
          <span className="flex shrink-0 items-baseline gap-1.5 whitespace-nowrap">
            <span className={cn(
              'num text-xl sm:text-2xl font-semibold tracking-tight',
              events.length > 0 ? 'text-chart-5' : 'text-chart-2',
            )}>
              {events.length}
            </span>
            <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
              event{events.length === 1 ? '' : 's'}
            </span>
          </span>
        </div>
      </CardHeader>
      <CardContent>
        {events.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            No cache reset events detected · prompt structure has been stable.
          </p>
        ) : (
          <>
            <ResetTimeline
              events={events}
              startDate={data.start_date}
              endDate={data.end_date}
              onOpen={(id) => {
                const e = events.find((x) => x.session_id === id);
                drillNav(
                  `/session/${id}`,
                  `Session · ${e?.project ?? id.slice(0, 6)}`,
                );
              }}
            />
            {(() => {
              const biggest = [...events].sort((a, b) => b.cache_create_tokens - a.cache_create_tokens)[0];
              const recent = events[events.length - 1];
              const recentDate = recent.started_at
                ? new Date(recent.started_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
                : '—';
              return (
                <Takeaway>
                  Most recent reset: <span className="font-mono">{recent.project ?? recent.session_id.slice(0, 8)}</span>{' '}
                  on <span className="num">{recentDate}</span>. Biggest rebuild:{' '}
                  <span className="font-mono">{biggest.project ?? biggest.session_id.slice(0, 8)}</span> at{' '}
                  <span className="num">{formatTokens(biggest.cache_create_tokens)}</span> created — click any bar to inspect what changed.
                </Takeaway>
              );
            })()}
          </>
        )}
      </CardContent>
    </Card>
  );
}

const RT_W = 880;
const RT_H = 160;
const RT_PAD_L = 40;
const RT_PAD_R = 16;
const RT_PAD_T = 18;
const RT_PAD_B = 38;

type ResetEvent = ContextHealth['sessions'][number] & { createShare: number; ts: number | null };

function ResetTimeline({
  events, startDate, endDate, onOpen,
}: {
  events: ResetEvent[];
  startDate: string;
  endDate: string;
  onOpen: (id: string) => void;
}) {
  const built = useMemo(() => {
    const startMs = new Date(startDate).getTime();
    const endMs = new Date(endDate + 'T23:59:59').getTime();
    const span = endMs - startMs || 1;
    const innerW = RT_W - RT_PAD_L - RT_PAD_R;
    const innerH = RT_H - RT_PAD_T - RT_PAD_B;
    const xAt = (ms: number) => RT_PAD_L + ((ms - startMs) / span) * innerW;
    const baseline = RT_H - RT_PAD_B;
    const maxCreate = Math.max(...events.map((e) => e.cache_create_tokens), 1);
    const hAt = (tok: number) => (tok / maxCreate) * (innerH * 0.92);

    const SLOT_PX = 14;
    const sorted = [...events].sort((a, b) => (a.ts ?? 0) - (b.ts ?? 0));
    const positioned = sorted.map((e) => {
      const x = xAt(e.ts ?? 0);
      return { event: e, x, h: hAt(e.cache_create_tokens), stackIdx: 0 };
    });
    const STACK_CAP = 6;
    const overflow = new Map<number, number>();
    for (let i = 0; i < positioned.length; i++) {
      const p = positioned[i];
      let stack = 0;
      for (let j = 0; j < i; j++) {
        if (Math.abs(positioned[j].x - p.x) < SLOT_PX) stack += 1;
      }
      if (stack >= STACK_CAP) {
        const bucketKey = Math.round(p.x);
        overflow.set(bucketKey, (overflow.get(bucketKey) ?? 0) + 1);
        p.stackIdx = -1;
      } else {
        p.stackIdx = stack;
      }
    }

    return {
      xAt, baseline, hAt, startMs, endMs, span, innerW, positioned, overflow,
    };
  }, [events, startDate, endDate]);

  const xTicks = useMemo(() => {
    const ticks: { ms: number; label: string }[] = [];
    const total = built.endMs - built.startMs;
    const dayMs = 86_400_000;
    const days = Math.round(total / dayMs);
    const stride = Math.max(1, Math.ceil(days / 6));
    for (let d = 0; d <= days; d += stride) {
      const ms = built.startMs + d * dayMs;
      const date = new Date(ms);
      ticks.push({
        ms,
        label: `${date.getMonth() + 1}/${date.getDate()}`,
      });
    }
    return ticks;
  }, [built]);

  return (
    <div className="relative">
      <svg
        viewBox={`0 0 ${RT_W} ${RT_H}`}
        preserveAspectRatio="none"
        className="h-44 w-full"
        role="img"
        aria-label="Cache reset event timeline"
      >
        <line
          x1={RT_PAD_L} x2={RT_W - RT_PAD_R}
          y1={built.baseline} y2={built.baseline}
          stroke="hsl(var(--border))" strokeWidth={1}
        />
        {xTicks.map((t) => (
          <g key={t.ms}>
            <line
              x1={built.xAt(t.ms)} x2={built.xAt(t.ms)}
              y1={built.baseline} y2={built.baseline + 3}
              stroke="hsl(var(--border))"
            />
            <text
              x={built.xAt(t.ms)} y={built.baseline + 14}
              textAnchor="middle"
              className="fill-muted-foreground num text-[9px]"
            >{t.label}</text>
          </g>
        ))}

        <text x={RT_PAD_L} y={RT_PAD_T - 6} className="fill-muted-foreground text-[9px]">
          cache-create tokens · taller bar = larger reset
        </text>

        {built.positioned.filter((p) => p.stackIdx === 0).map((p) => (
          <line
            key={p.event.session_id}
            x1={p.x} x2={p.x}
            y1={built.baseline - p.h} y2={built.baseline}
            stroke="hsl(var(--chart-5))"
            strokeWidth={2}
            strokeLinecap="round"
            opacity={0.55}
          />
        ))}
      </svg>

      <div className="pointer-events-none absolute inset-0">
        {built.positioned.map((p) => {
          if (p.stackIdx < 0) return null;
          const STACK_OFFSET_PX = 13;
          const baseY = built.baseline - p.h;
          const yPx = baseY + p.stackIdx * STACK_OFFSET_PX;
          const xPct = (p.x / RT_W) * 100;
          const yPct = (yPx / RT_H) * 100;
          return (
            <ResetEventDot
              key={p.event.session_id}
              left={`${xPct}%`}
              top={`${yPct}%`}
              event={p.event}
              onOpen={() => onOpen(p.event.session_id)}
            />
          );
        })}
        {[...built.overflow.entries()].map(([bucket, count]) => {
          const xPct = (bucket / RT_W) * 100;
          const yPct = ((built.baseline - 6 * 13 - 8) / RT_H) * 100;
          return (
            <span
              key={`ov-${bucket}`}
              className="num pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded-full bg-chart-5/90 px-1.5 py-0.5 text-[9px] font-semibold text-background"
              style={{ left: `${xPct}%`, top: `${yPct}%` }}
            >
              +{count}
            </span>
          );
        })}
      </div>

      <div className="mt-2 flex flex-wrap items-center justify-end gap-x-3 gap-y-1 text-[10px] text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden className="h-2.5 w-1 rounded-sm bg-chart-5" />
          <span>reset event · height = cache-create tokens</span>
        </span>
      </div>
    </div>
  );
}

function ResetEventDot({
  left, top, event, onOpen,
}: {
  left: string;
  top: string;
  event: ResetEvent;
  onOpen: () => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          data-anchor-id={`reset-event-${event.session_id}`}
          onClick={onOpen}
          aria-label={`Reset event · ${event.project ?? event.session_id.slice(0, 8)} · ${formatTokens(event.cache_create_tokens)} created`}
          className="pointer-events-auto absolute h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-chart-5 ring-2 ring-background transition-transform hover:scale-150 focus:scale-150 focus:outline-none"
          style={{ left, top }}
        />
      </TooltipTrigger>
      <TooltipContent side="top" className="space-y-0.5 text-[11px]">
        <div className="font-medium truncate max-w-[280px]">
          {event.project ?? event.session_id.slice(0, 8)}
          {event.model && (
            <span className="ml-1 font-mono text-muted-foreground">
              {event.model.replace('claude-', '')}
            </span>
          )}
        </div>
        <div className="num text-chart-5 font-medium">
          create {formatTokens(event.cache_create_tokens)} · {formatPercent(event.createShare)} of session
        </div>
        <div className="num text-muted-foreground">
          {formatTokens(event.total_tokens)} total · {formatCost(event.cost_usd)}
        </div>
        <div className="num text-muted-foreground">
          {event.started_at ? new Date(event.started_at).toLocaleString() : '—'}
        </div>
        <div className="text-[10px] text-muted-foreground/80">click to open session →</div>
      </TooltipContent>
    </Tooltip>
  );
}
