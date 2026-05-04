/**
 * AppShell-scope mount for the cockpit Fix sheet. Lives outside any alert
 * component, so its lifecycle is independent of AlertCard / FlyinCard
 * churn. Reads sheet state from the global store.
 */

import { CockpitFixSheet } from '@/components/widgets/CockpitFixSheet';
import { closeFixSheet, useFixSheetState } from '@/lib/fix-sheet-store';

export function GlobalFixSheet() {
  const { open, alert, sessionId } = useFixSheetState();
  return (
    <CockpitFixSheet
      open={open && !!alert && !!sessionId}
      onOpenChange={(next) => { if (!next) closeFixSheet(); }}
      alert={alert}
      sessionId={sessionId ?? ''}
    />
  );
}
