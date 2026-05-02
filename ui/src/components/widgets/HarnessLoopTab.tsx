import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Repeat } from 'lucide-react';

export function HarnessLoopTab() {
  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <Repeat className="h-5 w-5 text-muted-foreground" />
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-base font-semibold">Loop</h2>
            <Badge variant="outline" className="text-[10px]">Component 1 · Agent loop</Badge>
          </div>
          <p className="text-xs text-muted-foreground">Reasoning loop health · iteration count · premature-wrap detection</p>
        </div>
      </div>
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Coming next dispatch</CardTitle>
          <CardDescription className="text-xs">d3 force-directed sequence loop with iteration markers · stub for now</CardDescription>
        </CardHeader>
        <CardContent>
          <p className="text-xs italic text-muted-foreground">
            Loop tab placeholder — will surface agent loop iteration stats, premature-wrap pattern detection,
            and ranked Loop-component primitives from the doctrine YAML.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
