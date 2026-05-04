import { ArrowLeft } from 'lucide-react';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { Button } from '@/components/ui/button';
import { getReturnContext } from '@/lib/return-context';

/** The single back-affordance for every detail page.
 *
 *  Behaviour:
 *    • Reads `?return=<key>` and looks up the stored return-context. When
 *      present, the button label becomes "Back to {label}" so the user
 *      knows the destination by name.
 *    • Action is `window.history.back()` whenever browser history is
 *      non-empty — the browser then handles scroll restoration natively,
 *      landing the user at the exact spot they drilled from. No anchor
 *      ids, no focus pulses, no enforcement loops.
 *    • When there's no history (e.g. user deep-linked into a detail page),
 *      we fall back to either the explicit `fallback` callback, the stored
 *      ctx.to URL, or `/today` as a final safety net.
 *
 *  Replaces the old combo of (1) per-page `BackButton` helpers and
 *  (2) the separate `<ReturnBanner>` card. Both did the same thing in the
 *  drilled case — one button is enough. */
export function SmartBack({ fallback, className }: { fallback?: () => void; className?: string }) {
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as { return?: string };
  const returnKey = search.return;
  const ctx = getReturnContext(returnKey);

  const handleBack = () => {
    if (typeof window !== 'undefined' && window.history.length > 1) {
      window.history.back();
      return;
    }
    if (fallback) { fallback(); return; }
    if (ctx) {
      navigate({ to: ctx.to as never });
      return;
    }
    navigate({ to: '/today' as never });
  };

  return (
    <Button
      variant="ghost"
      size="sm"
      className={`-ml-2 gap-1 text-muted-foreground ${className ?? ''}`}
      onClick={handleBack}
    >
      <ArrowLeft className="h-3 w-3" />
      {ctx ? `Back to ${ctx.label}` : 'Back'}
    </Button>
  );
}
