import { createFileRoute } from '@tanstack/react-router';
import { RouteStub } from '@/components/shell/RouteStub';

export const Route = createFileRoute('/onboarding')({
  component: () => (
    <RouteStub path="/onboarding" label="Onboarding" blurb="First-run welcome flow" />
  ),
});
