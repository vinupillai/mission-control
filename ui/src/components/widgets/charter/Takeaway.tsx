import { Lightbulb } from 'lucide-react';
import { cn } from '@/lib/utils';

/**
 * One-line opinionated takeaway rendered at the bottom of every Overview card.
 * The container chart shows the data; this sentence tells the user what it
 * *means*. Italic, muted, lightbulb icon — visually subordinate but always
 * present, so every section concludes with an insight rather than just a
 * picture.
 */
export function Takeaway({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'mt-3 flex items-start gap-2 border-t border-border/40 pt-3 text-[11px] italic text-muted-foreground',
        className,
      )}
    >
      <Lightbulb className="mt-px h-3 w-3 flex-shrink-0 text-chart-1" aria-hidden />
      <span>{children}</span>
    </div>
  );
}
