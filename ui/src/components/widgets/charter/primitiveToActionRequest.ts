import type { ActionRequest, CharterPrimitive } from '@/lib/api';

// TODO(charter-yaml): align YAML event names with Claude Code's actual hook events.
// Today the YAML uses aspirational events (PreSubmit, ContextCompact, etc.) that
// don't map 1:1 to the actions API. We translate best-effort and default to
// PreToolUse where unknown.
const HOOK_EVENT_MAP: Record<string, 'PreToolUse' | 'PostToolUse' | 'Stop' | 'Notification'> = {
  PreSubmit:          'PreToolUse',
  PostSubmit:         'PostToolUse',
  ContextCompact:     'PreToolUse',
  PermissionDecision: 'PreToolUse',
  SubagentReturn:     'PostToolUse',
};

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
      return {
        kind: 'hook',
        payload: {
          dry_run: false,
          pattern_id: p.id,
          event: HOOK_EVENT_MAP[yamlEvent] ?? 'PreToolUse',
          matcher: str('name', p.id),
          command: str('script'),
          description: desc,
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
