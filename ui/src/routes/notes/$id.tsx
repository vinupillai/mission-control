import { createFileRoute, useParams } from '@tanstack/react-router';
import { NotePage } from '@/components/widgets/NotePage';

function Component() {
  const { id } = useParams({ from: '/notes/$id' });
  return <NotePage noteId={id} />;
}

export const Route = createFileRoute('/notes/$id')({
  component: Component,
});
