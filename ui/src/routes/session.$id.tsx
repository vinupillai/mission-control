import { createFileRoute } from '@tanstack/react-router';
import { SessionDetailPage } from '@/components/widgets/SessionDetailPage';

function Component() {
  const { id } = Route.useParams();
  return <SessionDetailPage sessionId={id} />;
}

export const Route = createFileRoute('/session/$id')({
  component: Component,
});
