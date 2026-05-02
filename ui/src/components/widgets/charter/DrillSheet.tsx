import type { ReactNode } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { useNavigate } from '@tanstack/react-router';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { pushReturnContext } from '@/lib/return-context';

/**
 * Canonical right-slide drill primitive. Every "look at this row / cell"
 * interaction across the harness opens a DrillSheet instead of switching
 * tabs — that way the user never loses the surface they were exploring on.
 *
 * Tab navigation is reserved for *explicit* "go to that section" intents
 * (vital cells, footer "Open X" links). When a drill must offer such an
 * intent, set `drillTo` and the sheet renders an inconspicuous footer link
 * with an external-link glyph.
 */

export type DrillSection = {
  title: string;
  body: ReactNode;
};

export type DrillCta = {
  label: string;
  variant?: 'default' | 'outline' | 'ghost';
  onClick: () => void;
};

export type DrillTo = {
  /** Footer link copy — e.g. "Open Patterns view" */
  label: string;
  to: string;
};

export type DrillBadge = {
  label: string;
  variant?: 'default' | 'outline' | 'secondary';
};

export function DrillSheet({
  open,
  onOpenChange,
  kicker,
  title,
  description,
  badges,
  sections,
  primaryCta,
  secondaryCta,
  drillTo,
  returnLabel,
  returnTo,
  returnDrill,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  kicker?: string;
  title: string;
  description?: string;
  badges?: DrillBadge[];
  sections: DrillSection[];
  primaryCta?: DrillCta;
  secondaryCta?: DrillCta;
  drillTo?: DrillTo;
  /** Required when using drillTo — what the back banner shows. */
  returnLabel?: string;
  /** Required when using drillTo — the URL to come back to. */
  returnTo?: string;
  /** Optional drill state to restore on return. */
  returnDrill?: { kind: string; id: string; [k: string]: unknown };
}) {
  const navigate = useNavigate();
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="flex w-[560px] flex-col sm:max-w-[560px]">
        <SheetHeader>
          {kicker && (
            <p className="text-[10px] uppercase tracking-wider text-muted-foreground">{kicker}</p>
          )}
          <SheetTitle className="text-base">{title}</SheetTitle>
          {description && (
            <SheetDescription className="text-xs">{description}</SheetDescription>
          )}
          {badges && badges.length > 0 && (
            <div className="flex flex-wrap gap-1.5 pt-1">
              {badges.map((b, i) => (
                <Badge key={i} variant={b.variant ?? 'outline'} className="text-[10px]">
                  {b.label}
                </Badge>
              ))}
            </div>
          )}
        </SheetHeader>

        <ScrollArea className="-mx-6 flex-1 px-6 py-4">
          <div className="space-y-4">
            {sections.map((s, i) => (
              <section key={i}>
                <h3 className="mb-2 text-[10px] uppercase tracking-wider text-muted-foreground">
                  {s.title}
                </h3>
                <div>{s.body}</div>
              </section>
            ))}
          </div>
        </ScrollArea>

        {(primaryCta || secondaryCta || drillTo) && (
          <div className="mt-2 flex items-center justify-between gap-2 border-t pt-3">
            <div className="flex gap-2">
              {primaryCta && (
                <Button
                  size="sm"
                  variant={primaryCta.variant ?? 'default'}
                  onClick={primaryCta.onClick}
                >
                  {primaryCta.label}
                </Button>
              )}
              {secondaryCta && (
                <Button
                  size="sm"
                  variant={secondaryCta.variant ?? 'ghost'}
                  onClick={secondaryCta.onClick}
                >
                  {secondaryCta.label}
                </Button>
              )}
            </div>
            {drillTo && (
              <button
                type="button"
                onClick={() => {
                  let key: string | null = null;
                  if (returnLabel && returnTo) {
                    key = pushReturnContext({
                      label: returnLabel,
                      to: returnTo,
                      drill: returnDrill,
                    });
                  }
                  onOpenChange(false);
                  const sep = drillTo.to.includes('?') ? '&' : '?';
                  const target = key ? `${drillTo.to}${sep}return=${key}` : drillTo.to;
                  navigate({ to: target as never });
                }}
                className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
              >
                {drillTo.label}
                <ArrowUpRight className="h-3 w-3" />
              </button>
            )}
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
