import { createFileRoute } from '@tanstack/react-router';
import { CostDetailPage } from '@/components/widgets/CostDetailPage';

export const Route = createFileRoute('/cost-detail')({
  component: CostDetailPage,
});
