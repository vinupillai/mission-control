import { createFileRoute } from '@tanstack/react-router';
import { ReportView } from '@/components/widgets/engineer/ReportView';

export const Route = createFileRoute('/engineer-360/$id')({
  component: ReportView,
});
