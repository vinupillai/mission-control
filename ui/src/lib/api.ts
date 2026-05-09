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
  trend_14d: {
    date: string;
    tokens: number;
    cost: number;
    cache_hit: number;
    calls: number;
    errors: number;
  }[];
  trend_scope: 'project' | 'fleet';
  cost_breakdown: {
    input_cost: number;
    output_cost: number;
    cache_read_cost: number;
    cache_create_cost: number;
    rates_per_m: {
      input: number;
      output: number;
      cache_read: number;
      cache_create: number;
    };
  };
};

export type SessionErrorRow = {
  tool_use_id: string;
  tool_name: string;
  ts: string;
  duration_ms: number | null;
  error_text: string | null;
};

export type OpsTask = {
  id: number;
  prompt: string;
  mode: 'stream' | 'classic';
  status: 'pending' | 'running' | 'done' | 'failed' | string;
  cwd: string | null;
  model: string | null;
  created_at: string;
  claimed_at: string | null;
  completed_at: string | null;
  session_id: string | null;
  error: string | null;
};

export type ContextDecayBucket = {
  idx: number;
  calls_from: number;
  calls_to: number;
  n_sessions: number;
  median_eff: number;
  p25_eff: number;
  p75_eff: number;
  median_err_rate: number;
  median_latency_ms: number;
};

export type ContextDecayResponse = {
  range: Range;
  bucket_size: number;
  buckets: ContextDecayBucket[];
  bep1_idx: number | null;
  bep2_idx: number | null;
  by_tool: { tool_name: string; samples: number; decay_coefficient: number; avg_share: number }[];
  sessions_used: number;
};

export type PersonalEnvelopeResponse = {
  range: Range;
  step: number;
  window: number;
  min_window: number;
  max_position: number;
  half_life_days: number;
  model: string | null;
  baseline_latency_ms: number;
  positions: number[];
  p25: number[];
  p50: number[];
  p75: number[];
  effective_n: number[];
  sessions_used: number;
};

export type NowPulseResponse = {
  window_seconds: number;
  baseline_days: number;
  session_id: string | null;
  model: string | null;
  current: {
    calls_in_window: number;
    calls_per_min: number;
    p50_latency_ms: number | null;
    errors: number;
    err_rate: number;
  };
  baseline: {
    calls_per_min_p25: number;
    calls_per_min_p50: number;
    calls_per_min_p75: number;
    latency_p50_ms: number;
    err_rate: number;
    active_minutes: number;
  };
  risk: {
    loop?: { tool: string; count: number };
    latency_creep?: { early_ms: number; late_ms: number; ratio: number };
    error_spike?: { count: number; current_rate: number; baseline_rate: number; ratio: number };
    pace_hot?: { calls_per_min: number; baseline_p75: number; ratio: number };
    latency_hot?: { current_ms: number; baseline_ms: number; ratio: number };
  };
};

export type CockpitBaselineResponse = {
  range: Range;
  model: string | null;
  per_tool_latency: Record<string, { p50_ms: number; p90_ms: number; n: number }>;
  loop_lengths: { p50: number; p75: number; p90: number; max: number; n: number };
  session_lengths: { p50: number; p75: number; p90: number; max: number; n: number };
  sample_size: { sessions: number; tool_calls: number };
};

export type LiveRollingResponse = {
  session_id: string;
  window: number;
  min_window: number;
  step: number;
  baseline_latency_ms: number;
  positions: number[];
  efficiency: number[];
  err_rate: number[];
  median_ms: number[];
  partial_window: boolean[];
  current_pos: number;
  current_eff: number | null;
  warming_up: boolean;
  calls_until_warm: number;
  scoring_locks_at: number;
};

export type DecisionDetailResponse = {
  decision: {
    id: number;
    session_id: string;
    prompt: string;
    created_at: string;
    status: 'pending' | 'answered' | string;
  };
  session: SessionFull | null;
};

export type ToolDetailResponse = {
  tool_name: string;
  totals: {
    calls: number;
    sessions: number;
    errors: number;
    error_rate: number;
    avg_ms: number | null;
    p50_ms: number | null;
    p95_ms: number | null;
    p99_ms: number | null;
    first_seen: string | null;
    last_seen: string | null;
  };
  trend_14d: { date: string; calls: number; errors: number }[];
  by_project: { project: string; calls: number; errors: number }[];
  recent_errors: {
    tool_use_id: string;
    session_id: string;
    ts: string;
    duration_ms: number | null;
    error_text: string | null;
  }[];
};

export type SessionErrorsResponse = {
  session_id: string;
  project: string | null;
  summary: {
    total: number;
    tool_calls: number;
    error_rate: number;
    first_at: string | null;
    last_at: string | null;
    span_ms: number | null;
    by_tool: { tool_name: string; count: number }[];
  };
  errors: SessionErrorRow[];
};

export type ActivityGranularity = 'second' | 'minute' | 'hour' | 'day';
export type ActivityCell = {
  ts: string;
  label: string;
  tool_calls: number;
  sessions: number;
  errors: number;
  is_now: boolean;
  p50_ms: number | null;       // median tool-call duration in this cell
  top_tool: string | null;     // most-frequent tool name in this cell
};

export type RecentTool = {
  session_id: string;
  ts: string;
  tool_name: string;
  duration_ms: number | null;
  error: boolean;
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
  recent_tools: RecentTool[];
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
    // Lifetime totals on the session row — drive the composition glimpse
    // on BucketDrillSheet's SessionCard. The bucket only has tool calls
    // for THIS bucket; tokens are session-lifetime.
    total_tokens: number;
    cost_usd: number;
    input_tokens: number;
    output_tokens: number;
    cache_read_tokens: number;
    cache_create_tokens: number;
  }[];
};

export type SessionComposition = {
  counts:       Partial<Record<ReplayEventKind, number>>;
  kind_order:   ReplayEventKind[];
  total_events: number;
  truncated:    boolean;
};

export type LiveCostPoint = { ts: string; cost_usd: number };

export type SessionSeriesPoint = {
  ts: string;
  total_tokens: number;
  cost_usd: number;
  tool_count: number;
  error_count: number;
  cache_hit_rate: number;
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
  cost_series?: LiveCostPoint[];
  cost_usd?: number;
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
    would_have_cost: number;
    cache_savings: number;
    /** Cache shape this runtime models — UI branches copy/charts on it.
     *  'prompt_cache_anthropic' = explicit cache_create + cache_read costs.
     *  'prompt_cache_openai'    = single cached_tokens, no separate create cost. */
    cache_concept: 'prompt_cache_anthropic' | 'prompt_cache_openai' | string;
    /** Amortization — non-null only when the runtime's cache has a separate
     *  create cost to amortize. Codex returns null and the UI hides
     *  AmortizationCard accordingly. */
    amortization: {
      invested: number;
      returned: number;
      payback: number;
      reads_per_create: number;
    } | null;
    rates_per_m: {
      input: number;
      cache_read: number;
      cache_create: number;
    };
    dominant_model: string | null;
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

export type SkillRecommendationMatch = 'high' | 'medium' | 'low';

export type SkillRecommendation = {
  id: string;
  label: string;
  description: string;
  /** Tools this recommended skill clusters. */
  tools: string[];
  /** Subset of `tools` the user has actually invoked in the active range. */
  overlap_tools: string[];
  tier: SkillTier;
  /** Human-readable source label (e.g. 'anthropic-superpowers'). */
  source: string;
  /** External URL — opens to the original artifact. */
  source_url: string;
  /** Why this recommendation exists — copy shown in the per-row sheet. */
  rationale: string;
  /** Fraction of `tools` the user already invokes in range. */
  overlap_score: number;
  match: SkillRecommendationMatch;
};

export type SkillRecommendationsResponse = {
  range: Range;
  items: SkillRecommendation[];
};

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
// Library — outcome ledger (closing-loop receipts for every install)
// ────────────────────────────────────────────────────────────────────────────

export type OutcomeVerdict =
  | 'working'             // delta ≤ -1: install suppressed the signal
  | 'regression'          // delta ≥ +1: install made things noisier
  | 'steady'              // |delta| < 1: held flat
  | 'not_yet_measurable'  // pre + post = 0
  | 'orphaned';           // no pattern_id link, no detector signal to compare

export type OutcomeRow = {
  action_id: number;
  /** ActionKind value ('skill' / 'hook' / 'agent' / etc.). */
  kind: string;
  /** Substrate path the install wrote to. */
  target_path: string;
  /** Resolved display label — payload.name | basename | fallback. */
  display_name: string;
  /** Detector pattern that triggered the install (null = orphaned). */
  pattern_id: string | null;
  /** When the install committed. */
  applied_at: string;
  /** Set when the user reversed the install via /api/actions/uninstall. */
  uninstalled_at: string | null;
  /** Detector fires in the 14 days BEFORE applied_at. */
  signal_pre_14d: number;
  /** Detector fires in the 14 days AFTER applied_at. */
  signal_post_14d: number;
  /** post - pre. Negative = improvement. */
  delta: number;
  verdict: OutcomeVerdict;
};

export type OutcomesResponse = {
  range: Range;
  items: OutcomeRow[];
  counts: {
    all: number;
    working: number;
    regression: number;
    steady: number;
    not_yet_measurable: number;
    orphaned: number;
  };
};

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

export type PatternKind = 'cache_bust' | 'stuck_loop' | 'skill_emergence' | 'instruction_decay';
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

/** Action verbs a pattern can recommend. `ActionKind` covers installable
 *  primitives (skill / hook / agent / memory / claude_md / command).
 *  `'review'` is the new no-install verb — surfaces patterns whose
 *  remediation is *navigate to evidence*, not *install a primitive*.
 *  `instruction_decay` is the first inhabitant: the user reviews the
 *  flagged session rather than installing a fix. */
export type PatternActionKind = ActionKind | 'review';

export type PatternRecommendedAction = {
  kind: PatternActionKind;
  label: string;
  description?: string;
  payload?: Record<string, unknown>;
  /** Review-action only: which session to drill into. */
  target_session_id?: string;
  /** Review-action only: project breadcrumb hint. */
  project?: string | null;
} | null;

export type PatternIntelligence = {
  id: string;
  kind: PatternKind;
  title: string;
  /** Total times this pattern fired across the analysis window. Optional —
   *  older payloads (and non-loop patterns) may omit it. Use `evidence.length`
   *  as a fallback when absent. */
  occurrences?: number;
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

// Endpoints that intentionally cross all runtimes — never carry the runtime
// param. Anything else gets it auto-injected by withRuntime() so no call
// site has to remember to pass it. The data-isolation invariant ("Codex
// data never pools with Claude data unless the user explicitly compares")
// is enforced HERE; if a new endpoint should be runtime-agnostic, list its
// path prefix here.
const RUNTIME_AGNOSTIC_PREFIXES: readonly string[] = [
  '/api/runtimes',         // the registry itself
  '/api/runtime/manifest', // single-runtime manifest fetch (carries `id=`, not `runtime=`)
  '/api/health',           // server liveness
  '/api/system',           // local machine identity (username @ host, initials)
  '/api/rates',            // rate-card source + history (covers /api/rates/{models,history,refresh} too)
  '/api/sync',             // ingest trigger
  '/api/events',           // SSE stream — caller passes `runtime=` explicitly
  '/v1/logs',              // OTLP — runtime is in the payload, not the URL
  '/v1/metrics',
];

const PREFS_KEY = 'mc:prefs:v1';

/**
 * Read the active runtime id from localStorage. Defaults to 'claude_code'
 * when the prefs blob is missing or malformed — same default as the
 * server-side endpoints, so a fresh-install user gets coherent behaviour
 * even before the workspace switcher has stored anything.
 */
function activeRuntime(): string {
  if (typeof localStorage === 'undefined') return 'claude_code';
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return 'claude_code';
    const prefs = JSON.parse(raw) as { 'runtime.active'?: { id?: string } };
    return prefs['runtime.active']?.id ?? 'claude_code';
  } catch {
    return 'claude_code';
  }
}

/**
 * Inject `runtime=<active>` into the URL query string unless the path is on
 * the runtime-agnostic whitelist. Preserves any existing query (uses ?
 * vs & based on URL shape). Idempotent — if a caller already attached a
 * runtime param, we leave theirs alone.
 */
function withRuntime(path: string): string {
  if (RUNTIME_AGNOSTIC_PREFIXES.some((p) => path === p || path.startsWith(`${p}?`) || path.startsWith(`${p}/`))) {
    return path;
  }
  if (path.includes('runtime=')) return path;
  const sep = path.includes('?') ? '&' : '?';
  return `${path}${sep}runtime=${encodeURIComponent(activeRuntime())}`;
}

/**
 * Error thrown by `get` / `post` / `del` when the server returns non-2xx.
 * Callers can `instanceof Error` for the message, or inspect `.detail` /
 * `.status` to branch on structured error codes (e.g. `sdk_missing`).
 */
export interface ApiError extends Error {
  status: number;
  detail: unknown;
}

async function get<T>(path: string): Promise<T> {
  const res = await fetch(withRuntime(path), { headers: { Accept: 'application/json' } });
  if (!res.ok) {
    let detail: unknown = '';
    try { detail = (await res.json()).detail ?? ''; } catch { detail = ''; }
    const err = new Error(`${path} → ${res.status}`) as ApiError;
    err.status = res.status;
    err.detail = detail;
    throw err;
  }
  return (await res.json()) as T;
}

async function post<TReq, TRes>(path: string, body: TReq): Promise<TRes> {
  const res = await fetch(withRuntime(path), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    let detail: unknown = '';
    try { detail = (await res.json()).detail ?? ''; } catch { detail = ''; }
    const detailStr = typeof detail === 'string' ? detail :
      (detail && typeof detail === 'object' && 'message' in detail
        ? String((detail as { message?: unknown }).message ?? '')
        : JSON.stringify(detail));
    const err = new Error(`${path} → ${res.status}${detailStr ? `: ${detailStr}` : ''}`) as ApiError;
    err.status = res.status;
    err.detail = detail;
    throw err;
  }
  return (await res.json()) as TRes;
}

async function del<TRes>(path: string): Promise<TRes> {
  const res = await fetch(withRuntime(path), {
    method: 'DELETE',
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    let detail: unknown = '';
    try { detail = (await res.json()).detail ?? ''; } catch { detail = ''; }
    const detailStr = typeof detail === 'string' ? detail :
      (detail && typeof detail === 'object' && 'message' in detail
        ? String((detail as { message?: unknown }).message ?? '')
        : JSON.stringify(detail));
    const err = new Error(`${path} → ${res.status}${detailStr ? `: ${detailStr}` : ''}`) as ApiError;
    err.status = res.status;
    err.detail = detail;
    throw err;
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

// ────────────────────────────────────────────────────────────────────────
// Engineer 360 — monthly ceremonial reports
// ────────────────────────────────────────────────────────────────────────

export type EngineerInsightEvidence = {
  session_id: string;
  turn_idx: number;
  quote: string;
};

export type EngineerInsight = {
  id: string;
  title: string;
  diagnosis: string;
  evidence: EngineerInsightEvidence[];
  remedy: string;
  confidence: 'low' | 'medium' | 'high';
};

export type EngineerPresetName = 'premium' | 'balanced' | 'economy';

export type EngineerPresetEstimate = {
  preset: EngineerPresetName;
  blurb: string;
  input_tokens: number;
  output_tokens: number;
  cost_usd: number;
  breakdown: Array<{
    stage: 'synopsis' | 'story' | 'patterns' | 'forward';
    model: string;            // alias passed to CLI ('opus' / 'sonnet' / 'haiku')
    concrete_model: string;   // resolved model name from live rate cache
    effort: string;           // 'low' / 'medium' / 'high'
    input_tokens: number;
    output_tokens: number;
    input_per_m: number;
    output_per_m: number;
    cost_usd: number;
  }>;
};

export type EngineerEstimateResponse = {
  period_start: string;
  period_end: string;
  session_count: number;
  prompt_count: number;
  char_count: number;
  token_estimate: number;
  signature_hash: string;
  cost: {
    input_tokens: number;
    output_tokens_estimated: number;
    model: string;
    cost_usd: number;
  };
  presets: Record<EngineerPresetName, EngineerPresetEstimate>;
  exceeds_safe_budget: boolean;
  anthropic_key_set: boolean;
};

export type EngineerReportStatus = 'generating' | 'ready' | 'failed';

export type EngineerReportSummary = {
  id: number;
  period_label: string;
  period_start: string;
  period_end: string;
  status: EngineerReportStatus;
  generated_at: string | null;
  cost_usd: number | null;
  viewed_at: string | null;
  error: string | null;
};

export type EngineerStatusResponse = {
  items: EngineerReportSummary[];
  pending: number;
  unviewed_ready: number;
};

// Engineer 360 dependencies — provider SDK availability per runtime.
// Drives a setup affordance on the hub when the active runtime needs
// an SDK that isn't installed yet (e.g. anthropic for Claude Code).
export type EngineerDependencyEntry = {
  module: string;
  package: string;
  min_version: string;
  purpose: string;
  version?: string;     // present on `installed` rows
  install_cmd?: string; // present on `missing` rows
};

export type EngineerDependenciesResponse = {
  runtime: string;
  engineer360_supported: boolean;
  reason?: string;
  missing: EngineerDependencyEntry[];
  installed: EngineerDependencyEntry[];
};

export type CacheInsightsAggregates = {
  reuse:                number;
  fresh_share:          number;
  create_share:         number;
  billable:             number;
  cost:                 number;
  sessions:             number;
  avg_session_billable: number;
};

export type CacheInsightsRecipe = {
  label:     string;
  diagnosis: string;
  why:       string;
  evidence:  string[];
  actions:   string[];
  lift_pct:  number;
};

export type CacheInsightsPayload = {
  executive_summary:  string;
  recipes:            CacheInsightsRecipe[];
  ranking_rationale?: string;
};

export type CacheInsightsReport = {
  id:               number;
  runtime:          string;
  project:          string;
  preset:           string;
  status:           'generating' | 'ready' | 'failed';
  generated_at:     string | null;
  cost_usd:         number | null;
  input_tokens:     number;
  output_tokens:    number;
  cache_read:       number;
  cache_create:     number;
  elapsed_ms:       number | null;
  payload:          CacheInsightsPayload | null;
  payload_json:     string | null;
  corpus_summary:   string | null;
  error:            string | null;
};

export type CacheInsightsLatest = {
  report: CacheInsightsReport | null;
  fresh:  boolean;
};

export type CacheInsightsGenerateResponse = {
  id:     number;
  status: 'generating';
  preset: string;
};

export type CacheInsightsPresetEstimate = {
  model:         string;
  effort:        string;
  input_tokens:  number;
  output_tokens: number;
  cost_usd:      number;
};

export type CacheInsightsEstimate = {
  project:       string;
  session_count: number;
  sampled:       number;
  presets: {
    premium:  CacheInsightsPresetEstimate;
    balanced: CacheInsightsPresetEstimate;
    economy:  CacheInsightsPresetEstimate;
  };
};

export type EngineerInstallSdkResponse = {
  ok: boolean;
  log: string;
  message?: string;
  error?: string;
  results: { package: string; spec: string; ok: boolean; returncode: number }[];
  dependencies: EngineerDependenciesResponse;
};

export type EngineerAggregates = {
  totals: {
    sessions: number;
    tool_calls: number;
    tokens_in: number;
    tokens_out: number;
    tokens_cache: number;
    cost_usd: number;
    active_days: number;
    window_days: number;
    errors: number;
  };
  top_projects: Array<{ name: string; sessions: number; tokens: number; cost: number }>;
  top_tools: Array<{ name: string; count: number; share: number }>;
  hour_distribution: number[];   // 24 buckets
  weekday_distribution: number[]; // 7 buckets, Mon=0..Sun=6
  project_switching: { avg_per_active_day: number; max_in_a_day: number; max_day: string | null };
  standouts: {
    longest_session?: SessionStandout;
    costliest_session?: SessionStandout;
    most_diverse_session?: SessionStandout & { distinct_tools: number };
    most_active_day?: { date: string; sessions: number };
  };
  signatures: {
    total_tool_calls: number;
    delegation_rate: number;
    planning_rate: number;
    ask_rate: number;
    skill_rate: number;
  };
  active_days: number;
};

export type SessionStandout = {
  session_id: string;
  project: string | null;
  started_at: string | null;
  duration_ms: number | null;
  tokens: number | null;
  cost_usd: number | null;
  model: string | null;
};

// Map-reduce stage state — surfaced while the report is generating so
// the UI can show "synopsizing 23/47" instead of an opaque spinner.
export type EngineerStage =
  | 'aggregating'
  | 'assembling'
  | 'synopsizing'
  | 'story'
  | 'patterns'
  | 'forward'
  | 'ready'
  | 'failed';

export type EngineerStageProgress = {
  label: string;
  done?: number;
  total?: number;
};

// Rich report shape — what the diary/scroll views render. Mirrors
// the schema enforced server-side via PATTERNS_SCHEMA + STORY_SCHEMA +
// FORWARD_SCHEMA, merged into one document.
export type EngineerRichReport = {
  title: string;
  subtitle: string;
  editors_letter: string;
  chapters: Array<{
    kicker: string; title: string; body: string; pull_quote: string;
    evidence: Array<{ session_id: string; turn_idx: number; quote: string }>;
  }>;
  closing: string;
  idea_atlas: Array<{
    id: string; label: string;
    first_appeared: { session_id: string; turn_idx: number; quote: string };
    echoed_in: Array<{ session_id: string; turn_idx: number; quote: string }>;
    maturity: 'spark' | 'sketch' | 'building' | 'shipped';
    note: string;
  }>;
  connections: Array<{
    title: string;
    session_a: { session_id: string; project: string; quote: string };
    session_b: { session_id: string; project: string; quote: string };
    note: string;
  }>;
  strengths: Array<{ name: string; evidence_quote: string; note: string }>;
  gaps:      Array<{ name: string; evidence_quote: string; remedy: string }>;
  innovation_seeds: Array<{
    title: string; rationale: string; first_step: string;
    evidence: Array<{ session_id: string; turn_idx: number; quote: string }>;
  }>;
  /** Optional. Patterns the engineer expresses but hasn't named.
   *  From the patterns reduce stage. Empty / missing on legacy reports. */
  hidden_signals?: Array<{
    name: string; interpretation: string;
    evidence: Array<{ session_id: string; turn_idx: number; quote: string }>;
  }>;
  /** Optional. Ventures the engineer could BUILD, distinct from
   *  innovation_seeds (extensions of current work). From the forward
   *  reduce stage. Empty / missing on legacy reports. */
  startup_ideas?: Array<{
    title: string; pitch: string; pain: string; wedge: string;
    first_users: string;
    evidence: Array<{ session_id: string; turn_idx: number; quote: string }>;
  }>;
  future_agenda: Array<{ title: string; why_now: string; first_action: string }>;
  pull_quotes:   Array<{ quote: string; session_id: string }>;
};

export type EngineerReport = {
  id: number;
  runtime: string;
  period_label: string;
  period_start: string;
  period_end: string;
  status: EngineerReportStatus;
  stage: EngineerStage | null;
  stage_progress: EngineerStageProgress | null;
  rich_report: EngineerRichReport | null;
  generated_at: string | null;
  viewed_at: string | null;
  cost_usd: number | null;
  token_input: number | null;
  token_output: number | null;
  elapsed_ms: number | null;
  model: string | null;
  error: string | null;
  aggregates: EngineerAggregates | Record<string, never>;
  llm_insights: EngineerInsight[];
  llm_narrative: string | null;
  previous: {
    period_label: string;
    period_start: string;
    period_end: string;
    totals: EngineerAggregates['totals'];
  } | null;
};

export type EngineerGenerateResponse = {
  id: number;
  status: EngineerReportStatus;
  period_label: string;
  period_start: string;
  period_end: string;
  estimate: EngineerEstimateResponse['cost'];
};

export type ModelTier = 'haiku' | 'sonnet' | 'opus';

export type ModelFitItem = {
  session_id: string;
  project: string | null;
  started_at: string | null;
  current_model: string;
  current_tier: ModelTier | null;
  recommended_tier: ModelTier;
  recommended_model: string | null;
  confidence: 'high' | 'medium' | 'low';
  reasons: string[];
  current_cost: number;
  recommended_cost: number;
  savings: number;
  tokens: number;
  tool_count: number;
  distinct_tools: number;
  error_count: number;
  duration_ms: number;
};

export type ModelFitResponse = {
  range: Range;
  items: ModelFitItem[];
  tier_models: Record<ModelTier, string | null>;
  summary: {
    sessions: number;
    total_actual_cost: number;
    total_recommended_cost: number;
    potential_savings: number;
    savings_pct: number;
    by_recommended_tier: Record<ModelTier, number>;
  };
  thresholds: Record<string, Record<string, number>>;
  calibration: string;
  disclaimer: string;
};

export type SystemIdentity = {
  username: string;
  hostname: string;
  display: string;
  initials: string;
};

export type RateModel = {
  provider: string;
  model: string;
  family?: string | null;
  runtimes?: string[];
  effective_from: string;
  input_per_m: number;
  output_per_m: number;
  cache_read_per_m: number | null;
  cache_write_per_m: number | null;
  context_window: number | null;
  source: string;
  recorded_at: string | null;
  session_count?: number;
  last_used_at?: string | null;
  in_family?: boolean;
};

export type RateScope = 'used' | 'provider' | 'all';

export type MissingRate = {
  provider: string;
  model: string;
  session_count: number;
  last_used_at: string | null;
};

export type RatesModelsResponse = {
  scope: RateScope;
  items: RateModel[];
  missing_rates: MissingRate[];
  upstream: string;
  upstream_label: string;
  vendor_pricing_urls: Record<string, string>;
  cache_state: string;
  cache_age_seconds: number | null;
  last_refresh: {
    at: string | null;
    duration_ms: number | null;
    ok: boolean | null;
    error: string | null;
    skipped: boolean | null;
    source: string | null;
    upstream: string | null;
    age_seconds: number | null;
  };
};

export type RateHistoryRow = RateModel & {
  kind: 'seed' | 'change';
  previous: {
    input_per_m: number | null;
    output_per_m: number | null;
    cache_read_per_m: number | null;
    cache_write_per_m: number | null;
  } | null;
};

export type RatesHistoryResponse = {
  items: RateHistoryRow[];
  upstream: string;
};

export const api = {
  health:    () => get<Health>('/api/health'),
  system:    () => get<SystemIdentity>('/api/system'),
  rates:     () => get<{ source: string; cache_age_seconds: number | null; upstream: string; last_refresh: RatesModelsResponse['last_refresh'] }>('/api/rates'),
  ratesModels: (opts: { scope?: RateScope; provider?: string; runtime?: string } = {}) => {
    const qs = new URLSearchParams();
    if (opts.scope)    qs.set('scope', opts.scope);
    if (opts.provider) qs.set('provider', opts.provider);
    if (opts.runtime)  qs.set('runtime', opts.runtime);
    const q = qs.toString();
    return get<RatesModelsResponse>(`/api/rates/models${q ? `?${q}` : ''}`);
  },
  todayCostTimeline: () =>
    get<{ items: LiveCostPoint[]; today_total: number; today: string }>(
      '/api/today/cost-timeline',
    ),
  sessionSeries: (id: string) =>
    get<{ items: SessionSeriesPoint[] }>(`/api/sessions/${encodeURIComponent(id)}/series`),
  modelFit: (range: Range = '7d', calibration: 'percentile' | 'static' = 'percentile') =>
    get<ModelFitResponse>(`/api/model-fit?range=${range}&calibration=${calibration}`),
  ratesHistory: (limit: number = 200, provider?: string, model?: string) => {
    const qs = new URLSearchParams({ limit: String(limit) });
    if (provider) qs.set('provider', provider);
    if (model)    qs.set('model', model);
    return get<RatesHistoryResponse>(`/api/rates/history?${qs.toString()}`);
  },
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
  sessionErrors: (id: string) =>
    get<SessionErrorsResponse>(`/api/sessions/${encodeURIComponent(id)}/errors`),
  toolDetail: (name: string) =>
    get<ToolDetailResponse>(`/api/tools/${encodeURIComponent(name)}`),
  contextDecay: (range: Range = '30d', bucketSize: number = 50) =>
    get<ContextDecayResponse>(`/api/context/decay?range=${range}&bucket_size=${bucketSize}`),
  personalEnvelope: (range: Range = '30d', model?: string | null) => {
    const qs = new URLSearchParams({ range });
    if (model) qs.set('model', model);
    return get<PersonalEnvelopeResponse>(`/api/personal-envelope?${qs}`);
  },
  liveSessionRolling: (sessionId: string) =>
    get<LiveRollingResponse>(`/api/live-session/${encodeURIComponent(sessionId)}/rolling`),
  cockpitBaseline: (range: Range = '30d', model?: string | null) => {
    const qs = new URLSearchParams({ range });
    if (model) qs.set('model', model);
    return get<CockpitBaselineResponse>(`/api/cockpit-baseline?${qs}`);
  },
  // syncNow lives further down with force-flag support; keeping a single
  // definition prevents shape drift.
  nowPulse: (params: { sessionId?: string | null; model?: string | null } = {}) => {
    const qs = new URLSearchParams();
    if (params.sessionId) qs.set('session_id', params.sessionId);
    if (params.model)     qs.set('model', params.model);
    const tail = qs.toString();
    return get<NowPulseResponse>(`/api/now-pulse${tail ? '?' + tail : ''}`);
  },
  decisionDetail: (id: number) =>
    get<DecisionDetailResponse>(`/api/decisions/${id}`),
  listTasks: (limit: number = 50) =>
    get<{ items: OpsTask[] }>(`/api/tasks?limit=${limit}`),
  createTask: (body: { prompt: string; mode?: 'stream' | 'classic'; cwd?: string; model?: string }) =>
    post<typeof body, { id: number; status: string }>('/api/tasks', body),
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
  sessionReplay: (id: string, maxEvents: number = 3000) =>
    get<SessionReplay>(`/api/sessions/${encodeURIComponent(id)}/replay?max_events=${maxEvents}`),
  sessionComposition: (id: string) =>
    get<SessionComposition>(`/api/sessions/${encodeURIComponent(id)}/composition`),
  project: (slug: string, range: Range = '30d') =>
    // slug can contain '/' so don't double-encode it; pass the raw path.
    get<ProjectDetail>(`/api/projects/${slug}?range=${range}`),
  harnessSkills:    (range: Range = '30d') =>
    get<HarnessSkillsResponse>(`/api/harness/skills?range=${range}`),
  harnessSkillRecommendations: (range: Range = '30d') =>
    get<SkillRecommendationsResponse>(`/api/harness/skill-recommendations?range=${range}`),
  harnessMcp:       (range: Range = '30d') =>
    get<HarnessMcpResponse>(`/api/harness/mcp?range=${range}`),
  harnessSubagents: (range: Range = '30d', limit = 40) =>
    get<HarnessSubagentsResponse>(`/api/harness/subagents?range=${range}&limit=${limit}`),
  harnessDetectors:    () => get<HarnessDetectorsResponse>('/api/harness/detectors'),
  harnessCharter:      () => get<CharterResponse>('/api/harness/charter'),
  harnessPractice:     () => get<PracticeResponse>('/api/harness/practice'),
  // Engineer 360° — monthly reports
  engineer360Dependencies: () =>
    get<EngineerDependenciesResponse>('/api/engineer-360/dependencies'),
  engineer360InstallSdk: () =>
    post<Record<string, never>, EngineerInstallSdkResponse>('/api/engineer-360/install-sdk', {}),
  engineer360Status:   () =>
    get<EngineerStatusResponse>('/api/engineer-360/status'),
  engineer360Estimate: (body: { period_start: string; period_end: string }) =>
    post<typeof body, EngineerEstimateResponse>('/api/engineer-360/estimate', body),
  engineer360Generate: (body: {
    period_start: string;
    period_end: string;
    period_label: string;
    budget_usd?: number;
    model_preset?: EngineerPresetName;
  }) =>
    post<typeof body, EngineerGenerateResponse>('/api/engineer-360/generate', body),
  engineer360Report:   (id: number) =>
    get<EngineerReport>(`/api/engineer-360/reports/${id}`),
  engineer360MarkViewed: (id: number) =>
    post<Record<string, never>, { ok: boolean }>(`/api/engineer-360/reports/${id}/viewed`, {}),
  engineer360DeleteReport: (id: number) =>
    del<{ ok: boolean }>(`/api/engineer-360/reports/${id}`),
  engineer360CancelReport: (id: number) =>
    post<Record<string, never>, { ok: boolean }>(`/api/engineer-360/reports/${id}/cancel`, {}),
  // Cache Insights — LLM-synthesised per-project cache-discipline plans.
  // Built on llm_kit (same dependency gate as Engineer 360, same model
  // presets, same prompt-caching benefits).
  cacheInsightsLatest: (project: string) =>
    get<CacheInsightsLatest>(`/api/cache/insights/latest?project=${encodeURIComponent(project)}`),
  cacheInsightsGenerate: (body: {
    project: string;
    aggregates: CacheInsightsAggregates;
    preset?: EngineerPresetName;
  }) =>
    post<typeof body, CacheInsightsGenerateResponse>('/api/cache/insights/generate', body),
  cacheInsightsEstimate: (body: {
    project: string;
    aggregates: Partial<CacheInsightsAggregates>;
  }) =>
    post<typeof body, CacheInsightsEstimate>('/api/cache/insights/estimate', body),
  cacheInsightsInFlight: () =>
    get<{ count: number }>('/api/cache/insights/in-flight'),
  charterCell: (component: string, lens: string, axis_val: string) =>
    get<CharterCellDetail>(`/api/harness/charter/cell?component=${encodeURIComponent(component)}&lens=${encodeURIComponent(lens)}&axis_val=${encodeURIComponent(axis_val)}`),
  charterCellDeep: (component: string, lens: string) =>
    get<CharterCellDeep>(`/api/harness/charter/cell/${encodeURIComponent(component)}/${encodeURIComponent(lens)}`),
  libraryOutcomes: (range: Range = '30d') =>
    get<OutcomesResponse>(`/api/library/outcomes?range=${range}`),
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
  /** Uninstall a previously-applied action. Server marks the action_log row
   *  reverted + deletes the installed file. Routes through `post()` so the
   *  request carries `?runtime=` automatically. */
  uninstallAction: (actionId: number) =>
    post<{ action_id: number }, { ok: boolean }>('/api/actions/uninstall', { action_id: actionId }),
  patternsIntelligence: (range: PatternRange = '30d') =>
    get<PatternsIntelligenceResponse>(`/api/patterns/intelligence?range=${range}`),
  runtimes: () => get<RuntimesResponse>(`/api/runtimes`),
  runtimeManifest: (id: RuntimeId) =>
    get<RuntimeManifest>(`/api/runtime/manifest?id=${encodeURIComponent(id)}`),
  /**
   * Trigger an ingest pass. Two scoping dimensions, both optional:
   *
   *   force=true       — full re-parse; adapters with an incremental
   *                       cursor (Claude Code's sync_state) clear theirs
   *                       before walking
   *   runtime=<id>     — restrict to one runtime; the others are left
   *                       untouched. Used by the per-runtime Rescan
   *                       button on the Discovery screen.
   *
   * Without either flag, runs the same incremental all-runtimes ingest
   * the lifespan loop fires every 10 s (configurable via the
   * `MC_SYNC_INTERVAL` env on the server). */
  syncNow: (opts: { force?: boolean; runtime?: string } = {}) => {
    const qs = new URLSearchParams();
    if (opts.force) qs.set('force', 'true');
    if (opts.runtime) qs.set('runtime', opts.runtime);
    const tail = qs.toString();
    return post<unknown, SyncResponse>(`/api/sync${tail ? `?${tail}` : ''}`, {});
  },
  /** Cheap pre-ingest peek of a runtime's session log directory. Drives the
   *  Discovery card's "X session files found · ~Y MB · last active Z" hint
   *  shown before the user clicks Add. No DB writes — pure stat(). */
  runtimePreview: (id: string) =>
    get<RuntimePreview>(`/api/runtimes/${encodeURIComponent(id)}/preview`),
  /** Mutate a runtime's lifecycle state.
   *  - 'add'        — discovered → inactive
   *  - 'activate'   — inactive → active (also one-shot from discovered)
   *  - 'deactivate' — active → inactive
   *  Activate triggers an immediate scoped ingest pass server-side; the
   *  client should invalidate caches after the response resolves. */
  runtimeLifecycle: (id: string, action: RuntimeLifecycleAction) =>
    post<Record<string, never>, RuntimeLifecycleResponse>(
      `/api/runtimes/${encodeURIComponent(id)}/lifecycle?action=${action}`,
      {},
    ),
  /** Permanently wipe a runtime's data. Returns counts of deleted rows.
   *  Re-adding the runtime later rebuilds from JSONL on disk — the session
   *  log files are NOT touched. Two-step type-to-confirm UX is enforced
   *  client-side. */
  runtimeRemove: (id: string) =>
    del<RuntimeRemoveResponse>(`/api/runtimes/${encodeURIComponent(id)}/data`),
};

export type SyncResponse = {
  ok: boolean;
  force?: boolean;
  last_sync: {
    at: string;
    counts?: Record<string, unknown> | null;
    duration_ms: number;
    error: string | null;
    per_runtime?: Record<string, {
      counts: Record<string, unknown> | null;
      duration_ms: number;
    }>;
  };
};

// ──────────────────────────────────────────────────────────────────────────
// Runtime registry — multi-runtime seam (Claude Code, Codex, Gemini CLI, …).
// `present` = the runtime's substrate is detectable on this machine.
// `version` = semver from the runtime's metadata; null when the runtime
//   exposes no version marker (Claude Code currently doesn't).
// `capabilities` = canonical strings drawn from the server's CAPABILITIES
//   set. Used by tabs to declare what they need; tabs render only when the
//   active runtime supports their requirement set.

export type RuntimeId = 'claude_code' | 'codex' | 'gemini_cli';

export type RuntimeCapability =
  // Coarse flags (kept for backward compatibility):
  | 'sessions'
  | 'skills'
  | 'hooks'
  | 'mcp'
  | 'subagents'
  | 'permissions'
  | 'goals'
  | 'plugins'
  | 'telemetry_otlp'
  // Granular concept flags — used by tab gating + component rows:
  | 'skills_anthropic_style'
  | 'skills_codex_style'
  | 'subagents_anthropic_style'
  | 'goals_codex_style'
  | 'prompt_cache_anthropic'
  | 'extended_thinking'
  | 'task_dispatcher';

export type RuntimeLifecycleStatus =
  | 'active'
  | 'inactive'
  | 'discovered'
  | 'not_detected';

export type RuntimeInfo = {
  id: RuntimeId;
  label: string;
  present: boolean;
  version: string | null;
  last_activity: string | null;
  capabilities: RuntimeCapability[];
  lifecycle_status: RuntimeLifecycleStatus;
  added_at: string | null;
  deactivated_at: string | null;
  /** True while an `adapter.ingest()` call is in-flight for this runtime
   *  (background sync loop, scoped rescan, or post-Activate fire-and-forget).
   *  Every UI surface that renders runtime status checks this and shows a
   *  pulsating "Ingesting" state until it flips back to false. */
  ingesting: boolean;
};

export type RuntimePreview = {
  file_count: number;
  total_bytes: number;
  last_activity: string | null;
  sample_paths: string[];
};

export type RuntimeLifecycleAction = 'add' | 'activate' | 'deactivate';

export type RuntimeLifecycleResponse = {
  id: string;
  status: 'active' | 'inactive';
  action: RuntimeLifecycleAction;
};

export type RuntimeRemoveResponse = {
  id: string;
  removed: true;
  counts: {
    sessions_deleted: number;
    tool_calls_deleted: number;
    session_token_deltas_deleted: number;
    actions_log_deleted: number;
  };
};

export type RuntimesResponse = {
  items: RuntimeInfo[];
};

// ─── Runtime manifest — the bible. Every component consumes this. ────────
//
// Mirrors `scripts/runtimes/manifest.py` exactly. When a field is added
// server-side, mirror it here and the consuming component will type-check
// the new dependency. The manifest is the ONLY contract between a runtime
// and the rest of the system; no component is allowed to inspect runtime
// ids directly — read labels off `vocab`, paths off `action_paths`, gates
// off `capabilities`.

export type RuntimeVocab = {
  runtime_brand: string;
  agent_pronoun: string;
  vendor_name: string;
  package_name: string;
  dispatcher_cli: string;
  memory_file: string;
  settings_file: string;
  skill_catalogue_label: string;
  cache_vendor_label: string;
  rates_attribution: string;
  reset_command: string;
  empty_session_hint: string;
};

export type RuntimeSubstrate = {
  home: string;
  session_log_glob: string;
  settings_path: string;
  allowed_write_roots: string[];
};

/** Templated write-paths per `action_kind`. `null` means the action does
 *  not apply to this runtime — UI hides the corresponding Install button.
 *  `{slug}` is substituted by the caller from the primitive's payload. */
export type RuntimeActionPaths = {
  create_skill: string | null;
  add_hook: string | null;
  create_agent: string | null;
  create_command: string | null;
  append_memory_global: string | null;
  append_memory_project: string | null;
  enrich_memory: string | null;
};

export type RuntimeModelInfo = {
  name: string;
  context_window: number | null;
  input_per_m: number;
  output_per_m: number | null;
  cache_read_per_m: number | null;
  cache_create_per_m: number | null;
};

export type RuntimeManifest = {
  id: RuntimeId;
  label: string;
  version: string | null;
  last_activity: string | null;
  capabilities: RuntimeCapability[];
  vocab: RuntimeVocab;
  substrate: RuntimeSubstrate;
  action_paths: RuntimeActionPaths;
  models: RuntimeModelInfo[];
  primitives: Array<Record<string, unknown>>;
};
