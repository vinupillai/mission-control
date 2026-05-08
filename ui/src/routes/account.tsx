import { createFileRoute } from '@tanstack/react-router';
import { SystemPage } from '@/components/widgets/SystemPage';

export const Route = createFileRoute('/account')({
  component: () => <SystemPage variant="account" />,
});
