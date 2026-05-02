import { useNavigate } from '@tanstack/react-router';
import { pushReturnContext, type ReturnContext } from '@/lib/return-context';

/** Hook for navigation that preserves the current location as a return-context.
 *  Use for any "drill into this item" click — pattern card, session row,
 *  technique tile, etc. The destination route automatically picks up the
 *  global <ReturnBanner> in AppShell when ?return=<key> is appended.
 *
 *  Sidebar and CommandPalette deliberately do NOT use this — they're explicit
 *  context switches, not drills, so no return trail is desired. */
export function useDrillNav() {
  const navigate = useNavigate();
  return (
    /** Destination URL — e.g. `/session/${id}` or `/patterns/${id}` */
    target: string,
    /** Human label shown in the back banner — convention: `{Type} · {item-name}` */
    label: string,
    /** Optional drill state to restore on return */
    drill?: ReturnContext['drill'],
  ) => {
    const back = window.location.pathname + window.location.search;
    const key = pushReturnContext({ label, to: back, drill });
    const sep = target.includes('?') ? '&' : '?';
    navigate({ to: `${target}${sep}return=${key}` as never });
  };
}
