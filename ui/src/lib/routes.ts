/**
 * Route catalogue — five hubs + system + drill-ins.
 * Tabs are URL search params (?tab=) and don't appear here.
 */

export type Hub =
  | 'today'
  | 'live'
  | 'context'
  | 'harness'
  | 'library'
  | 'system'
  | 'detail';

export type RouteEntry = {
  path: string;
  label: string;
  hub: Hub;
  blurb?: string;
  /** URL parameters to substitute in palette navigation (e.g. {id: 'preview'}) */
  paramSample?: Record<string, string>;
};

export const hubs: { id: Exclude<Hub, 'detail' | 'system'>; label: string; description: string }[] = [
  { id: 'today',   label: 'Today',   description: 'Daily landing — what changed, what to do' },
  { id: 'live',    label: 'Live',    description: 'Right-now — attention panel + cockpit + per-session pulse' },
  { id: 'context', label: 'Context', description: 'Context management — health, degradation, cache' },
  { id: 'harness', label: 'Harness', description: 'Engineering compounding — charter, loop, tools, MCP, skills' },
  { id: 'library', label: 'Library', description: 'Patterns, history, and closing-loop receipts' },
];

export const hubRoutes: RouteEntry[] = [
  { path: '/today',   label: 'Today',   hub: 'today',   blurb: 'Daily landing — KPIs, prescription, scores' },
  { path: '/live',    label: 'Live',    hub: 'live',    blurb: 'Now — attention panel + cockpit + per-session pulse' },
  { path: '/context', label: 'Context', hub: 'context', blurb: 'Health / Degradation / Cache' },
  { path: '/harness', label: 'Harness', hub: 'harness', blurb: 'Pillar 2 · engineering compounding — by charter component' },
  { path: '/library', label: 'Library', hub: 'library', blurb: 'Patterns / History / Outcomes' },
];

export const systemRoutes: RouteEntry[] = [
  { path: '/actions',  label: 'Actions',  hub: 'system', blurb: 'Closing-loop audit — applied harness mutations' },
  { path: '/rates',    label: 'Rates',    hub: 'system', blurb: 'Pricing source + per-model rates + change log' },
  { path: '/settings', label: 'Settings', hub: 'system', blurb: 'Runtime, OTLP, plugins, calibration' },
  { path: '/account',  label: 'Account',  hub: 'system', blurb: 'Profile, version, workspace, danger zone' },
];

export const detailRoutes: RouteEntry[] = [
  { path: '/session/$id',       label: 'Session',         hub: 'detail', blurb: 'Per-session drill — turns, tools, context fill', paramSample: { id: 'preview' } },
  { path: '/replay/$id',        label: 'Replay',          hub: 'detail', blurb: 'Time-travel scrubber + per-turn composition', paramSample: { id: 'preview' } },
  { path: '/tool-detail/$tool', label: 'Tool detail',     hub: 'detail', blurb: 'p50 / p95 / p99 distributions + retry semantics', paramSample: { tool: 'preview' } },
  { path: '/cost-detail',       label: 'Cost detail',     hub: 'detail', blurb: 'Tokenizer-aware view, stop-token efficiency' },
  { path: '/decision/$id',      label: 'Decision',        hub: 'detail', blurb: 'HITL response — live waiting timer + why-now', paramSample: { id: 'preview' } },
  { path: '/author',            label: 'Authoring',       hub: 'detail', blurb: 'Technique authoring with SQL editor' },
  { path: '/compose',           label: 'Compose',         hub: 'detail', blurb: 'Task queue composer' },
  { path: '/scan',              label: 'Scan',            hub: 'detail', blurb: 'Intelligence scan — 4-category gem queue' },
  { path: '/seal/$id',          label: 'Seal',            hub: 'detail', blurb: 'Promotion ceremony', paramSample: { id: 'preview' } },
  { path: '/e-stop',            label: 'Emergency stop',  hub: 'detail', blurb: 'Wax-coloured danger-zone confirmation' },
  { path: '/onboarding',        label: 'Onboarding',      hub: 'detail', blurb: 'First-run welcome flow' },
];

export const allRoutes: RouteEntry[] = [...hubRoutes, ...systemRoutes, ...detailRoutes];

// Tabs by hub — drives Tabs primitives + palette grouping.
// `requires` is an optional list of runtime-capability flags; tabs that
// declare it are hidden when the active runtime doesn't expose the
// capability (e.g. Codex models "goals" instead of subagents). Filter
// lives in `RouteStub` — see `tabs` memo there.
export type HubTab = { value: string; label: string; blurb: string; requires?: string[] };
export const tabsByHub: Record<Exclude<Hub, 'detail' | 'system' | 'today'>, HubTab[]> = {
  live: [
    { value: 'now',       label: 'Now',       blurb: 'Attention panel + cockpit + per-session pulse' },
  ],
  context: [
    { value: 'health',       label: 'Health',       blurb: 'Excursion attribution + sankey + side-channel' },
    { value: 'degradation',  label: 'Degradation',  blurb: 'Long-context accuracy curves by task type' },
    { value: 'cache',        label: 'Cache',        blurb: 'Hit rate + breakpoint advisor' },
  ],
  harness: [
    { value: 'overview',      label: 'Overview',      blurb: 'Mission Control · vitals + anomalies + narrative + cost + reliability' },
    { value: 'charter',       label: 'Charter',       blurb: 'Doctrine matrix — 7 components × control / extension lens' },
    { value: 'loop',          label: 'Loop',          blurb: 'Component 1 · agent loop iteration health' },
    { value: 'tools',         label: 'Tools',         blurb: 'Component 2 · tool execution surface + invariants' },
    { value: 'mcp',           label: 'MCP',           blurb: 'MCP servers — latency violins, percentiles, idle servers' },
    { value: 'skills',        label: 'Skills',        blurb: 'Skill autonomy ladder — promotion candidates and idle skills' },
    { value: 'subagents',     label: 'Sub-agents',    blurb: 'Component 7 · lineage tree + per-node budgets', requires: ['subagents_anthropic_style'] },
  ],
  library: [
    { value: 'patterns',   label: 'Patterns',   blurb: 'Forensic intelligence — case files with one-click apply' },
    { value: 'history',    label: 'History',    blurb: 'Searchable session browse — filter by project, model, range' },
    { value: 'catalogue',  label: 'Outcomes',   blurb: 'Closing-loop receipts — what you installed and whether it earned its slot' },
  ],
};
