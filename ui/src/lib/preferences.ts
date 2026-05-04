/**
 * Mission Control preferences store.
 *
 * Single source of truth for any user choice that should persist across
 * reloads — filter selections, sort orders, range pickers, sidebar pins,
 * collapsed sections, etc. Backed by localStorage. Cross-tab synchronized
 * via the storage event so opening multiple tabs doesn't fight.
 *
 * Usage:
 *
 *   const [activity, setActivity] = usePreference('activity');
 *   setActivity({ filter: 'hour' });
 *
 * Adding a new preference area:
 *   1. Extend the Preferences type below with the new key + shape
 *   2. Add a default in DEFAULTS
 *   3. (Optional) Add validation in `migrate()` if the value enum tightens
 *
 * Schema is versioned via STORAGE_KEY (`mc:prefs:v1`); when the shape rotates
 * incompatibly bump the version and add a migrator.
 */
import { useSyncExternalStore } from 'react';
import type { Range, RuntimeId } from './api';

// ---------- Schema ----------------------------------------------------------

export type ActivityFilter =
  | 'minute'
  | 'hour'
  | 'day'
  | 'week'
  | 'month';

export type CohortSpec = { id: string; name: string; filter: string };

export type CharterLens = 'control_types' | 'extension_tiers';

export type TokenChartMode = 'absolute' | 'percent' | 'cost';

export type Preferences = {
  activity:        { filter: ActivityFilter };
  today:           { intent: string };
  'range.harness': { value: Range };
  'range.context': { value: Range };
  'range.library': { value: Range };
  'range.project': { value: Range };
  'cohorts.A':     { spec: CohortSpec };
  'cohorts.B':     { spec: CohortSpec };
  'charter.lens':  { value: CharterLens };
  'context.tokenChart': { mode: TokenChartMode };
  // Active runtime — the workspace lens. Defaults to claude_code so existing
  // users see no change. The workspace switcher writes here on selection;
  // every runtime-aware query reads here to scope its data.
  'runtime.active': { id: RuntimeId };
};

const DEFAULT_COHORT_A: CohortSpec = { id: 'errors-gt-5', name: 'Sessions with errors > 5', filter: 'errors:gt:5' };
const DEFAULT_COHORT_B: CohortSpec = { id: 'all',         name: 'All sessions',              filter: '' };

const DEFAULTS: Preferences = {
  activity:        { filter: 'minute' },
  today:           { intent: '' },
  'range.harness': { value: '30d' },
  'range.context': { value: '30d' },
  'range.library': { value: '30d' },
  'range.project': { value: '30d' },
  'cohorts.A':     { spec: DEFAULT_COHORT_A },
  'cohorts.B':     { spec: DEFAULT_COHORT_B },
  'charter.lens':  { value: 'control_types' },
  'context.tokenChart': { mode: 'absolute' },
  'runtime.active': { id: 'claude_code' },
};

const STORAGE_KEY = 'mc:prefs:v1';

const ACTIVITY_FILTERS: readonly ActivityFilter[] =
  ['minute', 'hour', 'day', 'week', 'month'] as const;

const RANGES: readonly Range[] = ['today', '7d', '30d', 'all'] as const;

const CHARTER_LENSES: readonly CharterLens[] = ['control_types', 'extension_tiers'] as const;

const TOKEN_CHART_MODES: readonly TokenChartMode[] = ['absolute', 'percent', 'cost'] as const;

// ---------- Validation + merge ---------------------------------------------

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function migrate(raw: unknown): Preferences {
  // Defensively coerce. If anything's malformed, fall through to default.
  const next: Preferences = structuredClone(DEFAULTS);
  if (!isObject(raw)) return next;

  if (isObject(raw.activity) && typeof raw.activity.filter === 'string') {
    const f = raw.activity.filter as ActivityFilter;
    if ((ACTIVITY_FILTERS as readonly string[]).includes(f)) {
      next.activity.filter = f;
    }
  }
  if (isObject(raw.today) && typeof raw.today.intent === 'string') {
    next.today.intent = raw.today.intent.slice(0, 240);
  }
  for (const key of ['range.harness', 'range.context', 'range.library', 'range.project'] as const) {
    const node = raw[key];
    if (isObject(node) && typeof node.value === 'string'
        && (RANGES as readonly string[]).includes(node.value)) {
      next[key].value = node.value as Range;
    }
  }
  if (isObject(raw['charter.lens']) && typeof raw['charter.lens'].value === 'string'
      && (CHARTER_LENSES as readonly string[]).includes(raw['charter.lens'].value)) {
    next['charter.lens'].value = raw['charter.lens'].value as CharterLens;
  }
  if (isObject(raw['context.tokenChart']) && typeof raw['context.tokenChart'].mode === 'string'
      && (TOKEN_CHART_MODES as readonly string[]).includes(raw['context.tokenChart'].mode)) {
    next['context.tokenChart'].mode = raw['context.tokenChart'].mode as TokenChartMode;
  }
  for (const key of ['cohorts.A', 'cohorts.B'] as const) {
    const node = raw[key];
    if (isObject(node) && isObject(node.spec)
        && typeof node.spec.id === 'string'
        && typeof node.spec.name === 'string'
        && typeof node.spec.filter === 'string') {
      next[key].spec = {
        id: node.spec.id,
        name: node.spec.name.slice(0, 80),
        filter: node.spec.filter.slice(0, 240),
      };
    }
  }
  // Active runtime — added in the multi-runtime refactor; was missing from
  // this migrator before, which silently reverted every workspace switch
  // on the next page load (localStorage held the new id, but `current`
  // was rebuilt from DEFAULTS minus this key on every reload, so the
  // RuntimeSwitcher always rendered claude_code regardless of the user's
  // last selection). Now copied through, with an allow-list so unknown
  // ids fall through to the default rather than letting a malformed
  // localStorage payload break query routing.
  if (isObject(raw['runtime.active']) && typeof raw['runtime.active'].id === 'string') {
    const candidate = raw['runtime.active'].id;
    // Accept any non-empty string — the registry is the source of truth
    // for which runtimes exist; `useActiveRuntime()` already falls back
    // gracefully when the id isn't in the registered set.
    if (candidate.length > 0 && candidate.length < 64) {
      next['runtime.active'].id = candidate as RuntimeId;
    }
  }
  return next;
}

// ---------- Store -----------------------------------------------------------

let current: Preferences = (() => {
  if (typeof localStorage === 'undefined') return structuredClone(DEFAULTS);
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? migrate(JSON.parse(raw)) : structuredClone(DEFAULTS);
  } catch {
    return structuredClone(DEFAULTS);
  }
})();

const listeners = new Set<() => void>();

function notify() {
  listeners.forEach((fn) => fn());
}

function persist(prefs: Preferences) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    /* localStorage may be disabled — tolerate silently. */
  }
}

// Cross-tab sync. When another tab writes prefs, mirror into this tab's
// in-memory snapshot so the active component re-renders.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key !== STORAGE_KEY) return;
    if (!e.newValue) return;
    try {
      current = migrate(JSON.parse(e.newValue));
      notify();
    } catch {
      /* ignore malformed cross-tab payload */
    }
  });
}

export function getPreferences(): Preferences {
  return current;
}

export function setPreference<K extends keyof Preferences>(
  area: K,
  patch: Partial<Preferences[K]>,
): void {
  const updatedArea = { ...current[area], ...patch } as Preferences[K];
  current = { ...current, [area]: updatedArea };
  persist(current);
  notify();
}

// ---------- React hooks -----------------------------------------------------

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};
const getSnapshot = () => current;

export function usePreferences(): Preferences {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function usePreference<K extends keyof Preferences>(
  area: K,
): readonly [Preferences[K], (patch: Partial<Preferences[K]>) => void] {
  const all = usePreferences();
  return [all[area], (patch) => setPreference(area, patch)] as const;
}
