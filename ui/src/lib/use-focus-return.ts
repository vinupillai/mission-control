import { useEffect } from 'react';
import { useRouter } from '@tanstack/react-router';
import { getReturnContext } from '@/lib/return-context';

/** Scroll-and-highlight on return.
 *
 * When the user clicks "Back to investigation", the destination URL gains
 * `?focus=<returnKey>`. This hook (mounted once at the app shell) reads the
 * stored return-context for that key and:
 *
 *   1. Polls until the page is tall enough to honour the captured scrollY
 *      (the destination route may be loading async data when we land).
 *   2. Resolves the captured CSS selector (auto-generated at drill time
 *      from `document.activeElement`) and scrolls that element into view.
 *   3. Pulses the element via `data-focus-pulse="true"` (CSS animation in
 *      globals.css) for ~1.6 s, then strips the attribute.
 *   4. Cleans the `?focus=` param off the URL so reloads don't replay the
 *      animation.
 *
 * If the selector can't be resolved within ~3 s (DOM diverged from drill
 * time), we still honour the scroll position so the user lands close.
 * No per-site participation needed: drillNav captures everything. */
export function useFocusReturn() {
  const router = useRouter();

  useEffect(() => {
    // Subscribe to router resolution events so we re-run after every route
    // change. Using router.subscribe avoids stale-closure issues and works
    // even when search params change without a pathname change.
    const unsub = router.subscribe('onResolved', () => {
      run();
    });
    // Also run once on mount in case we land directly on a focus URL
    // (e.g., the user pressed back through the browser).
    run();
    return unsub;
  }, [router]);
}

function run() {
  const params = new URLSearchParams(window.location.search);
  const focusKey = params.get('focus');
  if (!focusKey) return;

  const ctx = getReturnContext(focusKey);

  // Silently strip `?focus=` via the History API. We DO NOT call
  // router.navigate here because the router's default scroll-restoration
  // would jerk the page back to the top mid-animation. replaceState only
  // mutates the URL bar without notifying the router or browser stack.
  const stripFocus = () => {
    const fresh = new URLSearchParams(window.location.search);
    fresh.delete('focus');
    const qs = fresh.toString();
    const next = window.location.pathname + (qs ? `?${qs}` : '');
    try {
      window.history.replaceState(window.history.state, '', next);
    } catch {
      /* Some embedded contexts disallow history mutation — tolerate. */
    }
  };

  if (!ctx) {
    stripFocus();
    return;
  }

  const targetY = ctx.scrollY ?? 0;
  const anchor = ctx.anchor;

  // Two interleaved retry loops: one that waits for the document to be tall
  // enough to scroll to targetY, one that waits for the anchor to render.
  // Whichever resolves first kicks the action; the other clears when both
  // have completed (or after the timeout). 3 s budget covers most data
  // fetches; longer is rare and not worth the dev-mode strict-mode noise.
  const start = Date.now();
  const BUDGET_MS = 3000;
  let scrolled = false;
  let highlighted = !anchor; // Skip highlight phase entirely when no anchor.

  const tick = () => {
    const dt = Date.now() - start;
    const overBudget = dt > BUDGET_MS;

    if (!scrolled) {
      const docH = document.documentElement.scrollHeight;
      const winH = window.innerHeight;
      // Ready when the document can host the saved scrollY. If we're past
      // the budget, scroll anyway — partial restoration beats none.
      if (docH >= targetY + winH || overBudget) {
        window.scrollTo({ top: targetY, behavior: 'instant' as ScrollBehavior });
        scrolled = true;
      }
    }

    if (!highlighted && anchor) {
      let el: HTMLElement | null = null;
      try {
        el = document.querySelector<HTMLElement>(anchor);
      } catch {
        // Selector failed (rare — escaped chars or stale shape). Give up
        // on the highlight; scroll is still attempted.
        highlighted = true;
      }
      if (el) {
        // Center the element in the viewport — overrides the raw scrollY
        // since the anchor is the more precise re-anchor point.
        el.scrollIntoView({ behavior: 'instant' as ScrollBehavior, block: 'center' });
        // Apply the pulse on the next frame so scrollIntoView has settled
        // and the user's eye catches the animation start.
        requestAnimationFrame(() => {
          el!.setAttribute('data-focus-pulse', 'true');
          window.setTimeout(() => el!.removeAttribute('data-focus-pulse'), 1800);
        });
        // Enforce the scroll position for a wide window. Async data fetches,
        // Radix focus management (Tabs/Sheet/Dialog), and React-strict-mode
        // double-mount can each scroll the page seconds after we land.
        // Without enforcement, the user sees the focus element briefly then
        // gets thrown to the top. We snap back on every layout change for
        // 8 s, releasing the moment the user explicitly scrolls.
        enforceVisibility(el, 8000);
        highlighted = true;
      } else if (overBudget) {
        highlighted = true; // Give up — scroll alone will do.
      }
    }

    if (scrolled && highlighted) {
      stripFocus();
      return;
    }
    window.setTimeout(tick, 80);
  };
  // Defer first tick so the freshly-mounted route has a chance to render.
  window.setTimeout(tick, 0);
}

/** Pin the page to keep `el` in view for `durationMs`.
 *
 *  Multiple things can scroll the page in the seconds immediately after
 *  landing: async data loads (TanStack Query refetch on stale cache), Radix
 *  focus management (Tabs / Sheet / Dialog setting focus to a top trigger),
 *  React strict-mode double-mount, and any code that calls scrollTo(0, 0)
 *  on mount. Without enforcement the user sees the focus element briefly
 *  and is then thrown to the top.
 *
 *  Strategy:
 *    - rAF loop continuously checks if the element is in the viewport.
 *      When it isn't, re-center it (instant, not smooth — we want the
 *      snap-back to be invisible-fast, not animated).
 *    - ResizeObserver on body fires when content reflows (data loads,
 *      collapsibles open/close, sheets enter/exit). Each shift gets an
 *      extra re-center on the next frame.
 *    - Release ONLY on real user scroll gestures (wheel / touchstart /
 *      explicit scroll keys — Page Up/Down, Home/End, Arrow*, Space). A
 *      stray keydown for typing or Tab focus shouldn't release us. */
function enforceVisibility(el: HTMLElement, durationMs: number): void {
  let cancelled = false;
  const release = () => { cancelled = true; };

  const onKey = (e: KeyboardEvent) => {
    const k = e.key;
    if (
      k === 'PageUp' || k === 'PageDown' ||
      k === 'Home'   || k === 'End' ||
      k === 'ArrowUp' || k === 'ArrowDown' ||
      k === ' '       || k === 'Spacebar'
    ) release();
  };
  const opts: AddEventListenerOptions = { passive: true, capture: true };
  window.addEventListener('wheel', release, opts);
  window.addEventListener('touchstart', release, opts);
  window.addEventListener('keydown', onKey as EventListener, opts);

  const recenter = () => {
    if (cancelled) return;
    const rect = el.getBoundingClientRect();
    const fullyVisible = rect.top >= 0 && rect.bottom <= window.innerHeight;
    if (!fullyVisible) {
      el.scrollIntoView({ behavior: 'instant' as ScrollBehavior, block: 'center' });
    }
  };

  // Layout-shift trigger — fires whenever data finishes loading or a
  // collapsible opens. Each shift gets a re-center on the next paint.
  const ro = new ResizeObserver(() => {
    requestAnimationFrame(recenter);
  });
  ro.observe(document.documentElement);
  if (document.body) ro.observe(document.body);

  const start = Date.now();
  const tick = () => {
    if (cancelled) return cleanup();
    if (Date.now() - start >= durationMs) return cleanup();
    recenter();
    requestAnimationFrame(tick);
  };
  const cleanup = () => {
    ro.disconnect();
    window.removeEventListener('wheel', release, opts);
    window.removeEventListener('touchstart', release, opts);
    window.removeEventListener('keydown', onKey as EventListener, opts);
  };
  requestAnimationFrame(tick);
}
