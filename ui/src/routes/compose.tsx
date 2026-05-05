import { createFileRoute } from '@tanstack/react-router';
import { ComposePage } from '@/components/widgets/ComposePage';

export const Route = createFileRoute('/compose')({
  component: ComposePage,
});
