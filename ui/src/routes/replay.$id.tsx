import { createFileRoute } from '@tanstack/react-router';
import { ReplayPage } from '@/components/widgets/ReplayPage';

function Component() {
  const { id } = Route.useParams();
  return <ReplayPage id={id} />;
}

export const Route = createFileRoute('/replay/$id')({
  component: Component,
});
