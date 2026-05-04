import type { ActionMeta } from '@/components/widgets/ActionConfirmSheet';
import type { CharterPrimitive, PatternIntelligence } from './api';

/**
 * Centralized "why this is suggested" builder. Every place that opens an
 * ActionConfirmSheet should populate the preamble's reasoning section via
 * one of these helpers — never with bare-string source labels — so the user
 * sees the data signal that triggered the suggestion, not just "Charter
 * primitive · component". (CLAUDE.md rule 29.)
 */

export function metaFromCharterPrimitive(p: CharterPrimitive): ActionMeta {
  const rationale = primitiveRationale(p);
  const signals: { label: string; value: string }[] = [
    { label: 'Pain · 30d',  value: p.pain > 0
      ? `${p.pain} fires (${(p.pain_norm * 100).toFixed(0)}% of cell load)`
      : 'No pain firings yet — preventive coverage' },
    { label: 'Leverage',    value: `${p.leverage.toFixed(2)} (pain / effort)` },
    { label: 'Effort',      value: `${p.effort_minutes} min to install` },
    { label: 'Component',   value: p.component },
    { label: 'Tier',        value: p.tier },
  ];
  if (p.patterns.length > 0) {
    signals.push({ label: 'Detector tags', value: p.patterns.join(', ') });
  }
  return {
    source: `Charter primitive · ${p.component} · ${p.id}`,
    rationale,
    signals,
    extensionTier: p.extension_tier,
    effortMinutes: p.effort_minutes,
    references: p.references,
  };
}

/**
 * Build a rationale paragraph block for a charter primitive. The earlier
 * version was a single boilerplate sentence ("X is tier: monitor for
 * component Y — installs Z control") which read as templated and gave the
 * user no signal-to-suggestion bridge. The user's directive: customize per
 * primitive, format properly, drop the templated feel.
 *
 * Paragraph 1 — the primitive's own description (its canonical pitch).
 * Paragraph 2 — concrete data signal: how many times pain fired in 30d,
 *               and which specific detector patterns matched it.
 * Paragraph 3 — tier framing in plain language: why it ranks where it
 *               ranks, with the leverage number computed.
 * Paragraph 4 — the install verb: tier-specific ("registers a hook",
 *               "writes a skill markdown", "wires an MCP server" …) so the
 *               user knows what filesystem / settings effect happens.
 *
 * Paragraphs are joined with `\n\n` and rendered with `whitespace-pre-line`
 * so the structure survives the round-trip.
 */
function primitiveRationale(p: CharterPrimitive): string {
  const parts: string[] = [];

  if (p.description && p.description.trim().length > 0) {
    parts.push(p.description.trim());
  } else {
    parts.push(`"${p.title}" addresses a gap in your ${p.component} layer.`);
  }

  if (p.pain > 0) {
    const patternList = p.patterns.length === 0
      ? ''
      : ` (matching ${p.patterns.length} detector ${p.patterns.length === 1 ? 'pattern' : 'patterns'}: ${p.patterns.slice(0, 3).join(', ')}${p.patterns.length > 3 ? `, +${p.patterns.length - 3} more` : ''})`;
    parts.push(`Your sessions triggered this pain ${p.pain} time${p.pain === 1 ? '' : 's'} in the last 30 days${patternList}. That's the data signal that surfaced this recommendation.`);
  } else {
    const detectMsg = p.patterns.length === 0
      ? 'No detector patterns are wired to this primitive yet, so it sits in the catalogue as planned coverage.'
      : `Detectors ${p.patterns.slice(0, 3).join(', ')}${p.patterns.length > 3 ? ` (+${p.patterns.length - 3} more)` : ''} watch for this pain — none fired in 30d, so this is preventive rather than reactive.`;
    parts.push(`Pain has not fired yet. ${detectMsg}`);
  }

  parts.push(tierFraming(p));

  parts.push(`Installation effect: ${extensionTierVerb(p.extension_tier)} The control type is ${controlTypeLabel(p.control_type)}.`);

  return parts.join('\n\n');
}

function tierFraming(p: CharterPrimitive): string {
  const lev = p.leverage.toFixed(2);
  switch (p.tier) {
    case 'priority':
      return `Tier: PRIORITY · leverage ${lev} (pain / effort). Among the highest-leverage installs available right now — recommended for immediate adoption.`;
    case 'candidate':
      return `Tier: CANDIDATE · leverage ${lev}. The leverage score is meaningful but not yet at priority threshold; consider installing if the pain pattern recurs.`;
    case 'monitor':
      return `Tier: MONITOR · leverage ${lev}. Below the active-recommendation threshold; installing now is preventive — useful if you want coverage before pain accumulates.`;
    case 'consider':
      return `Tier: CONSIDER · leverage ${lev}. Moderate signal — investigate whether an existing primitive already covers this gap before installing.`;
    case 'deployed':
      return `This primitive is already deployed in your harness. Re-applying would overwrite the existing definition — confirm the diff carefully.`;
    default:
      return `Tier: ${p.tier} · leverage ${lev}.`;
  }
}

function extensionTierVerb(tier: string): string {
  // Runtime-specific paths and vendor names are intentionally absent — the
  // ActionConfirmSheet renders the resolved path from manifest.action_paths
  // alongside this generic verb. Mixing concrete paths in here would force
  // every adapter to rewrite the verb table.
  switch (tier) {
    case 'hook':       return 'Registers a shell command in the runtime\'s settings file that fires on matching tool events; fail-closed on non-zero exit.';
    case 'skill':      return 'Writes a markdown skill into the runtime\'s skill directory, auto-dispatched whenever its description matches the user request.';
    case 'plugin':     return 'Configures a runtime plugin that extends the harness substrate (loaded on session start).';
    case 'mcp':        return 'Wires an MCP server entry into your client config, exposing additional tools to the model via a separate process.';
    case 'agent':      return 'Registers a new sub-agent type with its own system prompt and tool whitelist, dispatchable via Agent(subagent_type=…).';
    case 'claude-md':  return 'Appends a section to the project-instructions file (project or global scope), loaded into every session start.';
    case 'command':    return 'Creates a /command shortcut that expands to a re-usable prompt.';
    default:           return `Extends your harness via the ${tier} tier.`;
  }
}

function controlTypeLabel(t: string): string {
  switch (t) {
    case 'guide':  return 'a guide (shapes the model\'s reasoning before action)';
    case 'sensor': return 'a sensor (observes session state, no side-effects)';
    case 'action': return 'an action (mutates substrate state on trigger)';
    case 'audit':  return 'an audit (records evidence for later review)';
    default:       return t;
  }
}

/** For Wave-2 patterns (cache_bust, stuck_loop, skill_emergence) the
 *  rationale is the detector's own evidence summary — n-gram firings,
 *  confidence factors, impact estimate. */
export function metaFromPattern(p: PatternIntelligence): ActionMeta {
  const horizon = p.impact.horizon === 'historical' ? 'historical' : `per ${p.impact.horizon}`;
  const impactValue =
    p.impact.kind === 'cost'   ? `~$${p.impact.estimate.toFixed(2)} ${horizon}`
    : p.impact.kind === 'time' ? `~${p.impact.estimate.toFixed(0)} min ${horizon}`
    :                            `~${p.impact.estimate} errors ${horizon}`;
  const signals: { label: string; value: string }[] = [
    { label: 'Detector',   value: p.kind },
    { label: 'Confidence', value: `${(p.confidence * 100).toFixed(0)}%` },
    { label: 'Impact',     value: impactValue },
    { label: 'Evidence',   value: `${p.evidence.length} session${p.evidence.length === 1 ? '' : 's'}` },
  ];
  if (p.confidence_factors.length > 0) {
    signals.push({ label: 'Factors', value: p.confidence_factors.join(' · ') });
  }
  const rationale = `Detector "${p.kind}" fired with ${(p.confidence * 100).toFixed(0)}% confidence over ${p.evidence.length} session${p.evidence.length === 1 ? '' : 's'}. Counterfactual impact: ${p.impact.counterfactual}.`;
  return {
    source: `Pattern detector · ${p.kind} · ${p.id}`,
    rationale,
    signals,
  };
}


