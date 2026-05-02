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
  { id: 'live',    label: 'Live',    description: 'Right-now: tools, decisions, signals' },
  { id: 'context', label: 'Context', description: 'Context management — burn, cache, drift' },
  { id: 'harness', label: 'Harness', description: 'Engineering compounding — graph, skills, MCP' },
  { id: 'library', label: 'Library', description: 'Sealed techniques, learnings, history' },
];

export const hubRoutes: RouteEntry[] = [
  { path: '/today',   label: 'Today',   hub: 'today',   blurb: 'Daily landing — KPIs, prescription, scores' },
  { path: '/live',    label: 'Live',    hub: 'live',    blurb: 'Now / Signals / Decisions' },
  { path: '/context', label: 'Context', hub: 'context', blurb: 'Health / Degradation / Cache / Patterns' },
  { path: '/harness', label: 'Harness', hub: 'harness', blurb: 'Pillar 2 · engineering compounding — by charter component' },
  { path: '/library', label: 'Library', hub: 'library', blurb: 'Catalogue / Patterns / Learnings / Field notes / History' },
];

export const systemRoutes: RouteEntry[] = [
  { path: '/actions',  label: 'Actions',  hub: 'system', blurb: 'Closing-loop audit — applied harness mutations' },
  { path: '/settings', label: 'Settings', hub: 'system', blurb: 'Runtime, OTLP, Telegram, plugins, calibration' },
  { path: '/account',  label: 'Account',  hub: 'system', blurb: 'Profile, version, workspace, danger zone' },
];

export const detailRoutes: RouteEntry[] = [
  { path: '/session/$id',       label: 'Session',         hub: 'detail', blurb: 'Per-session drill — turns, tools, context fill', paramSample: { id: 'preview' } },
  { path: '/replay/$id',        label: 'Replay',          hub: 'detail', blurb: 'Time-travel scrubber + per-turn composition', paramSample: { id: 'preview' } },
  { path: '/detail/$technique', label: 'Technique detail',hub: 'detail', blurb: 'Per-prescription drill + POP-gate trajectory', paramSample: { technique: 'preview' } },
  { path: '/tool-detail/$tool', label: 'Tool detail',     hub: 'detail', blurb: 'p50 / p95 / p99 distributions + retry semantics', paramSample: { tool: 'preview' } },
  { path: '/cost-detail',       label: 'Cost detail',     hub: 'detail', blurb: 'Tokenizer-aware view, stop-token efficiency' },
  { path: '/decision/$id',      label: 'Decision',        hub: 'detail', blurb: 'HITL response — live waiting timer + why-now', paramSample: { id: 'preview' } },
  { path: '/author',            label: 'Authoring',       hub: 'detail', blurb: 'Technique authoring with SQL editor' },
  { path: '/compose',           label: 'Compose',         hub: 'detail', blurb: 'Task queue composer' },
  { path: '/scan',              label: 'Scan',            hub: 'detail', blurb: 'Intelligence scan — 4-category gem queue' },
  { path: '/seal/$id',          label: 'Seal',            hub: 'detail', blurb: 'Promotion ceremony', paramSample: { id: 'preview' } },
  { path: '/e-stop',            label: 'Emergency stop',  hub: 'detail', blurb: 'Wax-coloured danger-zone confirmation' },
  { path: '/notes-archive',     label: 'Notes archive',   hub: 'detail', blurb: '47 entries — TOC for field-notes' },
  { path: '/notes/$id',         label: 'Note permalink',  hub: 'detail', blurb: 'Single field-note permalink', paramSample: { id: 'preview' } },
  { path: '/onboarding',        label: 'Onboarding',      hub: 'detail', blurb: 'First-run welcome flow' },
];

export const allRoutes: RouteEntry[] = [...hubRoutes, ...systemRoutes, ...detailRoutes];

// Tabs by hub — drives Tabs primitives + palette grouping.
export const tabsByHub: Record<Exclude<Hub, 'detail' | 'system' | 'today'>, { value: string; label: string; blurb: string }[]> = {
  live: [
    { value: 'now',       label: 'Now',       blurb: 'Real-time turn — fill bar, current tool, elapsed' },
    { value: 'signals',   label: 'Signals',   blurb: '147 signals — detector taxonomy + batch triage' },
    { value: 'decisions', label: 'Decisions', blurb: 'Pending HITL questions, inline reply' },
  ],
  context: [
    { value: 'health',       label: 'Health',       blurb: 'Excursion attribution + sankey + side-channel' },
    { value: 'degradation',  label: 'Degradation',  blurb: 'Long-context accuracy curves by task type' },
    { value: 'cache',        label: 'Cache',        blurb: 'Hit rate + breakpoint advisor' },
    { value: 'patterns',     label: 'Learned',      blurb: 'Auto-extracted candidates with sparklines' },
  ],
  harness: [
    { value: 'overview',      label: 'Overview',      blurb: 'Mission Control · vitals + anomalies + narrative + cost + reliability' },
    { value: 'charter',       label: 'Charter',       blurb: 'Doctrine matrix — 7 components × control / extension lens' },
    { value: 'loop',          label: 'Loop',          blurb: 'Component 1 · agent loop iteration health' },
    { value: 'tools',         label: 'Tools',         blurb: 'Component 2 · tool execution surface + invariants' },
    { value: 'permissions',   label: 'Permissions',   blurb: 'Component 3 · permission audit log + sandbox boundary map' },
    { value: 'context',       label: 'Context',       blurb: 'Component 4 · token budget, anxiety, reset vs compaction' },
    { value: 'extensibility', label: 'Extensibility', blurb: 'Component 5 · hooks, skills, plugins, MCP — graduated by cost-tier' },
    { value: 'persistence',   label: 'Persistence',   blurb: 'Component 6 · append-only JSONL audit + session resume' },
    { value: 'subagents',     label: 'Sub-agents',    blurb: 'Component 7 · lineage tree + per-node budgets' },
    { value: 'graph',         label: 'Graph',         blurb: 'Continuous-physics entity graph + drift forensics' },
    { value: 'experiments',   label: 'Experiments',   blurb: 'A/B harness — active runs, presets' },
  ],
  library: [
    { value: 'catalogue',  label: 'Catalogue',  blurb: '12 sealed techniques, sparklines, POP gates' },
    { value: 'patterns',   label: 'Patterns',   blurb: 'Forensic intelligence — case files with one-click apply' },
    { value: 'aggregates', label: 'Aggregates', blurb: 'Calendar / weekday / token-mix / hour-of-day rollups' },
    { value: 'learnings',  label: 'Learnings',  blurb: '12 patterns triaged — knowledge / proposed / promoted' },
    { value: 'notes',      label: 'Field notes',blurb: 'Editorial pains diary — 5 dispatches' },
    { value: 'history',    label: 'History',    blurb: '30-day audit log + drift journal' },
    { value: 'cohorts',    label: 'Cohorts',    blurb: 'Session segmentation — diverging A/B comparison' },
  ],
};
