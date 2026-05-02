import { useEffect, useState } from 'react';
import { useHealth } from '@/hooks/useApi';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { formatDuration, formatRelativeTime } from '@/lib/format';

type State = 'connected' | 'stale' | 'down';

/**
 * Always-visible status pill in the top bar. Polls /api/health every 5s.
 *  - green pulse when health.ok and last sync within 3 min
 *  - amber when last sync is older than 3 min (server up, data stale)
 *  - red when the health request itself fails
 *
 * Tooltip carries the receipts: indexed counts, last sync at, sync duration.
 */
export function ConnectionBadge() {
  const { data, isError, isFetching, dataUpdatedAt } = useHealth();
  const [now, setNow] = useState(() => Date.now());

  // Tick once a second so "Ns ago" recomputes without re-fetching.
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const state: State = (() => {
    if (isError || !data) return 'down';
    const lastSyncIso = data.last_sync.at;
    if (!lastSyncIso) return 'stale';
    const lastSyncMs = new Date(lastSyncIso).getTime();
    if (Number.isNaN(lastSyncMs)) return 'stale';
    const ageSec = (now - lastSyncMs) / 1000;
    return ageSec > 180 ? 'stale' : 'connected';
  })();

  const label = {
    connected: 'Connected',
    stale: 'Stale',
    down: 'Disconnected',
  }[state];

  const dot = {
    connected: 'bg-emerald-500',
    stale: 'bg-amber-500',
    down: 'bg-rose-500',
  }[state];

  const ringColor = {
    connected: 'bg-emerald-500/40',
    stale: 'bg-amber-500/40',
    down: 'bg-rose-500/40',
  }[state];

  const ageSec = data?.last_sync?.at
    ? Math.max(0, Math.round((now - new Date(data.last_sync.at).getTime()) / 1000))
    : null;
  const fetchAgeSec = dataUpdatedAt > 0 ? Math.max(0, Math.round((now - dataUpdatedAt) / 1000)) : 0;

  return (
    <TooltipProvider delayDuration={120}>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            className={cn(
              'inline-flex h-8 items-center gap-2 rounded-md border bg-background px-2.5 text-xs font-medium transition-colors',
              'hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
              isFetching && 'border-ring/40',
            )}
            aria-label={`Backend status: ${label}`}
          >
            <span className="relative inline-flex h-2 w-2">
              {state === 'connected' && (
                <span className={cn('absolute inset-0 rounded-full animate-ping', ringColor)} aria-hidden />
              )}
              <span className={cn('relative inline-flex h-2 w-2 rounded-full', dot)} aria-hidden />
            </span>
            <span className="hidden md:inline">{label}</span>
            {state === 'connected' && data && (
              <span className="num text-[10px] text-muted-foreground hidden lg:inline">
                · {ageSec}s
              </span>
            )}
          </button>
        </TooltipTrigger>
        <TooltipContent side="bottom" align="end" className="max-w-xs">
          <div className="space-y-1.5 text-[11px]">
            <div className="flex items-center justify-between gap-3">
              <span className="font-semibold">{label}</span>
              <span className="text-muted-foreground">
                {state === 'down' ? 'request failing' : `health checked ${fetchAgeSec}s ago`}
              </span>
            </div>
            {data && (
              <>
                <div className="flex justify-between gap-3 num">
                  <span className="text-muted-foreground">last sync</span>
                  <span>
                    {data.last_sync.at ? formatRelativeTime(data.last_sync.at) : '—'}
                    {data.last_sync.duration_ms != null
                      ? ` · ${formatDuration(data.last_sync.duration_ms)}`
                      : ''}
                  </span>
                </div>
                <div className="flex justify-between gap-3 num">
                  <span className="text-muted-foreground">sessions</span>
                  <span>{data.sessions_indexed.toLocaleString()}</span>
                </div>
                <div className="flex justify-between gap-3 num">
                  <span className="text-muted-foreground">tool calls</span>
                  <span>{data.tool_calls_indexed.toLocaleString()}</span>
                </div>
                <div className="flex justify-between gap-3 num">
                  <span className="text-muted-foreground">usage days</span>
                  <span>{data.usage_days_indexed.toLocaleString()}</span>
                </div>
                <div className="flex justify-between gap-3 num">
                  <span className="text-muted-foreground">uptime</span>
                  <span>{formatDuration(data.uptime_s * 1000)}</span>
                </div>
                {data.last_sync.error && (
                  <div className="border-t pt-1 text-rose-500">
                    {data.last_sync.error}
                  </div>
                )}
              </>
            )}
            {!data && state === 'down' && (
              <div className="text-rose-500">
                The FastAPI backend on :8765 isn't responding. Check that
                <code className="mx-1 rounded bg-muted px-1 py-0.5">scripts/.venv/bin/python server.py</code>
                is running.
              </div>
            )}
          </div>
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
