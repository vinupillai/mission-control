import { createFileRoute } from '@tanstack/react-router';
import { RouteStub } from '@/components/shell/RouteStub';

type HubSearch = { tab?: string };

export const Route = createFileRoute('/context')({
  validateSearch: (search: Record<string, unknown>): HubSearch => ({
    tab: typeof search.tab === 'string' ? search.tab : undefined,
  }),
  component: () => (
    <RouteStub path="/context" hub="context" label="Context" blurb="Pillar 1 · Context management" />
  ),
});
