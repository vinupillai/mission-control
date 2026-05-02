import { createFileRoute } from '@tanstack/react-router';
import { RouteStub } from '@/components/shell/RouteStub';

export const Route = createFileRoute('/tool-detail/$tool')({
  component: () => (
    <RouteStub path="/tool-detail/$tool" label="Tool detail" blurb="p50 / p95 / p99 distributions + retry semantics" />
  ),
});
