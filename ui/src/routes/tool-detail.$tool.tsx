import { createFileRoute, useParams } from '@tanstack/react-router';
import { ToolDetailPage } from '@/components/widgets/ToolDetailPage';

function Component() {
  const { tool } = useParams({ from: '/tool-detail/$tool' });
  return <ToolDetailPage toolName={tool} />;
}

export const Route = createFileRoute('/tool-detail/$tool')({
  component: Component,
});
