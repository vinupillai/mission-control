import { createFileRoute } from '@tanstack/react-router';
import { ReplayPage } from '@/components/widgets/ReplayPage';

type ReplaySearch = {
  /** tool_use_id to position the scrubber on at first paint. Used by the
   *  recent-errors drill on /tool-detail/$tool to land directly on the
   *  failing call instead of the start of the session. */
  event?: string;
};

function Component() {
  const { id } = Route.useParams();
  const { event } = Route.useSearch();
  return <ReplayPage id={id} initialEventId={event} />;
}

export const Route = createFileRoute('/replay/$id')({
  validateSearch: (s: Record<string, unknown>): ReplaySearch => ({
    event: typeof s.event === 'string' ? s.event : undefined,
  }),
  component: Component,
});
