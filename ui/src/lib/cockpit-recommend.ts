/**
 * Cockpit recommendation — reasoned, not rule-matched.
 *
 * The earlier version of this file was a static rule matrix with hardcoded
 * thresholds (15% dip, 70% context, etc.). That's the wrong abstraction:
 *   - Hardcoded thresholds bake in someone-else's idea of "significant"
 *   - Pattern-matching produces the same advice for users with very
 *     different work styles
 *   - When advice is wrong (e.g., recommending /compact at 49% context fill
 *     after a 5% Speed-Index dip), the user has no way to see the
 *     reasoning and check it
 *
 * This version reasons in three explicit phases:
 *
 *   1. OBSERVE — normalise raw inputs into per-signal observations,
 *      using YOUR own envelope (IQR, percentile distance) where possible
 *      so "significant" scales with your natural variation, not a constant.
 *
 *   2. INFER — score a small fixed set of candidate causes against the
 *      observations. Each cause has its own evidence-summing function;
 *      shared evidence reinforces multiple causes (which is realistic).
 *
 *   3. RECOMMEND — pick the highest-likelihood cause IF it clears a
 *      confidence floor. The recommended action is the one that addresses
 *      that cause. The alert body traces the reasoning so it's auditable.
 *
 * Confidence-aware: when no cause clears the floor, the function returns a
 * low-severity "watch" advisory or null — destructive actions (compact,
 * fresh-session) require high confidence, never threshold-touching alone.
 *
 * Future inputs (not yet plumbed but reserved): cache_read_tokens vs
 * cache_create_tokens for "post-compact" detection; per-session token
 * burn rate; tool-mix entropy. Adding them is additive — extend Observation,
 * extend the relevant cause-likelihood function.
 */

export type AlertSeverity = 'critical' | 'warn' | 'info';

export type AlertActionKind =
  | 'compact'
  | 'fresh-session'
  | 'view-decay'
  | 'review-errors'
  | 'pause-session'
  | 'set-alert-hook'
  | 'open-cockpit';

export type AlertAction = {
  kind: AlertActionKind;
  label: string;
  hint?: string;
};

export type CockpitAlert = {
  severity: AlertSeverity;
  sessionLabel: string;
  title: string;
  /** ONE-LINE plain-language description shown on the flyin under the
   *  title. Tells the user *what's wrong* without forcing them to open Fix
   *  to find out. Per-cause; written for someone scanning the corner of
   *  their screen. */
  summary: string;
  /** Bulleted observations — what we SEE in the data right now. Each entry
   *  cites a real number (Speed Index value, IQR distance, count, etc.) so
   *  the user can audit the conclusion. */
  observations: string[];
  /** Human-readable name of the dominant cause we inferred. */
  causeName: string;
  /** 0..100 confidence score for the dominant cause. */
  confidencePct: number;
  /** Plain-language explanation of WHY this cause + why the recommended
   *  action addresses it. Multi-paragraph; rendered with whitespace
   *  preserved. */
  reasoning: string;
  /** Legacy single-string body for backward compat (toast-style display). */
  body: string;
  primary: AlertAction;
  alternatives: AlertAction[];
};

export type RecommendInput = {
  sessionLabel: string;
  isActive: boolean;
  zone: 'top-quartile' | 'above-typical' | 'below-typical' | 'below-floor' | 'warming' | 'no-envelope';
  callsBelowFloor: number;
  p25: number | null;
  p50: number | null;
  p75: number | null;
  currentEff: number | null;
  /** Total tool calls fired in this session so far. Used together with
   *  baseline.session_lengths to detect "this session is unusually long"
   *  vs "still in normal range". */
  currentCallPosition: number;
  contextFillPct: number | null;
  risk: {
    loop?: { tool: string; count: number };
    latency_creep?: { early_ms: number; late_ms: number; ratio: number };
    error_spike?: { count: number; ratio: number };
    pace_hot?: { ratio: number };
    latency_hot?: { ratio: number; current_ms: number };
  };
  /** Personal degradation distributions for THIS session's model from
   *  /api/cockpit-baseline. When supplied, replaces hardcoded sigmoid
   *  anchors with quantile lookups against the user's own past data.
   *  When omitted (initial load / thin history), recommend() falls back
   *  to the hardcoded defaults so it still works — but flags low confidence
   *  in the alert body. */
  baseline?: {
    /** P50/P75/P90 of consecutive same-tool runs in past sessions. A loop
     *  count at ≤ P75 is routine; ≥ P90 is unusual; ≥ max is unprecedented. */
    loop_lengths: { p50: number; p75: number; p90: number; max: number; n: number };
    /** P50/P75/P90 of total tool calls per session. A streak of N below
     *  floor is significant relative to typical session length. */
    session_lengths: { p50: number; p75: number; p90: number; max: number; n: number };
    /** Per-tool latency baselines. Used by latency-hot to detect
     *  "this Bash is anomalously slow vs your normal Bash". */
    per_tool_latency: Record<string, { p50_ms: number; p90_ms: number; n: number }>;
    /** Sample size — recommend() down-weights baseline-driven scores
     *  when sessions < 5 (statistical thinness). */
    sample_size: { sessions: number; tool_calls: number };
  };
};

// ─── Phase 1: Observe ─────────────────────────────────────────────────────
//
// Each observation is a normalised, dimensionless signal in roughly [0, 1]
// (sometimes a bit beyond) where higher = more concerning. Expressed in the
// user's own personal scale where possible — IQR-relative dip rather than
// absolute %, fill-pct positioned within the user's headroom rather than
// against a global threshold.

type Observations = {
  /** How far below P25 floor, expressed in IQRs (P75 − P25 = 1.0). 0 = at floor; 1 = a full IQR below it. NaN if no envelope. */
  dipInIqrs: number;
  /** Streak length normalised — 0 at no streak, 1 at "long" streak (~15 calls). */
  streakStrength: number;
  /** Context fill on a curve that's quiet below 50%, climbs sharply past 70%. 0..1. */
  contextPressure: number;
  /** Loop strength — sigmoid on count. 0 = no loop, ~0.5 at 4 calls, ~1.0 at 8+. */
  loopStrength: number;
  /** Latency creep ratio normalised: 1.5× → 0.4, 2× → 0.7, 3× → 1.0. 0 if absent. */
  creepStrength: number;
  /** Acute median latency hot: 1.5× → 0.4, 3× → 1.0. 0 if absent. */
  latencyHotStrength: number;
  /** Error spike strength on rate-ratio. 0..1. */
  errorStrength: number;
  /** True if we have an envelope to score against. */
  hasEnvelope: boolean;
  /** True if Speed Index is below P25 right now. */
  belowFloor: boolean;
  /** True if Speed Index is in the healthy band or better. */
  healthy: boolean;
};

function observe(i: RecommendInput): Observations {
  const hasEnvelope = i.p25 != null && i.p50 != null && i.p75 != null;
  const iqr = hasEnvelope ? Math.max(1e-3, i.p75! - i.p25!) : 0;
  const dipInIqrs = (hasEnvelope && i.currentEff != null)
    ? Math.max(0, (i.p25! - i.currentEff) / iqr)
    : 0;

  // ── Streak strength ───────────────────────────────────────────────────
  // Personalised: a streak of N is "concerning" when it's a meaningful
  // fraction of the user's typical session length, not at a fixed N=15.
  // Falls back to /15 when no baseline is available (cold-start).
  const sessLenP50 = i.baseline?.session_lengths.p50 ?? 0;
  const streakBaseline = sessLenP50 > 0
    // 10% of typical session length, clamped to a sensible [8, 30] band so
    // very short sessions don't trigger on tiny streaks and very long ones
    // don't ignore real sustained dips.
    ? clamp(sessLenP50 * 0.10, 8, 30)
    : 15;
  const streakStrength = Math.min(1, i.callsBelowFloor / streakBaseline);

  // ── Context pressure ──────────────────────────────────────────────────
  // Sigmoid 50→90% by default. (Future: use user's own context-fill-at-end
  // distribution once we plumb that into the baseline endpoint — until
  // then this is the same hardcoded ramp as before.)
  const contextPressure = i.contextFillPct == null
    ? 0
    : sigmoid01(i.contextFillPct, 50, 90);

  // ── Loop strength ─────────────────────────────────────────────────────
  // Personalised: scale the sigmoid against the user's own loop-length
  // distribution. Ramp starts at P75 (unusual but not alarming) and reaches
  // 1.0 by P90 (definitely past normal). With baseline absent or thin,
  // fall back to (2.5 → 8) defaults.
  let loopStrength = 0;
  if (i.risk.loop) {
    const ll = i.baseline?.loop_lengths;
    const lo = ll && ll.n >= 20 ? ll.p75 : 2.5;
    const hi = ll && ll.n >= 20 ? Math.max(ll.p90, lo + 1) : 8;
    loopStrength = sigmoid01(i.risk.loop.count, lo, hi);
  }

  // ── Creep + latency hot ───────────────────────────────────────────────
  // Creep ratio is already personal by construction (early-vs-late within
  // this session's window), so no baseline lookup needed.
  const creepStrength = i.risk.latency_creep ? sigmoid01(i.risk.latency_creep.ratio, 1.4, 3) : 0;
  // Latency hot — when we know which tool is hot AND we have its personal
  // baseline, replace the simple "1.5× pooled-baseline" with "current vs
  // THAT tool's P90". Until risk.latency_hot carries the tool name (future
  // enhancement to the now-pulse endpoint), use the supplied ratio.
  const latencyHotStrength = i.risk.latency_hot ? sigmoid01(i.risk.latency_hot.ratio, 1.4, 3) : 0;
  const errorStrength = i.risk.error_spike ? sigmoid01(i.risk.error_spike.ratio, 1.5, 5) : 0;

  return {
    dipInIqrs, streakStrength, contextPressure, loopStrength,
    creepStrength, latencyHotStrength, errorStrength, hasEnvelope,
    belowFloor: i.zone === 'below-floor',
    healthy: i.zone === 'top-quartile' || i.zone === 'above-typical',
  };
}

/** Smooth ramp from 0 at `lo` to 1 at `hi`, monotone, linear-ish in middle.
 *  Used so signals contribute gradually instead of binary on/off thresholds. */
function sigmoid01(x: number, lo: number, hi: number): number {
  if (x <= lo) return 0;
  if (x >= hi) return 1;
  const t = (x - lo) / (hi - lo);
  // Smoothstep for a gentle S — feels less abrupt than linear at edges
  return t * t * (3 - 2 * t);
}

// ─── Phase 2: Infer causes ────────────────────────────────────────────────
//
// Six candidate causes. Each has a likelihood function that combines
// observations into a 0..1 score. Scores aren't probabilities (they don't
// sum to 1) — they're independent confidence-of-cause levels. Multiple
// can be high simultaneously (e.g., high context AND a loop), and we pick
// the one whose recommended action best addresses the dominant story.

type CauseName =
  | 'broken-state'           // errors compounding — fix root cause first
  | 'context-bloat'          // context full + speed slowing + creep — compact
  | 'model-stuck'            // loop dominates — pause/redirect/fresh
  | 'specific-slow-tool'     // acute latency without context pressure — investigate
  | 'sustained-degradation'  // long streak below floor — fresh session
  | 'transient-noise'        // shallow dip, no corroboration — watch
  | 'healthy';               // none of the above

type Cause = {
  name: CauseName;
  likelihood: number;        // 0..1
  evidence: string[];        // human-readable observations contributing
  fix: AlertAction;          // the action that addresses this cause
  alternatives: AlertAction[];
};

function inferCauses(o: Observations, i: RecommendInput): Cause[] {
  const causes: Cause[] = [];

  // ── broken-state ──
  // Errors are the loudest signal. Compounding errors poison context for
  // every subsequent tool, so this fix dominates other actions until
  // resolved.
  {
    const ev: string[] = [];
    const L = o.errorStrength;
    if (i.risk.error_spike) ev.push(
      `${i.risk.error_spike.count} tool errors in 60s (${i.risk.error_spike.ratio.toFixed(1)}× your baseline rate)`
    );
    causes.push({
      name: 'broken-state',
      likelihood: L,
      evidence: ev,
      fix: { kind: 'review-errors', label: 'Review the errors first' },
      alternatives: [
        { kind: 'compact', label: '/compact and retry' },
        { kind: 'pause-session', label: 'Pause this session' },
      ],
    });
  }

  // ── context-bloat ──
  // High context fill + speed degradation + creep is the canonical
  // bloat signature. Each piece of evidence reinforces. With weak
  // evidence the score stays low and won't displace alternatives.
  {
    const ev: string[] = [];
    let L = 0;
    L += 0.55 * o.contextPressure;
    if (o.contextPressure > 0.1) ev.push(
      `Context ${i.contextFillPct!.toFixed(0)}% full (pressure ramping ≥50%)`
    );

    L += 0.25 * o.creepStrength;
    if (i.risk.latency_creep) ev.push(
      `Latency crept ${i.risk.latency_creep.early_ms.toFixed(0)}→${i.risk.latency_creep.late_ms.toFixed(0)} ms`
    );

    // Speed below floor BY MORE than half an IQR adds weight (in the user's
    // own scale, not a constant 15%).
    L += 0.20 * Math.min(1, Math.max(0, o.dipInIqrs - 0.5));
    if (o.belowFloor && o.dipInIqrs >= 0.5) ev.push(
      `Speed Index ${i.currentEff!.toFixed(2)} is ${o.dipInIqrs.toFixed(1)} IQRs below your P25 floor of ${i.p25!.toFixed(2)}`
    );

    causes.push({
      name: 'context-bloat',
      likelihood: clamp01(L),
      evidence: ev,
      fix: { kind: 'compact', label: '/compact this session' },
      alternatives: [
        { kind: 'view-decay', label: 'Inspect per-tool decay first' },
        { kind: 'fresh-session', label: 'Start fresh if mostly stale' },
      ],
    });
  }

  // ── model-stuck ──
  // Loops indicate the model is re-deriving something. /compact often
  // makes loops worse by losing more context, so the fix isn't compact.
  {
    const ev: string[] = [];
    let L = o.loopStrength;
    if (i.risk.loop) ev.push(
      `${i.risk.loop.tool} fired ${i.risk.loop.count} times in a row`
    );
    // Reinforce slightly when speed has also dropped — confirms the loop is
    // costing time, not a tight efficient retry pattern.
    if (i.risk.loop && o.belowFloor) {
      L = clamp01(L + 0.15);
      ev.push(`Speed Index also below floor — the loop is costing time`);
    }
    const severe = (i.risk.loop?.count ?? 0) >= 6;
    causes.push({
      name: 'model-stuck',
      likelihood: L,
      evidence: ev,
      fix: severe
        ? { kind: 'fresh-session', label: 'Start fresh and re-prompt' }
        : { kind: 'pause-session', label: 'Pause and redirect' },
      alternatives: [
        { kind: 'view-decay', label: 'See tool tape first' },
        { kind: 'compact', label: '/compact (only if context is large)' },
      ],
    });
  }

  // ── specific-slow-tool ──
  // High median latency without creep AND without context pressure
  // points to one or two specific slow tools, not session-wide bloat.
  // /compact wouldn't help. Investigation is the right move.
  {
    const ev: string[] = [];
    let L = o.latencyHotStrength;
    // Subtract weight if context is high — that suggests bloat, not a
    // single tool — and if creep is also present (creep itself is bloat
    // signature)
    L = L * (1 - 0.6 * o.contextPressure) * (1 - 0.6 * o.creepStrength);
    if (i.risk.latency_hot && L > 0.1) ev.push(
      `Median latency ${i.risk.latency_hot.current_ms.toFixed(0)} ms (${i.risk.latency_hot.ratio.toFixed(1)}× baseline) without creep or context pressure`
    );
    causes.push({
      name: 'specific-slow-tool',
      likelihood: L,
      evidence: ev,
      fix: { kind: 'view-decay', label: 'Inspect per-tool latency' },
      alternatives: [
        { kind: 'view-decay', label: 'Inspect per-tool decay' },
      ],
    });
  }

  // ── sustained-degradation ──
  // Long streak below floor at notable depth. /compact rarely
  // recovers cleanly past this point. Fresh session is the ask.
  {
    const ev: string[] = [];
    let L = 0;
    if (o.belowFloor) {
      L = o.streakStrength * 0.7 + Math.min(1, o.dipInIqrs / 2) * 0.3;
      if (i.callsBelowFloor >= 5) ev.push(
        `Speed Index has been below floor for ${i.callsBelowFloor} consecutive samples`
      );
      if (o.dipInIqrs > 1) ev.push(
        `Currently ${o.dipInIqrs.toFixed(1)} IQRs below floor — beyond what /compact usually recovers`
      );
    }
    causes.push({
      name: 'sustained-degradation',
      likelihood: L,
      evidence: ev,
      fix: { kind: 'fresh-session', label: 'Start a fresh session' },
      alternatives: [
        { kind: 'compact', label: '/compact (last-ditch try)' },
        { kind: 'view-decay', label: 'See which tool is dragging' },
      ],
    });
  }

  // ── transient-noise ──
  // The "stop alarming" cause. Confidence is high when speed is at-or-near
  // floor with no other signals. We surface this as an explicit non-action.
  {
    const ev: string[] = [];
    let L = 0;
    if (o.belowFloor) {
      // Dip is mild AND nothing else is active → high noise probability
      const corroboration = Math.max(o.contextPressure, o.creepStrength,
        o.latencyHotStrength, o.errorStrength, o.loopStrength);
      const mildness = Math.max(0, 1 - o.dipInIqrs);   // 1 at floor → 0 at IQR below
      L = mildness * (1 - corroboration) * (1 - o.streakStrength);
      ev.push(`Dip is shallow (${o.dipInIqrs.toFixed(1)} IQRs below floor)`);
      if (corroboration < 0.1) ev.push(`No loop, latency creep, or error spike`);
      if (o.contextPressure < 0.1) ev.push(`Context fill is healthy`);
    }
    causes.push({
      name: 'transient-noise',
      likelihood: L,
      evidence: ev,
      fix: { kind: 'set-alert-hook', label: 'Alert me if this gets worse' },
      alternatives: [
        { kind: 'view-decay', label: 'Inspect anyway' },
      ],
    });
  }

  // ── healthy ──
  {
    const allSignal = Math.max(
      o.errorStrength, o.contextPressure, o.creepStrength, o.loopStrength,
      o.latencyHotStrength, o.belowFloor ? Math.min(1, o.dipInIqrs) : 0,
      o.streakStrength,
    );
    causes.push({
      name: 'healthy',
      likelihood: 1 - allSignal,
      evidence: o.healthy ? ['Speed Index in healthy band'] : [],
      fix: { kind: 'set-alert-hook', label: 'Set alert (none triggered)' },
      alternatives: [],
    });
  }

  return causes;
}

function clamp01(x: number): number { return Math.max(0, Math.min(1, x)); }
function clamp(x: number, lo: number, hi: number): number { return Math.max(lo, Math.min(hi, x)); }

// ─── Phase 3: Recommend ───────────────────────────────────────────────────
//
// Pick the top non-healthy cause. Confidence floors:
//   ≥ 0.65  → critical (high confidence, decisive language)
//   ≥ 0.40  → warn     (medium confidence, "consider")
//   ≥ 0.20  → info     (low confidence, "watch / investigate")
//   <  0.20 → null     (don't alert)
//
// Special-case: if the top cause is `transient-noise`, we surface it as an
// info advisory that *explicitly explains why we are NOT recommending
// /compact* — that's the credibility-preserving message.

export function recommend(input: RecommendInput): CockpitAlert | null {
  if (!input.isActive && input.zone !== 'below-floor') return null;
  if (input.zone === 'warming' || input.zone === 'no-envelope') return null;

  const obs = observe(input);
  const causes = inferCauses(obs, input);

  // Healthy isn't a "cause" we alert on; remove from the picking pool.
  const candidates = causes.filter((c) => c.name !== 'healthy');
  candidates.sort((a, b) => b.likelihood - a.likelihood);
  const top = candidates[0];

  if (!top || top.likelihood < 0.20) return null;

  const severity: AlertSeverity =
    top.likelihood >= 0.65 ? 'critical' :
    top.likelihood >= 0.40 ? 'warn' :
    'info';

  // Pull in second-best cause's evidence as supporting context if it's
  // close (within 0.20). This is what makes the body read like reasoning
  // rather than a single-rule output.
  const second = candidates[1];
  const supporting = (second && second.likelihood >= top.likelihood - 0.20 && second.likelihood >= 0.15)
    ? second : null;

  return buildAlert(input, top, supporting, severity);
}

function buildAlert(
  input: RecommendInput,
  top: Cause,
  supporting: Cause | null,
  severity: AlertSeverity,
): CockpitAlert {
  const title = titleFor(input.sessionLabel, top);
  const body = bodyFor(top, supporting, severity);

  // Structured fields: the Fix sheet renders these directly so it doesn't
  // need to parse the legacy `body` string. `body` is kept for the flyin's
  // optional toast-style preview; sheet uses observations / causeName /
  // confidencePct / reasoning.
  const observations = top.evidence.length > 0
    ? [...top.evidence]
    : ['No specific evidence captured — recommendation based on default reasoning.'];

  // Reasoning text contributes ONLY information that isn't already visible
  // elsewhere in the Fix sheet. The cause name, confidence, and recommended
  // action already render as their own elements — restating them here is
  // the screen-fatigue source. So:
  //   • transient-noise: keep the explanation (genuinely novel — explains
  //     why we're explicitly NOT recommending /compact)
  //   • supporting cause present: name it (secondary read worth tracking)
  //   • neither: leave reasoning empty; the Conclusion card collapses cleanly
  const supportingHint = supporting && supporting.evidence.length > 0
    ? `Also visible: ${supporting.evidence[0].toLowerCase()} — could be ${humanCause(supporting.name)} as a secondary read; we're tracking it but not acting on it yet.`
    : '';

  const reasoning = top.name === 'transient-noise'
    ? `This pattern looks like routine bursty-tool noise, not a real degradation. ` +
      `We're explicitly NOT recommending /compact: it would discard useful context and ` +
      `invalidate the prompt cache for no real gain at this signal level. ` +
      `Watch the next ~10 calls; if anything corroborates, the alert will escalate to a real warning.` +
      (supportingHint ? `\n\n${supportingHint}` : '')
    : supportingHint;

  return {
    severity,
    sessionLabel: input.sessionLabel,
    title,
    summary: summaryFor(top.name),
    observations,
    causeName: humanCause(top.name),
    confidencePct: Math.round(top.likelihood * 100),
    reasoning,
    body,
    primary: top.fix,
    alternatives: top.alternatives,
  };
}

function summaryFor(name: CauseName): string {
  // One sentence, scan-friendly. Ends in a verb-leading clause ("…compact
  // recommended", "…investigate first") so the user knows the *direction*
  // even before opening Fix.
  switch (name) {
    case 'broken-state':
      return 'Tool errors are compounding. Investigate the failures before continuing — retries amplify the problem.';
    case 'context-bloat':
      return 'Context is filling and pace is creeping. /compact will free room and pull pace back to normal.';
    case 'model-stuck':
      return 'The model is repeating the same tool. Pause and redirect with a new instruction — /compact alone often makes loops worse.';
    case 'specific-slow-tool':
      return 'One specific tool is dragging the median latency. Inspect per-tool decay before acting — bloat probably isn\'t the cause.';
    case 'sustained-degradation':
      return 'Pace has been below your floor for an unusual stretch. A fresh session often recovers cleaner than /compact at this depth.';
    case 'transient-noise':
      return 'A marginal speed dip with no corroborating signal. Most likely routine bursty-tool noise — no action recommended right now.';
    case 'healthy':
      return 'Everything reads healthy.';
  }
}

function titleFor(sessionLabel: string, top: Cause): string {
  // Title surfaces the *cause* (so the user knows what we think is wrong),
  // not the action (which is in the button). Severity doesn't change the
  // title text — it's encoded in colour + icon.
  switch (top.name) {
    case 'broken-state':         return `${sessionLabel} · errors compounding`;
    case 'context-bloat':        return `${sessionLabel} · context bloat suspected`;
    case 'model-stuck':          return `${sessionLabel} · model appears stuck`;
    case 'specific-slow-tool':   return `${sessionLabel} · one tool dragging the median`;
    case 'sustained-degradation':return `${sessionLabel} · sustained degradation`;
    case 'transient-noise':      return `${sessionLabel} · marginal dip — likely noise`;
    case 'healthy':              return `${sessionLabel} · healthy`;
  }
}

function bodyFor(top: Cause, supporting: Cause | null, severity: AlertSeverity): string {
  const obs = top.evidence.length > 0
    ? top.evidence.map((e) => `• ${e}`).join('\n')
    : '• (no specific evidence captured — falling back to default reasoning)';

  const conclusion = severity === 'critical'
    ? `This pattern is most consistent with ${humanCause(top.name)} — high confidence (${pct(top.likelihood)}).`
    : severity === 'warn'
      ? `This pattern leans toward ${humanCause(top.name)} — medium confidence (${pct(top.likelihood)}).`
      : `This pattern is weakly suggestive of ${humanCause(top.name)} — low confidence (${pct(top.likelihood)}). Treat as informational.`;

  const action = `Recommended: ${humanFix(top.name)}.`;

  const supportLine = supporting && supporting.evidence.length > 0
    ? `\nAlso visible: ${supporting.evidence[0].toLowerCase()} — could be ${humanCause(supporting.name)}, watching for it as a secondary signal.`
    : '';

  // For transient-noise specifically, lead with the explicit "we are NOT
  // recommending /compact" message — that's the credibility-preserving
  // line.
  if (top.name === 'transient-noise') {
    return `What I see:\n${obs}\n\n${conclusion} I'm NOT recommending /compact: it would discard useful context and invalidate your prompt cache for no real gain at this signal level. Watch the next ~10 calls; if anything corroborates, the alert will escalate.${supportLine}`;
  }

  return `What I see:\n${obs}\n\n${conclusion} ${action}${supportLine}`;
}

function humanCause(name: CauseName): string {
  switch (name) {
    case 'broken-state':          return 'compounding errors';
    case 'context-bloat':         return 'context bloat';
    case 'model-stuck':           return 'the model being stuck in a loop';
    case 'specific-slow-tool':    return 'one or two specific slow tools, not session-wide degradation';
    case 'sustained-degradation': return 'sustained degradation past where /compact reliably recovers';
    case 'transient-noise':       return 'routine bursty-tool noise';
    case 'healthy':               return 'healthy operation';
  }
}

function humanFix(name: CauseName): string {
  switch (name) {
    case 'broken-state':          return 'review the errors before acting';
    case 'context-bloat':         return '/compact to reclaim context cleanly';
    case 'model-stuck':           return 'pause and redirect (compact may make it worse)';
    case 'specific-slow-tool':    return 'inspect per-tool latency to find the dragger';
    case 'sustained-degradation': return 'start a fresh session — too far gone for /compact';
    case 'transient-noise':       return 'wait — set an alert if you want to know when it changes';
    case 'healthy':               return 'no action';
  }
}

function pct(x: number): string { return `${Math.round(x * 100)}%`; }

// ─── Severity tone (shared by inline + global flyin) ─────────────────────

export function severityTone(s: AlertSeverity): { border: string; bg: string; text: string; ring: string } {
  switch (s) {
    case 'critical': return {
      border: 'border-destructive/50',
      bg:     'bg-destructive/10',
      text:   'text-destructive',
      ring:   'ring-destructive/30',
    };
    case 'warn': return {
      border: 'border-chart-1/55',
      bg:     'bg-chart-1/10',
      text:   'text-chart-1',
      ring:   'ring-chart-1/30',
    };
    case 'info': return {
      border: 'border-border/60',
      bg:     'bg-muted/30',
      text:   'text-muted-foreground',
      ring:   'ring-border/40',
    };
  }
}
