import React, { useId, useRef, useState } from 'react';
import type { AgentConfig, ProjectView, ProviderStatus, RecoveryAction, Task } from '../../../contracts/src/index';
import { canComplete, canMoveToBacklog, canStartTask, isTicketComplete, needsAttention, needsRecovery, providerNames, taskStatus, timeLabel } from '../model';
import { TaskSchedulingSection } from '../scheduling';
import { Icon, Modal } from './primitives';
import { ResultPanel, resultRevisions } from './ResultPanel';
import { TaskConfiguration } from './TaskConfiguration';
import { AgentBadge } from './AgentBadge';
import { UsagePanel } from './UsagePanel';
import { RecoveryPanel } from './RecoveryPanel';
import { TaskActivityPanel } from './TaskActivity';
import { taskConfiguration } from '../operations';
import { reassessingRepair, repairProgress } from '../recovery';

interface Props {
  task: Task; project: ProjectView; providers: ProviderStatus[]; busy: boolean; initialResultId?: string; initialTab?: TaskDetailTab;
  onClose: () => void; onComplete: () => void; onPreview: (resultId: string) => void;
  onRetry: () => void; onStart: () => void; onMoveToBacklog: () => void; onCancel: () => void; onApprove: () => void;
  onRecover: (action: RecoveryAction, instructions?: string) => Promise<boolean>; onProjectSettings: () => void;
  onAnswer: (answer: string) => Promise<boolean>; onFeedback: (feedback: string) => Promise<boolean>;
  onScheduling: (dependsOn: string[], resources: string[]) => Promise<boolean>;
  onConfiguration: (configuration?: AgentConfig) => Promise<boolean>;
  onArchive: () => void; onCombined: () => void; onOpenTask: (id: string, resultId?: string) => void;
  onOpenArtifact: (resultId: string, path: string) => void; onSaveArtifact: (resultId: string, path: string) => void;
}
const taskTabs = [
  ['overview', 'Overview'],
  ['result', 'Result'],
  ['activity', 'Activity'],
  ['usage', 'Usage'],
  ['settings', 'Settings'],
] as const;
export type TaskDetailTab = typeof taskTabs[number][0];

const configLabel = (config: AgentConfig) => [providerNames[config.provider], config.model || 'Provider default model', config.effort].filter(Boolean).join(' · ');
export function TaskDetail(props: Props) {
  const { task, project, providers, busy, onClose, onComplete, onPreview, onRetry, onStart, onMoveToBacklog, onCancel, onApprove, onAnswer, onFeedback, onScheduling, onConfiguration, onArchive, onCombined, onOpenTask, onOpenArtifact, onSaveArtifact } = props;
  const attention = needsAttention(task);
  const recoveryNeeded = needsRecovery(task);
  const [selectedTab, setSelectedTab] = useState<TaskDetailTab | undefined>(
    props.initialTab ?? (props.initialResultId ? 'result' : undefined),
  );
  const defaultTab = task.result && !attention && task.stage !== 'applying' ? 'result' : 'overview';
  const activeTab = selectedTab ?? defaultTab;
  const tabsId = useId();
  const feedbackInput = useRef<HTMLTextAreaElement>(null);
  const tabId = (tab: TaskDetailTab) => `${tabsId}-tab-${tab}`;
  const [answer, setAnswer] = useState('');
  const [feedback, setFeedback] = useState('');
  const [showFeedback, setShowFeedback] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(props.initialResultId ?? null);
  const revisions = resultRevisions(task);
  const latestRevision = revisions.at(-1);
  const result = selectedId ? revisions.find(revision => revision.id === selectedId) : task.result;
  const current = !selectedId || selectedId === task.result?.id;
  const ready = current && canComplete(task);
  const ticketComplete = current && isTicketComplete(task) && task.stage !== 'complete';
  const children = (task.childTaskIds || []).map(childId => project.tasks.find(child => child.id === childId)).filter((child): child is Task => !!child);
  const childrenReady = children.length > 0 && children.every(child => child.result && child.evidence === 'ready');
  const parent = task.parentTaskId ? project.tasks.find(candidate => candidate.id === task.parentTaskId) : undefined;
  const agentConfiguration = taskConfiguration(task, project);
  function focusTab(tab: TaskDetailTab) {
    setSelectedTab(tab);
    document.getElementById(tabId(tab))?.focus();
  }

  const panels: Record<TaskDetailTab, React.ReactNode> = {
    overview: <>
      {task.repair?.automatic && task.execution==='running' && <div className="applying-panel"><span className="spinner"/><div><strong>{reassessingRepair(task)?'Boss is reassessing the repair':task.repair.setup?'Fixing project setup…':task.stage==='validation'?'Checking the repair':'Worker is fixing failing checks'}</strong><p>{repairProgress(task)}</p></div></div>}
      {recoveryNeeded && <RecoveryPanel task={task} busy={busy} instructions={answer} onInstructions={setAnswer} onResolve={(action,instructions)=>{if(task.intervention?.kind==='recovery')void props.onRecover(action,instructions);else onRetry();}} onSettings={props.onProjectSettings}/>}
      {task.intervention && task.intervention.kind!=='recovery' && <section className="question-panel">
        <span className="section-kicker"><Icon name="chat" size={16}/>{task.intervention.kind === 'permission' ? 'Permission needed' : 'Needs your answer'}</span>
        <h3>{task.intervention.prompt}</h3>
        {task.intervention.kind === 'permission' && <p className="field-note">Permission to continue work is separate from accepting its result.</p>}
        <div className="answer-choices">{task.intervention.choices.map(choice => <button className="secondary-button" key={choice} disabled={busy} onClick={() => void onAnswer(choice)}>{choice}</button>)}</div>
        {task.intervention.kind === 'question' && <><label className="sr-only" htmlFor="custom-answer">Your answer</label><textarea id="custom-answer" rows={3} value={answer} onChange={event => setAnswer(event.target.value)} placeholder="Or share your answer…"/><button className="primary-button small" disabled={busy || !answer.trim()} onClick={async () => { if (await onAnswer(answer.trim())) setAnswer(''); }}>Send answer <Icon name="arrow" size={15}/></button></>}
      </section>}
      {task.operation?.error && !task.intervention?.recovery && <div className="detail-error" role="alert"><Icon name="alert"/><div><strong>{task.operation.appliedCommit ? 'Changes were applied; recovery is needed' : 'Integration needs attention'}</strong><p>{task.operation.error}</p></div></div>}
      {task.stage === 'applying' && task.execution === 'running' && !task.repair?.automatic && <div className="applying-panel"><span className="spinner"/><div><strong>Applying your accepted result</strong><p>A worker is integrating the change and checking the committed outcome.</p></div></div>}
      <p className="detail-description">{task.description}</p>
      <div className="detail-agent"><AgentBadge configuration={agentConfiguration} providers={providers} custom={task.configurationMode === 'override'}/><span className="config-origin">{task.configurationMode === 'inherit' ? 'Project defaults' : 'Task override'}</span></div>
      {children.length > 0 && <section className="detail-section child-tickets"><div className="section-heading"><h2>Tickets</h2><span>{children.filter(isTicketComplete).length}/{children.length} complete</span></div>
        {children.map(child => <button key={child.id} onClick={() => onOpenTask(child.id)}><span><strong>{child.title}</strong><small>{child.result?.summary || child.plan?.summary || child.description}</small></span><span>{taskStatus(child, project.tasks)}</span><Icon name="chevron" size={13}/></button>)}
        {current && !['backlog', 'complete', 'cancelled'].includes(task.stage) && <button className="secondary-button small combined-button" disabled={busy || !childrenReady || task.execution === 'running'} onClick={onCombined}>{task.result?.kind === 'combined' ? 'Refresh combined result' : 'Prepare combined result'}</button>}
        <p className="field-note">Tickets complete automatically after verification. Boss prepares and checks the combined result for your review. Individual ticket results stay available.</p>
      </section>}
      {task.plan && <section className="detail-section"><h2>The plan</h2><p>{task.plan.summary}</p><ol className="plan-steps">{task.plan.steps.map((step, index) => <li key={index}><span>{index + 1}</span>{step}</li>)}</ol><h3>What success looks like</h3><ul className="criteria">{task.plan.acceptanceCriteria.map((criterion, index) => <li key={index}>{criterion}</li>)}</ul></section>}
      {task.answers.length > 0 && <section className="detail-section"><h2>Decisions</h2>{task.answers.map((entry, index) => <div className="decision-entry" key={index}><strong>{entry.question}</strong><p>{entry.answer}</p></div>)}</section>}
    </>,
    result: <>
      {showFeedback && current && <section className="feedback-panel"><h3>What should change?</h3><textarea ref={feedbackInput} aria-label="Revision feedback" rows={4} value={feedback} onChange={event => setFeedback(event.target.value)} placeholder="Tell Boss what you’d like revised…"/><button className="primary-button small" disabled={busy || !feedback.trim()} onClick={async () => { if (await onFeedback(feedback.trim())) { setShowFeedback(false); setFeedback(''); setSelectedId(null); } }}>Request changes <Icon name="arrow" size={15}/></button></section>}
      {!result && !selectedId && <section className="task-result-empty">
        <p className="detail-description">No result is available yet.</p>
        {latestRevision && <button className="secondary-button small" onClick={() => setSelectedId(latestRevision.id)}>View latest retained revision</button>}
      </section>}
      <ResultPanel task={task} project={project} selected={result} onSelect={setSelectedId} onPreview={onPreview} onOpenTask={onOpenTask} onOpenArtifact={onOpenArtifact} onSaveArtifact={onSaveArtifact} busy={busy} onPrepareReview={ready ? () => { void onFeedback('Prepare a user-facing review of this completed outcome. Preserve the application behavior and keep review-only scaffolding in its separate preview snapshot. Provide the most appropriate deliverable: screenshots or a short video of the actual changed UI, a runnable focused preview/example, or the actual written result. Include concrete instructions for what to review. Use labeled fixture data if needed; do not concatenate technical verification reports. If visual evidence is unavailable, explain the specific limitation.'); } : undefined}/>
      {selectedId && !result && <div className="revision-notice" role="alert">This retained revision is unavailable. Return to the current result to inspect it or make a new decision.</div>}
      {!!task.feedbackHistory?.length && <section className="detail-section"><h2>Feedback history</h2>{task.feedbackHistory.map((entry, index) => <div className="decision-entry" key={`${entry.resultId}-${index}`}><strong>Revision {Math.max(1, revisions.findIndex(revision => revision.id === entry.resultId) + 1)} · {timeLabel(entry.at)}</strong><p>{entry.text}</p></div>)}</section>}
    </>,
    activity: <>
      <TaskActivityPanel task={task} tasks={project.tasks} active={activeTab === 'activity'}
        activity={current ? project.taskActivity?.[task.id] : undefined}
        checks={[...(result?.checks ?? []), ...(current ? task.operation?.checks ?? [] : [])]}/>
      {task.history.length > 0 && <section className="detail-section"><h2>Task history</h2><ol className="timeline">{task.history.slice().reverse().map(entry => <li key={entry.id}><span className="timeline-dot"/><div><p>{entry.message}</p><time>{timeLabel(entry.at)}</time></div></li>)}</ol></section>}
    </>,
    usage: <>
      <UsagePanel title={children.length ? 'Feature usage' : 'Usage'} task={task} family={[task,...children]} runs={[...task.runs, ...children.flatMap(child => child.runs)]}/>
      <details className="technical-details"><summary>Technical details</summary><dl><dt>Task</dt><dd>{task.id}</dd><dt>Ticket</dt><dd>{task.ticketId}</dd><dt>Evidence</dt><dd>{task.evidence}</dd><dt>Execution</dt><dd>{task.execution}</dd>{result && <><dt>Source revision</dt><dd>{result.sourceCommit}</dd></>}{task.operation?.appliedCommit && <><dt>Applied commit</dt><dd>{task.operation.appliedCommit}</dd></>}</dl>
        <h3>Runs and actual configuration</h3>{task.runs.map(run => <div className="technical-run" key={run.id}><strong>{run.role} · {run.status}</strong><span>Requested: {configLabel(run.requestedConfiguration || run.configuration)}</span><span>Launched: {configLabel(run.configuration)}</span><span>Actual: {run.actualConfiguration ? configLabel(run.actualConfiguration) : run.usage?.model || 'Not reported'}</span>{run.providerVersion && <span>Provider version: {run.providerVersion}</span>}<span>{run.usage?.totalTokens !== undefined ? `${run.usage.totalTokens.toLocaleString()} tokens · ${run.usage.status}` : 'Token usage unavailable'}</span>{run.usage?.source && <span>Usage source: {run.usage.source}</span>}{run.usage?.models?.map(model => <div key={model.model} className="model-usage"><strong>{model.model}</strong><span>Input {model.inputTokens?.toLocaleString() ?? 'unavailable'} · output {model.outputTokens?.toLocaleString() ?? 'unavailable'}</span>{model.cachedInputTokens !== undefined && <span>Cached input: {model.cachedInputTokens.toLocaleString()}</span>}{model.reasoningOutputTokens !== undefined && <span>Reasoning output: {model.reasoningOutputTokens.toLocaleString()}</span>}</div>)}{run.summary && <p>{run.summary}</p>}</div>)}
        {!!task.acceptanceHistory?.length && <><h3>Acceptance history</h3>{task.acceptanceHistory.map((acceptance, index) => <p key={index}>{acceptance.action === 'approve' ? 'Approved' : 'Completion requested'} · {acceptance.resultId} · {timeLabel(acceptance.at)}</p>)}</>}
      </details>
    </>,
    settings: <>
      <TaskConfiguration task={task} project={project} providers={providers} busy={busy} onSave={onConfiguration}/>
      <TaskSchedulingSection task={task} project={project} busy={busy} onSave={onScheduling}/>
    </>,
  };
  const archiveButton = !task.parentTaskId && <button className="secondary-button" disabled={busy || task.archiveState === 'archiving'} onClick={onArchive}>
    {task.archiveState === 'archiving' ? 'Archiving…' : task.archiveState === 'failed' ? 'Retry archive' : 'Archive task'}
  </button>;

  function footerActions() {
    if (!current) return <>
      <span className="muted">Viewing an earlier revision</span>
      <div>
        {task.stage === 'complete' && archiveButton}
        <button className="primary-button" onClick={() => { setSelectedId(null); focusTab('result'); }}>Return to current result</button>
      </div>
    </>;
    if (ticketComplete) return <>
      <span className="complete-note"><Icon name="check"/> Verified · no review needed</span>
      {parent && <button className="secondary-button" onClick={() => onOpenTask(parent.id)}>View parent task <Icon name="arrow" size={16}/></button>}
    </>;
    if (ready) return <>
      <button className="text-button" disabled={busy} onClick={() => {
        setSelectedTab('result');
        setShowFeedback(true);
        requestAnimationFrame(() => feedbackInput.current?.focus());
      }}>Request changes</button>
      <div>
        <button className="secondary-button" disabled={busy || task.decision === 'approved'} onClick={onApprove}>{task.decision === 'approved' ? 'Approved' : 'Approve only'}</button>
        <button className="primary-button" disabled={busy} onClick={onComplete}><Icon name="check" size={16}/> Complete</button>
      </div>
    </>;
    if (task.stage === 'backlog') return <>
      <button className="text-button" disabled={busy} onClick={onCancel}>Cancel task</button>
      <button className="primary-button" disabled={busy || !canStartTask(task)} onClick={onStart}>Start task <Icon name="arrow" size={16}/></button>
    </>;
    if (task.stage === 'cancelled') return <>
      <span className="muted">{recoveryNeeded ? 'Resolve the issue in Overview before restarting.' : 'Restart from saved progress or archive this task.'}</span>
      <div>
        {archiveButton}
        <button className="primary-button" disabled={busy || !canStartTask(task)} onClick={onStart}><Icon name="play" size={16}/>{task.execution === 'running' ? 'Stopping…' : 'Restart task'}</button>
      </div>
    </>;
    if (task.stage === 'complete' && !recoveryNeeded) return <span className="complete-note"><Icon name="check"/> Applied and verified</span>;
    return <>
      <span className="muted">{recoveryNeeded ? 'Choose a fix in Overview to continue.' : task.intervention ? 'Waiting for your answer' : 'Updates appear automatically'}</span>
      <button className="text-button" disabled={busy || (recoveryNeeded && !!task.operation?.appliedCommit)} onClick={onCancel}>Cancel task</button>
    </>;
  }

  const status = taskStatus(task, project.tasks);
  return <Modal drawer title="Task details" onClose={onClose}>
    <div className="task-drawer-header">
      <div className="detail-kicker">
        <span className="eyebrow">{project.name}</span>
        {attention
          ? <button className="detail-status task-status-action" onClick={() => focusTab('overview')}>{status}<Icon name="chevron" size={12}/></button>
          : <span className="detail-status">{status}</span>}
      </div>
      <h1 title={task.title}>{task.title}</h1>
      {parent && <button className="parent-link" onClick={() => onOpenTask(parent.id)}>Part of {parent.title} <Icon name="arrow" size={12}/></button>}
    </div>
    <div className="task-drawer-tabs" role="tablist" aria-label="Task sections">
      {taskTabs.map(([tab, label], index) => <button key={tab} type="button" role="tab"
        id={tabId(tab)} aria-controls={`${tabsId}-panel-${tab}`} aria-selected={activeTab === tab}
        tabIndex={activeTab === tab ? 0 : -1} onClick={() => setSelectedTab(tab)}
        onKeyDown={event => {
          const last = taskTabs.length - 1;
          let next: number;
          switch (event.key) {
            case 'ArrowLeft': next = (index + last) % taskTabs.length; break;
            case 'ArrowRight': next = (index + 1) % taskTabs.length; break;
            case 'Home': next = 0; break;
            case 'End': next = last; break;
            default: return;
          }
          event.preventDefault();
          focusTab(taskTabs[next][0]);
        }}>{label}</button>)}
    </div>
    {taskTabs.map(([tab]) => <div key={tab} className="drawer-body task-drawer-body"
      role="tabpanel" id={`${tabsId}-panel-${tab}`} aria-labelledby={tabId(tab)}
      tabIndex={0} hidden={activeTab !== tab}>
      {panels[tab]}
    </div>)}
    <div className="drawer-footer task-drawer-footer">
      {current && canMoveToBacklog(task) && <button className="secondary-button" disabled={busy} onClick={onMoveToBacklog}>Move to backlog</button>}
      {footerActions()}
      {current && task.stage === 'complete' && archiveButton}
    </div>
  </Modal>;
}
