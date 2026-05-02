import { createFileRoute } from '@tanstack/react-router';
import { RouteStub } from '@/components/shell/RouteStub';

export const Route = createFileRoute('/e-stop')({
  component: () => (
    <RouteStub path="/e-stop" label="Emergency stop" blurb="Wax-coloured danger-zone confirmation" />
  ),
});
