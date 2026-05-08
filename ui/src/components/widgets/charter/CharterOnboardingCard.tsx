import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { AlertTriangle, RefreshCw } from 'lucide-react';

/**
 * Recovery affordance for the rare case where the charter loader returns
 * zero primitives. With defaults shipped in `config/charter/`, this state
 * should be unreachable in normal use — it indicates a broken install,
 * a corrupt file, or the server can't read the default YAML.
 *
 * Per `feedback_zero_config_in_ui_customization`: the user should NEVER
 * be asked to edit a file, paste a YAML snippet, or know about
 * filesystem paths. The previous version of this card was the worst
 * offender — three "Copy YAML" buttons + copy that explained where the
 * file lives. Removed entirely.
 *
 * The "Reload" button hits the API to clear the charter cache and
 * re-read the YAML from disk. If the issue is genuinely a missing
 * default file, this won't fix it (the install is broken), but it
 * recovers gracefully from transient issues like the file being mid-
 * write or the server having stale state.
 */
export function CharterOnboardingCard() {
  const qc = useQueryClient();
  const [reloading, setReloading] = useState(false);

  const onReload = async () => {
    setReloading(true);
    try {
      await qc.invalidateQueries({ queryKey: ['harness-charter'] });
      toast.success('Reloaded charter');
    } catch (e) {
      toast.error(`Reload failed: ${(e as Error).message}`);
    } finally {
      setReloading(false);
    }
  };

  return (
    <Card className="border-chart-1/40 bg-chart-1/[0.04]">
      <CardHeader className="pb-3">
        <div className="flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 text-chart-1" aria-hidden />
          <CardTitle className="text-sm">Charter couldn't load</CardTitle>
        </div>
        <CardDescription className="text-xs">
          The doctrine map didn't return any primitives. This is unusual — Mission Control
          ships with a default doctrine that should populate this view automatically.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex items-center gap-2">
        <Button size="sm" onClick={onReload} disabled={reloading}>
          {reloading ? (
            <><RefreshCw className="mr-2 h-3.5 w-3.5 animate-spin" aria-hidden />Reloading…</>
          ) : (
            <><RefreshCw className="mr-2 h-3.5 w-3.5" aria-hidden />Reload</>
          )}
        </Button>
        <p className="text-[11px] text-muted-foreground">
          If this persists, restart the Mission Control server. The default doctrine should
          load on the next request.
        </p>
      </CardContent>
    </Card>
  );
}
