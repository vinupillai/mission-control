import { ArrowLeft } from 'lucide-react';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { Button } from '@/components/ui/button';
import { getReturnContext } from '@/lib/return-context';

/** The single back-affordance for every detail page. Replaces both the
 *  per-page BackButton helpers AND the AppShell-level ReturnBanner — both
 *  showed simultaneously when ?return= was present, with conflicting
 *  behaviours (history.back() vs navigate-with-restore). One button now,
 *  smart routing.
 *
 *  Behaviour, in priority order:
 *    1. `?return=<key>` is present → navigate to ctx.to with both
 *       `?restore=<key>` (re-opens any drill sheet that triggered the drill)
 *       and `?focus=<key>` (scrolls to + pulses the originating anchor
 *       element via useFocusReturn). This is the anchor-aware path.
 *    2. No return key but browser history has entries → window.history.back().
 *       Native scroll restoration handles non-drill flows.
 *    3. No history → explicit `fallback` callback, then ctx.to (just in
 *       case), then `/today` as the safety net. */
export function SmartBack({ fallback, className }: { fallback?: () => void; className?: string }) {
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as { return?: string };
  const returnKey = search.return;
  const ctx = getReturnContext(returnKey);

  const handleBack = () => {
    if (returnKey && ctx) {
      // Anchor-aware path. Append BOTH `restore` (drill sheet re-open) and
      // `focus` (scroll + pulse). The destination's hooks consume each
      // independently; either or both can be ignored if a route doesn't
      // wire them. URL pollution is contained because both hooks scrub
      // their query params on first run.
      const sep = ctx.to.includes('?') ? '&' : '?';
      const back = `${ctx.to}${sep}restore=${returnKey}&focus=${returnKey}`;
      navigate({ to: back as never });
      return;
    }
    if (typeof window !== 'undefined' && window.history.length > 1) {
      window.history.back();
      return;
    }
    if (fallback) { fallback(); return; }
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
