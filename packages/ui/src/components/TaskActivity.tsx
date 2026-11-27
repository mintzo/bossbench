import React, { useEffect, useRef, useState } from 'react';
import type { CheckResult, Task, TaskActivity } from '../../../contracts/src/index';
import { hasRunningTickets, providerNames, taskStatus } from '../model';
import { heartbeatMissing } from '../operations';
import { groupTaskEvents, implementationRetries, readableEvent, runRoles, runStatuses, taskTimeline, type TimelineEvent } from '../task-timeline';
import { UsageRoleIcon, roleColor } from './UsageRole';
import './task-activity.css';

export function elapsedActivity(at: string, now: number): string {
  const seconds = Math.max(0, Math.floor((now - Date.parse(at)) / 1000));
  return seconds < 60 ? `${seconds}s` : seconds < 3600 ? `${Math.floor(seconds / 60)}m ${seconds % 60}s` : `${Math.floor(seconds / 3600)}h ${Math.floor(seconds % 3600 / 60)}m`;
}

export function activityStatus(task: Task, tasks: readonly Task[] = []): { label: string; running: boolean; note?: string } {
  if (task.stage === 'cancelled') return { label: task.execution === 'running' ? 'Stopping' : 'Cancelled', running: false };
  if (task.intervention) return { label: taskStatus(task), running: false };
  if (hasRunningTickets(task, tasks)) return { label: 'Working', running: false, note: 'Tickets are working. Open a ticket to see its live activity.' };
  if (task.execution === 'queued' || task.execution === 'waiting') return { label: task.execution === 'queued' ? 'Queued' : 'Waiting', running: false, note: task.waitingReason || 'Waiting for prerequisites or an available slot.' };
  if (task.execution === 'running') return { label: 'Running', running: true };
  return { label: taskStatus(task), running: false };
}

export function ActivityContents({ task, tasks = [], activity }: { task: Task; tasks?: readonly Task[]; activity?: TaskActivity }) {
  const [now, setNow] = useState(Date.now);
  const state = activityStatus(task, tasks);
  const lastAt = activity?.lastEventAt;
  useEffect(() => {
    if (!state.running && !lastAt) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [state.running, lastAt]);
  const active = state.running ? (activity?.entries ?? []).filter(entry => entry.status === 'running').slice().reverse() : [];
  const stale = state.running && heartbeatMissing(activity, now);
  const quiet = state.running && lastAt && now - Date.parse(lastAt) >= 30_000;
  return <section className="activity-content">
    <div className="activity-status">
      <span className={`status-dot ${state.running || hasRunningTickets(task, tasks) ? 'blue' : 'slate'}`}/>
      <strong>{stale ? 'Possibly stalled' : state.label}</strong>
      {lastAt && <span title={new Date(lastAt).toLocaleString()}>Last update {elapsedActivity(lastAt, now)} ago</span>}
    </div>
    {state.note && <p className="activity-note">{state.note}</p>}
    {active.length > 0 ? <ul className="activity-current" aria-label="Current session activity">
      {active.map(entry => {
        const label = readableEvent(entry.label, 'Agent activity');
        const detail = entry.detail && readableEvent(entry.detail, 'See the recorded activity payload.');
        const payload = [label.payload, detail && detail.payload].filter(Boolean).join('\n');
        return <li key={entry.id}>
          <div><span className="small-spinner"/><strong>{label.title}</strong><time>{elapsedActivity(entry.startedAt, now)}</time></div>
          {detail && <code>{detail.title}</code>}
          {payload && <Payload value={payload}/>}
        </li>;
      })}
    </ul> : state.running && <p className="activity-note">{task.stage === 'validation' ? 'Preparing and checking the result.' : task.stage === 'applying' ? 'Preparing or publishing accepted changes.' : 'Preparing the workspace or waiting for the next agent update.'}</p>}
    {stale ? <p className="activity-note">The runtime has missed its worker heartbeat.</p> : quiet && <p className="activity-note">No recent activity reported. The run is still marked running. Some operations are quiet while they work.</p>}
  </section>;
}

function EventTime({ at }: { at: string }) {
  return <time dateTime={at} title={at}>{new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</time>;
}

function Payload({ value }: { value: string }) {
  return <details className="activity-payload"><summary>View payload</summary><pre>{value}</pre></details>;
}

function EventRow({ event, compact }: { event: TimelineEvent; compact?: boolean }) {
  const title = compact && event.title.length > 220 ? `${event.title.slice(0, 217).trimEnd()}…` : event.title;
  const original = event.history?.message;
  const payload = original && title !== original ? original :
    event.session && (event.session.label !== title || event.session.detail !== event.detail) ? [event.session.label, event.session.detail].filter(Boolean).join('\n') : undefined;
  const status = event.run && event.status === 'Finished' ? undefined : event.status;
  return <li>
    <div className="activity-event-title"><strong>{title}</strong>
      {status && <span className="activity-event-status" data-status={status}>{status}</span>}
    </div>
    <div className="activity-event-meta"><EventTime at={event.at}/>{event.session && <span>This app session</span>}</div>
    {event.detail && <p>{event.detail}</p>}
    {payload && <Payload value={payload}/>}
  </li>;
}

function EventRows({ events }: { events: readonly TimelineEvent[] }) {
  return <ol className="activity-events">{events.map(event => <EventRow key={event.id} event={event}/>)}</ol>;
}

function Highlights({ events }: { events: readonly TimelineEvent[] }) {
  const retries = implementationRetries(events);
  const milestones = [
    ...events.filter(event => event.highlight).map(event => ({ at: event.at, id: event.id, event })),
    ...retries.map(retry => ({ at: retry.at, id: retry.id, retry })),
  ].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  return <section className="activity-history">
    <h3>Milestones</h3>
    {milestones.length ? <ol className="activity-events">
      {milestones.map(item => 'event' in item ? <EventRow key={item.id} event={item.event} compact/> :
        <li key={item.id}>
          <details className="activity-group activity-retries">
            <summary>Implementation restarted <span>{item.retry.count} attempts</span><EventTime at={item.at}/></summary>
            <EventRows events={item.retry.events}/>
          </details>
        </li>)}
    </ol> : <p className="activity-note">Milestones appear here as the task progresses.</p>}
  </section>;
}

function AllEvents({ events, selectedRunId }: { events: readonly TimelineEvent[]; selectedRunId?: string }) {
  const groups = groupTaskEvents(events);
  return <section className="activity-history">
    <h3>Task history</h3>
    <p className="activity-note">Task events and agent runs are retained. Events marked “This app session” reset when Bossbench restarts.</p>
    {groups.map(group => {
      const run = group.run;
      const config = run?.actualConfiguration ?? run?.configuration;
      const selected = run !== undefined && run.id === selectedRunId;
      return <details className="activity-group" key={group.id} data-selected={selected || undefined}
        open={selected || !run || run.status === 'running' ? true : undefined}>
        <summary data-run-start={selected && group.events.some(event => event.id === `start-${run.id}`) || undefined}>
          {run && <i className="activity-role-icon" style={{ color: roleColor(run.role) }}><UsageRoleIcon role={run.role} size={14}/></i>}
          {run ? `${runRoles[run.role]} run` : 'Task events'}
          {config && <span>{[providerNames[config.provider], config.model, config.effort].filter(Boolean).join(' · ')}</span>}
          {run && <span className="activity-event-status" data-status={runStatuses[run.status]}>{runStatuses[run.status]}</span>}
          <EventTime at={group.events[0]!.at}/>
        </summary>
        <EventRows events={group.events}/>
      </details>;
    })}
    {!groups.length && <p className="activity-note">No task events have been recorded.</p>}
  </section>;
}

function RawLogs({ checks, events }: { checks: CheckResult[]; events: readonly TimelineEvent[] }) {
  const commands = events.filter(event => event.session?.output).slice().reverse();
  const records = events.filter(event => event.history || event.session || event.run && event.id === `start-${event.run.id}`).slice().reverse();
  return <div className="raw-logs">
    {checks.length > 0 && <section><h3>Retained checks</h3>{checks.map((check, index) => <details key={index}>
      <summary>{check.command} · {check.status}</summary><pre>{check.output || 'No output recorded.'}</pre>
    </details>)}</section>}
    {commands.length > 0 && <section><h3>Command output from this app session</h3>{commands.map(event => <details key={event.id}>
      <summary>{event.session?.detail || event.title} · {event.status} <EventTime at={event.at}/></summary><pre>{event.session?.output}</pre>
    </details>)}</section>}
    {records.length > 0 && <section><h3>Event payloads and run records</h3>{records.map(event => <details key={event.id}>
      <summary>{event.title}{event.session && ' · This app session'} <EventTime at={event.at}/></summary>
      <pre>{event.history?.message ?? JSON.stringify(event.session ?? event.run, null, 2)}</pre>
    </details>)}</section>}
    {!checks.length && !records.length && <p className="activity-note">No event payloads or command output have been recorded.</p>}
  </div>;
}

const views = ['Highlights', 'All events', 'Raw logs'] as const;

export function TaskActivityPanel({ task, tasks, activity, checks = [], active, initialRunId }: {
  task: Task; tasks?: readonly Task[]; activity?: TaskActivity; checks?: CheckResult[]; active: boolean; initialRunId?: string;
}) {
  const [view, setView] = useState<typeof views[number]>(initialRunId ? 'All events' : 'Highlights');
  const panel = useRef<HTMLElement>(null);
  const shouldFocus = useRef(!!initialRunId);
  useEffect(() => {
    if (!active || view !== 'All events' || !shouldFocus.current) return;
    const frame = requestAnimationFrame(() => {
      const summary = panel.current?.querySelector<HTMLElement>('summary[data-run-start]');
      if (!summary) return;
      shouldFocus.current = false;
      summary.focus({ preventScroll: true });
      summary.scrollIntoView({ block: 'nearest' });
    });
    return () => cancelAnimationFrame(frame);
  }, [active, view]);
  if (!active) return null;
  const events = taskTimeline(task, activity);
  return <section ref={panel} className="task-activity">
    <div className="activity-switch" role="group" aria-label="Activity view">
      {views.map(label => <button type="button" key={label} aria-pressed={view === label} onClick={() => setView(label)}>{label}</button>)}
    </div>
    {view === 'Highlights' && <>
      <ActivityContents task={task} tasks={tasks} activity={activity}/>
      <Highlights events={events}/>
    </>}
    {view === 'All events' && <AllEvents events={events} selectedRunId={initialRunId}/>}
    {view === 'Raw logs' && <RawLogs checks={checks} events={events}/>}
  </section>;
}
