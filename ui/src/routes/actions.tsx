import { createFileRoute } from '@tanstack/react-router';
import { ActionsAuditLog } from '@/components/widgets/ActionsAuditLog';

export const Route = createFileRoute('/actions')({
  component: ActionsAuditLog,
});
