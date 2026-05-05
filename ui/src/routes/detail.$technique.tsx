import { createFileRoute, useParams } from '@tanstack/react-router';
import { TechniqueDetailPage } from '@/components/widgets/TechniqueDetailPage';

function Component() {
  const { technique } = useParams({ from: '/detail/$technique' });
  return <TechniqueDetailPage slug={technique} />;
}

export const Route = createFileRoute('/detail/$technique')({
  component: Component,
});
