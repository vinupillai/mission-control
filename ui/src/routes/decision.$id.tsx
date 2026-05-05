import { createFileRoute, useParams } from '@tanstack/react-router';
import { DecisionDetailPage } from '@/components/widgets/DecisionDetailPage';

function Component() {
  const { id } = useParams({ from: '/decision/$id' });
  const numericId = Number(id);
  if (!Number.isFinite(numericId)) {
    return <div className="p-6 text-sm text-muted-foreground">Invalid decision id.</div>;
  }
  return <DecisionDetailPage decisionId={numericId} />;
}

export const Route = createFileRoute('/decision/$id')({
  component: Component,
});
