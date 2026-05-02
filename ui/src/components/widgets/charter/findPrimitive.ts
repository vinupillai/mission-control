import type { CharterPrimitive } from '@/lib/api';

/** Find the highest-leverage primitive that addresses a given pattern id. */
export function findPrimitiveByPattern(
  primitives: CharterPrimitive[],
  patternId: string,
): CharterPrimitive | null {
  const matches = primitives.filter((p) => p.patterns?.includes(patternId));
  if (matches.length === 0) return null;
  return matches.sort((a, b) => b.leverage - a.leverage)[0];
}

/** Find the highest-leverage gap primitive in a given component. */
export function findPriorityGapInComponent(
  primitives: CharterPrimitive[],
  component: string,
): CharterPrimitive | null {
  const gaps = primitives.filter(
    (p) => p.component === component && !p.deployed,
  );
  if (gaps.length === 0) return null;
  return gaps.sort((a, b) => b.leverage - a.leverage)[0];
}

/** Find the highest-leverage gap primitive in a given extension tier. */
export function findPriorityGapInTier(
  primitives: CharterPrimitive[],
  tier: 'hook' | 'skill' | 'plugin' | 'mcp',
): CharterPrimitive | null {
  const gaps = primitives.filter(
    (p) => p.extension_tier === tier && !p.deployed,
  );
  if (gaps.length === 0) return null;
  return gaps.sort((a, b) => b.leverage - a.leverage)[0];
}

/** Find a primitive by its YAML id (exact match). */
export function findPrimitiveById(
  primitives: CharterPrimitive[],
  id: string,
): CharterPrimitive | null {
  return primitives.find((p) => p.id === id) ?? null;
}
