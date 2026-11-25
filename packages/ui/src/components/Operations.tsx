import React, { useEffect, useRef } from 'react';
import type { ProjectView, ProviderId, ProviderStatus } from '../../../contracts/src/index';
import { canComplete, isTicketComplete, isWaiting, needsAnswer, needsAttention, providerNames } from '../model';
import { reducedMotionQuery } from '../motion';
import { currentAction, heartbeatMissing, isWorking, relativeTime, taskConfiguration, type FeedEvent } from '../operations';
import { activityPanelId } from './EventStream';
import { Icon, type IconName } from './primitives';

export type OpenProjectTask = (projectId: string, taskId: string, activity?: boolean) => void;

const flowSteps = [
  { id: 'queued', label: 'Queued', icon: 'clock', tone: 'slate' },
  { id: 'running', label: 'Running', icon: 'activity', tone: 'blue' },
  { id: 'attention', label: 'Needs attention', icon: 'alert', tone: 'amber' },
  { id: 'review', label: 'Review', icon: 'spark', tone: 'violet' },
  { id: 'apply', label: 'Applying', icon: 'branch', tone: 'blue' },
  { id: 'done', label: 'Done', icon: 'check', tone: 'green' },
] as const satisfies readonly { id: string; label: string; tone: string; icon: IconName }[];

interface OperationProps {
  projects: ProjectView[];
  providers: ProviderStatus[];
  workerHealth: ReadonlyMap<ProviderId, boolean>;
  events: FeedEvent[];
  connected: boolean;
  workspace: boolean;
  now: number;
  onOpen: OpenProjectTask;
}

function operationSummary(projects: ProjectView[], now: number) {
  const flow = { queued: 0, running: 0, attention: 0, review: 0, apply: 0, done: 0 };
  const work = projects.flatMap(project => project.tasks.map(task => ({ project, task, activity: project.taskActivity?.[task.id] })));
  let input = 0;
  let active = 0;
  let queued = 0;
  let current: typeof work[number] | undefined;
  for (const job of work) {
    const { task, project, activity } = job;
    const running = isWorking(task);
    const stalled = running && heartbeatMissing(activity, now);
    const waiting = task.stage !== 'cancelled' && isWaiting(task, project.tasks);
    if (needsAnswer(task)) input++;
    if (waiting && task.execution === 'queued' && !needsAttention(task)) queued++;
    if (running && !stalled) {
      active++;
      if (!current || (activity?.lastEventAt ?? task.updatedAt) > (current.activity?.lastEventAt ?? current.task.updatedAt)) current = job;
    }
    if (needsAttention(task) || stalled) flow.attention++;
    else if (task.stage === 'complete' || isTicketComplete(task)) flow.done++;
    else if (task.stage === 'applying') flow.apply++;
    else if (canComplete(task)) flow.review++;
    else if (running) flow.running++;
    else if (waiting) flow.queued++;
  }
  return { flow, input, active, queued, current };
}

function OperationCount({ value }: { value: number }) {
  const element = useRef<HTMLElement>(null);
  const previous = useRef(value);
  useEffect(() => {
    const changed = previous.current !== value;
    previous.current = value;
    if (!changed || window.matchMedia(reducedMotionQuery).matches) return;
    const animation = element.current?.animate(
      [{ opacity: .62, transform: 'translateY(3px)' }, { opacity: 1, transform: 'translateY(0)' }],
      { duration: 200, easing: 'ease-out' },
    );
    return () => animation?.cancel();
  }, [value]);
  return <b ref={element}>{value}</b>;
}

export function OperationsBar({ projects, providers, workerHealth, events, connected, workspace, now, onOpen }: OperationProps) {
  const { flow, input, active, queued, current } = operationSummary(projects, now);
  const latest = events[0];
  const latestTime = latest ? relativeTime(latest.at, now) : undefined;
  const fleet = { active: 0, idle: 0, unavailable: 0, stalled: 0 };
  for (const provider of providers) {
    const healthy = workerHealth.get(provider.id);
    if (healthy === true) fleet.active++;
    else if (healthy === false) fleet.stalled++;
    else if (provider.ready) fleet.idle++;
    else fleet.unavailable++;
  }
  const action = current && currentAction(current.task, current.activity, current.project.recipe);
  const agent = current && providerNames[taskConfiguration(current.task, current.project).provider];

  return <section className="operations-bar" aria-labelledby="operations-title">
    <header className="operations-header">
      <div className="operations-title">
        <span className="operation-mark"><Icon name="activity" size={20}/></span>
        <div><h2 id="operations-title">Operations</h2><p>Local workspace</p></div>
      </div>
      <span className="operations-connection" data-connected={connected}>
        <span className={'status-dot ' + (connected ? 'green' : 'amber')}/>{connected ? 'Connected' : 'Reconnecting'}
      </span>
    </header>
    <div className="operation-signals">
      <div className="operation-segment">
        <span className="operation-label">Workspace fleet</span>
        <div className="fleet-signals" title={connected ? undefined : 'Last recorded worker status'}>
          <span data-tone="blue"><span className={connected && fleet.active ? 'working-dot' : 'status-dot blue'}/><OperationCount value={fleet.active}/> active</span>
          <span><span className="status-dot green"/><OperationCount value={fleet.idle}/> idle</span>
          <span><span className="status-dot slate"/><OperationCount value={fleet.unavailable}/> unavailable</span>
          {fleet.stalled > 0 && <span data-tone="amber"><span className="status-dot amber"/><OperationCount value={fleet.stalled}/> stalled</span>}
        </div>
      </div>
      {current && action ? <button type="button" className="operation-segment operation-current" onClick={() => onOpen(current.project.id, current.task.id, true)}>
        <span className="operation-label">{connected ? 'Current operation' : 'Last known operation'}</span>
        <span className="operation-segment-value">{action.label}</span>
        <span className="operation-segment-context" title={current.task.title}>{agent} · {current.task.title}</span>
        <span className="operation-wave" data-live={connected}><Icon name="activity" size={20}/></span>
      </button> : <div className="operation-segment">
        <span className="operation-label">Current operation</span><span className="operation-segment-value">No active operations</span>
        {!workspace && <span className="operation-segment-context">In this project</span>}
      </div>}
      <div className="operation-segment">
        <span className="operation-label">{workspace ? 'Workspace queue' : 'Project queue'}</span>
        <div className="queue-signals">
          <span><OperationCount value={active}/> running</span>
          <span><OperationCount value={queued}/> queued</span>
        </div>
        <span className="operation-segment-context"><OperationCount value={input}/> waiting for input</span>
      </div>
      {latest ? <button type="button" className="operation-segment operation-latest" onClick={() => onOpen(latest.project.id, latest.task.id, true)}>
        <span className="operation-label">Latest event</span>
        <span className="operation-segment-value">{latest.label}</span>
        <span className="operation-segment-context">
          <time dateTime={latest.at} title={new Date(latest.at).toLocaleString()}>{latestTime}</time>
          <span aria-hidden="true">·</span><span title={latest.task.title}>{latest.task.title}</span>
        </span>
      </button> : <div className="operation-segment">
        <span className="operation-label">Latest event</span><span className="operation-segment-value">No activity recorded</span>
      </div>}
    </div>
    <div className="operation-flow">
      <h3 id="operation-flow-title">Task flow</h3>
      <ul aria-labelledby="operation-flow-title">
        {flowSteps.map(step => <li key={step.id} data-tone={step.tone} data-populated={flow[step.id] > 0} data-stage={step.id}>
          <span className="flow-stage"><Icon name={step.icon} size={14}/><span>{step.label}</span><OperationCount value={flow[step.id]}/></span>
        </li>)}
      </ul>
    </div>
  </section>;
}

export function ActivityToggle({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  return <button type="button" className="activity-toggle" aria-expanded={open} aria-controls={activityPanelId} onClick={onToggle}>
    <Icon name="activity" size={16}/>{open ? 'Hide activity' : 'Show activity'}
  </button>;
}
