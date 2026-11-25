import React, { useMemo } from 'react';
import type { ProjectView, ProviderId, ProviderStatus, Task, TaskActivity } from '../../../contracts/src/index';
import { inProgressSince, isWaiting, needsAttention, needsRecovery, providerNames, taskStatus } from '../model';
import { currentAction, heartbeatMissing, isWorking, phases, relativeTime, taskConfiguration } from '../operations';
import { ActiveOperation } from './ActiveOperation';
import { AgentIcon } from './AgentIcon';
import type { OpenProjectTask } from './Operations';
import { Icon } from './primitives';
import './mission-control.css';

interface Props {
  projects: ProjectView[];
  providers: ProviderStatus[];
  now: number;
  connected: boolean;
  onOpen: OpenProjectTask;
}

interface WorkItem {
  task: Task;
  project: ProjectView;
  activity?: TaskActivity;
  lastEvent?: string;
  inProgressAt: string;
  provider: ProviderId;
}

function nextPhase(action: ReturnType<typeof currentAction>, project: ProjectView) {
  if (action.phase === 'Build' && !project.recipe.check.length && !project.recipe.browserCheck?.length) return 'Verify';
  if (action.phase === 'Verify') return 'User review';
  if (action.phase === 'Apply') return 'Complete';
  return phases[phases.indexOf(action.phase) + 1];
}

function AgentFleet({ providers, work, working, waiting, attention, connected, now, onOpen }: {
  providers: ProviderStatus[];
  work: WorkItem[];
  working: WorkItem[];
  waiting: WorkItem[];
  attention: WorkItem[];
  connected: boolean;
  now: number;
  onOpen: OpenProjectTask;
}) {
  const agents = providers.map(provider => {
    const current = working.find(item => item.provider === provider.id);
    const pending = attention.find(item => item.provider === provider.id) ?? waiting.find(item => item.provider === provider.id);
    const live = connected && !!current && !heartbeatMissing(current.activity, now);
    return { provider, current, pending, live };
  }).sort((a, b) => Number(b.live) - Number(a.live) || Number(!!b.current) - Number(!!a.current) || Number(!!b.pending) - Number(!!a.pending));

  return <section className="mission-fleet" aria-labelledby="mission-agents-title">
    <header className="mission-section-heading">
      <h2 id="mission-agents-title">Agents</h2>
      <span className="mission-section-total">{providers.length}</span>
    </header>
    <ul className="mission-fleet-list now-agents">
      {agents.map(({ provider, current, pending, live }) => {
        const focus = current ?? pending;
        const action = current && currentAction(current.task, current.activity, current.project.recipe);
        const lastEvent = focus ? focus.lastEvent : work.find(item => item.provider === provider.id && item.lastEvent)?.lastEvent;
        const state = live ? 'Working' : current ? connected ? 'Heartbeat missing' : 'Reconnecting' : provider.ready ? 'Idle' : 'Unavailable';
        const tone = live ? 'working' : current ? 'attention' : provider.ready ? 'idle' : 'unavailable';
        return <li key={provider.id} className="mission-agent" data-state={tone}>
          <div className="mission-agent-heading">
            <span className="mission-agent-icon"><AgentIcon provider={provider.id} size={17}/></span>
            <div>
              <strong>{providerNames[provider.id]}</strong>
              <span className="mission-agent-state"><span aria-hidden="true" className={live ? 'working-dot' : 'status-dot'}/>{state}</span>
            </div>
          </div>
          {focus && <button className="mission-agent-job" type="button" onClick={() => onOpen(focus.project.id, focus.task.id, !!current)}>
            <span className="mission-agent-task" title={focus.task.title}>{focus.task.title}</span>
            <Icon name="chevron" size={13}/>
          </button>}
          {action && <div className="mission-agent-progress">
            <span><strong>{action.phase}</strong><span>{action.label}</span></span>
            <ol aria-label="Execution phases">
              {phases.map(phase => {
                const currentPhase = phase === action.phase;
                const complete = !currentPhase && action.completed.has(phase);
                return <li key={phase} aria-current={currentPhase ? 'step' : undefined} data-complete={complete} title={phase}>
                  <span className="sr-only">{phase}{complete ? ' completed' : ''}</span>
                </li>;
              })}
            </ol>
          </div>}
          {!current && pending && <p className="mission-agent-pending">{taskStatus(pending.task, pending.project.tasks)}</p>}
          {!provider.ready && !current && provider.message && <p className="mission-agent-message" title={provider.message}>{provider.message}</p>}
          {lastEvent ? <p className="mission-agent-telemetry">Last event <time dateTime={lastEvent} title={new Date(lastEvent).toLocaleString()}>{relativeTime(lastEvent, now)}</time></p>
            : current && <p className="mission-agent-telemetry">Awaiting first event</p>}
        </li>;
      })}
      {!agents.length && <li className="mission-agent mission-agent-message">Provider connections will appear here.</li>}
    </ul>
  </section>;
}

function OperationQueue({ title, items, onOpen, attention = false }: { title: string; items: WorkItem[]; onOpen: OpenProjectTask; attention?: boolean }) {
  if (!items.length) return null;
  return <section className="mission-queue" data-attention={attention} aria-label={title}>
    <header className="mission-section-heading"><h2>{title}</h2><span className="mission-section-total">{items.length}</span></header>
    <ul>
      {items.map(({ project, task }) => <li key={`${project.id}/${task.id}`}>
        <button type="button" onClick={() => onOpen(project.id, task.id)}>
          <span className="mission-queue-mark"><Icon name={attention ? 'alert' : 'clock'} size={15}/></span>
          <span className="mission-queue-copy"><strong>{task.title}</strong><small>{project.name}{task.waitingReason && ` · ${task.waitingReason}`}</small></span>
          <span className="mission-queue-status">{needsRecovery(task) ? 'Recovery needed' : taskStatus(task, project.tasks)}</span>
          <Icon name="chevron" size={14}/>
        </button>
      </li>)}
    </ul>
  </section>;
}

export function MissionControl({ projects, providers, now, connected, onOpen }: Props) {
  const work = useMemo(() => projects.flatMap(project => project.tasks.map(task => {
    const activity = project.taskActivity?.[task.id];
    const inProgressAt = inProgressSince(task, project.tasks, activity) ?? task.runs.findLast(run => run.status === 'running')?.startedAt ?? task.createdAt;
    return { project, task, activity, inProgressAt, lastEvent: activity?.lastEventAt ?? activity?.entries.at(-1)?.updatedAt, provider: taskConfiguration(task, project).provider };
  })).sort((a, b) => (b.lastEvent ?? b.task.updatedAt).localeCompare(a.lastEvent ?? a.task.updatedAt)), [projects]);
  const working = work.filter(({ task }) => isWorking(task)).sort((a, b) => {
    return Number(heartbeatMissing(a.activity, now)) - Number(heartbeatMissing(b.activity, now)) ||
      a.inProgressAt.localeCompare(b.inProgressAt) || a.task.id.localeCompare(b.task.id);
  });
  const waiting = work.filter(({ task, project }) => !needsAttention(task) && task.stage !== 'cancelled' && isWaiting(task, project.tasks));
  const attention = work.filter(({ task }) => needsAttention(task));
  const spotlight = connected && working.find(item => !heartbeatMissing(item.activity, now));

  return <section className="mission-control" aria-labelledby="mission-control-title">
    <header className="mission-heading">
      <h1 id="mission-control-title">Mission Control</h1>
      <span><Icon name="folder" size={15}/>{projects.length} {projects.length === 1 ? 'project' : 'projects'}</span>
    </header>
    <div className="mission-body">
      <AgentFleet providers={providers} work={work} working={working} waiting={waiting} attention={attention} connected={connected} now={now} onOpen={onOpen}/>
      <div className="mission-work">
        <section className="mission-operations" aria-labelledby="mission-operations-title">
          <header className="mission-section-heading mission-operations-heading">
            <h2 id="mission-operations-title">Active operations</h2>
            <span className="mission-section-total" data-live={!!spotlight}>{working.length}</span>
          </header>
          {working.map(item => <div className="mission-operation" key={`${item.project.id}/${item.task.id}`} data-featured={spotlight === item}>
            {spotlight === item && <header className="mission-spotlight">
              <span className="mission-spotlight-icon"><AgentIcon provider={item.provider} size={17}/></span>
              <div><span>Agent spotlight</span><strong>{providerNames[item.provider]}</strong></div>
              <div className="mission-spotlight-next">
                <span>Next expected</span><strong>{nextPhase(currentAction(item.task, item.activity, item.project.recipe), item.project)}<Icon name="arrow" size={13}/></strong>
              </div>
            </header>}
            <ActiveOperation task={item.task} project={item.project} providers={providers} now={now} connected={connected}
              onOpen={() => onOpen(item.project.id, item.task.id)} onOpenActivity={() => onOpen(item.project.id, item.task.id, true)}/>
          </div>)}
          {!working.length && <div className="mission-no-work">
            <span className="mission-no-work-icon"><Icon name="activity" size={25}/></span>
            <strong>{connected ? 'No active operations' : 'Reconnecting to the runtime'}</strong>
            <p>{connected ? 'Running tasks appear here when a worker starts.' : 'Worker activity will update when the connection returns.'}</p>
          </div>}
        </section>
        <OperationQueue title="Needs attention" items={attention} onOpen={onOpen} attention/>
        <OperationQueue title="Waiting for a worker" items={waiting} onOpen={onOpen}/>
      </div>
    </div>
  </section>;
}
