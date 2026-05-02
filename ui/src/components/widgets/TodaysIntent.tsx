import { useState, useEffect } from 'react';
import { Pin } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { usePreference } from '@/lib/preferences';

/** Single editable line — "what am I trying to do today". Persists via prefs. */
export function TodaysIntent() {
  const [today, setToday] = usePreference('today');
  const [draft, setDraft] = useState(today.intent);

  // Push prefs only when user pauses typing.
  useEffect(() => {
    if (draft === today.intent) return;
    const id = window.setTimeout(() => setToday({ intent: draft }), 400);
    return () => window.clearTimeout(id);
  }, [draft, today.intent, setToday]);

  return (
    <Card>
      <CardContent className="flex items-center gap-3 p-4">
        <Pin className="h-3.5 w-3.5 text-chart-1 shrink-0" />
        <Input
          value={draft}
          onChange={(e) => setDraft(e.target.value.slice(0, 240))}
          placeholder="What are you trying to do today?"
          className="border-0 bg-transparent px-0 shadow-none focus-visible:ring-0"
        />
        <span className="num text-[10px] text-muted-foreground tabular-nums">
          {draft.length}/240
        </span>
      </CardContent>
    </Card>
  );
}
