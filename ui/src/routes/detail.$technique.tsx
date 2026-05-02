import { createFileRoute } from '@tanstack/react-router';
import { RouteStub } from '@/components/shell/RouteStub';

export const Route = createFileRoute('/detail/$technique')({
  component: () => (
    <RouteStub path="/detail/$technique" label="Technique detail" blurb="Per-prescription drill + POP-gate trajectory" />
  ),
});
