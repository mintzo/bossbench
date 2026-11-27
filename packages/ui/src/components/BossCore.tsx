import React from 'react';
import type { BossConversation, ProjectView } from '../../../contracts/src/index';
import { DEFAULT_BOSS_THREAD } from '../../../domain/src/boss-context';
import { needsAttention } from '../model';

export const bossStateLabels = {
  online: 'Online', thinking: 'Thinking', executing: 'Executing',
  'needs-you': 'Needs you', completed: 'Completed', blocked: 'Blocked',
} as const;
export type BossCoreStatus = keyof typeof bossStateLabels;

export function conversationState(conversation?: BossConversation, conversationId?: string) {
  const turns = (conversation?.turns || []).filter(turn => !conversationId || (turn.conversationId ?? DEFAULT_BOSS_THREAD) === conversationId);
  const active = turns.find(turn => turn.status === 'queued' || turn.status === 'running');
  const latest = turns.at(-1);
  return { active, latest, retryable: !active && latest && ['failed', 'interrupted'].includes(latest.status) ? latest : undefined };
}

export function bossCoreState(project: ProjectView, conversationId?: string, unavailable = false): BossCoreStatus {
  const chat = project.conversation;
  const turns = new Set(chat?.turns.filter(turn => !conversationId || (turn.conversationId ?? DEFAULT_BOSS_THREAD) === conversationId).map(turn => turn.id));
  const activities = chat?.activity?.filter(event => turns.has(event.turnId)) ?? [];
  if (activities.some(event => event.status === 'awaiting-approval')) return 'needs-you';
  if (activities.some(event => event.status === 'running')) return 'executing';
  const { active, latest } = conversationState(chat, conversationId);
  if (active) return 'thinking';
  if (unavailable || latest?.status === 'failed' || latest?.status === 'interrupted') return 'blocked';
  const scope = chat?.threads?.find(thread => thread.id === conversationId);
  if (project.tasks.some(task => (!scope?.taskId || scope.taskId === task.id) && needsAttention(task))) return 'needs-you';
  const result = activities.findLast(event => event.turnId === latest?.id && event.kind !== 'inspectContext' && event.kind !== 'providerTool');
  if (result?.status === 'failed') return 'blocked';
  return result?.status === 'succeeded' ? 'completed' : 'online';
}

export function BossCore({ state, size = 36 }: { state: BossCoreStatus; size?: number }) {
  return <span className="boss-core" data-state={state} style={{ width: size, height: size }} aria-hidden="true">
    <i className="boss-core-orbit"/><i className="boss-core-ring"/><i className="boss-core-center"/>
  </span>;
}
