/**
 * Thin typed fetch client for the FastAPI backend.
 * Vite dev proxy forwards /api/* to 127.0.0.1:8765 (see vite.config.ts).
 */

export type Range = 'today' | '7d' | '30d' | 'all';

export type Summary = {
  range: Range;
  start_date: string;
  end_date: string;
  sessions: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_create_tokens: number;
  total_tokens: number;
  cost_usd: number;
  tool_calls: number;
  errors: number;
  cache_hit_rate: number;
};

export type UsageDay = {
  date: string;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_create_tokens: number;
  cost_usd: number;
  sessions: number;
};
export type UsageResponse = { range: Range; days: UsageDay[] };

export type HeatmapCell = {
  date: string;
  is_today: boolean;
  sessions: number;
  tokens: number;
  cost_usd: number;
};
export type HeatmapResponse = { days: number; today: string; cells: HeatmapCell[] };

export type SessionRow = {
  session_id: string;
  project: string | null;
  cwd: string | null;
  model: string | null;
  started_at: string | null;
  ended_at: string | null;
  total_tokens: number;
  cost_usd: number;
  tool_count: number;
  error_count: number;
  duration_ms: number | null;
  assistant_turns: number;
  user_turns: number;
};
export type SessionSort = 'recent' | 'tokens' | 'cost' | 'tools' | 'errors' | 'longest';

export type SessionsQuery = {
  range?: Range;
  limit?: number;
  offset?: number;
  project?: string;
  model?: string;
  q?: string;
  sort?: SessionSort;
};

export type SessionsResponse = {
  range: Range;
  total: number;
  limit: number;
  offset: number;
  items: SessionRow[];
  summary: {
    sessions: number;
    tokens: number;
    cost_usd: number;
    tool_calls: number;
    errors: number;
    avg_duration_ms: number;
    projects: number;
  };
};

export type SessionFacets = {
  projects: { project: string; n: number }[];
  models:   { model: string;   n: number }[];
};

export type SessionFull = SessionRow & {
  git_branch: string | null;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_create_tokens: number;
  file_path: string | null;
  file_mtime: number | null;
  synced_at: string | null;
};

export type SessionDetail = {
  session: SessionFull;
  tools: {
    tool_name: string;
    calls: number;
    errors: number;
    avg_ms: number | null;
    max_ms: number | null;
    share: number;
  }[];
  daily: { date: string; calls: number; errors: number }[];
  deltas: {
    date: string;
    model: string;
    input_tokens: number;
    output_tokens: number;
    cache_read_tokens: number;
    cache_create_tokens: number;
    cost_usd: number;
  }[];
  rank: {
    global: {
      by_tokens: { rank: number; total: number };
      by_cost:   { rank: number; total: number };
    };
    project: {
      project: string;
      by_tokens: { rank: number; total: number };
      by_cost:   { rank: number; total: number };
    } | null;
  };
};

export type ActivityGranularity = 'second' | 'minute' | 'hour' | 'day';
export type ActivityCell = {
  ts: string;
  label: string;
  tool_calls: number;
  sessions: number;
  errors: number;
  is_now: boolean;
};
export type ActivitySummary = {
  tool_calls: number;
  sessions: number;
  errors: number;
  peak: number;
  active_cells: number;
  total_cells: number;
  avg_call_duration_ms: number | null;
  daily_metrics: {
    input_tokens: number;
    output_tokens: number;
    cache_read_tokens: number;
    cache_create_tokens: number;
    total_tokens: number;
    cost_usd: number;
    cache_hit_rate: number;
  } | null;
};

export type ActivityResponse = {
  granularity: ActivityGranularity;
  buckets: number;
  seconds_per_bucket: number;
  start_iso: string;
  end_iso: string;
  max_tool_calls: number;
  cells: ActivityCell[];
  summary: ActivitySummary;
};

export type ActivityBucket = {
  ts: string;
  granularity: ActivityGranularity;
  range: { start: string; end: string; width_seconds: number };
  summary: {
    tool_calls: number;
    sessions: number;
    errors: number;
    avg_duration_ms: number | null;
    max_duration_ms: number | null;
  };
  tools: { tool_name: string; calls: number; errors: number; avg_ms: number | null }[];
  sessions: {
    session_id: string;
    project: string | null;
    cwd: string | null;
    model: string | null;
    calls: number;
    errors: number;
    first_ts: string;
    last_ts: string;
    tools: { tool_name: string; calls: number; errors: number }[];
  }[];
};

export type LiveSession = {
  session_id: string;
  project: string | null;
  cwd: string | null;
  model: string | null;
  started_at: string | null;
  tools_recent: number;
  last_activity: string;
  last_tool: string | null;
  current_input_tokens: number | null;
  max_context_tokens: number;
  context_fill_pct: number | null;
};

export type AttentionItem = {
  kind: string;
  severity: 'info' | 'warn' | 'critical';
  message: string;
};

export type PendingDecision = {
  id: number;
  session_id: string | null;
  prompt: string;
  created_at: string;
  status: string;
};

export type ProjectRow = {
  project: string;
  sessions: number;
  tokens: number;
  cost: number;
  tool_calls: number;
  share: number;
};

export type ToolRow = {
  tool_name: string;
  calls: number;
  sessions: number;
  errors: number;
  avg_ms: number | null;
  share: number;
};

export type Baseline = {
  today_cost: number;
  today_tokens: number;
  weekday_avg_cost: number;
  pct_of_weekday_avg: number | null;
  sample_size: number;
};

export type HourCell = {
  hour: number;
  calls: number;
  active_days: number;
  avg_per_day: number;
};

export type HourDetail = {
  hour: number;
  days_window: number;
  summary: {
    calls: number;
    sessions: number;
    active_days: number;
    errors: number;
    avg_ms: number | null;
  };
  daily: { date: string; calls: number; errors: number; sessions: number }[];
  weekday: { weekday: number; calls: number; errors: number; sessions: number; active_days: number }[];
  tools: { tool_name: string; calls: number; errors: number; avg_ms: number | null }[];
  sessions: { session_id: string; project: string | null; model: string | null; calls: number; errors: number }[];
};

export type ProjectDetail = {
  project: string;
  lifetime: {
    sessions: number;
    tokens: number;
    cost_usd: number;
    tool_calls: number;
    errors: number;
    input_tokens: number;
    cache_read_tokens: number;
    cache_create_tokens: number;
    cache_hit_rate: number;
    first_seen: string | null;
    last_active: string | null;
    models: string[];
  };
  range: Range;
  range_start: string;
  range_end: string;
  range_stats: {
    tokens: number;
    cost_usd: number;
    sessions: number;
  };
  daily: {
    date: string;
    input_tokens: number;
    output_tokens: number;
    cache_read_tokens: number;
    cache_create_tokens: number;
    billable_tokens: number;
    cost_usd: number;
    sessions: number;
  }[];
  sessions: SessionRow[];
  tools: {
    tool_name: string;
    calls: number;
    errors: number;
    avg_ms: number | null;
  }[];
};

export type ReplayEventKind =
  | 'user'
  | 'assistant'
  | 'thinking'
  | 'tool_use'
  | 'tool_result'
  | 'system';

export type ReplayEvent = {
  ts: string;
  kind: ReplayEventKind;
  content?: string;
  length?: number;
  tool_name?: string;
  tool_use_id?: string;
  tokens_out?: number;
  duration_ms?: number | null;
  is_error?: boolean;
  error?: string | null;
  subtype?: string;
  model?: string;
};

export type SessionReplay = {
  session: {
    session_id: string;
    project: string | null;
    cwd: string | null;
    model: string | null;
    started_at: string | null;
    ended_at: string | null;
    duration_ms: number | null;
    total_tokens: number;
    cost_usd: number;
    tool_count: number;
    error_count: number;
    assistant_turns: number;
    user_turns: number;
  };
  events: ReplayEvent[];
  context_fill: { ts: string; tokens: number }[];
  counts: Record<string, number>;
  truncated: boolean;
};

export type ContextHealth = {
  range: Range;
  start_date: string;
  end_date: string;
  summary: {
    billable_tokens: number;
    input_tokens: number;
    cache_read_tokens: number;
    cache_create_tokens: number;
    fresh_share: number;
    actual_cost: number;
    ideal_cost: number;
    cache_read_cost: number;
    cache_create_cost: number;
    fresh_input_cost: number;
    leak: number;
    leak_per_day: number;
    leak_per_hour: number;
    leak_annualized: number;
    hours_worked: number;
    active_days: number;
    target_reuse: number;
    target_create: number;
  };
  daily: {
    date: string;
    input_tokens: number;
    cache_read_tokens: number;
    cache_create_tokens: number;
    billable_tokens: number;
    actual_input_cost: number;
    ideal_input_cost: number;
    leak_usd: number;
    fresh_share: number;
    is_today: boolean;
  }[];
  sessions: {
    session_id: string;
    project: string | null;
    model: string | null;
    started_at: string | null;
    total_tokens: number;
    billable_tokens: number;
    input_tokens: number;
    cache_read_tokens: number;
    cache_create_tokens: number;
    fresh_share: number;
    cost_usd: number;
    leak_usd: number;
    error_count: number;
  }[];
};

export type ContextDegradation = {
  range: Range;
  project: string | null;
  bins: {
    fill_pct: number;
    fill_lo: number;
    fill_hi: number;
    samples: number;
    error_rate: number;
    retry_rate: number;
    avg_duration_ms: number;
  }[];
  summary: {
    sessions_used: number;
    sessions_skipped: number;
    total_samples: number;
    overall_error_rate: number;
    overall_retry_rate: number;
    early_fill_error_rate: number;
    late_fill_error_rate: number;
    degradation_ratio: number | null;
    max_context_assumed: number;
  };
};

export type LearnedPatternKind = 'sequence' | 'timeofday' | 'error-corr';

export type LearnedPattern = {
  kind: LearnedPatternKind;
  id: string;
  title: string;
  subtitle: string;
  evidence_count: number;
  session_count: number;
  first_seen: string | null;
  last_seen: string | null;
  sparkline_values: number[];
  sample_sessions: string[];
  confidence: number;
  // sequence-only
  sequence?: string[];
  // timeofday-only
  hour_bars?: number[];
  window_start?: number;
  window_end?: number;
  window_share?: number;
  // error-corr-only
  rate?: number;
  fleet_rate?: number;
  calls?: number;
  errors?: number;
};

export type ContextPatterns = {
  range: Range;
  start_date: string;
  end_date: string;
  date_axis: string[];
  fleet: { tool_calls: number; errors: number; error_rate: number };
  patterns: LearnedPattern[];
};

export type CacheInsights = {
  range: Range;
  start_date: string;
  end_date: string;
  summary: {
    overall_hit_rate: number;
    today_hit_rate: number;
    billable_tokens: number;
    cache_read_tokens: number;
    savings_usd: number;
    actual_cost_usd: number;
    would_have_cost_usd: number;
    efficiency_multiplier: number;
    savings_per_hour: number;
    hours_worked: number;
    active_days: number;
    target_hit_rate: number;
    streak_threshold: number;
    current_streak_days: number;
    longest_streak_days: number;
    annualized_savings_usd: number;
    peak_day: {
      date: string;
      input_tokens: number;
      cache_read_tokens: number;
      cache_create_tokens: number;
      billable_tokens: number;
      cost_usd: number;
      hit_rate: number;
      savings_usd: number;
    } | null;
  };
  daily: {
    date: string;
    input_tokens: number;
    cache_read_tokens: number;
    cache_create_tokens: number;
    billable_tokens: number;
    cost_usd: number;
    hit_rate: number;
    savings_usd: number;
  }[];
  by_model: {
    model: string;
    sessions: number;
    input_tokens: number;
    cache_read_tokens: number;
    cache_create_tokens: number;
    billable_tokens: number;
    hit_rate: number;
    cost_usd: number;
    savings_usd: number;
  }[];
  by_project: {
    project: string;
    sessions: number;
    input_tokens: number;
    cache_read_tokens: number;
    cache_create_tokens: number;
    billable_tokens: number;
    hit_rate: number;
    cost_usd: number;
  }[];
};

export type HourMatrixCell = {
  weekday: number; // 0=Sun..6=Sat
  hour: number;    // 0..23
  calls: number;
  active_days: number;
  errors: number;
};
export type HourMatrixResponse = { days_window: number; cells: HourMatrixCell[] };

export type PastDay = {
  date: string;
  day_offset: number;   // -30..0 (today)
  cost: number;
  cum_cost: number;
  is_today: boolean;
};

export type ForecastPoint = {
  date: string;
  day_offset: number;   // 1..30
  cum_cost: number;
};

export type ForecastMilestone = {
  days: number;         // 5 / 10 / 15 / 30
  date: string;
  today_rate_cum: number;
  trailing_30d_cum: number;
  today_rate_delta: number;
  trailing_30d_delta: number;
};

export type CumulativeResponse = {
  today: string;
  today_cost: number;
  trailing_avg_cost: number;
  past_30d_total: number;
  past: PastDay[];      // 31 entries: -30..0
  forecast: {
    method: string;
    horizon_days: number;
    baseline_days: number;
    baseline_active_days: number;
    weekday_factors: Record<string, number>;
    today_rate:   { total: number; path: ForecastPoint[] };
    trailing_30d: { total: number; path: ForecastPoint[] };
    milestones: ForecastMilestone[];
  };
};

// ────────────────────────────────────────────────────────────────────────────
// Harness — detectors / cohorts / experiments / permissions
// ────────────────────────────────────────────────────────────────────────────

export type HarnessDetector = {
  id: string;
  name: string;
  kind: 'intent' | 'loop' | 'limit' | 'policy' | 'quality' | 'session';
  accuracy: number;            // 0..1
  fp_rate: number;
  fn_rate: number;
  tp_count: number;
  fp_count: number;
  fn_count: number;
  tn_count: number;
  last_run: string;            // ISO
};

export type HarnessDetectorTool = {
  tool_name: string;
  calls: number;
  errors: number;
  accuracy: number;            // 0..1
};

export type HarnessDetectorsResponse = {
  detectors: HarnessDetector[];
  tool_selection: {
    overall_accuracy: number;
    total_calls: number;
    total_errors: number;
    tools: HarnessDetectorTool[];
  };
};

export type HarnessCohortPreview = {
  filter: string;
  where_clauses: number;
  summary: {
    sessions: number;
    tokens: number;
    cost_usd: number;
    tool_calls: number;
    errors: number;
    avg_duration_ms: number;
    avg_tokens: number;
    avg_cost: number;
    projects: number;
    models: number;
    cache_hit_rate: number;
  };
  daily: { date: string; sessions: number; tokens: number; cost_usd: number }[];
};

export type HarnessExperiment = {
  id: string;
  name: string;
  hypothesis: string;
  started_at: string;
  status: 'running' | 'paused' | 'completed';
  metric_label: string;
  metric_unit: 'pct' | 'usd' | 'count';
  /** Explicit direction — UI never infers winner from the metric label. */
  direction: 'min' | 'max';
  variants: {
    name: string;
    traffic: number;          // 0..1
    metric_value: number;
    samples: number;
  }[];
};

export type HarnessExperimentsResponse = { experiments: HarnessExperiment[] };

export type HarnessPermissionRing = {
  id: 'user' | 'sandbox' | 'kernel';
  label: string;
  description: string;
  permitted: string[];
  denied: string[];
};

export type HarnessAuditEntry = {
  ts: string;
  outcome: 'grant' | 'deny';
  actor: string;
  tool: string;
  ring: 'user' | 'sandbox' | 'kernel';
  reason: string;
};

export type HarnessPermissionsResponse = {
  rings: HarnessPermissionRing[];
  audit: HarnessAuditEntry[];
  summary: { grants_30d: number; denies_30d: number; deny_rate: number };
};

export type Health = {
  ok: boolean;
  uptime_s: number;
  sessions_indexed: number;
  tool_calls_indexed: number;
  usage_days_indexed: number;
  last_sync: {
    at: string | null;
    counts: Record<string, number> | null;
    duration_ms: number | null;
    error: string | null;
  };
};

// ─── Harness hub ────────────────────────────────────────────────────────────

export type HarnessNodeKind = 'project' | 'tool' | 'mcp' | 'model';

export type HarnessNode = {
  id: string;
  kind: HarnessNodeKind;
  label: string;
  calls: number;
  sessions: number;
  errors?: number;
  server?: string;
};

export type HarnessEdge = { source: string; target: string; calls: number };

export type HarnessGraphResponse = {
  range: Range;
  summary: { nodes: number; edges: number; projects: number; tools: number; mcp: number; models: number };
  nodes: HarnessNode[];
  edges: HarnessEdge[];
};

export type SkillTier = 'manual' | 'supervised' | 'autonomous';

export type HarnessSkill = {
  id: string;
  label: string;
  description: string;
  tier: SkillTier;
  tools: string[];
  promote_threshold: number | null;
  calls: number;
  sessions: number;
  errors: number;
  error_rate: number;
  avg_ms: number | null;
  last_ts: string | null;
  promote: boolean;
  promote_score: number;
};

export type HarnessSkillsResponse = { range: Range; items: HarnessSkill[] };

export type McpHistogramBin = { lo: number; hi: number; count: number };

export type HarnessMcpServer = {
  server: string;
  tools: { tool: string; calls: number; errors: number }[];
  tool_count: number;
  calls: number;
  errors: number;
  error_rate: number;
  p50: number | null;
  p95: number | null;
  p99: number | null;
  min_ms: number | null;
  max_ms: number | null;
  samples: number;
  histogram: { min: number; max: number; bins: McpHistogramBin[]; max_count: number };
};

export type HarnessMcpResponse = {
  range: Range;
  summary: { servers: number; tools: number; calls: number; errors: number };
  servers: HarnessMcpServer[];
};

export type SubagentChild = {
  tool_use_id: string;
  parent_session_id: string;
  parent_project: string | null;
  parent_cwd: string | null;
  parent_model: string | null;
  agent_type: string;
  started_at: string;
  duration_ms: number | null;
  status: 'ok' | 'error';
  error: string | null;
  child_session_id: string | null;
};

export type SubagentParent = {
  parent_session_id: string;
  parent_project: string | null;
  parent_cwd: string | null;
  parent_model: string | null;
  children: SubagentChild[];
};

export type HarnessSubagentsResponse = {
  range: Range;
  summary: { parents: number; children: number; errors: number; supported: string };
  parents: SubagentParent[];
};

// ────────────────────────────────────────────────────────────────────────────
// Library — sealed techniques, learnings, field-notes
// ────────────────────────────────────────────────────────────────────────────

export type CatalogueGate = 'sealed' | 'in-flight' | 'in-development' | 'proposed';

export type CatalogueItem = {
  slug: string;
  name: string;
  kind: string;
  description: string;
  version: string;
  anchor_tool: string;
  evidence_sessions: number;
  evidence_calls: number;
  errors: number;
  last_used: string | null;
  first_seen: string | null;
  pop: number;
  gate: CatalogueGate;
  usage_share: number;
  trajectory: number[];
  sealed_at: string | null;
};

export type CatalogueResponse = {
  items: CatalogueItem[];
  counts: {
    all: number;
    sealed: number;
    in_flight: number;
    in_development: number;
    proposed: number;
  };
};

export type LearningSource = 'seeded' | 'extracted';

export type LearningItem = {
  id: string;
  title: string;
  kind: string;
  tier: 'proposed';
  evidence_count: number;
  first_seen: string | null;
  last_seen: string | null;
  anchor_tool: string;
  related_session_ids: string[];
  confidence: number;
  proposed_at: string | null;
  source: LearningSource;
};

export type LearningsResponse = {
  items: LearningItem[];
  counts: {
    all: number;
    seeded: number;
    extracted: number;
  };
};

export type FieldNote = {
  id: string;
  title: string;
  tags: string[];
  body_md: string;
  published_at: string | null;
  edited_at: string | null;
  anchor_tool: string;
  anchor_calls: number;
  related_session_id: string | null;
  ordinal: number;
};

export type NotesResponse = { items: FieldNote[]; count: number };

// ────────────────────────────────────────────────────────────────────────────
// Wave-1 closing-loop substrate — apply actions against the user's harness
// ────────────────────────────────────────────────────────────────────────────

export type ActionKind = 'skill' | 'hook' | 'agent' | 'memory' | 'claude_md' | 'command';
export type ActionStatus = 'preview' | 'applied' | 'failed' | 'reverted';

/** Common envelope on every /api/actions/* response. */
export type ActionResponse = {
  kind: ActionKind;
  target_path: string;
  exists: boolean;
  diff: string;
  applied: boolean;
  action_id: number;
};

type ActionEnvelope = { dry_run: boolean; pattern_id?: string };

export type CreateSkillRequest = ActionEnvelope & {
  name: string;
  description: string;
  content: string;
  overwrite?: boolean;
};

export type AddHookRequest = ActionEnvelope & {
  event: 'PreToolUse' | 'PostToolUse' | 'Stop' | 'Notification';
  matcher: string;
  command: string;
  description: string;
};

export type CreateAgentRequest = ActionEnvelope & {
  name: string;
  description: string;
  tools: string[];
  system_prompt: string;
};

export type EnrichMemoryRequest = ActionEnvelope & {
  type: 'user' | 'feedback' | 'project' | 'reference';
  name: string;
  description: string;
  content: string;
};

export type AppendClaudeMdRequest = ActionEnvelope & {
  scope: 'global' | 'project';
  section: string;
  content: string;
};

export type CreateCommandRequest = ActionEnvelope & {
  name: string;
  prompt: string;
};

/** Discriminated union of every action body the UI can dispatch. The
 *  `kind` discriminator pairs each request with the right endpoint. */
export type ActionRequest =
  | { kind: 'skill';     payload: CreateSkillRequest }
  | { kind: 'hook';      payload: AddHookRequest }
  | { kind: 'agent';     payload: CreateAgentRequest }
  | { kind: 'memory';    payload: EnrichMemoryRequest }
  | { kind: 'claude_md'; payload: AppendClaudeMdRequest }
  | { kind: 'command';   payload: CreateCommandRequest };

export type ActionLogRow = {
  id: number;
  kind: ActionKind;
  target_path: string;
  status: ActionStatus;
  diff_text: string | null;
  payload_json: string | null;
  pattern_id: string | null;
  created_at: string;
  applied_at: string | null;
  error: string | null;
};

export type ActionsLogResponse = {
  items: ActionLogRow[];
  summary: {
    applied_today: number;
    applied_week:  number;
    total_rows:    number;
  };
};

// ────────────────────────────────────────────────────────────────────────────
// Wave-2 patterns intelligence — forensic detectors with evidence + actions
// ────────────────────────────────────────────────────────────────────────────

export type PatternKind = 'cache_bust' | 'stuck_loop' | 'skill_emergence';
export type PatternImpactKind = 'cost' | 'time' | 'errors';
export type PatternImpactHorizon = 'day' | 'week' | 'month' | 'historical';
export type PatternRange = '7d' | '30d' | 'all';

/** A single concrete firing of the n-gram pulled from the user's JSONL —
 *  one calls[] entry per slot, each carrying the actual args the user
 *  invoked the tool with. Used to ground the SkillEmergenceView in real
 *  session data instead of abstract arg-shape buckets. */
export type SkillEmergenceFiring = {
  session_id: string;
  ts: string;
  calls: { tool_name: string; args_preview: string }[];
};

/** Detail shape on a skill_emergence pattern's evidence rows. The backend
 *  duplicates `firing_timestamps` and `example_firings` onto every evidence
 *  row of the pattern; the frontend reads them from the first row that
 *  carries them. */
export type SkillEmergenceDetail = {
  ngram?: string[];
  arg_shapes?: string[];
  project?: string | null;
  /** Every n-gram firing in the range, capped at 500 via even-stride
   *  downsampling. ISO-8601 strings; bucket by local-day on the client. */
  firing_timestamps?: string[];
  /** Up to 3 real example firings — actual session_id + actual tool args. */
  example_firings?: SkillEmergenceFiring[];
};

export type PatternEvidence = {
  session_id: string;
  ts: string;
  summary: string;
  detail: Record<string, unknown>;
};

export type PatternImpact = {
  kind: PatternImpactKind;
  estimate: number;
  horizon: PatternImpactHorizon;
  counterfactual: string;
};

export type PatternRecommendedAction = {
  kind: ActionKind;
  label: string;
  description: string;
  payload: Record<string, unknown>;
} | null;

export type PatternIntelligence = {
  id: string;
  kind: PatternKind;
  title: string;
  detected_at: string;
  confidence: number;
  confidence_factors: string[];
  impact: PatternImpact;
  evidence: PatternEvidence[];
  recommended_action: PatternRecommendedAction;
};

export type PatternsIntelligenceResponse = {
  range: PatternRange;
  detected_at: string;
  patterns: PatternIntelligence[];
  summary: {
    total_patterns: number;
    by_kind: Record<PatternKind, number>;
    total_potential_impact: {
      cost_usd: number;
      time_minutes: number;
      errors: number;
    };
  };
};

async function get<T>(path: string): Promise<T> {
  const res = await fetch(path, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`${path} → ${res.status}`);
  return (await res.json()) as T;
}

async function post<TReq, TRes>(path: string, body: TReq): Promise<TRes> {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    let detail: string;
    try { detail = (await res.json()).detail ?? ''; } catch { detail = ''; }
    throw new Error(`${path} → ${res.status}${detail ? `: ${detail}` : ''}`);
  }
  return (await res.json()) as TRes;
}

// ─── Charter hub ────────────────────────────────────────────────────────────

export type CharterPrimitive = {
  id: string;
  title: string;
  description: string;
  charter: { axiom: number | null; component: number | null; improvement: number | null };
  component: string;
  control_type: 'guide' | 'sensor' | 'action' | 'audit';
  extension_tier: 'hook' | 'skill' | 'plugin' | 'mcp' | 'agent' | 'claude-md' | 'command';
  action: {
    kind: 'create-skill' | 'add-hook' | 'create-agent' | 'enrich-memory' | 'append-claude-md' | 'create-command';
    payload_template: Record<string, unknown>;
  };
  effort_minutes: number;
  priority_weight: number;
  patterns: string[];
  references: { source: string; anchor?: string }[];
  // computed
  deployed: boolean;
  pain: number;
  pain_norm: number;
  leverage: number;
  tier: 'deployed' | 'priority' | 'candidate' | 'consider' | 'monitor';
};

export type CharterMatrixCell = {
  deployed: number;
  gap: number;
  active_pain: number;
  tier: 'deployed' | 'priority' | 'candidate' | 'consider' | 'monitor';
  primitive_ids: string[];
};

export type CharterMatrix = {
  components: string[];
  control_types: string[];
  extension_tiers: string[];
  by_control_type: Record<string, Record<string, CharterMatrixCell>>;
  by_extension_tier: Record<string, Record<string, CharterMatrixCell>>;
};

export type CharterSummary = {
  deployed: number;
  total: number;
  active_pain_cells: number;
  priority_count: number;
  primitives_mapped: number;
};

export type CharterResponse = {
  primitives: CharterPrimitive[];
  hero: CharterPrimitive[];
  matrix: CharterMatrix;
  summary: CharterSummary;
  error?: string;
};

export type CharterDeployedRow = {
  id: string;
  title: string;
  action_id: number | null;
  installed_at: string | null;
  pain_pre: number;
  pain_post: number;
  outcome: 'effective' | 'neutral' | 'regression' | 'unknown';
};

export type CharterCellDetail = {
  component: string;
  lens: string;
  axis_val: string;
  investments: CharterPrimitive[];
  deployed: CharterDeployedRow[];
  pain_trend: { date: string; count: number }[];
  doctrine_chips: string[];
  summary: { mapped: number; deployed_count: number; gap_count: number; peak_per_day: number };
};

export type CharterCellDeep = CharterCellDetail & {
  related: {
    row: { axis_val: string; tier: string }[];
    column: { component: string; tier: string }[];
  };
  action_history: {
    id: number;
    kind: string;
    target_path: string;
    status: string;
    applied_at: string;
    uninstalled_at: string | null;
    pattern_id: string | null;
  }[];
};

export type PracticeDimensionState = {
  count: number;
  last_ts: string | null;
  last_days_ago: number | null;
  entries: Record<string, unknown>[];
};

export type PracticeTechniques = {
  adopted: number;
  candidate: number;
  null_result: number;
  last_added: string | null;
  last_days_ago: number | null;
};

export type PracticeResponse = {
  techniques: PracticeTechniques;
  reading: PracticeDimensionState;
  shipped: PracticeDimensionState;
  citations: PracticeDimensionState;
  transmission: PracticeDimensionState;
  error?: string;
};

export const api = {
  health:    () => get<Health>('/api/health'),
  summary:   (range: Range) => get<Summary>(`/api/summary?range=${range}`),
  usage:     (range: Range) => get<UsageResponse>(`/api/usage/tokens?range=${range}`),
  heatmap:   (days: number = 30) => get<HeatmapResponse>(`/api/usage/heatmap?days=${days}`),
  sessions: (q: SessionsQuery = {}) => {
    const qs = new URLSearchParams();
    qs.set('range', q.range ?? '30d');
    qs.set('limit', String(q.limit ?? 20));
    qs.set('offset', String(q.offset ?? 0));
    qs.set('sort', q.sort ?? 'recent');
    if (q.project) qs.set('project', q.project);
    if (q.model)   qs.set('model', q.model);
    if (q.q)       qs.set('q', q.q);
    return get<SessionsResponse>(`/api/sessions?${qs}`);
  },
  sessionFacets: (range: Range = '30d') =>
    get<SessionFacets>(`/api/sessions/facets?range=${range}`),
  session: (id: string) => get<SessionDetail>(`/api/sessions/${encodeURIComponent(id)}`),
  activity: (params: {
    granularity: ActivityGranularity;
    buckets: number;
    bucketSeconds?: number;
    startIso?: string;
    sessionId?: string;
  }) => {
    const qs = new URLSearchParams({
      granularity: params.granularity,
      buckets: String(params.buckets),
    });
    if (params.bucketSeconds) qs.set('bucket_seconds', String(params.bucketSeconds));
    if (params.startIso) qs.set('start_iso', params.startIso);
    if (params.sessionId) qs.set('session_id', params.sessionId);
    return get<ActivityResponse>(`/api/activity/timeline?${qs}`);
  },
  liveSessions: () => get<{ items: LiveSession[] }>('/api/sessions/live'),
  attention:    () => get<{ items: AttentionItem[] }>('/api/attention'),
  pendingDecisions: () => get<{ items: PendingDecision[] }>('/api/decisions/pending'),
  byProject:    (range: Range = 'today', limit = 8) =>
    get<{ items: ProjectRow[] }>(`/api/sessions/by-project?range=${range}&limit=${limit}`),
  byTool:       (range: Range = 'today', limit = 8) =>
    get<{ items: ToolRow[] }>(`/api/tools/by-count?range=${range}&limit=${limit}`),
  baseline:     () => get<Baseline>('/api/usage/baseline'),
  hourOfDay:    (days = 14) => get<{ days: number; cells: HourCell[] }>(`/api/activity/hour-of-day?days=${days}`),
  cumulative:   () => get<CumulativeResponse>('/api/usage/cumulative'),
  activityBucket: (params: {
    ts: string;
    granularity: ActivityGranularity;
    bucketSeconds?: number;
    sessionId?: string;
  }) => {
    const qs = new URLSearchParams({
      ts: params.ts,
      granularity: params.granularity,
    });
    if (params.bucketSeconds) qs.set('bucket_seconds', String(params.bucketSeconds));
    if (params.sessionId)     qs.set('session_id', params.sessionId);
    return get<ActivityBucket>(`/api/activity/bucket?${qs}`);
  },
  hourDetail: (hour: number, days = 14) =>
    get<HourDetail>(`/api/activity/hour-detail?hour=${hour}&days=${days}`),
  hourMatrix: (days = 14) =>
    get<HourMatrixResponse>(`/api/activity/hour-matrix?days=${days}`),
  cacheInsights: (range: Range = '30d') =>
    get<CacheInsights>(`/api/cache/insights?range=${range}`),
  contextHealth: (range: Range = '7d') =>
    get<ContextHealth>(`/api/context/health?range=${range}`),
  contextDegradation: (range: Range = '30d', project?: string) => {
    const qs = new URLSearchParams({ range });
    if (project) qs.set('project', project);
    return get<ContextDegradation>(`/api/context/degradation?${qs}`);
  },
  contextPatterns: (range: Range = '30d') =>
    get<ContextPatterns>(`/api/context/patterns?range=${range}`),
  sessionReplay: (id: string, maxEvents: number = 3000) =>
    get<SessionReplay>(`/api/sessions/${encodeURIComponent(id)}/replay?max_events=${maxEvents}`),
  project: (slug: string, range: Range = '30d') =>
    // slug can contain '/' so don't double-encode it; pass the raw path.
    get<ProjectDetail>(`/api/projects/${slug}?range=${range}`),
  harnessGraph:     (range: Range = '30d') =>
    get<HarnessGraphResponse>(`/api/harness/graph?range=${range}`),
  harnessSkills:    (range: Range = '30d') =>
    get<HarnessSkillsResponse>(`/api/harness/skills?range=${range}`),
  harnessMcp:       (range: Range = '30d') =>
    get<HarnessMcpResponse>(`/api/harness/mcp?range=${range}`),
  harnessSubagents: (range: Range = '30d', limit = 40) =>
    get<HarnessSubagentsResponse>(`/api/harness/subagents?range=${range}&limit=${limit}`),
  harnessDetectors:    () => get<HarnessDetectorsResponse>('/api/harness/detectors'),
  harnessCohort:       (filter: string) =>
    get<HarnessCohortPreview>(`/api/harness/cohorts/preview?filter=${encodeURIComponent(filter)}`),
  harnessExperiments:  () => get<HarnessExperimentsResponse>('/api/harness/experiments'),
  harnessPermissions:  () => get<HarnessPermissionsResponse>('/api/harness/permissions'),
  harnessCharter:      () => get<CharterResponse>('/api/harness/charter'),
  harnessPractice:     () => get<PracticeResponse>('/api/harness/practice'),
  charterCell: (component: string, lens: string, axis_val: string) =>
    get<CharterCellDetail>(`/api/harness/charter/cell?component=${encodeURIComponent(component)}&lens=${encodeURIComponent(lens)}&axis_val=${encodeURIComponent(axis_val)}`),
  charterCellDeep: (component: string, lens: string) =>
    get<CharterCellDeep>(`/api/harness/charter/cell/${encodeURIComponent(component)}/${encodeURIComponent(lens)}`),
  libraryCatalogue: () => get<CatalogueResponse>('/api/library/catalogue'),
  libraryLearnings: () => get<LearningsResponse>('/api/library/learnings'),
  libraryNotes:     () => get<NotesResponse>('/api/library/notes'),
  // Closing-loop substrate
  createSkill:      (body: CreateSkillRequest) =>
    post<CreateSkillRequest, ActionResponse>('/api/actions/create-skill', body),
  addHook:          (body: AddHookRequest) =>
    post<AddHookRequest, ActionResponse>('/api/actions/add-hook', body),
  createAgent:      (body: CreateAgentRequest) =>
    post<CreateAgentRequest, ActionResponse>('/api/actions/create-agent', body),
  enrichMemory:     (body: EnrichMemoryRequest) =>
    post<EnrichMemoryRequest, ActionResponse>('/api/actions/enrich-memory', body),
  appendClaudeMd:   (body: AppendClaudeMdRequest) =>
    post<AppendClaudeMdRequest, ActionResponse>('/api/actions/append-claude-md', body),
  createCommand:    (body: CreateCommandRequest) =>
    post<CreateCommandRequest, ActionResponse>('/api/actions/create-command', body),
  /** Dispatcher — pick the right endpoint by `kind`. Single entry point so
   *  ActionConfirmSheet doesn't need a switch in its body. */
  applyAction(req: ActionRequest): Promise<ActionResponse> {
    switch (req.kind) {
      case 'skill':     return this.createSkill(req.payload);
      case 'hook':      return this.addHook(req.payload);
      case 'agent':     return this.createAgent(req.payload);
      case 'memory':    return this.enrichMemory(req.payload);
      case 'claude_md': return this.appendClaudeMd(req.payload);
      case 'command':   return this.createCommand(req.payload);
    }
  },
  actionsLog: (limit = 100) => get<ActionsLogResponse>(`/api/actions/log?limit=${limit}`),
  patternsIntelligence: (range: PatternRange = '30d') =>
    get<PatternsIntelligenceResponse>(`/api/patterns/intelligence?range=${range}`),
};
