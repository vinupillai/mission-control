import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Database } from 'lucide-react';

export function HarnessPersistenceTab() {
  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <Database className="h-5 w-5 text-muted-foreground" />
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-base font-semibold">Persistence</h2>
            <Badge variant="outline" className="text-[10px]">Component 6 · Persistence</Badge>
          </div>
          <p className="text-xs text-muted-foreground">Append-only JSONL audit · session resume coverage</p>
        </div>
      </div>
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Coming next dispatch</CardTitle>
          <CardDescription className="text-xs">d3 horizon chart — session activity per day with audit-completeness shading · stub for now</CardDescription>
        </CardHeader>
        <CardContent>
          <p className="text-xs italic text-muted-foreground">
            Persistence tab placeholder — will surface JSONL audit completeness, session-resume
            coverage, and ranked Persistence-component primitives from the doctrine YAML.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
