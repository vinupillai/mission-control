import { createFileRoute } from '@tanstack/react-router';
import { RouteStub } from '@/components/shell/RouteStub';

export const Route = createFileRoute('/settings')({
  component: () => (
    <RouteStub path="/settings" hub="system" label="Settings" blurb="Runtime, OTLP, Telegram, plugins, calibration" />
  ),
});
