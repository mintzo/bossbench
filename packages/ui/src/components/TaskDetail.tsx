import React, { useState } from 'react';
import type { AgentConfig, ProjectView, ProviderStatus, RecoveryAction, Task } from '../../../contracts/src/index';
import { canPrepareReview, canComplete, canMoveToBacklog, canStartTask, isTicketComplete, needsRecovery, providerNames, taskStatus, timeLabel } from '../model';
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
  task: Task; project: ProjectView; providers: ProviderStatus[]; busy: boolean; initialResultId?: string; initialActivityOpen?: boolean;
  onClose: () => void; onComplete: () => void; onPreview: (resultId: string) => void;
  onRetry: () => void; onStart: () => void; onMoveToBacklog: () => void; onCancel: () => void; onApprove: () => void;
  onRecover: (action: RecoveryAction, instructions?: string) => Promise<boolean>; onProjectSettings: () => void;
  onAnswer: (answer: string) => Promise<boolean>; onFeedback: (feedback: string) => Promise<boolean>;
  onScheduling: (dependsOn: string[], resources: string[]) => Promise<boolean>;
  onConfiguration: (configuration?: AgentConfig) => Promise<boolean>;
  onArchive: () => void; onCombined: () => void; onOpenTask: (id: string, resultId?: string) => void;
  onOpenArtifact: (resultId: string, path: string) => void; onSaveArtifact: (resultId: string, path: string) => void;
}
const configLabel = (config: AgentConfig) => [providerNames[config.provider], config.model || 'Provider default model', config.effort].filter(Boolean).join(' · ');
export function TaskDetail(props: Props) {
  const { task, project, providers, busy, onClose, onComplete, onPreview, onRetry, onStart, onMoveToBacklog, onCancel, onApprove, onAnswer, onFeedback, onScheduling, onConfiguration, onArchive, onCombined, onOpenTask, onOpenArtifact, onSaveArtifact } = props;
  const [answer, setAnswer] = useState('');
  const [feedback, setFeedback] = useState('');
  const [showFeedback, setShowFeedback] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(props.initialResultId ?? null);
  const revisions = resultRevisions(task);
  const result = selectedId ? revisions.find(revision => revision.id === selectedId) : task.result;
  const current = !selectedId || selectedId === task.result?.id;
  const ready = current && canComplete(task);
  const ticketComplete = current && isTicketComplete(task) && task.stage !== 'complete';
  const children = (task.childTaskIds || []).map(childId => project.tasks.find(child => child.id === childId)).filter((child): child is Task => !!child);
  const childrenReady = children.length > 0 && children.every(child => child.result && child.evidence === 'ready');
  const parent = task.parentTaskId ? project.tasks.find(candidate => candidate.id === task.parentTaskId) : undefined;
  const agentConfiguration = taskConfiguration(task, project);
  const activityPanel = <TaskActivityPanel task={task} tasks={project.tasks} initiallyOpen={props.initialActivityOpen}
        activity={current ? project.taskActivity?.[task.id] : undefined}
        checks={[...(result?.checks ?? []), ...(current ? task.operation?.checks ?? [] : [])]}/>;
  return <Modal drawer title="Task details" onClose={onClose}>
    <div className="drawer-body task-drawer-body">
      <div className="detail-kicker"><span className="eyebrow">{project.name}</span><span className="detail-status">{taskStatus(task, project.tasks)}</span></div>
      {parent && <button className="parent-link" onClick={() => onOpenTask(parent.id)}>Part of {parent.title} <Icon name="arrow" size={12}/></button>}
      <h1>{task.title}</h1><p className="detail-description">{task.description}</p>
      <div className="detail-agent"><AgentBadge configuration={agentConfiguration} providers={providers} custom={task.configurationMode === 'override'}/><span className="config-origin">{task.configurationMode === 'inherit' ? 'Project defaults' : 'Task override'}</span></div>
      {task.repair?.automatic && task.execution==='running' && <div className="applying-panel"><span className="spinner"/><div><strong>{reassessingRepair(task)?'Boss is reassessing the repair':task.repair.setup?'Fixing project setup…':task.stage==='validation'?'Checking the repair':'Worker is fixing failing checks'}</strong><p>{repairProgress(task)}</p></div></div>}
      {(task.intervention?.kind==='recovery' || needsRecovery(task)) && <RecoveryPanel task={task} busy={busy} instructions={answer} onInstructions={setAnswer} onResolve={(action,instructions)=>{if(task.intervention?.kind==='recovery')void props.onRecover(action,instructions);else onRetry();}} onSettings={props.onProjectSettings}/>}
      {task.intervention && task.intervention.kind!=='recovery' && <section className="question-panel">
        <span className="section-kicker"><Icon name="chat" size={16}/>{task.intervention.kind === 'permission' ? 'Permission needed' : 'Needs your answer'}</span>
        <h3>{task.intervention.prompt}</h3>
        {task.intervention.kind === 'permission' && <p className="field-note">Permission to continue work is separate from accepting its result.</p>}
        <div className="answer-choices">{task.intervention.choices.map(choice => <button className="secondary-button" key={choice} disabled={busy} onClick={() => void onAnswer(choice)}>{choice}</button>)}</div>
        {task.intervention.kind === 'question' && <><label className="sr-only" htmlFor="custom-answer">Your answer</label><textarea id="custom-answer" rows={3} value={answer} onChange={event => setAnswer(event.target.value)} placeholder="Or share your answer…"/><button className="primary-button small" disabled={busy || !answer.trim()} onClick={async () => { if (await onAnswer(answer.trim())) setAnswer(''); }}>Send answer <Icon name="arrow" size={15}/></button></>}
      </section>}
      {task.operation?.error && !task.intervention?.recovery && <div className="detail-error" role="alert"><Icon name="alert"/><div><strong>{task.operation.appliedCommit ? 'Changes were applied; recovery is needed' : 'Integration needs attention'}</strong><p>{task.operation.error}</p></div></div>}
      {task.stage === 'applying' && task.execution === 'running' && !task.repair?.automatic && <div className="applying-panel"><span className="spinner"/><div><strong>Applying your accepted result</strong><p>A worker is integrating the change and checking the committed outcome.</p></div></div>}
      {props.initialActivityOpen && activityPanel}
      <ResultPanel task={task} project={project} selected={result} onSelect={setSelectedId} onPreview={onPreview} onOpenTask={onOpenTask} onOpenArtifact={onOpenArtifact} onSaveArtifact={onSaveArtifact} busy={busy} onPrepareReview={current && canPrepareReview(task) ? () => { void onFeedback('Prepare a user-facing review of this completed outcome. Preserve the requested application behavior and its genuine regression tests. Remove task-only demo components, preview pages, synthetic-data wiring, capture/preview scripts, and review-output ignore rules from the application snapshot; commit that clean application revision first and return its exact applicationCommit. Recreate any needed review scaffolding only in a separate descendant preview snapshot. Preserve unrelated pre-existing fixtures. Provide the most appropriate deliverable: screenshots or a short video of the actual changed UI, a runnable focused preview/example, or the actual written result. Include concrete instructions for what to review. Use labeled fixture data if needed; do not concatenate technical verification reports. If visual evidence is unavailable, explain the specific limitation.'); } : undefined}/>
      {!props.initialActivityOpen && activityPanel}
      {children.length > 0 && <details className="detail-section child-tickets" open={!result}><summary>Work breakdown</summary><div className="section-heading"><h2>Tickets</h2><span>{children.filter(isTicketComplete).length}/{children.length} complete</span></div>
        {children.map(child => <button key={child.id} onClick={() => onOpenTask(child.id)}><span><strong>{child.title}</strong><small>{child.result?.summary || child.plan?.summary || child.description}</small></span><span>{taskStatus(child, project.tasks)}</span><Icon name="chevron" size={13}/></button>)}
        {current && !['backlog', 'complete', 'cancelled'].includes(task.stage) && <button className="secondary-button small combined-button" disabled={busy || !childrenReady || task.execution === 'running'} onClick={onCombined}>{task.result?.kind === 'combined' ? 'Refresh combined result' : 'Prepare combined result'}</button>}
        <p className="field-note">Tickets complete automatically after verification. Boss prepares and checks the combined result for your review. Individual ticket results stay available.</p>
      </details>}
      {selectedId && !result && <div className="revision-notice" role="alert">This retained revision is unavailable. Return to the current result to inspect it or make a new decision.</div>}

      {showFeedback && current && <section className="feedback-panel"><h3>What should change?</h3><textarea autoFocus aria-label="Revision feedback" rows={4} value={feedback} onChange={event => setFeedback(event.target.value)} placeholder="Tell Boss what you’d like revised…"/><button className="primary-button small" disabled={busy || !feedback.trim()} onClick={async () => { if (await onFeedback(feedback.trim())) { setShowFeedback(false); setFeedback(''); setSelectedId(null); } }}>Request changes <Icon name="arrow" size={15}/></button></section>}
      {!!task.feedbackHistory?.length && <section className="detail-section"><h2>Feedback history</h2>{task.feedbackHistory.map((entry, index) => <div className="decision-entry" key={`${entry.resultId}-${index}`}><strong>Revision {Math.max(1, revisions.findIndex(revision => revision.id === entry.resultId) + 1)} · {timeLabel(entry.at)}</strong><p>{entry.text}</p></div>)}</section>}
      <TaskConfiguration task={task} project={project} providers={providers} busy={busy} onSave={onConfiguration}/>
      <TaskSchedulingSection task={task} project={project} busy={busy} onSave={onScheduling}/>
      {task.plan && <section className="detail-section"><h2>The plan</h2><p>{task.plan.summary}</p><ol className="plan-steps">{task.plan.steps.map((step, index) => <li key={index}><span>{index + 1}</span>{step}</li>)}</ol><h3>What success looks like</h3><ul className="criteria">{task.plan.acceptanceCriteria.map((criterion, index) => <li key={index}>{criterion}</li>)}</ul></section>}
      {task.answers.length > 0 && <section className="detail-section"><h2>Decisions</h2>{task.answers.map((entry, index) => <div className="decision-entry" key={index}><strong>{entry.question}</strong><p>{entry.answer}</p></div>)}</section>}
      <details className="task-usage"><summary><Icon name="clock" size={16}/> Usage and timing</summary>
        <UsagePanel title={children.length ? 'Feature usage' : 'Usage'} task={task} family={[task,...children]} runs={[...task.runs, ...children.flatMap(child => child.runs)]}/>
      </details>
      <section className="detail-section"><h2>Activity</h2><ol className="timeline">{task.history.slice().reverse().map(entry => <li key={entry.id}><span className="timeline-dot"/><div><p>{entry.message}</p><time>{timeLabel(entry.at)}</time></div></li>)}</ol></section>
      <details className="technical-details"><summary>Technical details</summary><dl><dt>Task</dt><dd>{task.id}</dd><dt>Ticket</dt><dd>{task.ticketId}</dd><dt>Evidence</dt><dd>{task.evidence}</dd><dt>Execution</dt><dd>{task.execution}</dd>{result && <><dt>Source revision</dt><dd>{result.sourceCommit}</dd></>}{task.operation?.appliedCommit && <><dt>Applied commit</dt><dd>{task.operation.appliedCommit}</dd></>}</dl>
        <h3>Runs and actual configuration</h3>{task.runs.map(run => <div className="technical-run" key={run.id}><strong>{run.role} · {run.status}</strong><span>Requested: {configLabel(run.requestedConfiguration || run.configuration)}</span><span>Launched: {configLabel(run.configuration)}</span><span>Actual: {run.actualConfiguration ? configLabel(run.actualConfiguration) : run.usage?.model || 'Not reported'}</span>{run.providerVersion && <span>Provider version: {run.providerVersion}</span>}<span>{run.usage?.totalTokens !== undefined ? `${run.usage.totalTokens.toLocaleString()} tokens · ${run.usage.status}` : 'Token usage unavailable'}</span>{run.usage?.source && <span>Usage source: {run.usage.source}</span>}{run.usage?.models?.map(model => <div key={model.model} className="model-usage"><strong>{model.model}</strong><span>Input {model.inputTokens?.toLocaleString() ?? 'unavailable'} · output {model.outputTokens?.toLocaleString() ?? 'unavailable'}</span>{model.cachedInputTokens !== undefined && <span>Cached input: {model.cachedInputTokens.toLocaleString()}</span>}{model.reasoningOutputTokens !== undefined && <span>Reasoning output: {model.reasoningOutputTokens.toLocaleString()}</span>}</div>)}{run.summary && <p>{run.summary}</p>}</div>)}
        {!!task.acceptanceHistory?.length && <><h3>Acceptance history</h3>{task.acceptanceHistory.map((acceptance, index) => <p key={index}>{acceptance.action === 'approve' ? 'Approved' : 'Completion requested'} · {acceptance.resultId} · {timeLabel(acceptance.at)}</p>)}</>}
      </details>
      {!task.parentTaskId && task.stage === 'complete' && <section className="archive-task"><div><h3>Finished with this task?</h3><p>Archive it to remove it from the active board. Retained records and results stay recoverable.</p></div><button className="secondary-button small" disabled={busy || task.archiveState === 'archiving'} onClick={onArchive}>{task.archiveState === 'archiving' ? 'Archiving…' : task.archiveState === 'failed' ? 'Retry archive' : 'Archive task'}</button></section>}
    </div>
    <div className="drawer-footer">
      {current && canMoveToBacklog(task) && <button className="secondary-button" disabled={busy} onClick={onMoveToBacklog}>Move to backlog</button>}
      {!current ? <><span className="muted">Viewing an earlier revision</span><button className="primary-button" onClick={() => setSelectedId(null)}>Return to current result</button></> : ticketComplete ? <><span className="complete-note"><Icon name="check"/> Verified · no review needed</span>{parent && <button className="secondary-button" onClick={() => onOpenTask(parent.id)}>View parent task <Icon name="arrow" size={16}/></button>}</> : current && canPrepareReview(task) && !ready && !task.parentTaskId ? <span className="muted">Prepare a clean result above before completing this task.</span> : ready ? <><button className="text-button" disabled={busy} onClick={() => setShowFeedback(true)}>Request changes</button><div><button className="secondary-button" disabled={busy || task.decision === 'approved'} onClick={onApprove}>{task.decision === 'approved' ? 'Approved' : 'Approve only'}</button><button className="primary-button" disabled={busy} onClick={onComplete}><Icon name="check" size={16}/> Complete</button></div></> : task.stage === 'backlog' ? <><button className="text-button" disabled={busy} onClick={onCancel}>Cancel task</button><button className="primary-button" disabled={busy || !canStartTask(task)} onClick={onStart}>Start task <Icon name="arrow" size={16}/></button></> : task.stage === 'cancelled' ? <><span className="muted">{needsRecovery(task) ? 'Resolve the issue above before restarting.' : 'Restart from saved progress or archive this task.'}</span><div>{!task.parentTaskId && <button className="secondary-button" disabled={busy || task.archiveState === 'archiving'} onClick={onArchive}>{task.archiveState === 'archiving' ? 'Archiving…' : task.archiveState === 'failed' ? 'Retry archive' : 'Archive task'}</button>}<button className="primary-button" disabled={busy || !canStartTask(task)} onClick={onStart}><Icon name="play" size={16}/>{task.execution === 'running' ? 'Stopping…' : 'Restart task'}</button></div></> : needsRecovery(task) ? <><span className="muted">Choose a fix above to continue.</span><button className="text-button" disabled={busy || !!task.operation?.appliedCommit} onClick={onCancel}>Cancel task</button></> : task.stage === 'complete' ? <span className="complete-note"><Icon name="check"/> Applied and verified</span> : <><span className="muted">{task.intervention ? 'Waiting for your answer' : 'Updates appear automatically'}</span><button className="text-button" disabled={busy} onClick={onCancel}>Cancel task</button></>}
    </div>
  </Modal>;
}
