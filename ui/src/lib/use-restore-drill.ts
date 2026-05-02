import { useEffect, useRef } from 'react';
import { useSearch, useNavigate } from '@tanstack/react-router';
import { getReturnContext, type ReturnContext } from '@/lib/return-context';

/** Reads ?restore=<key> on mount and calls the consumer with the drill state.
 *  After firing once, scrubs the param from the URL so a refresh doesn't
 *  re-open the sheet repeatedly. */
export function useRestoreDrill(onRestore: (drill: NonNullable<ReturnContext['drill']>) => void) {
  const search = useSearch({ strict: false }) as { restore?: string; return?: string; [k: string]: unknown };
  const navigate = useNavigate();
  const fired = useRef(false);

  useEffect(() => {
    if (fired.current) return;
    if (!search.restore) return;
    const ctx = getReturnContext(search.restore);
    if (!ctx?.drill) return;
    fired.current = true;
    onRestore(ctx.drill);
    // Scrub the restore + return params so reload doesn't re-fire.
    const cleaned: Record<string, unknown> = { ...search };
    delete cleaned.restore;
    delete cleaned.return;
    navigate({ search: cleaned as never, replace: true });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search.restore]);
}
