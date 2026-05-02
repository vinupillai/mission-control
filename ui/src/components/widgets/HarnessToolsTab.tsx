import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Wrench } from 'lucide-react';

export function HarnessToolsTab() {
  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <Wrench className="h-5 w-5 text-muted-foreground" />
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-base font-semibold">Tools</h2>
            <Badge variant="outline" className="text-[10px]">Component 2 · Tools</Badge>
          </div>
          <p className="text-xs text-muted-foreground">Tool execution surface · application legibility · invariant enforcement</p>
        </div>
      </div>
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Coming next dispatch</CardTitle>
          <CardDescription className="text-xs">d3 dot-density plot — tool calls scatter by tool × time, sized by token cost · stub for now</CardDescription>
        </CardHeader>
        <CardContent>
          <p className="text-xs italic text-muted-foreground">
            Tools tab placeholder — will surface tool-call dot density, invariant breach signals,
            and ranked Tools-component primitives from the doctrine YAML.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
