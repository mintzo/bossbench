import React, { useEffect, useId, useState } from 'react';
import type { CheckResult, Task, TaskActivity } from '../../../contracts/src/index';
import { hasRunningTickets, taskStatus } from '../model';
import { heartbeatMissing } from '../operations';
import { Icon } from './primitives';

export function elapsedActivity(at: string, now: number): string {
  const seconds = Math.max(0, Math.floor((now - Date.parse(at)) / 1000));
  return seconds < 60 ? `${seconds}s` : seconds < 3600 ? `${Math.floor(seconds / 60)}m ${seconds % 60}s` : `${Math.floor(seconds / 3600)}h ${Math.floor(seconds % 3600 / 60)}m`;
}

export function activityStatus(task: Task, tasks: readonly Task[] = []): { label: string; running: boolean; note?: string } {
  if (task.stage === 'cancelled') return { label: task.execution === 'running' ? 'Stopping' : 'Cancelled', running: false };
  if (task.intervention) return { label: task.intervention.kind === 'recovery' ? 'Needs attention' : 'Waiting for your answer', running: false };
  if (hasRunningTickets(task, tasks)) return { label: 'Working', running: false, note: 'Tickets are working. Open a ticket to see its live activity.' };
  if (task.execution === 'queued' || task.execution === 'waiting') return { label: task.execution === 'queued' ? 'Queued' : 'Waiting', running: false, note: task.waitingReason || 'Waiting for prerequisites or an available slot.' };
  if (task.execution === 'running') return { label: 'Running', running: true };
  return { label: taskStatus(task), running: false };
}

export function ActivityContents({ task, tasks = [], activity }: { task: Task; tasks?: readonly Task[]; activity?: TaskActivity }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, []);
  const state = activityStatus(task, tasks);
  const active = state.running ? activity?.entries.filter(entry => entry.status === 'running').slice().reverse() ?? [] : [];
  const recent = activity?.entries.filter(entry => entry.status !== 'running').slice().reverse().slice(0, 15) ?? [];
  const lastAt = activity?.lastEventAt;
  const stale = state.running && heartbeatMissing(activity, now);
  const quiet = state.running && lastAt && now - Date.parse(lastAt) >= 30_000;
  return <div className="activity-content">
    <div className="activity-status"><span className={`status-dot ${state.running || hasRunningTickets(task, tasks) ? 'blue' : 'slate'}`}/><strong>{stale ? 'Possibly stalled' : state.label}</strong>{lastAt && <span title={new Date(lastAt).toLocaleString()}>Last update {elapsedActivity(lastAt, now)} ago</span>}</div>
    {state.note && <p className="activity-note">{state.note}</p>}
    {active.length > 0 ? <ul className="activity-current" aria-label="Current activity">{active.map(entry => <li key={entry.id}><div><span className="small-spinner"/><strong>{entry.label}</strong><time>{elapsedActivity(entry.startedAt, now)}</time></div>{entry.detail && <code>{entry.detail}</code>}</li>)}</ul>
      : state.running && <p className="activity-note">{task.stage === 'validation' ? 'Preparing and checking the result.' : task.stage === 'applying' ? 'Preparing or publishing accepted changes.' : 'Preparing the workspace or waiting for the next agent update.'}</p>}
    {stale ? <p className="activity-note">The runtime has missed its worker heartbeat.</p> : quiet && <p className="activity-note">No recent activity reported. The run is still marked running; some operations are quiet while they work.</p>}
    {recent.length > 0 && <><h3>Recent activity</h3><ol className="activity-recent">{recent.map(entry => <li key={entry.id}><div><span>{entry.label}</span><small>{entry.status === 'complete' ? 'Finished' : entry.status === 'failed' ? 'Failed' : 'Stopped'}</small></div>{entry.detail && <code>{entry.detail}</code>}<time dateTime={entry.updatedAt}>{new Date(entry.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</time></li>)}</ol></>}
    {!activity && <p className="activity-note">No live events recorded in this app session yet.</p>}
    <p className="activity-footnote">Uses existing agent and command events. Viewing adds no AI tokens. Recent activity resets when the app restarts.</p>
  </div>;
}

export function TaskActivityPanel({ task, tasks, activity, checks = [], initiallyOpen = false }: {
  task: Task; tasks?: readonly Task[]; activity?: TaskActivity; checks?: CheckResult[]; initiallyOpen?: boolean;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  const [raw, setRaw] = useState(false);
  const id = useId();
  const commandLogs = activity?.entries.filter(entry => entry.kind && entry.output).slice().reverse() ?? [];
  return <section className="task-activity">
    <button className="activity-toggle" aria-expanded={open} aria-controls={id} onClick={() => setOpen(value => !value)}><Icon name="activity" size={16}/><span>{open ? 'Hide activity' : 'View activity'}</span><Icon name="chevron" size={13}/></button>
    {open && <div id={id}>
      <div className="activity-switch" role="group" aria-label="Activity view">
        <button aria-pressed={!raw} onClick={() => setRaw(false)}>Activity</button>
        <button aria-pressed={raw} onClick={() => setRaw(true)}>Raw logs</button>
      </div>
      {raw ? <div className="raw-logs">
        {checks.length > 0 && <><h3>Retained checks</h3>{checks.map((check, index) => <details key={index}>
          <summary>{check.command} · {check.status}</summary><pre>{check.output || 'No output recorded.'}</pre>
        </details>)}</>}
        {commandLogs.length > 0 && <><h3>Recent command output</h3>{commandLogs.map(entry => <details key={entry.id}>
          <summary>{entry.detail || entry.label} · {entry.status}</summary><pre>{entry.output}</pre>
        </details>)}</>}
        {checks.length === 0 && commandLogs.length === 0 && <p>No command output has been recorded for this task yet.</p>}
      </div> : <ActivityContents task={task} tasks={tasks} activity={activity}/>}
    </div>}
  </section>;
}
