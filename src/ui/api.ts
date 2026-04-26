// src/ui/api.ts
import type { Session, SessionDetailResponse } from './types';

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(path);
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  return (await res.json()) as T;
}

export const api = {
  listSessions: () => getJson<{ sessions: Session[] }>('/api/sessions'),
  getSession: (id: string) => getJson<SessionDetailResponse>(`/api/sessions/${encodeURIComponent(id)}`),
};
