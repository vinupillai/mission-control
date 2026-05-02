import { useState, type ReactNode } from 'react';
import { Button, type ButtonProps } from '@/components/ui/button';
import { ActionConfirmSheet } from '@/components/widgets/ActionConfirmSheet';
import type { ActionKind, ActionRequest, ActionResponse } from '@/lib/api';

/**
 * Drop-in apply button. Pattern detectors (Wave 2+) wrap this around a
 * pre-built ActionRequest so the user can preview + apply with one
 * click. The sheet handles the dry-run → confirm → write transitions.
 *
 * Example usage:
 *   <ActionButton
 *     label="Save as skill"
 *     kind="skill"
 *     action={{ kind: 'skill', payload: { ... } }}
 *   />
 */

type Props = {
  label: string;
  kind: ActionKind;
  action: ActionRequest;
  icon?: ReactNode;
  variant?: ButtonProps['variant'];
  size?: ButtonProps['size'];
  className?: string;
  onApplied?: (result: ActionResponse) => void;
};

export function ActionButton({
  label, kind, action, icon, variant = 'outline', size = 'sm', className,
  onApplied,
}: Props) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant={variant}
        size={size}
        className={className}
        onClick={() => setOpen(true)}
      >
        {icon}
        {label}
      </Button>
      <ActionConfirmSheet
        open={open}
        onOpenChange={setOpen}
        action={action}
        kind={kind}
        onApplied={onApplied}
      />
    </>
  );
}
