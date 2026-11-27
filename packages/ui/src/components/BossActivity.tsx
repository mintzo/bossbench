import React, { useMemo, useState } from 'react';
import type { ProjectView } from '../../../contracts/src/index';
import { DEFAULT_BOSS_THREAD } from '../../../domain/src/boss-context';
import { projectFeed, relativeTime } from '../operations';
import { executionIcons, executionLabels } from './BossExecution';
import { Icon, type IconName } from './primitives';

interface FeedRow { key: string; at: string; label: string; detail?: string; icon: IconName; tone: string; taskIds: string[]; conversationId?: string }
export function bossActivity(project: ProjectView): FeedRow[] {
  const rows: FeedRow[] = projectFeed([project]).map(event => ({
    key: event.task.id + '/' + event.id, at: event.at, label: event.label, detail: event.detail, icon: event.icon, tone: event.tone, taskIds: [event.task.id],
  }));
  const keys = new Set(rows.map(row => row.key));
  for (const task of project.tasks) {
    for (const entry of task.history) {
      const key = task.id + '/' + entry.id;
      if (!keys.has(key)) rows.push({ key, at: entry.at, label: entry.message, icon: 'activity', tone: 'slate', taskIds: [task.id] });
    }
  }
  const chat = project.conversation;
  const turns = new Map(chat?.turns.map(turn => [turn.id, turn.conversationId ?? DEFAULT_BOSS_THREAD]));
  for (const event of chat?.activity ?? []) {
    rows.push({ key: 'boss/' + event.id, at: event.finishedAt || event.startedAt,
      label: event.label, detail: [executionLabels[event.status], event.detail].filter(Boolean).join(' · '),
      icon: executionIcons[event.status], tone: event.status === 'failed' ? 'red' : event.status === 'awaiting-approval' ? 'amber' : event.status === 'succeeded' ? 'green' : 'blue',
      taskIds: event.taskIds, conversationId: turns.get(event.turnId) });
  }
  return rows.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

export function BossActivity({ project, connected, now, onOpenTask, onOpenTaskThread, onSelectConversation }: {
  project: ProjectView; connected: boolean; now: number; onOpenTaskThread?: (id: string) => void; onOpenTask: (taskId: string) => void; onSelectConversation: (id: string) => void;
}) {
  const rows = useMemo(() => bossActivity(project), [project]);
  const [count, setCount] = useState(40);
  return <section className="boss-scroll boss-activity" aria-label="Project activity">
    <header><h3>Project activity</h3><span className="boss-live" data-connected={connected}><i/>{connected ? 'Live' : 'Reconnecting'}</span></header>
    {!rows.length && <div className="boss-empty-state"><Icon name="activity" size={24}/><h4>No project activity yet</h4><p>Boss actions and worker updates will appear here.</p></div>}
    <ol>{rows.slice(0, count).map(row => <li key={row.key} data-tone={row.tone}>
      <span className="boss-feed-mark"><Icon name={row.icon} size={13}/></span><div>
        <div className="boss-feed-title"><strong>{row.label}</strong><time dateTime={row.at} title={new Date(row.at).toLocaleString()}>{relativeTime(row.at, now)}</time></div>
        {row.detail && <p>{row.detail}</p>}
        <div className="boss-feed-links">{row.taskIds.map(id => { const task = project.tasks.find(item => item.id === id);
          return task ? <button key={id} title={id} onClick={() => onOpenTask(id)}><Icon name="grid" size={11}/>{task.title}</button> :
            <span key={id}>{project.archives?.find(item => item.id === id)?.title ?? id}</span>;
        })}
        {!row.conversationId && onOpenTaskThread && row.taskIds.length === 1 && <button onClick={() => onOpenTaskThread(row.taskIds[0])}><Icon name="chat" size={11}/>Ask Boss</button>}
        {row.conversationId && <button onClick={() => onSelectConversation(row.conversationId!)}><Icon name="chat" size={11}/>Conversation</button>}</div>
      </div>
    </li>)}</ol>
    {count < rows.length && <button className="text-button" onClick={() => setCount(value => value + 40)}>Show older activity</button>}
  </section>;
}
