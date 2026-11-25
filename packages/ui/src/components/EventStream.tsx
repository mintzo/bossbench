import React, { useState } from 'react';
import type { ProjectView } from '../../../contracts/src/index';
import { heartbeatMissing, isWorking, relativeTime, type FeedEvent } from '../operations';
import { LiveFeedList } from './LiveFeedList';
import type { OpenProjectTask } from './Operations';
import { Icon } from './primitives';
import './event-stream.css';

export const activityPanelId = 'live-activity-panel';

const filters = [
  { id: 'all', label: 'All' },
  { id: 'active', label: 'Active' },
  { id: 'errors', label: 'Errors' },
  { id: 'decisions', label: 'Decisions' },
  { id: 'completions', label: 'Completions' },
] as const;
type Filter = typeof filters[number]['id'];
const pageSize = 18;

const emptyMessages: Record<Filter, string> = {
  all: 'Events appear here as tasks start, finish, or ask for input.',
  active: 'No current operations to show.',
  errors: 'No errors recorded.',
  decisions: 'No decisions recorded.',
  completions: 'No completions recorded.',
};

interface Props {
  projects: ProjectView[];
  events: FeedEvent[];
  connected: boolean;
  now: number;
  onOpen: OpenProjectTask;
  workspace?: boolean;
  hidden?: boolean;
}

export function LiveFeed({ projects, events, connected, now, onOpen, workspace = false, hidden = false }: Props) {
  const [filter, setFilter] = useState<Filter>('all');
  const [limit, setLimit] = useState(pageSize);
  let active = false;
  let stalled = false;
  let lastEvent = events[0]?.at;
  for (const project of projects) for (const task of project.tasks) {
    const activity = project.taskActivity?.[task.id];
    if (activity?.lastEventAt && (!lastEvent || Date.parse(activity.lastEventAt) > Date.parse(lastEvent))) lastEvent = activity.lastEventAt;
    if (!connected || !isWorking(task)) continue;
    if (heartbeatMissing(activity, now)) stalled = true;
    else active = true;
  }
  const filtered = filter === 'all' ? events : events.filter(event => {
    if (event.category !== filter) return false;
    return filter !== 'active' || connected && !heartbeatMissing(event.project.taskActivity?.[event.task.id], now);
  });

  return <aside id={activityPanelId} className="live-feed" aria-label="Live activity" hidden={hidden}>
    <header className="feed-header">
      <div className="feed-heading">
        <span className="feed-heading-mark"><Icon name="activity" size={18}/></span>
        <h2>Event stream</h2>
      </div>
      <span className="feed-connection" data-connected={connected}><span className={`status-dot ${connected ? 'green' : 'amber'}`}/>{connected ? 'Connected' : 'Reconnecting'}</span>
    </header>
    <div className="feed-summary">
      <span className="feed-worker" data-active={active}>
        <span className={active ? 'working-dot' : `status-dot ${stalled ? 'amber' : 'slate'}`}/>
        {active ? 'Worker active' : stalled ? 'Heartbeat missing' : connected ? 'No active workers' : 'Worker status unavailable'}
      </span>
      {lastEvent && <span className="feed-last">Last event <time dateTime={lastEvent} title={new Date(lastEvent).toLocaleString()}>{relativeTime(lastEvent, now)}</time></span>}
    </div>
    <div className="feed-filters" role="group" aria-label="Filter events">
      {filters.map(({ id, label }) => <button key={id} type="button" aria-pressed={filter === id} onClick={() => {
        if (filter === id) return;
        setFilter(id);
        setLimit(pageSize);
      }}>{label}</button>)}
    </div>
    <LiveFeedList events={filtered.slice(0, limit)} filter={filter} connected={connected && !hidden} workspace={workspace} now={now} onOpen={onOpen}/>
    {!filtered.length && <p className="feed-empty" role="status">{filter === 'active' && !connected ? 'Waiting for the workspace connection.' : emptyMessages[filter]}</p>}
    {filtered.length > limit && <footer className="feed-footer">
      <button type="button" onClick={() => setLimit(current => current + pageSize)}>Show older events <Icon name="clock" size={13}/></button>
    </footer>}
  </aside>;
}
