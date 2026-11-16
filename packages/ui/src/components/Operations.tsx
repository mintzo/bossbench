import React from 'react';
import type { ProjectView, ProviderId, ProviderStatus } from '../../../contracts/src/index';
import { canComplete, isTicketComplete, isWaiting, needsAttention, providerNames, taskStatus } from '../model';
import { currentAction, heartbeatMissing, isWorking, taskConfiguration, type FeedEvent } from '../operations';
import { AgentIcon } from './AgentIcon';
import { Icon, type IconName } from './primitives';

export type OpenProjectTask = (projectId: string, taskId: string, activity?: boolean) => void;

export function relativeTime(at: string, now: number): string {
  const seconds = Math.max(0, Math.floor((now - Date.parse(at)) / 1000));
  if (seconds < 5) return 'Just now';
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h ago`;
  return `${Math.floor(minutes / 1440)}d ago`;
}

interface OperationProps {
  projects: ProjectView[];
  events: FeedEvent[];
  connected: boolean;
  now: number;
  onOpen: OpenProjectTask;
}

function projectWork(projects: ProjectView[]) {
  return projects.flatMap(project => project.tasks.map(task => ({ project, task, activity: project.taskActivity?.[task.id] })));
}

export function OperationsBar({ projects, events, connected, now, onOpen }: OperationProps) {
  const work = projectWork(projects);
  const latest = events[0];
  const metrics: { label: string; count: number; tone: string; icon: IconName }[] = [
    { label: 'Working', count: work.filter(({ task, activity }) => isWorking(task) && !heartbeatMissing(activity, now)).length, tone: 'blue', icon: 'activity' },
    { label: 'Needs attention', count: work.filter(({ task, activity }) => needsAttention(task) || isWorking(task) && heartbeatMissing(activity, now)).length, tone: 'amber', icon: 'alert' },
    { label: 'Ready for review', count: work.filter(({ task }) => canComplete(task)).length, tone: 'violet', icon: 'spark' },
    { label: 'Tickets done', count: work.filter(({ task }) => isTicketComplete(task)).length, tone: 'green', icon: 'check' },
  ];
  return <section className="operations-bar" aria-labelledby="operations-title">
    <div className="operations-header">
      <span className="operation-mark"><Icon name="activity" size={23}/></span>
      <h2 id="operations-title">Workspace activity</h2>
      <span className={`connection-pill ${connected ? 'green' : 'amber'}`}><span className={`status-dot ${connected ? 'green' : 'amber'}`}/>{connected ? 'Connected' : 'Reconnecting'}</span>
      {latest && <button className="operation-latest" onClick={() => onOpen(latest.project.id, latest.task.id, true)}>
        <span>Latest</span><strong>{latest.label}</strong><time dateTime={latest.at}>{relativeTime(latest.at, now)}</time>
      </button>}
    </div>
    <div className="operation-metrics">{metrics.map(metric => <div className="operation-metric" key={metric.label}>
      <span className={`signal-icon ${metric.tone}`}><Icon name={metric.icon} size={16}/></span>
      <span>{metric.label}</span><b>{metric.count}</b>
    </div>)}</div>
  </section>;
}

export function LiveFeed({ events, connected, now, onOpen, workspace = false }: Omit<OperationProps, 'projects'> & { workspace?: boolean }) {
  return <aside className="live-feed" aria-labelledby="feed-title">
    <header className="feed-header">
      <div><Icon name="activity" size={19}/><h2 id="feed-title">Live activity</h2></div>
      <span className={`connection-pill ${connected ? 'green' : 'amber'}`}><span className={`status-dot ${connected ? 'green' : 'amber'}`}/>{connected ? 'Live' : 'Offline'}</span>
    </header>
    <p className="feed-scope">{workspace ? 'Across your workspace' : 'This project'}</p>
    {events.length > 0 ? <ol className="feed-list">{events.slice(0, 12).map(event => <li key={`${event.project.id}/${event.task.id}/${event.id}`}>
      <button className="feed-event" onClick={() => onOpen(event.project.id, event.task.id, true)}>
        <span className={`signal-icon ${event.tone}`}><Icon name={event.icon} size={15}/></span>
        <span className="feed-copy"><strong>{event.label}</strong><span title={event.task.title}>{workspace ? `${event.project.name} · ` : ''}{event.task.title}</span>
          {event.detail && <code title={event.detail}>{event.detail}</code>}
        </span>
        <time dateTime={event.at} title={new Date(event.at).toLocaleString()}>{relativeTime(event.at, now)}</time>
      </button>
    </li>)}</ol> : <p className="feed-empty">Activity will appear here as tasks run, finish, or need your input.</p>}
  </aside>;
}

export function NowView({ projects, providers, now, onOpen }: Pick<OperationProps, 'projects' | 'now' | 'onOpen'> & { providers: ProviderStatus[] }) {
  const work = projectWork(projects);
  const working = work.filter(({ task }) => isWorking(task));
  const waiting = work.filter(({ task, project }) => !needsAttention(task) && task.stage !== 'cancelled' && isWaiting(task, project.tasks));
  const blocked = work.filter(({ task }) => needsAttention(task));
  const byProvider = (items: typeof work, provider: ProviderId) => items.filter(({ task, project }) => taskConfiguration(task, project).provider === provider);
  const activeProviders = providers.map(provider => ({
    provider, active: byProvider(working, provider.id), pending: byProvider(waiting, provider.id), attention: byProvider(blocked, provider.id),
  })).sort((a, b) => Number(!!(b.active.length || b.attention.length)) - Number(!!(a.active.length || a.attention.length)));
  const busyProviders = activeProviders.filter(({ active }) => active.some(({ activity }) => !heartbeatMissing(activity, now))).length;
  return <section className="now-view" aria-labelledby="now-title">
    <div className="board-toolbar"><h1 id="now-title">Agents</h1><span>{busyProviders} of {providers.length} working</span></div>
    <div className="now-agents">{activeProviders.map(({ provider, active, pending, attention }) => {
      const jobs = [...active, ...attention, ...pending];
      const healthy = active.some(({ activity }) => !heartbeatMissing(activity, now));
      return <article key={provider.id} className="now-agent">
        <header>
          <span className="now-agent-icon"><AgentIcon provider={provider.id}/></span>
          <h2>{providerNames[provider.id]}</h2>
          <span className={`connection-pill ${healthy ? 'blue' : attention.length || active.length ? 'amber' : 'slate'}`}>
            {healthy ? 'Working' : attention.length || active.length ? 'Needs attention' : pending.length ? 'Waiting' : provider.ready ? 'Idle' : 'Unavailable'}
          </span>
        </header>
        {jobs.length > 0 ? <ul>{jobs.map(({ project, task, activity }) => <li key={`${project.id}/${task.id}`}>
          <button onClick={() => onOpen(project.id, task.id, isWorking(task))}>
            {(needsAttention(task) || isWorking(task) && heartbeatMissing(activity, now)) && <span className="signal-icon amber"><Icon name="alert" size={14}/></span>}
            <span className="now-job"><strong>{task.title}</strong><small>{project.name} · {isWorking(task) ? heartbeatMissing(activity, now) ? 'Possibly stalled' : currentAction(task, activity).label : taskStatus(task)}</small>
              {!isWorking(task) && task.waitingReason && <small>{task.waitingReason}</small>}
            </span><Icon name="chevron" size={15}/>
          </button>
        </li>)}</ul> : <p>{provider.ready ? 'Available for a task' : 'Check the provider connection in Settings'}</p>}
      </article>;
    })}</div>
  </section>;
}
