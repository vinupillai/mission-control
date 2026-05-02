import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Puzzle } from 'lucide-react';

export function HarnessExtensibilityTab() {
  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <Puzzle className="h-5 w-5 text-muted-foreground" />
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-base font-semibold">Extensibility</h2>
            <Badge variant="outline" className="text-[10px]">Component 5 · Extensibility</Badge>
          </div>
          <p className="text-xs text-muted-foreground">Hooks · skills · plugins · MCP — graduated by extension cost-tier</p>
        </div>
      </div>
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Coming next dispatch</CardTitle>
          <CardDescription className="text-xs">d3 radial dendrogram — nested hooks/skills/plugins/MCP. Subsumes existing Skills + MCP tabs · stub for now</CardDescription>
        </CardHeader>
        <CardContent>
          <p className="text-xs italic text-muted-foreground">
            Extensibility tab placeholder — will subsume Skills + MCP, surfacing the extension-tier
            hierarchy with cost-tier graduation and ranked Extensibility-component primitives.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
