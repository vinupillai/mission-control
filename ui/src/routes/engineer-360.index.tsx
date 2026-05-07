import { createFileRoute } from '@tanstack/react-router';
import { Engineer360Hub } from '@/components/widgets/engineer/Engineer360Hub';

export const Route = createFileRoute('/engineer-360/')({
  component: Engineer360Hub,
});
