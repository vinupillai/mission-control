import { createFileRoute } from '@tanstack/react-router';
import { RouteStub } from '@/components/shell/RouteStub';

type HubSearch = { tab?: string };

export const Route = createFileRoute('/harness')({
  validateSearch: (search: Record<string, unknown>): HubSearch => ({
    tab: typeof search.tab === 'string' ? search.tab : undefined,
  }),
  component: () => (
    <RouteStub path="/harness" hub="harness" label="Harness" blurb="Pillar 2 · Engineering compounding" />
  ),
});
