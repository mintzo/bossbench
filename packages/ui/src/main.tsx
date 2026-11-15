import React, { useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { AgentConfig, AppCommand, BossbenchAPI, ProjectView, ProviderId, ProviderStatus, SchedulingSettings, SchedulingStatus, Snapshot, Task } from '../../contracts/src/index';
import { canComplete, columnDropAction, columnDropLabels, columnFor, columns, isWaiting, latestUpdate, needsAnswer, needsRecovery, parseResourceKeys, providerNames, stageNames, taskStatus, timeLabel, type ColumnId } from './model';
import { Icon, Modal } from './components/primitives';
import { TaskCard } from './components/TaskCard';
import { TaskComposer } from './components/TaskComposer';
import { BossConversationPanel } from './components/BossConversationPanel';
import { projectRuns } from './usage';
import { ConnectProject } from './components/ConnectProject';
import { ProjectSettings } from './components/ProjectSettings';
import { TaskDetail } from './components/TaskDetail';
import { ArchivePanel } from './components/ArchivePanel';
import { FeedbackDialog } from './components/FeedbackDialog';
import { UsagePanel } from './components/UsagePanel';
import './styles.css';
import './features.css';
import './chat.css';

declare global { interface Window { bossbench?: BossbenchAPI } }
const id = () => crypto.randomUUID();
function App() {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [projectId, setProjectId] = useState('');
  const [panel, setPanel] = useState<'task' | 'boss' | 'settings' | 'connect' | 'status' | 'archive' | null>(null);
  const [taskId, setTaskId] = useState<string | null>(null);
  const [taskResultId, setTaskResultId] = useState<string | null>(null);
  const openTask = (id: string, resultId?: string) => { setTaskResultId(resultId ?? null); setTaskId(id); };
  const [draggedTask, setDraggedTask] = useState<string | null>(null);
  const [feedbackTaskId, setFeedbackTaskId] = useState<string | null>(null);
  const [expandedTasks, setExpandedTasks] = useState<Set<string>>(new Set());
  const api = window.bossbench;
  const acceptSnapshot = useCallback((next: Snapshot) => setSnapshot(current => !current || next.updatedAt >= current.updatedAt ? next : current), []);
  const refresh = useCallback(async () => {
    setLoading(true); setError('');
    try {
      if (!api) throw new Error('Open Bossbench in its desktop app to connect to your local projects.');
      acceptSnapshot(await api.snapshot());
    } catch (error) { setError(error instanceof Error ? error.message : String(error)); }
    finally { setLoading(false); }
  }, [api, acceptSnapshot]);
  useEffect(() => {
    const unsubscribe = api?.subscribe(acceptSnapshot);
    void refresh();
    const health = api ? setInterval(() => { void api.snapshot().then(acceptSnapshot).catch(error => setError(error instanceof Error ? error.message : String(error))); }, 15_000) : undefined;
    return () => { unsubscribe?.(); if (health) clearInterval(health); };
  }, [api, acceptSnapshot, refresh]);
  useEffect(() => {
    if (snapshot && !snapshot.projects.some(p => p.id === projectId)) setProjectId(snapshot.projects[0]?.id || '');
  }, [snapshot, projectId]);
  const project = snapshot?.projects.find(p => p.id === projectId);
  const selectedTask = project?.tasks.find(t => t.id === taskId);
  const dragged = project?.tasks.find(task => task.id === draggedTask);
  useEffect(() => { setDraggedTask(null); }, [projectId]);
  async function send(command: AppCommand): Promise<boolean> {
    if (!api) return false;
    setBusy(true); setError('');
    try {
      const next = await api.command(command);
      if (command.type === 'connectProject' || command.type === 'createSample') {
        const connected = next.projects.find(candidate => !snapshot?.projects.some(existing => existing.id === candidate.id));
        if (connected) setProjectId(connected.id);
      }
      acceptSnapshot(next); return true;
    }
    catch (error) { setError(error instanceof Error ? error.message : String(error)); return false; }
    finally { setBusy(false); }
  }
  const taskCommand = (type: 'startTask' | 'retryTask' | 'cancelTask' | 'moveToBacklog', task: Task) => send({ type, commandId: id(), projectId: project!.id, taskId: task.id });
  const complete = (task: Task) => {
    if (canComplete(task)) void send({ type: 'complete', commandId: id(), projectId: project!.id, taskId: task.id, resultId: task.result!.id });
  };
  const dropTask = (column: ColumnId) => {
    setDraggedTask(null);
    if (busy || !dragged) return;
    const action = columnDropAction(dragged, column);
    if (action === 'complete') complete(dragged);
    else if (action) void taskCommand(action, dragged);
  };
  const openPreview = async (task: Task, resultId?: string) => {
    try { await api?.openPreview(project!.id, task.id, resultId); }
    catch (error) { setError(error instanceof Error ? error.message : String(error)); }
  };
  const refreshProviders = () => { void send({ type: 'refreshProviders', commandId: id() }); };
  async function nativeAction(action: () => Promise<unknown>) {
    setBusy(true); setError('');
    try { await action(); } catch (error) { setError(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  }
  const importProject = () => void nativeAction(async () => {
    const next = await api?.importProject?.();
    if (next) { const imported = next.projects.find(candidate => !snapshot?.projects.some(existing => existing.id === candidate.id)); acceptSnapshot(next); if (imported) setProjectId(imported.id); setPanel(null); setTaskId(null); }
  });
  const exportProject = () => void nativeAction(() => api!.exportProject!(project!.id));
  const archiveTask = async (task: Task) => { if (await send({ type: 'archiveTask', commandId: id(), projectId: project!.id, taskId: task.id })) setTaskId(null); };
  const approveTask = (task: Task) => { if (task.result && canComplete(task)) void send({ type: 'approve', commandId: id(), projectId: project!.id, taskId: task.id, resultId: task.result.id }); };
  const feedbackTask = project?.tasks.find(task => task.id === feedbackTaskId);
  const rootTasks = project?.tasks.filter(task => !task.parentTaskId) || [];
  const ticketCount = project?.tasks.filter(task => !!task.parentTaskId).length || 0;
  const questions = project?.tasks.filter(needsAnswer) || [];
  const recoveries = project?.tasks.filter(task => needsRecovery(task) || task.intervention?.kind === 'recovery') || [];
  const results = rootTasks.filter(canComplete);
  const active = project?.tasks.filter(t => t.execution === 'running') || [];
  const pendingJobs = project?.tasks.filter(task => isWaiting(task, project.tasks)) || [];
  const done = rootTasks.filter(t => t.stage === 'complete');
  const renderCard = (task: Task, nested = false): React.ReactNode => {
    const children = (task.childTaskIds || []).map(childId => project!.tasks.find(child => child.id === childId)).filter((child): child is Task => !!child);
    return <div className={nested ? 'nested-ticket' : 'task-group'} key={task.id}>
      <TaskCard task={task} activity={project!.taskActivity?.[task.id]} busy={busy} onOpen={() => openTask(task.id)} onComplete={() => complete(task)} onStart={() => void taskCommand('startTask', task)} onMoveToBacklog={() => void taskCommand('moveToBacklog', task)} onRetry={() => void taskCommand('retryTask', task)} onDrag={() => setDraggedTask(task.id)} onDragEnd={() => setDraggedTask(null)}
        onApprove={() => approveTask(task)} onRequestChanges={() => setFeedbackTaskId(task.id)} onArchive={() => void archiveTask(task)} children={children} expanded={expandedTasks.has(task.id)}
        onToggleChildren={() => setExpandedTasks(current => { const next = new Set(current); if (next.has(task.id)) next.delete(task.id); else next.add(task.id); return next; })}/>
      {expandedTasks.has(task.id) && children.map(child => renderCard(child, true))}
    </div>;
  };
  return <div className="app">
    <aside className="sidebar">
      <div className="brand"><span className="brand-mark">b<span/></span><span>bossbench<span className="brand-dot">.</span></span></div>
      <div className="workspace-label"><span className="workspace-avatar">Y</span><div>Your workspace<small>Local on this Mac</small></div><span className="live-dot"/></div>
      <div className="sidebar-label">PROJECTS<button aria-label="Connect project" className="icon-button" onClick={() => setPanel('connect')} disabled={!snapshot}><Icon name="plus" size={16}/></button></div>
      <nav aria-label="Projects" className="project-list">
        {snapshot?.projects.map(p => <button key={p.id} className={`project-link ${projectId === p.id ? 'selected' : ''}`} onClick={() => { setProjectId(p.id); setTaskId(null); setPanel(null); }}><span className="project-initial">{p.name.slice(0, 1).toUpperCase()}</span><span>{p.name}</span>{p.tasks.filter(task => needsAnswer(task) || needsRecovery(task)).length > 0 && <span className="attention-count">{p.tasks.filter(task => needsAnswer(task) || needsRecovery(task)).length}</span>}</button>)}
        {!snapshot?.projects.length && <p className="sidebar-empty">Your projects will appear here.</p>}
      </nav>
      <button className="sidebar-add" onClick={() => setPanel('connect')} disabled={!snapshot}><Icon name="plus" size={16}/> Connect a project</button>
      <div className="sidebar-bottom"><div className="sidebar-label">YOUR AGENTS</div>{snapshot?.providers.map(provider => <div className="provider-status" key={provider.id}><span className={`status-dot ${provider.ready ? 'green' : 'slate'}`}/><span>{providerNames[provider.id]}</span><small>{provider.ready ? 'Ready' : 'Unavailable'}</small></div>)}<div className="local-note"><Icon name="folder" size={15}/><span>Your projects stay on your computer.</span></div><div className="sidebar-footer"><span className="footer-avatar">Y</span><span>Your workspace</span><span className="version">Local</span></div></div>
    </aside>
    <main className="main">
      <header className="topbar"><div className="breadcrumb"><Icon name="folder" size={16}/><span>Workspace</span><Icon name="chevron" size={12}/><strong>{project?.name || 'Getting started'}</strong></div><span className="local-badge"><span className="status-dot green"/> Local workspace</span></header>
      {project && <nav className="project-tabs" aria-label="Project navigation"><div className="tabs"><button className="tab active" aria-current="page"><Icon name="grid" size={16}/> Board</button><button className="tab" onClick={() => setPanel('boss')}><Icon name="chat" size={16}/> Talk to Boss</button><button className="tab" onClick={() => setPanel('status')}><Icon name="activity" size={16}/> Project status</button><button className="tab" onClick={() => setPanel('archive')}><Icon name="folder" size={16}/> Archived{project.archives?.length ? ` (${project.archives.length})` : ''}</button></div><div className="project-actions"><button className="tab settings-tab" onClick={() => setPanel('settings')}><Icon name="settings" size={16}/> Settings</button><button className="primary-button small" onClick={() => setPanel('task')}><Icon name="plus" size={16}/> Add task</button></div></nav>}
      <div className="workspace-content" key={project?.id || 'welcome'}>
      {error && <div className="error-banner" role="alert"><Icon name="alert"/><span>{error}</span><button className="text-button" onClick={() => void refresh()}>Reconnect</button><button className="icon-button" aria-label="Dismiss error" onClick={() => setError('')}><Icon name="close" size={16}/></button></div>}
      {loading && !snapshot ? <div className="center-state"><div className="spinner"/><h2>Opening your workspace</h2><p>Connecting to your local team…</p></div> : !snapshot ? <div className="center-state"><div className="empty-symbol"><Icon name="folder" size={30}/></div><h1>Your workspace is offline</h1><p>Launch the desktop app to work with your local agents and repositories.</p><button className="primary-button" onClick={() => void refresh()}><Icon name="retry"/> Try again</button></div> : !project ? <div className="welcome"><span className="eyebrow">A LITTLE DIRECTION. A LOT OF PROGRESS.</span><h1>Make room for<br/>your next big idea.</h1><p>Bring a project. Tell Boss what you want to achieve.<br/>Your team will take it from there.</p><div className="welcome-readiness">{snapshot.readiness?.git.ready === false && <div className="detail-error"><Icon name="alert"/><div><strong>Git needs setup</strong><p>{snapshot.readiness.git.message || "Install Git or the macOS command line tools, then refresh connections."}</p><button className="text-button" disabled={busy} onClick={refreshProviders}>Refresh connections</button></div></div>}</div><div className="welcome-actions"><button className="primary-button" onClick={() => setPanel('connect')}><Icon name="folder"/> Connect a project</button><button className="secondary-button" disabled={busy || snapshot.readiness?.git.ready === false} onClick={() => void send({ type: 'createSample', commandId: id(), provider: 'fake' })}>Try the sample <Icon name="arrow"/></button></div><div className="welcome-steps"><div><span>01</span><h3>Describe the outcome</h3><p>Boss turns your idea into a clear plan.</p></div><div><span>02</span><h3>Let your team work</h3><p>Follow the progress, answer what matters.</p></div><div><span>03</span><h3>Make it complete</h3><p>Review if you like. Apply when you’re ready.</p></div></div><div className="welcome-footnote"><Icon name="spark" size={16}/> The sample uses a demo agent. No account required.</div></div> : <>
        <section className="project-pulse" aria-label="Project activity"><div className="boss-avatar"><Icon name="spark" size={22}/></div><div className="pulse-copy"><strong>{questions.length ? `${questions.length} ${questions.length === 1 ? 'decision needs' : 'decisions need'} your input` : results.length ? `${results.length} ${results.length === 1 ? 'result is' : 'results are'} ready for you` : recoveries.length ? 'Some work needs attention' : active.length ? 'Your team is making progress' : pendingJobs.length ? 'Work is waiting to start' : done.length ? 'Your latest work is complete' : 'Ready when you are'}<span className="boss-tag">BOSS</span></strong><p>{questions.length ? 'Answer a question to move the affected work forward.' : results.length ? 'Take a look, ask for a revision, or complete directly from a card.' : recoveries.length ? 'Open a recovery request to see what happened and choose the next step.' : active.length ? `${active.length} ${active.length === 1 ? 'work item is' : 'work items are'} running${pendingJobs.length ? ` · ${pendingJobs.length} queued or waiting` : ''}. Updates appear as work moves forward.` : pendingJobs.length ? `${pendingJobs.length} ${pendingJobs.length === 1 ? 'task is' : 'tasks are'} waiting for prerequisites or an available slot. Check a card for the reason.` : done.length ? 'Accepted changes have been applied and verified.' : 'Describe an outcome and Boss will organize the next steps.'}</p></div><div className="pulse-summary"><span><b>{active.length}</b> In progress</span><span><b>{results.length}</b> Ready</span><span><b>{done.length}</b> Complete</span></div></section>
        {questions.length > 0 && <section className="attention-strip" aria-label="Needs your answer"><span><span className="status-dot amber"/> Needs your answer</span>{questions.map(task => <button key={task.id} onClick={() => openTask(task.id)}>{task.title}<Icon name="arrow" size={14}/></button>)}</section>}
        {recoveries.length > 0 && <section className="attention-strip recovery-strip" aria-label="Recovery needed"><span><Icon name="alert" size={14}/> Needs attention</span>{recoveries.map(task => <button key={task.id} onClick={() => openTask(task.id)}>{task.title}<Icon name="arrow" size={14}/></button>)}</section>}
        <div className="board-toolbar"><span>{rootTasks.length} {rootTasks.length === 1 ? 'task' : 'tasks'}{ticketCount ? ` · ${ticketCount} tickets` : ''}<span className="toolbar-divider"/>{providerNames[project.defaults.provider]}<span className="muted"> · project default</span></span><span className="updated">{snapshot.scheduling && <span className="queue-summary">{snapshot.scheduling.activeJobs}/{snapshot.scheduling.globalLimit} active · {snapshot.scheduling.queuedJobs} queued on this Mac</span>}<span className="status-dot green"/> Updated {timeLabel(snapshot.updatedAt)}</span></div>
        <section className="board" aria-label="Task board">{columns.map(column => {
          const tasks = project.tasks.filter(task => !task.parentTaskId && columnFor(task, project.tasks) === column.id);
          const action = !busy && dragged ? columnDropAction(dragged, column.id) : undefined;
          return <div key={column.id} data-column={column.id} className={`board-column ${action ? 'drop-target' : ''}`} onDragOver={event => { event.dataTransfer.dropEffect = action ? 'move' : 'none'; if (action) event.preventDefault(); }} onDrop={event => { event.preventDefault(); dropTask(column.id); }}>
            <div className="column-heading"><span className={`status-dot ${column.dot}`}/><h2>{column.label}</h2><span className="column-count">{tasks.length}</span>{column.id === 'backlog' && <button className="icon-button" aria-label="Add task to backlog" onClick={() => setPanel('task')}><Icon name="plus" size={16}/></button>}</div><p className="column-description">{action ? columnDropLabels[action] : column.description}</p>
            <div className="column-cards">{tasks.map(task => renderCard(task))}</div>
            {!tasks.length && <div className={`column-empty ${column.id === 'backlog' ? 'add-empty' : ''}`}>{column.id === 'backlog' && !action ? <button onClick={() => setPanel('task')}><Icon name="plus" size={16}/> Add an idea</button> : <><Icon name={column.id === 'complete' ? 'check' : column.id === 'results' ? 'spark' : column.id === 'attention' ? 'alert' : 'clock'} size={20}/><span>{action ? columnDropLabels[action] : 'Nothing here yet'}</span></>}</div>}
          </div>;
        })}</section>
        <div className="board-footer"><span><Icon name="check" size={14}/> Complete accepts and applies the selected result.</span><span>Inspecting results is always optional.</span></div>
      </>}
      </div>
    </main>
    {panel === 'task' && project && <TaskComposer title="Add a task" project={project} providers={snapshot!.providers} busy={busy} onClose={() => setPanel(null)} onSubmit={async (description, start, configuration, dependsOn, resources) => { if (await send({ type: 'createTask', commandId: id(), projectId: project.id, description, start, configuration, dependsOn, resources })) setPanel(null); }}/>}
    {panel === 'boss' && project && <BossConversationPanel key={project.id} project={project} providers={snapshot!.providers} busy={busy} onClose={() => setPanel(null)} onSettings={() => setPanel('settings')} onOpenTask={taskId => { setPanel(null); openTask(taskId); }} onSend={message => send({ type: 'sendBossMessage', commandId: id(), projectId: project.id, message })} onRetry={turnId => void send({ type: 'retryBossMessage', commandId: id(), projectId: project.id, turnId })} onCancel={turnId => void send({ type: 'cancelBossMessage', commandId: id(), projectId: project.id, turnId })}/>}
    {panel === 'connect' && snapshot && <ConnectProject providers={snapshot.providers} readiness={snapshot.readiness} onRefresh={refreshProviders} onImport={api?.importProject ? importProject : undefined} busy={busy} chooseDirectory={() => api!.chooseDirectory()} onClose={() => setPanel(null)} onConnect={async (path, provider, recipe) => { if (await send({ type: 'connectProject', commandId: id(), path, provider, recipe })) setPanel(null); }} onSample={async provider => { if (await send({ type: 'createSample', commandId: id(), provider })) setPanel(null); }}/>}
    {panel === 'settings' && project && <ProjectSettings key={project.id} project={project} scheduling={snapshot!.scheduling} providers={snapshot!.providers} allowances={snapshot!.allowances} onRefresh={refreshProviders} onExport={api?.exportProject ? exportProject : undefined} onImport={api?.importProject ? importProject : undefined} busy={busy} onClose={() => setPanel(null)} onSave={async (configuration, scheduling, recipe) => { if (await send({ type: 'updateDefaults', commandId: id(), projectId: project.id, configuration }) && await send({ type: 'updateScheduling', commandId: id(), projectId: project.id, ...scheduling }) && await send({ type: 'updateRecipe', commandId: id(), projectId: project.id, recipe })) setPanel(null); }}/>}
    {panel === 'status' && project && <Modal title="Project status" onClose={() => setPanel(null)}><div className="modal-body"><p className="intro-copy">Recorded activity for {project.name}. Updated {timeLabel(snapshot!.updatedAt)}.</p><div className="status-grid">{[['In progress', active.length], ['Results ready', results.length], ['Needs your answer', questions.length], ['Complete', done.length]].map(([label, value]) => <div key={label}><strong>{value}</strong><span>{label}</span></div>)}</div><h3>Latest updates</h3><div className="activity-list">{project.tasks.slice().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 6).map(task => <button key={task.id} onClick={() => { setPanel(null); openTask(task.id); }}><span><strong>{task.title}</strong><small>{latestUpdate(task)}</small></span><span>{timeLabel(task.updatedAt)}</span></button>)}{!project.tasks.length && <p className="muted">There’s no recorded work yet. Add a task to get started.</p>}</div><UsagePanel title="Project usage" runs={projectRuns(project)} incompleteReason={project.archivedUsageError}/></div></Modal>}
    {panel === 'archive' && project && <ArchivePanel project={project} busy={busy} onClose={() => setPanel(null)} onRestore={taskId => send({ type: 'restoreTask', commandId: id(), projectId: project.id, taskId })} onExport={api?.exportProject ? exportProject : undefined}/>}
    {feedbackTask && project && <FeedbackDialog title={feedbackTask.title} busy={busy} onClose={() => setFeedbackTaskId(null)} onSubmit={feedback => send({ type: 'requestChanges', commandId: id(), projectId: project.id, taskId: feedbackTask.id, feedback })}/>}
    {selectedTask && project && <TaskDetail key={`${selectedTask.id}:${taskResultId || 'current'}`} initialResultId={taskResultId || undefined} task={selectedTask} project={project} providers={snapshot!.providers} busy={busy} onClose={() => setTaskId(null)} onComplete={() => complete(selectedTask)} onPreview={resultId => void openPreview(selectedTask, resultId)} onRetry={() => void taskCommand('retryTask', selectedTask)} onRecover={(action, instructions) => send({ type: 'resolveRecovery', commandId: id(), projectId: project.id, taskId: selectedTask.id, interventionId: selectedTask.intervention!.id, action, instructions })} onProjectSettings={() => { setTaskId(null); setPanel('settings'); }} onStart={() => void taskCommand('startTask', selectedTask)} onMoveToBacklog={() => void taskCommand('moveToBacklog', selectedTask)} onCancel={() => void taskCommand('cancelTask', selectedTask)} onApprove={() => void send({ type: 'approve', commandId: id(), projectId: project.id, taskId: selectedTask.id, resultId: selectedTask.result!.id })} onAnswer={answer => send({ type: 'answer', commandId: id(), projectId: project.id, taskId: selectedTask.id, interventionId: selectedTask.intervention!.id, answer })} onFeedback={feedback => send({ type: 'requestChanges', commandId: id(), projectId: project.id, taskId: selectedTask.id, feedback })} onScheduling={(dependsOn, resources) => send({ type: 'updateTaskScheduling', commandId: id(), projectId: project.id, taskId: selectedTask.id, dependsOn, resources })} onConfiguration={configuration => send({ type: 'updateTaskConfiguration', commandId: id(), projectId: project.id, taskId: selectedTask.id, configuration })} onArchive={() => void archiveTask(selectedTask)} onCombined={() => void send({ type: 'prepareCombinedResult', commandId: id(), projectId: project.id, taskId: selectedTask.id })} onOpenTask={openTask} onOpenArtifact={(resultId, path) => void nativeAction(() => api!.openArtifact!(project.id, selectedTask.id, resultId, path))} onSaveArtifact={(resultId, path) => void nativeAction(() => api!.saveArtifact!(project.id, selectedTask.id, resultId, path))}/>}
    {error && (panel || selectedTask || feedbackTask) && <div className="error-toast" role="alert"><Icon name="alert" size={17}/><span>{error}</span><button className="icon-button" aria-label="Dismiss error" onClick={() => setError('')}><Icon name="close" size={15}/></button></div>}
    {busy && <div className="saving-indicator" role="status"><span className="small-spinner"/> Saving your request…</div>}
  </div>;
}

createRoot(document.getElementById('root')!).render(<React.StrictMode><App/></React.StrictMode>);
