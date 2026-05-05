import { useNavigate } from '@tanstack/react-router';
import { pushReturnContext, type ReturnContext } from '@/lib/return-context';

/** Hook for navigation that preserves the current location as a return-context.
 *  Use for any "drill into this item" click — pattern card, session row,
 *  technique tile, etc. The destination route picks up the unified
 *  <SmartBack> button when ?return=<key> is appended; on click, SmartBack
 *  navigates back to the anchor with both ?restore= (re-opens drill sheets)
 *  and ?focus= (scrolls to + pulses the originating element).
 *
 *  Sidebar and CommandPalette deliberately do NOT use this — they're explicit
 *  context switches, not drills, so no return trail is desired. */
export function useDrillNav() {
  const navigate = useNavigate();
  return (
    /** Destination URL — e.g. `/session/${id}` or `/patterns/${id}` */
    target: string,
    /** Human label shown in the back button — convention: `{Type} · {item-name}` */
    label: string,
    /** Optional drill state to restore on return */
    drill?: ReturnContext['drill'],
  ) => {
    const back = window.location.pathname + window.location.search;
    const scrollY = typeof window !== 'undefined' ? window.scrollY : 0;
    const anchor = computeAnchorSelector();
    const key = pushReturnContext({ label, to: back, drill, scrollY, anchor });
    const sep = target.includes('?') ? '&' : '?';
    navigate({ to: `${target}${sep}return=${key}` as never });
  };
}

/** Best-effort CSS selector for the element that triggered the drill.
 *
 * Strategy, in order of preference:
 *   1. `data-anchor-id="..."` on the active element or any ancestor — the
 *      explicit, stable opt-in. Surfaces that want reliable anchor return
 *      mark themselves with this attribute.
 *   2. `id="..."` on the active element — DOM-stable identifier.
 *   3. Tag + class chain — last-resort heuristic, may break under re-renders
 *      but useful enough for static layouts.
 *
 * `useFocusReturn` tolerates a missing or stale selector gracefully —
 * scrolling alone is still applied. So this can be best-effort. */
function computeAnchorSelector(): string | undefined {
  if (typeof document === 'undefined') return undefined;
  const active = document.activeElement;
  if (!(active instanceof HTMLElement)) return undefined;
  // Walk up looking for an explicit anchor id.
  let node: HTMLElement | null = active;
  while (node && node !== document.body) {
    const anchorId = node.dataset?.anchorId;
    if (anchorId) return `[data-anchor-id="${cssEscape(anchorId)}"]`;
    node = node.parentElement;
  }
  // Fallback: id on the active element itself.
  if (active.id) return `#${cssEscape(active.id)}`;
  // Last resort: leave the anchor empty. Scroll-only restoration runs.
  return undefined;
}

function cssEscape(s: string): string {
  // Defer to CSS.escape when available; manually escape special chars otherwise.
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(s);
  }
  return s.replace(/(["\\#.[\]()=:>+~^$|*])/g, '\\$1');
}
