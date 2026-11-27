import React, { useEffect, useId, useRef, useState } from 'react';
import type { AgentConfig, ProjectView, ProviderStatus, RecoveryAction, Task } from '../../../contracts/src/index';
import { canComplete, canMoveToBacklog, canStartTask, hasRunningTickets, isTicketComplete, needsAttention, needsRecovery, providerNames, taskStatus, timeLabel } from '../model';
import { TaskSchedulingSection } from '../scheduling';
import { Icon, Modal } from './primitives';
import { ResultPanel, resultRevisions } from './ResultPanel';
import { TaskConfiguration } from './TaskConfiguration';
import { UsagePanel } from './UsagePanel';
import { RecoveryPanel } from './RecoveryPanel';
import { TaskActivityPanel } from './TaskActivity';
import { attentionType, reassessingRepair, repairProgress } from '../recovery';
import { TaskBrief } from './TaskBrief';
import { ReviewLifecycle, IntegrationSummary } from './ReviewLifecycle';
import type { ReviewReference } from '../../../contracts/src/presentation';
import { inlineArtifact } from './ResultArtifact';
import { TaskDetailHeader } from './TaskDetailHeader';
import { AttentionBadge } from './AttentionBadge';
import { QuestionActions } from './QuestionActions';
import { taskConfiguration } from '../operations';

interface Props {
  task: Task; project: ProjectView; providers: ProviderStatus[]; busy: boolean; archiving?: boolean; archiveError?: string; now?: number; initialResultId?: string; initialTab?: TaskDetailTab;
  embedded?: boolean; expanded: boolean; onExpandedChange: (expanded: boolean) => void;
  onReviewContext?: (context?: ReviewReference) => void; onAskBoss: () => void; onClose: () => void; onComplete: () => void; onPreview: (resultId: string) => void;
  onStart: () => void; onMoveToBacklog: () => void; onCancel: () => void; onApprove: () => void;
  onRecover: (action: RecoveryAction, instructions?: string) => Promise<boolean>; onProjectSettings: () => void;
  onAnswer: (answer: string) => Promise<boolean>; onFeedback: (feedback: string, resultId: string) => Promise<boolean>;
  onScheduling: (dependsOn: string[], resources: string[]) => Promise<boolean>;
  onConfiguration: (configuration?: AgentConfig) => Promise<boolean>;
  onArchive: () => void; onCombined: () => void; onOpenTask: (id: string, resultId?: string) => void;
  onOpenArtifact: (resultId: string, path: string) => void; onSaveArtifact: (resultId: string, path: string) => void;
}
const taskTabs = [
  ['overview', 'Brief'],
  ['result', 'Review'],
  ['activity', 'Activity'],
  ['usage', 'Usage'],
] as const;
export type TaskDetailTab = typeof taskTabs[number][0];

const configLabel = (config: AgentConfig) => [providerNames[config.provider], config.model || 'Provider default model', config.effort].filter(Boolean).join(' · ');
export function TaskDetail(props: Props) {
  const { task, project, providers, busy, expanded, onExpandedChange, onClose, onComplete, onPreview, onStart, onMoveToBacklog, onCancel, onApprove, onAnswer, onFeedback, onScheduling, onConfiguration, onArchive, onCombined, onOpenTask, onOpenArtifact, onSaveArtifact } = props;
  const attention = needsAttention(task);
  const recoveryNeeded = needsRecovery(task) && (!task.intervention || task.intervention.kind === 'recovery');
  const children = (task.childTaskIds || []).map(childId => project.tasks.find(child => child.id === childId)).filter((child): child is Task => !!child);
  const childNeedingAttention = children.find(needsAttention);
  const [selectedTab, setSelectedTab] = useState<TaskDetailTab | undefined>(
    props.initialTab ?? (props.initialResultId ? 'result' : undefined),
  );
  const defaultTab = attention || childNeedingAttention ? 'overview' :
    (hasRunningTickets(task, project.tasks) ||
      (!['backlog', 'cancelled', 'complete', 'applying'].includes(task.stage) && ['running', 'queued', 'waiting'].includes(task.execution))) ? 'activity' :
      task.result || task.stage === 'complete' ? 'result' : 'overview';
  const activeTab = selectedTab ?? defaultTab;
  const tabsId = useId();
  const [reviewScrolled, setReviewScrolled] = useState(false);
  const feedbackInput = useRef<HTMLTextAreaElement>(null);
  const feedbackTrigger = useRef<HTMLButtonElement>(null);
  const briefBody = useRef<HTMLDivElement>(null);
  const [showConfiguration, setShowConfiguration] = useState(false);
  const tabId = (tab: TaskDetailTab) => `${tabsId}-tab-${tab}`;
  const [draft, setDraft] = useState<{ resultId: string; text: string; references: string[] }>();
  const [selectedId, setSelectedId] = useState<string | null>(props.initialResultId ?? null);
  const revisions = resultRevisions(task);
  const latestRevision = revisions.at(-1);
  const result = selectedId ? revisions.find(revision => revision.id === selectedId) : task.result;
  const current = !selectedId || selectedId === task.result?.id;
  const [fileCount, setFileCount] = useState<{resultId:string; count:number; truncated:boolean}>();
  const [inspection, setInspection] = useState<ReviewReference>();
  const chosen = inspection?.resultId === result?.id ? inspection : undefined;
  const evidencePath = chosen?.evidencePath || result?.artifacts.find(item => inlineArtifact(item.mediaType))?.path;
  const file = chosen?.file;
  const reviewVisible = activeTab === 'result' && !showConfiguration;
  const onReviewContext = props.onReviewContext;
  useEffect(() => {
    onReviewContext?.(reviewVisible && result ? { resultId: result.id, evidencePath, file } : undefined);
    return () => onReviewContext?.(undefined);
  }, [onReviewContext, reviewVisible, result?.id, evidencePath, file]);
  const ready = current && canComplete(task);
  const feedbackDraft = ready && draft?.resultId === result?.id ? draft : undefined;
  const feedbackReferences = feedbackDraft?.references.length ? `\n\nReview references\n${feedbackDraft.references.map(reference => `- ${reference}`).join('\n')}` : '';
  const feedbackText = (feedbackDraft?.text.trim() ?? '') + feedbackReferences;
  const canSubmitFeedback = !!feedbackDraft?.text.trim() && feedbackText.length <= 20000 && !busy;
  const ticketComplete = current && isTicketComplete(task) && task.stage !== 'complete';
  const childrenReady = children.length > 0 && children.every(child => child.result && child.evidence === 'ready');
  const parent = task.parentTaskId ? project.tasks.find(candidate => candidate.id === task.parentTaskId) : undefined;
  const checks = [...(result?.checks ?? []), ...(current ? task.operation?.checks ?? [] : [])];

  function focusTab(tab: TaskDetailTab) {
    setShowConfiguration(false);
    setSelectedTab(tab);
    if (showConfiguration) requestAnimationFrame(() => document.getElementById(tabId(tab))?.focus());
    else document.getElementById(tabId(tab))?.focus();
  }

  function openFeedback(reference?: string) {
    if (!ready || !result) return;
    setShowConfiguration(false);
    setSelectedTab('result');
    setDraft(previous => {
      const next = previous?.resultId === result.id ? previous : { resultId: result.id, text: '', references: [] };
      return reference && !next.references.includes(reference) ? { ...next, references: [...next.references, reference] } : next;
    });
    requestAnimationFrame(() => feedbackInput.current?.focus());
  }

  function openIssue() {
    if (!attention && childNeedingAttention) {
      onOpenTask(childNeedingAttention.id);
      return;
    }
    focusTab('overview');
    requestAnimationFrame(() => { if (briefBody.current) briefBody.current.scrollTop = 0; });
  }

  const decisions = task.answers.length > 0 && <section className="detail-section"><h2>Decisions</h2>
    {task.answers.map((entry, index) => <div className="decision-entry" key={index}><strong>{entry.question}</strong><p>{entry.answer}</p></div>)}
  </section>;
  const brief = <TaskBrief task={task} checks={checks} onReview={() => focusTab('result')}/>;
  const panels: Record<TaskDetailTab, React.ReactNode> = {
    overview: <>
      {task.repair?.automatic && task.execution==='running' && <div className="applying-panel"><span className="spinner"/><div><strong>{reassessingRepair(task)?'Boss is reassessing the repair':task.repair.setup?'Fixing project setup…':task.stage==='validation'?'Checking the repair':task.repair.reviewIssue?'Repairing review finding':'Worker is fixing failing checks'}</strong><p>{repairProgress(task)}</p></div></div>}
      {recoveryNeeded && <RecoveryPanel key={task.intervention?.id ?? task.id} task={task} busy={busy} onResolve={props.onRecover} onActivity={() => focusTab('activity')}/>}
      {task.intervention && task.intervention.kind!=='recovery' && <section className="question-panel task-question" data-tone={attentionType(task)}>
        <AttentionBadge type={attentionType(task)}/>
        <h3>{task.intervention.prompt}</h3>
        {task.intervention.kind === 'permission'
          ? <><p className="field-note">Permission to continue work is separate from accepting its result.</p><div className="answer-choices">{task.intervention.choices.map(choice => <button className="secondary-button" key={choice} disabled={busy} onClick={() => void onAnswer(choice)}>{choice}</button>)}</div></>
          : <QuestionActions key={task.intervention.id} intervention={task.intervention} provider={providerNames[taskConfiguration(task, project).provider]} busy={busy} onAnswer={onAnswer}/>}
      </section>}
      {task.operation?.error && !recoveryNeeded && <div className="detail-error" role="alert"><Icon name="alert"/><div><strong>{task.operation.appliedCommit ? 'Changes applied. Recovery needed.' : 'Integration needs attention'}</strong><p>{task.operation.error}</p></div></div>}
      {childNeedingAttention && !attention && <div className="question-panel task-ticket-attention">
        <span className="section-kicker"><Icon name="alert" size={15}/>{taskStatus(childNeedingAttention, project.tasks)}</span>
        <button className="text-button" onClick={openIssue}>{childNeedingAttention.title} <Icon name="arrow" size={14}/></button>
      </div>}
      {attention ? <details className="attention-brief-details"><summary>Task brief and history</summary>{brief}{decisions}</details> : brief}
      {children.length > 0 && <section className="detail-section child-tickets"><div className="section-heading"><h2>Tickets</h2><span>{children.filter(isTicketComplete).length}/{children.length} complete</span></div>
        {children.map(child => <button key={child.id} onClick={() => onOpenTask(child.id)}><span><strong>{child.title}</strong><small>{child.result?.summary || child.plan?.summary || child.description}</small></span><span>{taskStatus(child, project.tasks)}</span><Icon name="chevron" size={13}/></button>)}
        {current && !['backlog', 'complete', 'cancelled'].includes(task.stage) && <button className="secondary-button small combined-button" disabled={busy || !childrenReady || task.execution === 'running'} onClick={onCombined}>{task.result?.kind === 'combined' ? 'Refresh combined result' : 'Prepare combined result'}</button>}
        <p className="field-note">Tickets complete automatically after verification. Boss prepares and checks the combined result for your review. Individual ticket results stay available.</p>
      </section>}
      {!attention && decisions}
    </>,
    result: <>
      {feedbackDraft && <form className="feedback-panel" onSubmit={async event => {
        event.preventDefault();
        if (!canSubmitFeedback) return;
        if (await onFeedback(feedbackText, feedbackDraft.resultId)) {
          setDraft(undefined);
          setSelectedId(null);
          setSelectedTab(undefined);
        }
      }}>
        <h3>What should change?</h3>
        <textarea ref={feedbackInput} aria-label="Revision feedback" rows={4} value={feedbackDraft.text} maxLength={20000} onChange={event => setDraft({ ...feedbackDraft, text: event.target.value })} placeholder="Tell Boss what you’d like revised…"/>
        {feedbackDraft.references.length > 0 && <ul className="feedback-references">{feedbackDraft.references.map(reference => <li key={reference}>
          <span>{reference}</span><button className="icon-button" type="button" aria-label={`Remove ${reference}`} onClick={() => setDraft({ ...feedbackDraft, references: feedbackDraft.references.filter(item => item !== reference) })}><Icon name="close" size={14}/></button>
        </li>)}</ul>}
        {feedbackText.length > 20000 && <p className="field-error">Use up to 20,000 characters including references.</p>}
        <div className="feedback-actions">
          <button className="secondary-button small" type="button" onClick={() => { setDraft(undefined); feedbackTrigger.current?.focus(); }}>Cancel</button>
          <button className="primary-button small" type="submit" disabled={!canSubmitFeedback}>Send feedback <Icon name="arrow" size={15}/></button>
        </div>
      </form>}
      {!result && !selectedId && <section className="task-result-empty">
        <p className="detail-description">No result is available yet.</p>
        {latestRevision && <button className="secondary-button small" onClick={() => setSelectedId(latestRevision.id)}>View latest retained revision</button>}
      </section>}
      {current && <IntegrationSummary task={task} project={project} now={props.now ?? Date.now()}/>}
      <ResultPanel key={result?.id ?? 'empty'} onFileCount={setFileCount} evidencePath={evidencePath} onSelectEvidence={path => result && setInspection({resultId:result.id, evidencePath:path})}
        onDiscuss={ref => { setInspection(ref); props.onAskBoss(); }} task={task} project={project} selected={result} active={activeTab === 'result' && !showConfiguration}
        onSelect={id => setSelectedId(id === task.result?.id ? null : id)} onPreview={onPreview} onOpenTask={onOpenTask} onOpenArtifact={onOpenArtifact} onSaveArtifact={onSaveArtifact}
        busy={busy} onReference={ready ? openFeedback : undefined} onPrepareReview={ready && result ? async () => {
        if (await onFeedback('Prepare a user-facing review of this completed outcome. Preserve the application behavior and keep review-only scaffolding in its separate preview snapshot. Provide the most appropriate deliverable: screenshots or a short video of the actual changed UI, a runnable focused preview/example, or the actual written result. Include concrete instructions for what to review. Use labeled fixture data if needed; do not concatenate technical verification reports. If visual evidence is unavailable, explain the specific limitation.', result.id)) {
          setSelectedId(null);
          setSelectedTab(undefined);
        }
      } : undefined}/>
      {selectedId && !result && <div className="revision-notice" role="alert">This retained revision is unavailable. Return to the current result to inspect it or make a new decision.</div>}
    </>,
    activity: <>
      <TaskActivityPanel task={task} tasks={project.tasks} active={activeTab === 'activity' && !showConfiguration}
        activity={current ? project.taskActivity?.[task.id] : undefined}
        checks={checks}/>
    </>,
    usage: <>
      <UsagePanel title={children.length ? 'Feature usage' : 'Usage'} task={task} family={[task,...children]} runs={[...task.runs, ...children.flatMap(child => child.runs)]}/>
      <details className="technical-details"><summary>Technical details</summary><dl><dt>Task</dt><dd>{task.id}</dd><dt>Ticket</dt><dd>{task.ticketId}</dd><dt>Evidence</dt><dd>{task.evidence}</dd><dt>Execution</dt><dd>{task.execution}</dd>{result && <><dt>Source revision</dt><dd>{result.sourceCommit}</dd></>}{task.operation?.appliedCommit && <><dt>Applied commit</dt><dd>{task.operation.appliedCommit}</dd></>}</dl>
        <h3>Runs and actual configuration</h3>{task.runs.map(run => <div className="technical-run" key={run.id}><strong>{run.role} · {run.status}</strong><span>Requested: {configLabel(run.requestedConfiguration || run.configuration)}</span><span>Launched: {configLabel(run.configuration)}</span><span>Actual: {run.actualConfiguration ? configLabel(run.actualConfiguration) : run.usage?.model || 'Not reported'}</span>{run.providerVersion && <span>Provider version: {run.providerVersion}</span>}<span>{run.usage?.totalTokens !== undefined ? `${run.usage.totalTokens.toLocaleString()} tokens · ${run.usage.status}` : 'Token usage unavailable'}</span>{run.usage?.source && <span>Usage source: {run.usage.source}</span>}{run.usage?.models?.map(model => <div key={model.model} className="model-usage"><strong>{model.model}</strong><span>Input {model.inputTokens?.toLocaleString() ?? 'unavailable'} · output {model.outputTokens?.toLocaleString() ?? 'unavailable'}</span>{model.cachedInputTokens !== undefined && <span>Cached input: {model.cachedInputTokens.toLocaleString()}</span>}{model.reasoningOutputTokens !== undefined && <span>Reasoning output: {model.reasoningOutputTokens.toLocaleString()}</span>}</div>)}{run.summary && <p>{run.summary}</p>}</div>)}
        {!!task.acceptanceHistory?.length && <><h3>Acceptance history</h3>{task.acceptanceHistory.map((acceptance, index) => <p key={index}>{acceptance.action === 'approve' ? 'Approved' : 'Completion requested'} · {acceptance.resultId} · {timeLabel(acceptance.at)}</p>)}</>}
      </details>
    </>,
  };
  const archiving = props.archiving || task.archiveState === 'archiving';
  const archiveButton = !task.parentTaskId && <button className="secondary-button" disabled={busy || archiving} onClick={onArchive}>
    {archiving ? 'Archiving…' : (props.archiveError || task.archiveState === 'failed') ? 'Retry archive' : 'Archive task'}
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
      <div className="task-decision-copy"><strong>{task.decision === 'approved' ? 'Result approved' : 'Awaiting your decision'}</strong>
        <span>Target branch <code>{project.primaryBranch}</code></span>
      </div>
      <div className="task-decision-actions">
        {reviewVisible && <button className="text-button" onClick={props.onAskBoss}><Icon name="chat" size={14}/>Ask Boss</button>}
        <button ref={feedbackTrigger} className="text-button" disabled={busy} onClick={() => openFeedback()}>Request changes</button>
        <button className="secondary-button" disabled={busy || task.decision === 'approved'} title="Record approval and leave integration for later" onClick={onApprove}>{task.decision === 'approved' ? 'Approved' : 'Approve result'}</button>
        <button className="primary-button" disabled={busy} title={`Approve this revision and start a worker to apply it to ${project.primaryBranch}`} onClick={() => { focusTab('result'); onComplete(); }}><Icon name="check" size={16}/> Approve &amp; apply</button>
      </div>
    </>;
    if (task.stage === 'applying' && !attention) {
      const applying = task.integration === 'applying';
      const preparing = task.integration === 'preparing';
      return <>
        <div className="task-integration-status" role="status">
          <span className="small-spinner" aria-hidden="true"/>
          <div className="task-decision-copy"><strong>{applying ? 'Publishing approved changes' : preparing ? 'Preparing approved changes' : 'Integration queued'}</strong>
            <span>{applying ? `Publishing the verified candidate to ${project.primaryBranch}.` : preparing ? 'A worker is reconciling the changes with the current branch and running checks.' : 'Waiting for an integration worker.'}</span>
          </div>
        </div>
        <button className="text-button" disabled={busy || !!task.operation?.appliedCommit} onClick={onCancel}>Cancel task</button>
      </>;
    }
    if (task.stage === 'backlog') return <>
      <button className="text-button" disabled={busy} onClick={onCancel}>Cancel task</button>
      <button className="primary-button" disabled={busy || !canStartTask(task)} onClick={onStart}>Start task <Icon name="arrow" size={16}/></button>
    </>;
    if (task.stage === 'cancelled') return <>
      <span className="muted">{recoveryNeeded ? 'Resolve the issue in Brief before restarting.' : 'Restart from saved progress or archive this task.'}</span>
      <div>
        {archiveButton}
        <button className="primary-button" disabled={busy || !canStartTask(task)} onClick={onStart}><Icon name="play" size={16}/>{task.execution === 'running' ? 'Stopping…' : 'Restart task'}</button>
      </div>
    </>;
    if (task.stage === 'complete' && !recoveryNeeded) return <span className="complete-note"><Icon name="check"/> Applied and verified</span>;
    return <>
      {!attention && childNeedingAttention && <button className="text-button" onClick={openIssue}>Review issue</button>}
      <button className="text-button" disabled={busy || (recoveryNeeded && !!task.operation?.appliedCommit)} onClick={onCancel}>Cancel task</button>
    </>;
  }

  const taskActions = <>
    {current && canMoveToBacklog(task) && <button className="secondary-button" disabled={busy} onClick={onMoveToBacklog}>Move to backlog</button>}
    {footerActions()}
    {current && task.stage === 'complete' && archiveButton}
  </>;
  const configurationId = `${tabsId}-configuration`;
  return <Modal drawer embedded={props.embedded} title="Task details" heading={reviewVisible && result ? <span className="studio-breadcrumb"><Icon name="grid" size={14}/>{project.name}<span>/</span>Review Studio</span> : undefined} onClose={onClose} className={`task-workspace${reviewVisible && result ? ' studio-workspace' : ''}${reviewVisible && reviewScrolled ? ' studio-scrolled' : ''}${expanded ? ' task-workspace-expanded' : ''}`} headerActions={
    <div className="task-window-actions">
      <button type="button" className="secondary-button small" onClick={props.onAskBoss}><Icon name="chat" size={15}/>Ask Boss</button>
      <button type="button" className="icon-button" title="Task configuration" aria-label="Task configuration" aria-expanded={showConfiguration}
        aria-controls={configurationId} onClick={() => setShowConfiguration(value => !value)}><Icon name="settings" size={17}/></button>
      {!props.embedded && <button type="button" className="icon-button" aria-label={expanded ? 'Restore quick view' : 'Expand task view'}
        title={expanded ? 'Restore quick view' : 'Expand task view'} onClick={() => onExpandedChange(!expanded)}><Icon name={expanded ? 'collapse' : 'expand'} size={18}/></button>}
    </div>
  }>
    {archiving && (task.parentTaskId || !['cancelled', 'complete'].includes(task.stage)) && <p role="status">Archiving…</p>}
    {props.archiveError && <p className="detail-error" role="alert">{props.archiveError}</p>}
    <TaskDetailHeader fileCount={fileCount && fileCount.resultId === result?.id ? fileCount : undefined} compact={!!result && reviewVisible} task={task} project={project} providers={providers} children={children} parent={parent} result={result}
      revision={result ? revisions.findIndex(revision => revision.id === result.id) + 1 : undefined}
      current={current} reviewable={ready} now={props.now ?? Date.now()} onAttention={openIssue} onOpenTask={onOpenTask}/>
    {reviewVisible && current && result && <ReviewLifecycle task={task}/>}
    <div className="task-drawer-tabs" role="tablist" aria-label="Task sections" hidden={showConfiguration}>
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
      onScroll={tab === 'result' ? event => {
        const top = event.currentTarget.scrollTop;
        if (top > 100) setReviewScrolled(true);
        else if (top === 0) setReviewScrolled(false);
      } : undefined}
      ref={tab === 'overview' ? briefBody : undefined} tabIndex={0} hidden={activeTab !== tab || showConfiguration}>
      {panels[tab]}
    </div>)}
    <div className="drawer-body task-drawer-body task-settings-panel" role="region" aria-label="Task configuration" tabIndex={0} id={configurationId} hidden={!showConfiguration}>
      <h2>Task configuration</h2>
      <TaskConfiguration task={task} project={project} providers={providers} busy={busy} onSave={onConfiguration}/>
      <TaskSchedulingSection task={task} project={project} busy={busy} onSave={onScheduling}/>
    </div>
    <div className="drawer-footer task-drawer-footer">
      {attention && current ? <>
        <details className="attention-more"><summary>More actions</summary><div>
          {recoveryNeeded && <button className="text-button" disabled={busy} onClick={props.onProjectSettings}>Project settings</button>}
          {taskActions}
        </div></details>
        {(activeTab !== 'overview' || showConfiguration) && <button className="text-button" onClick={openIssue}>Review issue <Icon name="arrow" size={14}/></button>}
      </> : taskActions}
    </div>
  </Modal>;
}
