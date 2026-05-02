import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Brain } from 'lucide-react';

export function HarnessContextTab() {
  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <Brain className="h-5 w-5 text-muted-foreground" />
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-base font-semibold">Context</h2>
            <Badge variant="outline" className="text-[10px]">Component 4 · Context management</Badge>
          </div>
          <p className="text-xs text-muted-foreground">Token budget · context anxiety · reset vs compaction</p>
        </div>
      </div>
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Coming next dispatch</CardTitle>
          <CardDescription className="text-xs">d3 area chart — token consumption per session, banded by category, with reset markers — also see /context for deep ops · stub for now</CardDescription>
        </CardHeader>
        <CardContent>
          <p className="text-xs italic text-muted-foreground">
            Context tab placeholder — will surface token-budget banding, context anxiety markers,
            and ranked Context-component primitives from the doctrine YAML.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
