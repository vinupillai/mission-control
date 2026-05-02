import { ChevronLeft } from 'lucide-react';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { getReturnContext } from '@/lib/return-context';

/** Renders at the top of any harness route when ?return=<key> is present.
 *  Shows a one-line "Back to {label}" affordance; clicking restores the
 *  prior context including any drill state. */
export function ReturnBanner() {
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as { return?: string };
  const ctx = getReturnContext(search.return);
  if (!ctx) return null;

  const onBack = () => {
    // Append `?restore=<key>` to the source `to` URL so the source tab
    // can re-open the drill sheet on mount.
    const sep = ctx.to.includes('?') ? '&' : '?';
    const back = `${ctx.to}${sep}restore=${search.return}`;
    navigate({ to: back as never });
  };

  return (
    <Card className="border-chart-1/40 bg-chart-1/[0.04]">
      <CardContent className="flex items-center justify-between gap-3 px-4 py-2">
        <div className="flex items-center gap-2 text-[12px]">
          <ChevronLeft className="h-3.5 w-3.5 text-chart-1" />
          <span className="text-muted-foreground">In progress:</span>
          <span className="font-medium text-foreground">{ctx.label}</span>
        </div>
        <Button size="sm" variant="outline" className="h-6 px-2 text-[11px]" onClick={onBack}>
          ← Back to investigation
        </Button>
      </CardContent>
    </Card>
  );
}
