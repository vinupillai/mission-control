import type { ActionKind, ActionRequest } from '@/lib/api';

/**
 * Canonical request-builder used by the apply CTA on the pattern detail page
 * AND by `<CaseRow>` / `<SkillPreview>` in the briefing. Lives outside any
 * component file so React Fast Refresh stays happy (mixing component +
 * non-component exports invalidates HMR and surfaces as bogus
 * "Rendered more hooks than during the previous render" errors during dev).
 */
export function buildActionRequest(
  kind: ActionKind,
  payload: Record<string, unknown>,
): ActionRequest | null {
  const base = { ...payload, dry_run: true };
  switch (kind) {
    case 'skill':
      return { kind: 'skill', payload: base as ActionRequest['payload'] & { name: string; description: string; content: string } };
    case 'hook':
      return { kind: 'hook', payload: base as ActionRequest['payload'] & { event: 'PreToolUse' | 'PostToolUse' | 'Stop' | 'Notification'; matcher: string; command: string; description: string } };
    case 'agent':
      return { kind: 'agent', payload: base as ActionRequest['payload'] & { name: string; description: string; tools: string[]; system_prompt: string } };
    case 'memory':
      return { kind: 'memory', payload: base as ActionRequest['payload'] & { type: 'user' | 'feedback' | 'project' | 'reference'; name: string; description: string; content: string } };
    case 'claude_md':
      return { kind: 'claude_md', payload: base as ActionRequest['payload'] & { scope: 'global' | 'project'; section: string; content: string } };
    case 'command':
      return { kind: 'command', payload: base as ActionRequest['payload'] & { name: string; prompt: string } };
    default:
      return null;
  }
}
