import { api } from '../api';
import { usePoll } from './ui';
import type { ActiveTask, RecentTask } from './AgentActivity';

export type NexusStatus = {
  target: number;
  stats: { qualifiedToday: number; researchedToday: number; totals: Record<string, number> };
  activeTasks: ActiveTask[];
  recentTasks: RecentTask[];
  pendingApprovals: number;
  integrations: { key: string; name: string; state: string; phase: number }[];
};

/** Live status for the assistant: connection, running agent tasks, approvals, today's numbers. */
export function useNexusStatus() {
  const s = usePoll(() => api.get<NexusStatus>('/api/dashboard'), 5000);
  const claude = s.data ? s.data.integrations.filter((i) => i.key === 'claude-code' || i.key === 'anthropic-api').some((i) => i.state === 'connected') : null;
  return { ...s, claude };
}
