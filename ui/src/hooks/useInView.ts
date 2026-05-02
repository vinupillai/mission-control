import { useEffect, useRef, useState } from 'react';

/**
 * IntersectionObserver hook. Returns a ref + a boolean that flips when the
 * observed element enters / leaves the viewport. Used to pause polling on
 * widgets that scroll off-screen — saves CPU + network when the user scrolls.
 */
export function useInView<T extends Element>(rootMargin = '100px'): {
  ref: React.RefObject<T>;
  inView: boolean;
} {
  const ref = useRef<T>(null);
  const [inView, setInView] = useState(true);

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    if (typeof IntersectionObserver === 'undefined') {
      setInView(true);
      return;
    }
    const obs = new IntersectionObserver(
      ([entry]) => setInView(entry.isIntersecting),
      { rootMargin },
    );
    obs.observe(node);
    return () => obs.disconnect();
  }, [rootMargin]);

  return { ref, inView };
}
