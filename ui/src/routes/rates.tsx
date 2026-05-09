import { createFileRoute } from '@tanstack/react-router';
import { RatesPage } from '@/components/widgets/RatesPage';

export const Route = createFileRoute('/rates')({
  component: () => <RatesPage />,
});
