import { motion, AnimatePresence } from 'framer-motion';
import { AlertTriangle, Clock } from 'lucide-react';
import { useAttention } from '@/hooks/useApi';
import { cn } from '@/lib/utils';

const KIND_ICON = { errors: AlertTriangle, stale: Clock } as const;

/** Renders only when there's something to act on. Stays out of the way otherwise. */
export function AttentionBanner() {
  const { data } = useAttention();
  const items = data?.items ?? [];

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
            return (
              <div
                key={i}
                className={cn(
                  'flex items-center gap-3 rounded-lg border px-4 py-2.5 text-sm',
                  'border-destructive/40 bg-destructive/10 text-foreground',
                )}
              >
                <Icon className="h-4 w-4 text-destructive shrink-0" />
                <span className="flex-1">{it.message}</span>
              </div>
            );
          })}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
