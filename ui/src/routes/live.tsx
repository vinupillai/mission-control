import { createFileRoute } from '@tanstack/react-router';
import { RouteStub } from '@/components/shell/RouteStub';

type HubSearch = { tab?: string };

export const Route = createFileRoute('/live')({
  validateSearch: (search: Record<string, unknown>): HubSearch => ({
    tab: typeof search.tab === 'string' ? search.tab : undefined,
  }),
  component: () => (
    <RouteStub path="/live" hub="live" label="Live" blurb="Real-time operating mode" />
  ),
});
