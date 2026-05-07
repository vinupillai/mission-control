import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { SessionErrorsSheet } from './SessionErrorsSheet';
import { formatCount } from '@/lib/format';
import { cn } from '@/lib/utils';

/**
 * Shared "· N err" pill that turns the dead-end err count into a drill.
 *
 * Per CLAUDE.md rule 29 — UI feedback is rule-level. The "5 err" text on
 * Session detail / Tool detail / drill sheets / project rows used to be
 * pure decoration; clicking did nothing. Every instance is now a real
 * drill: session-scoped opens `<SessionErrorsSheet>`; tool-scoped routes
 * to `/tool-detail/{name}` which has the full error context.
 *
 * Two modes:
 *   * `sessionId` — opens the session errors sheet. Pair with optional
 *     `toolName` to narrow the sheet to one tool.
 *   * `toolName` (without sessionId) — navigates to `/tool-detail/{name}`
 *     where the recent-errors panel is the page's lead.
 *
 * The component renders nothing when `errors === 0`, so callers can use
 * it inline without wrapping in a conditional.
 */
export function ErrorBadge({
  errors, sessionId, toolName, className, prefix = '·',
}: {
  errors: number;
  sessionId?: string;
  toolName?: string;
  className?: string;
  /** Leading separator. `·` matches the in-line meta pattern; pass '' or
   *  null to omit (when the badge stands alone). */
  prefix?: string | null;
}) {
  const [sheetOpen, setSheetOpen] = useState(false);
  const navigate = useNavigate();

  if (errors <= 0) return null;

  const onClick = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (sessionId) {
      setSheetOpen(true);
    } else if (toolName) {
      navigate({ to: '/tool-detail/$tool', params: { tool: toolName } });
    }
  };

  const interactive = !!sessionId || !!toolName;

  return (
    <>
      <span
        role={interactive ? 'button' : undefined}
        tabIndex={interactive ? 0 : undefined}
        onClick={interactive ? onClick : undefined}
        onKeyDown={interactive
          ? (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onClick(e as unknown as React.MouseEvent);
              }
            }
          : undefined}
        title={interactive
          ? `Drill into ${formatCount(errors)} error${errors === 1 ? '' : 's'}`
          : undefined}
        className={cn(
          // Inherits font-size from the call site so the badge matches
          // the parent meta-line rhythm. Callers wrap us in their
          // existing text-xs / text-[11px] / text-[10px] context.
          'num text-destructive tabular-nums',
          interactive && 'cursor-pointer underline-offset-2 hover:underline focus-visible:outline-none focus-visible:underline',
          className,
        )}
      >
        {prefix ? <span className="mr-1">{prefix}</span> : null}
        {formatCount(errors)} err
      </span>
      {sessionId ? (
        <SessionErrorsSheet
          sessionId={sheetOpen ? sessionId : null}
          toolFilter={toolName ?? null}
          onOpenChange={(o) => { if (!o) setSheetOpen(false); }}
        />
      ) : null}
    </>
  );
}
