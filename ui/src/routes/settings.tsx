import { createFileRoute } from '@tanstack/react-router';
import { SystemPage } from '@/components/widgets/SystemPage';

export const Route = createFileRoute('/settings')({
  component: () => <SystemPage variant="settings" />,
});
