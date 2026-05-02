import { createFileRoute } from '@tanstack/react-router';
import { PatternDetailPage } from '@/components/widgets/PatternDetailPage';
import type { ActionKind, PatternRange } from '@/lib/api';

const RANGES: PatternRange[] = ['7d', '30d', 'all'];
const GROUPS: ActionKind[] = ['hook', 'skill', 'memory', 'claude_md', 'command', 'agent'];

type PatternDetailSearch = {
  range?: PatternRange;
  instance?: string;
  group?: ActionKind;
};

function Component() {
  const { id } = Route.useParams();
  const { range, instance, group } = Route.useSearch();
  return <PatternDetailPage id={id} range={range} instance={instance} group={group} />;
}

export const Route = createFileRoute('/patterns/$id')({
  validateSearch: (s: Record<string, unknown>): PatternDetailSearch => ({
    range: RANGES.includes(s.range as PatternRange) ? (s.range as PatternRange) : undefined,
    instance: typeof s.instance === 'string' ? s.instance : undefined,
    group: GROUPS.includes(s.group as ActionKind) ? (s.group as ActionKind) : undefined,
  }),
  component: Component,
});
