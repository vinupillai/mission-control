import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Skeleton } from '@/components/ui/skeleton';
import { Separator } from '@/components/ui/separator';
import { api, type ActionKind, type ActionRequest, type ActionResponse } from '@/lib/api';
import { cn } from '@/lib/utils';

/**
 * The closing-loop confirmation sheet. Every Wave-2+ pattern detector
 * surfaces an "apply" affordance that opens this sheet:
 *
 *   1. On open, fetch the dry-run diff from the matching endpoint
 *   2. Show the unified diff with chart-2 (+) / destructive (-) tinting
 *   3. On Apply, re-call with dry_run:false; close + report on success
 *
 * The component is visual + transport — it knows how to talk to the
 * substrate but holds no business logic about what to write. That's the
 * caller's job (Wave-2 pattern detectors propose payloads).
 */

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The body to dispatch. The `dry_run` flag is overridden by the
   *  sheet — preview on open, apply on confirm. */
  action: ActionRequest;
  kind: ActionKind;
  onApplied?: (result: ActionResponse) => void;
};

const KIND_LABELS: Record<ActionKind, string> = {
  skill:     'Create skill',
  hook:      'Add hook',
  agent:     'Create agent',
  memory:    'Enrich memory',
  claude_md: 'Append CLAUDE.md',
  command:   'Create slash command',
};

export function ActionConfirmSheet({ open, onOpenChange, action, kind, onApplied }: Props) {
  const [preview, setPreview] = useState<ActionResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Refetch the preview every time the sheet opens (or the action body
  // changes). Keep state-resetting flat so closing the sheet always
  // discards the previous preview.
  useEffect(() => {
    if (!open) {
      setPreview(null);
      setError(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .applyAction({ ...action, payload: { ...action.payload, dry_run: true } } as ActionRequest)
      .then((r) => { if (!cancelled) setPreview(r); })
      .catch((e: Error) => { if (!cancelled) setError(e.message); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [open, action]);

  const onApply = async () => {
    setApplying(true);
    setError(null);
    try {
      const res = await api.applyAction({
        ...action,
        payload: { ...action.payload, dry_run: false },
      } as ActionRequest);
      onApplied?.(res);
      onOpenChange(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setApplying(false);
    }
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="flex w-full flex-col gap-0 sm:max-w-2xl"
      >
        <SheetHeader className="shrink-0 space-y-1.5 pb-4">
          <SheetTitle className="flex items-center gap-2 text-base">
            {KIND_LABELS[kind]}
            <Badge variant="outline" className="font-mono text-[10px] uppercase">
              {kind}
            </Badge>
            {preview && !preview.exists && (
              <Badge variant="outline" className="text-[10px]">new file</Badge>
            )}
            {preview && preview.exists && (
              <Badge variant="outline" className="text-[10px]">overwrite</Badge>
            )}
          </SheetTitle>
          <SheetDescription className="break-all font-mono text-[11px]">
            {preview?.target_path ?? '—'}
          </SheetDescription>
        </SheetHeader>

        <Separator />

        <ScrollArea className="-mx-6 flex-1 px-6 py-4">
          {loading && (
            <div className="space-y-2">
              <Skeleton className="h-4 w-1/2" />
              <Skeleton className="h-32 w-full" />
              <Skeleton className="h-4 w-3/4" />
            </div>
          )}

          {!loading && error && !preview && (
            <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
              <div className="font-medium">Preview failed</div>
              <div className="mt-1 break-all font-mono text-[11px]">{error}</div>
            </div>
          )}

          {!loading && preview && (
            <DiffView diff={preview.diff} />
          )}

          {!loading && preview && error && (
            <div className="mt-4 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
              <div className="font-medium">Apply failed</div>
              <div className="mt-1 break-all font-mono text-[11px]">{error}</div>
            </div>
          )}

          {!loading && !preview && !error && (
            <div className="py-12 text-center text-sm text-muted-foreground">
              Nothing to preview yet.
            </div>
          )}
        </ScrollArea>

        <Separator />

        <SheetFooter className="shrink-0 pt-4 sm:justify-between">
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={applying}>
            Cancel
          </Button>
          <Button
            onClick={onApply}
            disabled={loading || applying || !preview}
            className="gap-2 bg-chart-1 text-primary-foreground hover:bg-chart-1/90"
          >
            {applying && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {applying ? 'Applying…' : 'Apply'}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

// ─── Diff renderer ──────────────────────────────────────────────────────────

/**
 * Standard unified-diff colouring.
 *   `+` lines → chart-2 (green), `-` lines → destructive (red),
 *   `@@` and `---/+++` headers → muted-foreground.
 *
 * Mono + tabular numerics so column widths line up across hunks.
 */
export function DiffView({ diff }: { diff: string }) {
  if (!diff || diff.trim() === '') {
    return (
      <div className="py-8 text-center text-sm text-muted-foreground">
        No changes. The target already matches the requested state.
      </div>
    );
  }
  const lines = diff.split('\n');
  return (
    // `whitespace-pre-wrap` preserves indentation but wraps long lines to the
    // next row inside the same diff column. `break-all` lets unbroken tokens
    // (long URLs, hashes, file paths) break mid-string when wrapping isn't
    // enough on its own — necessary inside a fixed-width side sheet where
    // horizontal scroll would push content past the viewport.
    <pre className="w-full max-w-full whitespace-pre-wrap break-all rounded-md border bg-muted/30 px-3 py-2 font-mono text-[11px] leading-[1.55] tabular-nums">
      {lines.map((ln, i) => (
        <div key={i} className={cn('px-1', toneFor(ln))}>{ln || '\u00A0'}</div>
      ))}
    </pre>
  );
}

function toneFor(line: string): string {
  if (line.startsWith('+++') || line.startsWith('---')) return 'text-muted-foreground';
  if (line.startsWith('@@')) return 'text-chart-1';
  if (line.startsWith('+')) return 'bg-chart-2/10 text-chart-2';
  if (line.startsWith('-')) return 'bg-destructive/10 text-destructive';
  return 'text-foreground/80';
}
