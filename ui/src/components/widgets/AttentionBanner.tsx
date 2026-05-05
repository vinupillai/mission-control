import { motion, AnimatePresence } from 'framer-motion';
import { useNavigate } from '@tanstack/react-router';
import { useDrillNav } from '@/lib/use-drill-nav';
import { AlertTriangle, ArrowUpRight, Clock } from 'lucide-react';
import { useAttention, useByTool } from '@/hooks/useApi';
import { cn } from '@/lib/utils';

const KIND_ICON = { errors: AlertTriangle, stale: Clock } as const;

/** Owl's-lens redesign — every attention item now resolves to a specific
 *  drill destination. `errors` opens the offending tool when one carries
 *  the bulk of today's failures; `stale` opens the system status surface;
 *  unknown kinds fall through to /live where the AttentionPanel surfaces
 *  the same items in row form. */
export function AttentionBanner() {
  const { data } = useAttention();
  const tools = useByTool('today', 8);
  const items = data?.items ?? [];
  const navigate = useNavigate();
  const drillNav = useDrillNav();

  // Top error-bearing tool — used to make the `errors` banner actionable
  // without forcing the user to hunt through the harness.
  const topErrorTool = (tools.data?.items ?? [])
    .filter((t) => t.errors > 0)
    .sort((a, b) => b.errors - a.errors)[0];

  return (
    <AnimatePresence initial={false}>
      {items.length > 0 && (
        <motion.div
          initial={{ opacity: 0, y: -6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -6 }}
          transition={{ duration: 0.2 }}
          className="space-y-2"
        >
          {items.map((it, i) => {
            const Icon = KIND_ICON[it.kind as keyof typeof KIND_ICON] ?? AlertTriangle;
            // Resolve a kind-specific CTA. `errors` becomes drillable to the
            // single offending tool when one stands out; otherwise the rail
            // (live signals) is the right next stop.
            const cta = resolveCta(it.kind, topErrorTool?.tool_name ?? null);

            return (
              <div
                key={i}
                className={cn(
                  'flex items-center gap-3 rounded-lg border px-4 py-2.5 text-sm',
                  'border-destructive/40 bg-destructive/10 text-foreground',
                )}
              >
                <Icon className="h-4 w-4 shrink-0 text-destructive" />
                <span className="flex-1">{it.message}</span>
                {cta && (
                  <button
                    type="button"
                    data-anchor-id={`attention-banner-${it.kind}`}
                    onClick={() => {
                      if (cta.isHubSwitch) navigate({ to: cta.to as never });
                      else drillNav(cta.to, cta.label);
                    }}
                    className="inline-flex shrink-0 items-center gap-1 rounded-md border border-destructive/40 bg-card/60 px-2 py-1 text-[11px] font-medium text-destructive transition-colors hover:bg-destructive/10"
                  >
                    {cta.label}
                    <ArrowUpRight className="h-3 w-3" />
                  </button>
                )}
              </div>
            );
          })}
        </motion.div>
      )}
    </AnimatePresence>
  );
}

function resolveCta(
  kind: string,
  topErrorTool: string | null,
): { label: string; to: string; isHubSwitch?: boolean } | null {
  if (kind === 'errors') {
    if (topErrorTool) {
      return {
        label: `Open ${topErrorTool}`,
        to: `/tool-detail/${encodeURIComponent(topErrorTool)}`,
      };
    }
    return { label: 'Open Live', to: '/live', isHubSwitch: true };
  }
  if (kind === 'stale') {
    // Settings carries the ingest / sync surface — the right place to
    // diagnose a stale JSONL pipeline.
    return { label: 'Open settings', to: '/settings', isHubSwitch: true };
  }
  return { label: 'Open Live', to: '/live', isHubSwitch: true };
}
