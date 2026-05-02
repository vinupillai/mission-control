import type { ActionRequest, CharterPrimitive } from '@/lib/api';

// TODO(charter-yaml): align YAML event names with Claude Code's actual hook events.
// Today the YAML uses aspirational events (PreSubmit, ContextCompact, etc.) that
// don't map 1:1 to the actions API. We translate best-effort and default to
// PreToolUse where unknown — and we surface the rewrite in the description so
// the user sees the lossy translation in the ActionConfirmSheet diff.
type HookEvent = 'PreToolUse' | 'PostToolUse' | 'Stop' | 'Notification';

const HOOK_EVENT_MAP: Record<string, HookEvent> = {
  PreSubmit:          'PreToolUse',
  PostSubmit:         'PostToolUse',
  ContextCompact:     'PreToolUse',
  PermissionDecision: 'PreToolUse',
  SubagentReturn:     'PostToolUse',
};

function resolveHookEvent(yamlEvent: string): { event: HookEvent; rewritten: boolean } {
  const mapped = HOOK_EVENT_MAP[yamlEvent];
  if (mapped) return { event: mapped, rewritten: mapped !== yamlEvent };
  return { event: 'PreToolUse', rewritten: yamlEvent !== 'PreToolUse' };
}

// `dry_run: false` here is harmless — ActionConfirmSheet overrides it on both
// the preview spread (dry_run: true) and the apply spread (dry_run: false).
// The helper sets a value so the typed payload is structurally complete.
export function primitiveToActionRequest(p: CharterPrimitive): ActionRequest | null {
  const tpl = (p.action.payload_template ?? {}) as Record<string, unknown>;
  const str = (k: string, fallback = ''): string => {
    const v = tpl[k];
    return typeof v === 'string' ? v : fallback;
  };
  const desc = p.description || p.title;

  switch (p.action.kind) {
    case 'create-skill':
      return {
        kind: 'skill',
        payload: {
          dry_run: false,
          pattern_id: p.id,
          name: str('name', p.id),
          description: desc,
          content: str('body'),
        },
      };
    case 'add-hook': {
      const yamlEvent = str('event', 'PreSubmit');
      const { event, rewritten } = resolveHookEvent(yamlEvent);
      const description = rewritten
        ? `${desc} [event rewritten: ${yamlEvent} → ${event}]`
        : desc;
      return {
        kind: 'hook',
        payload: {
          dry_run: false,
          pattern_id: p.id,
          event,
          matcher: str('name', p.id),
          command: str('script'),
          description,
        },
      };
    }
    case 'create-agent':
      return {
        kind: 'agent',
        payload: {
          dry_run: false,
          pattern_id: p.id,
          name: str('name', p.id),
          description: desc,
          tools: [],
          system_prompt: str('body'),
        },
      };
    case 'enrich-memory':
      return {
        kind: 'memory',
        payload: {
          dry_run: false,
          pattern_id: p.id,
          type: 'feedback',
          name: str('name', p.id),
          description: desc,
          content: str('body'),
        },
      };
    case 'append-claude-md':
      return {
        kind: 'claude_md',
        payload: {
          dry_run: false,
          pattern_id: p.id,
          scope: 'project',
          section: str('section', p.title),
          content: str('body'),
        },
      };
    case 'create-command':
      return {
        kind: 'command',
        payload: {
          dry_run: false,
          pattern_id: p.id,
          name: str('name', p.id),
          prompt: str('body'),
        },
      };
    default:
      return null;
  }
}
