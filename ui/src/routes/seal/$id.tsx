import { createFileRoute } from '@tanstack/react-router';
import { RouteStub } from '@/components/shell/RouteStub';

export const Route = createFileRoute('/seal/$id')({
  component: () => (
    <RouteStub path="/seal/$id" label="Seal" blurb="Promotion ceremony" />
  ),
});
