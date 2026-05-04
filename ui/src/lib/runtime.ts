/**
 * Runtime selection + capability gating helpers.
 *
 * Mission Control is multi-runtime: every screen runs against the user's
 * currently-active runtime (Claude Code today; Codex / Gemini CLI as
 * adapters land). The active runtime is a workspace-style lens — chosen
 * once via the sidebar switcher and persisted to localStorage. Tabs
 * declare which capabilities they require; this file is where the gate
 * is centralised so no surface drifts into ad-hoc capability checks.
 */
import { useMemo } from 'react';
import { usePreference } from './preferences';
import { useRuntimes, useRuntimeManifest } from '@/hooks/useApi';
import type { RuntimeCapability, RuntimeId, RuntimeInfo, RuntimeManifest } from './api';

/**
 * The currently-active runtime — both the user's selection (always set,
 * defaulting to claude_code) and the live metadata for it (present, version,
 * capabilities). Returns metadata=null when the registry hasn't loaded yet
 * or the chosen runtime isn't registered server-side.
 */
export function useActiveRuntime(): {
  id: RuntimeId;
  setId: (id: RuntimeId) => void;
  metadata: RuntimeInfo | null;
} {
  const [{ id }, set] = usePreference('runtime.active');
  const { data } = useRuntimes();
  const metadata = useMemo<RuntimeInfo | null>(() => {
    const items = data?.items ?? [];
    return items.find((r) => r.id === id) ?? null;
  }, [data, id]);
  return {
    id,
    setId: (next) => set({ id: next }),
    metadata,
  };
}

/**
 * Check whether a capability is supported by the currently-active runtime.
 * Returns false while the registry is still loading — call sites that need
 * to render conditionally should let the loading state default to "hide"
 * (avoids a flash of a tab that's about to disappear).
 */
export function useHasCapability(cap: RuntimeCapability): boolean {
  const { metadata } = useActiveRuntime();
  return metadata?.capabilities.includes(cap) ?? false;
}

/**
 * Check whether the active runtime supports EVERY capability in the list.
 * Tabs declare a `requires: RuntimeCapability[]` field; this is what the
 * tab nav consults before rendering the tab.
 */
export function useHasCapabilities(requires: readonly RuntimeCapability[]): boolean {
  const { metadata } = useActiveRuntime();
  if (!metadata) return false;
  if (requires.length === 0) return true;
  const set = new Set(metadata.capabilities);
  return requires.every((c) => set.has(c));
}

/**
 * Manifest of the currently-active runtime.
 *
 * `useManifest()` returns `{ manifest, isLoading }` — the `manifest` is
 * `null` until the first fetch resolves. Components that need labels /
 * paths / capabilities should branch on `manifest == null` and render a
 * skeleton, OR use `useManifestStrict()` which throws when called before
 * the manifest is hydrated (useful inside route loaders that already
 * gate on the registry).
 *
 * The hook returns the SAME object each render until the data changes,
 * so passing `manifest.vocab.X` into deeper components is referentially
 * stable for memoisation.
 */
export function useManifest(): { manifest: RuntimeManifest | null; isLoading: boolean } {
  const { data, isLoading } = useRuntimeManifest();
  return { manifest: data ?? null, isLoading };
}

export function useManifestStrict(): RuntimeManifest {
  const { data } = useRuntimeManifest();
  if (!data) {
    throw new Error(
      'useManifestStrict() called before runtime manifest hydrated; wrap the consumer with a manifest gate.',
    );
  }
  return data;
}
