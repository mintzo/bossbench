import React, { useId } from 'react';
import type { AgentConfig, ProjectView, ProviderStatus, RunRole, Task, TaskActivity } from '../../../contracts/src/index';
import { inProgressSince, providerNames } from '../model';
import { currentAction, heartbeatMissing, relativeTime, taskConfiguration } from '../operations';
import { summarizeRuns } from '../usage';
import { AgentBadge } from './AgentBadge';
import { LiveTaskProgress } from './LiveTaskProgress';
import { AnimatedTaskCard } from './AnimatedTaskCard';
import { elapsedActivity } from './TaskActivity';
import { Icon } from './primitives';
import './active-operation.css';

const tokenFormat = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });

export function OperationIdentity({ configuration, providers = [], custom, role, onOpen }: {
  configuration: AgentConfig;
  providers?: ProviderStatus[];
  custom?: boolean;
  role?: RunRole;
  onOpen: () => void;
}) {
  const provider = providers.find(item => item.id === configuration.provider);
  const modelId = configuration.model || provider?.defaultModel;
  const model = modelId ? provider?.models?.find(item => item.id === modelId) : provider?.models?.find(item => item.isDefault);
  const modelName = model?.name || modelId;

  return <div className="operation-identity">
    <AgentBadge configuration={configuration} providers={providers} custom={custom} role={role} onClick={onOpen}/>
    <strong>{providerNames[configuration.provider]}</strong>
    {modelName && <span className="operation-model" title={modelName}>{modelName}</span>}
  </div>;
}

export function LiveOperationDetails({ task, activity, action, now, live, connected, delegated, onOpenActivity }: {
  task: Task;
  activity?: TaskActivity;
  action: ReturnType<typeof currentAction>;
  now: number;
  live: boolean;
  connected: boolean;
  delegated?: boolean;
  onOpenActivity: () => void;
}) {
  const { runCount, totalTokens, tokenStatus } = summarizeRuns(task.runs, now);
  const lastEvent = activity?.lastEventAt;
  const heartbeat = activity?.heartbeatAt;
  return <div className="live-operation-details">
    {delegated && <p className="operation-delegated" title={task.title}>Ticket · {task.title}</p>}
    <LiveTaskProgress action={action} detail={action.detail} live={live}/>
    <footer className="operation-telemetry">
      <div className="operation-telemetry-data" role="group" aria-label="Operation telemetry">
        <span title={!connected ? 'Waiting for workspace updates' : heartbeat ? `Last worker heartbeat ${new Date(heartbeat).toLocaleString()}` : 'Waiting for a worker heartbeat'}>
          <Icon name="activity" size={13}/>
          {lastEvent ? <time dateTime={lastEvent} title={new Date(lastEvent).toLocaleString()}>Last event {relativeTime(lastEvent, now).toLowerCase()}</time> : 'Awaiting first event'}
        </span>
        {connected && !live && <span className="operation-heartbeat-warning">Heartbeat missing</span>}
        {runCount > 0 && <span title="Retained agent runs">{runCount} {runCount === 1 ? 'run' : 'runs'}</span>}
        {totalTokens !== undefined && <span title={`${totalTokens.toLocaleString()} recorded tokens${tokenStatus === 'partial' ? ' (partial usage)' : ''}`}>{tokenFormat.format(totalTokens)} tokens{tokenStatus === 'partial' && ' reported'}</span>}
      </div>
      <button type="button" className="operation-open-activity" onClick={onOpenActivity}><Icon name="terminal" size={15}/> View activity <Icon name="chevron" size={12}/></button>
    </footer>
  </div>;
}

interface Props {
  task: Task;
  project: ProjectView;
  providers?: ProviderStatus[];
  now: number;
  connected: boolean;
  onOpen: () => void;
  onOpenActivity: () => void;
}

export function ActiveOperation({ task, project, providers, now, connected, onOpen, onOpenActivity }: Props) {
  const titleId = useId();
  const activity = project.taskActivity?.[task.id];
  const stalled = heartbeatMissing(activity, now);
  const live = connected && !stalled;
  const since = inProgressSince(task, project.tasks, activity) ?? task.runs.findLast(run => run.status === 'running')?.startedAt;
  const configuration = taskConfiguration(task, project);
  const action = currentAction(task, activity, project.recipe);
  return <AnimatedTaskCard className="active-operation" data-live={live} aria-labelledby={titleId}>
    <div className="active-operation-status">
      <span className={`task-stage ${live ? 'blue' : 'amber'}`} data-working={live}>
        {live ? <span className="working-dot"/> : <Icon name="alert" size={13}/>}{stalled ? 'Possibly stalled' : live ? 'Working now' : 'Reconnecting'}
      </span>
      {since && <span className="card-time" title="Time in progress"><Icon name="clock" size={14}/>{elapsedActivity(since, now)}</span>}
    </div>
    <h3 id={titleId}><button type="button" className="card-title" onClick={onOpen}>{task.title}</button></h3>
    <div className="active-operation-meta">
      <OperationIdentity configuration={configuration} providers={providers} custom={task.configurationMode === 'override'} role={task.runs.findLast(run => run.status === 'running')?.role} onOpen={onOpen}/>
      <span className="active-operation-project" title={project.name}><Icon name="folder" size={13}/>{project.name}</span>
    </div>
    <LiveOperationDetails task={task} activity={activity} action={action} now={now} live={live} connected={connected} onOpenActivity={onOpenActivity}/>
  </AnimatedTaskCard>;
}
