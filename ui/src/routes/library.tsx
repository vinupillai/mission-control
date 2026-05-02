import { createFileRoute } from '@tanstack/react-router';
import { RouteStub } from '@/components/shell/RouteStub';

type HubSearch = { tab?: string; group?: string };

export const Route = createFileRoute('/library')({
  validateSearch: (search: Record<string, unknown>): HubSearch => ({
    tab: typeof search.tab === 'string' ? search.tab : undefined,
    group: typeof search.group === 'string' ? search.group : undefined,
  }),
  component: () => (
    <RouteStub path="/library" hub="library" label="Library" blurb="The longitudinal record" />
  ),
});
