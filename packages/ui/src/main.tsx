import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { AgentConfig, AppCommand, BossbenchAPI, ProjectView, ProviderId, ProviderStatus, SchedulingSettings, SchedulingStatus, Snapshot, Task } from '../../contracts/src/index';
import { canComplete, columnFor, columns, isWaiting, latestUpdate, needsAnswer, needsRecovery, parseResourceKeys, providerNames, stageNames, taskStatus, timeLabel } from './model';
import { ConcurrencyFields, TaskSchedulingFields, TaskSchedulingSection, validScheduling } from './scheduling';
import './styles.css';

declare global { interface Window { bossbench?: BossbenchAPI } }
const id = () => crypto.randomUUID();
type IconName = 'grid' | 'chat' | 'plus' | 'arrow' | 'check' | 'folder' | 'settings' | 'activity' | 'close' | 'external' | 'clock' | 'chevron' | 'alert' | 'spark' | 'play' | 'retry';
function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  const paths: Record<IconName, React.ReactNode> = {
    grid: <><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></>,
    chat: <path d="M20 11.5a8 8 0 0 1-8 8H5l-3 2v-10a9 9 0 0 1 18 0Z"/>,
    plus: <path d="M12 5v14M5 12h14"/>, arrow: <path d="M5 12h14m-5-5 5 5-5 5"/>, check: <path d="m5 12 4 4L19 6"/>,
    folder: <path d="M3 7a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9H3Z"/>,
    settings: <><path d="m10 3-.8 3-2.6 1L4 6l-2 4 2 2v3l-1 2 3 3 3-1 2 1 1 2 4-1 1-3 2-1 3 1 1-4-2-2v-2l1-3-4-2-2 2-2-1-1-3Z"/><circle cx="12" cy="12" r="3"/></>,
    activity: <path d="M3 12h4l3-8 4 16 3-8h4"/>, close: <path d="m6 6 12 12M18 6 6 18"/>,
    external: <><path d="M13 4h7v7m-9 2 9-9M10 5H5a1 1 0 0 0-1 1v13a1 1 0 0 0 1 1h13a1 1 0 0 0 1-1v-5"/></>,
    clock: <><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></>, chevron: <path d="m9 5 7 7-7 7"/>,
    alert: <><path d="m12 3 10 18H2Z"/><path d="M12 9v5m0 3v1"/></>,
    spark: <><path d="m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5Z"/></>,
    play: <path d="m8 4 12 8-12 8Z"/>, retry: <><path d="M3 10a9 9 0 1 1 2 8M3 4v6h6"/></>,
  };
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>;
}

function Modal({ children, title, onClose, drawer = false }: { children: React.ReactNode; title: string; onClose: () => void; drawer?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement;
    const root = ref.current;
    root?.querySelector<HTMLElement>('button, input, textarea, select')?.focus();
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
      if (event.key === 'Tab' && root) {
        const focusable = [...root.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex="0"]')];
        const first = focusable[0], last = focusable.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    };
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('keydown', key); previous?.focus(); };
  }, []);
  return <div className={`overlay ${drawer ? 'drawer-overlay' : ''}`} onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div className={drawer ? 'drawer' : 'modal'} role="dialog" aria-modal="true" aria-label={title} ref={ref}>
      <div className="modal-heading"><h2>{title}</h2><button className="icon-button" aria-label="Close" onClick={onClose}><Icon name="close"/></button></div>{children}
    </div>
  </div>;
}

function AgentFields({ providers, value, onChange }: { providers: ProviderStatus[]; value: AgentConfig; onChange: (value: AgentConfig) => void }) {
  const provider = providers.find(p => p.id === value.provider);
  const model = provider?.models?.find(m => m.id === value.model);
  return <div className="agent-fields">
    <label>Agent<select value={value.provider} onChange={event => onChange({ provider: event.target.value as ProviderId })}>
      {(['codex', 'claude', 'fake'] as ProviderId[]).map(p => <option key={p} value={p}>{providerNames[p]}{!providers.find(item => item.id === p)?.ready ? ' · unavailable' : ''}</option>)}
    </select></label>
    {!!provider?.models?.length && <label>Model<select value={value.model || ''} onChange={event => onChange({ provider: value.provider, ...(event.target.value ? { model: event.target.value } : {}) })}><option value="">Provider default</option>{provider.models.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}</select></label>}
    {!!model?.efforts.length && <label>Effort<select value={value.effort || ''} onChange={event => onChange({ ...value, effort: event.target.value || undefined })}><option value="">Provider default</option>{model.efforts.map(e => <option key={e} value={e}>{e}</option>)}</select></label>}
    {provider?.message && <p className="field-note">{provider.message}</p>}
    {value.provider === 'fake' && <p className="field-note">The demo agent runs a deterministic sample workflow. It does not use an AI account.</p>}
  </div>;
}

function App() {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [projectId, setProjectId] = useState('');
  const [panel, setPanel] = useState<'task' | 'boss' | 'settings' | 'connect' | 'status' | null>(null);
  const [taskId, setTaskId] = useState<string | null>(null);
  const [draggedTask, setDraggedTask] = useState<string | null>(null);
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
  async function send(command: AppCommand): Promise<boolean> {
    if (!api) return false;
    setBusy(true); setError('');
    try { acceptSnapshot(await api.command(command)); return true; }
    catch (error) { setError(error instanceof Error ? error.message : String(error)); return false; }
    finally { setBusy(false); }
  }
  const taskCommand = (type: 'startTask' | 'retryTask' | 'cancelTask', task: Task) => send({ type, commandId: id(), projectId: project!.id, taskId: task.id });
  const complete = (task: Task) => {
    if (canComplete(task)) void send({ type: 'complete', commandId: id(), projectId: project!.id, taskId: task.id, resultId: task.result!.id });
  };
  const openPreview = async (task: Task) => {
    try { await api?.openPreview(project!.id, task.id); }
    catch (error) { setError(error instanceof Error ? error.message : String(error)); }
  };
  const questions = project?.tasks.filter(needsAnswer) || [];
  const results = project?.tasks.filter(canComplete) || [];
  const active = project?.tasks.filter(t => t.execution === 'running') || [];
  const pendingJobs = project?.tasks.filter(isWaiting) || [];
  const done = project?.tasks.filter(t => t.stage === 'complete') || [];
  return <div className="app">
    <aside className="sidebar">
      <div className="brand"><span className="brand-mark">b<span/></span><span>bossbench<span className="brand-dot">.</span></span></div>
      <div className="workspace-label"><span className="workspace-avatar">Y</span><div>Your workspace<small>Local on this Mac</small></div><span className="live-dot"/></div>
      <div className="sidebar-label">PROJECTS<button aria-label="Connect project" className="icon-button" onClick={() => setPanel('connect')} disabled={!snapshot}><Icon name="plus" size={16}/></button></div>
      <nav aria-label="Projects" className="project-list">
        {snapshot?.projects.map(p => <button key={p.id} className={`project-link ${projectId === p.id ? 'selected' : ''}`} onClick={() => { setProjectId(p.id); setTaskId(null); setPanel(null); }}><span className="project-initial">{p.name.slice(0, 1).toUpperCase()}</span><span>{p.name}</span>{p.tasks.filter(needsAnswer).length > 0 && <span className="attention-count">{p.tasks.filter(needsAnswer).length}</span>}</button>)}
        {!snapshot?.projects.length && <p className="sidebar-empty">Your projects will appear here.</p>}
      </nav>
      <button className="sidebar-add" onClick={() => setPanel('connect')} disabled={!snapshot}><Icon name="plus" size={16}/> Connect a project</button>
      <div className="sidebar-bottom"><div className="sidebar-label">YOUR AGENTS</div>{snapshot?.providers.map(provider => <div className="provider-status" key={provider.id}><span className={`status-dot ${provider.ready ? 'green' : 'slate'}`}/><span>{providerNames[provider.id]}</span><small>{provider.ready ? 'Ready' : 'Unavailable'}</small></div>)}<div className="local-note"><Icon name="folder" size={15}/><span>Your projects stay on your computer.</span></div><div className="sidebar-footer"><span className="footer-avatar">Y</span><span>Your workspace</span><span className="version">Local</span></div></div>
    </aside>
    <main className="main">
      <header className="topbar"><div className="breadcrumb"><Icon name="folder" size={16}/><span>Workspace</span><Icon name="chevron" size={12}/><strong>{project?.name || 'Getting started'}</strong></div><span className="local-badge"><span className="status-dot green"/> Local workspace</span></header>
      {error && <div className="error-banner" role="alert"><Icon name="alert"/><span>{error}</span><button className="text-button" onClick={() => void refresh()}>Reconnect</button><button className="icon-button" aria-label="Dismiss error" onClick={() => setError('')}><Icon name="close" size={16}/></button></div>}
      {loading && !snapshot ? <div className="center-state"><div className="spinner"/><h2>Opening your workspace</h2><p>Connecting to your local team…</p></div> : !snapshot ? <div className="center-state"><div className="empty-symbol"><Icon name="folder" size={30}/></div><h1>Your workspace is offline</h1><p>Launch the desktop app to work with your local agents and repositories.</p><button className="primary-button" onClick={() => void refresh()}><Icon name="retry"/> Try again</button></div> : !project ? <div className="welcome"><span className="eyebrow">A LITTLE DIRECTION. A LOT OF PROGRESS.</span><h1>Make room for<br/>your next big idea.</h1><p>Bring a project. Tell Boss what you want to achieve.<br/>Your team will take it from there.</p><div className="welcome-actions"><button className="primary-button" onClick={() => setPanel('connect')}><Icon name="folder"/> Connect a project</button><button className="secondary-button" disabled={busy} onClick={() => void send({ type: 'createSample', commandId: id(), provider: 'fake' })}>Try the sample <Icon name="arrow"/></button></div><div className="welcome-steps"><div><span>01</span><h3>Describe the outcome</h3><p>Boss turns your idea into a clear plan.</p></div><div><span>02</span><h3>Let your team work</h3><p>Follow the progress, answer what matters.</p></div><div><span>03</span><h3>Make it complete</h3><p>Review if you like. Apply when you’re ready.</p></div></div><div className="welcome-footnote"><Icon name="spark" size={16}/> The sample uses a demo agent. No account required.</div></div> : <>
        <section className="page-heading"><div><div className="eyebrow">YOUR PROJECT AT A GLANCE</div><h1>{project.name}</h1><p>A clear view of what’s moving, what’s ready, and what needs you.</p></div><button className="primary-button" onClick={() => setPanel('task')}><Icon name="plus"/> Add task</button></section>
        <div className="project-tabs"><div className="tabs"><button className="tab active"><Icon name="grid" size={16}/> Board</button><button className="tab" onClick={() => setPanel('boss')}><Icon name="chat" size={16}/> Talk to Boss</button><button className="tab" onClick={() => setPanel('status')}><Icon name="activity" size={16}/> Project status</button></div><button className="tab settings-tab" onClick={() => setPanel('settings')}><Icon name="settings" size={16}/> Settings</button></div>
        <section className="project-pulse" aria-label="Project activity"><div className="boss-avatar"><Icon name="spark" size={22}/></div><div className="pulse-copy"><strong>{questions.length ? `${questions.length} ${questions.length === 1 ? 'decision needs' : 'decisions need'} your input` : results.length ? `${results.length} ${results.length === 1 ? 'result is' : 'results are'} ready for you` : active.length ? 'Your team is making progress' : pendingJobs.length ? 'Work is waiting to start' : done.length ? 'Your latest work is complete' : 'Ready when you are'}<span className="boss-tag">BOSS</span></strong><p>{questions.length ? 'Answer a question to move the affected work forward.' : results.length ? 'Take a look, ask for a revision, or complete directly from a card.' : active.length ? `${active.length} ${active.length === 1 ? 'task is' : 'tasks are'} running${pendingJobs.length ? ` · ${pendingJobs.length} queued or waiting` : ''}. Updates appear as work moves forward.` : pendingJobs.length ? `${pendingJobs.length} ${pendingJobs.length === 1 ? 'task is' : 'tasks are'} waiting for prerequisites or an available slot. Check a card for the reason.` : done.length ? 'Accepted changes have been applied and verified.' : 'Describe an outcome and Boss will organize the next steps.'}</p></div><div className="pulse-summary"><span><b>{active.length}</b> In progress</span><span><b>{results.length}</b> Ready</span><span><b>{done.length}</b> Complete</span></div></section>
        {questions.length > 0 && <section className="attention-strip" aria-label="Needs your answer"><span><span className="status-dot amber"/> Needs your answer</span>{questions.map(task => <button key={task.id} onClick={() => setTaskId(task.id)}>{task.title}<Icon name="arrow" size={14}/></button>)}</section>}
        <div className="board-toolbar"><span>{project.tasks.length} {project.tasks.length === 1 ? 'task' : 'tasks'}<span className="toolbar-divider"/>{providerNames[project.defaults.provider]}<span className="muted"> · project default</span></span><span className="updated">{snapshot.scheduling && <span className="queue-summary">{snapshot.scheduling.activeJobs}/{snapshot.scheduling.globalLimit} active · {snapshot.scheduling.queuedJobs} queued on this Mac</span>}<span className="status-dot green"/> Updated {timeLabel(snapshot.updatedAt)}</span></div>
        <section className="board" aria-label="Task board">{columns.map(column => {
          const tasks = project.tasks.filter(task => columnFor(task) === column.id);
          return <div key={column.id} data-column={column.id} className={`board-column ${column.id === 'complete' && draggedTask ? 'drop-target' : ''}`} onDragOver={event => { if (column.id === 'complete' && draggedTask) event.preventDefault(); }} onDrop={event => { event.preventDefault(); if (column.id === 'complete') { const task = project.tasks.find(t => t.id === draggedTask); if (task) complete(task); } setDraggedTask(null); }}>
            <div className="column-heading"><span className={`status-dot ${column.dot}`}/><h2>{column.label}</h2><span className="column-count">{tasks.length}</span>{column.id === 'backlog' && <button className="icon-button" aria-label="Add task to backlog" onClick={() => setPanel('task')}><Icon name="plus" size={16}/></button>}</div><p className="column-description">{column.description}</p>
            <div className="column-cards">{tasks.map(task => <TaskCard key={task.id} task={task} busy={busy} onOpen={() => setTaskId(task.id)} onComplete={() => complete(task)} onStart={() => void taskCommand('startTask', task)} onRetry={() => void taskCommand('retryTask', task)} onDrag={() => setDraggedTask(task.id)} onDragEnd={() => setDraggedTask(null)}/>)}</div>
            {!tasks.length && <div className={`column-empty ${column.id === 'backlog' ? 'add-empty' : ''}`}>{column.id === 'backlog' ? <button onClick={() => setPanel('task')}><Icon name="plus" size={16}/> Add an idea</button> : <><Icon name={column.id === 'complete' ? 'check' : column.id === 'results' ? 'spark' : 'clock'} size={20}/><span>{column.id === 'complete' && draggedTask ? 'Drop to accept and apply' : 'Nothing here yet'}</span></>}</div>}
          </div>;
        })}</section>
        <div className="board-footer"><span><Icon name="check" size={14}/> Complete accepts and applies the selected result.</span><span>Inspecting results is always optional.</span></div>
      </>}
    </main>
    {(panel === 'task' || panel === 'boss') && project && <TaskComposer title={panel === 'boss' ? 'Talk to Boss' : 'Add a task'} project={project} providers={snapshot!.providers} busy={busy} onClose={() => setPanel(null)} onSubmit={async (description, start, configuration, dependsOn, resources) => { if (await send({ type: 'createTask', commandId: id(), projectId: project.id, description, start, configuration, dependsOn, resources })) setPanel(null); }}/>}
    {panel === 'connect' && snapshot && <ConnectProject providers={snapshot.providers} busy={busy} chooseDirectory={() => api!.chooseDirectory()} onClose={() => setPanel(null)} onConnect={async (path, provider) => { if (await send({ type: 'connectProject', commandId: id(), path, provider })) setPanel(null); }} onSample={async provider => { if (await send({ type: 'createSample', commandId: id(), provider })) setPanel(null); }}/>}
    {panel === 'settings' && project && <ProjectSettings key={project.id} project={project} scheduling={snapshot!.scheduling} providers={snapshot!.providers} busy={busy} onClose={() => setPanel(null)} onSave={async (configuration, scheduling) => { if (await send({ type: 'updateDefaults', commandId: id(), projectId: project.id, configuration }) && await send({ type: 'updateScheduling', commandId: id(), projectId: project.id, ...scheduling })) setPanel(null); }}/>}
    {panel === 'status' && project && <Modal title="Project status" onClose={() => setPanel(null)}><div className="modal-body"><p className="intro-copy">Recorded activity for {project.name}. Updated {timeLabel(snapshot!.updatedAt)}.</p><div className="status-grid">{[['In progress', active.length], ['Results ready', results.length], ['Needs your answer', questions.length], ['Complete', done.length]].map(([label, value]) => <div key={label}><strong>{value}</strong><span>{label}</span></div>)}</div><h3>Latest updates</h3><div className="activity-list">{project.tasks.slice().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 6).map(task => <button key={task.id} onClick={() => { setPanel(null); setTaskId(task.id); }}><span><strong>{task.title}</strong><small>{latestUpdate(task)}</small></span><span>{timeLabel(task.updatedAt)}</span></button>)}{!project.tasks.length && <p className="muted">There’s no recorded work yet. Add a task to get started.</p>}</div></div></Modal>}
    {selectedTask && project && <TaskDetail task={selectedTask} project={project} busy={busy} onClose={() => setTaskId(null)} onComplete={() => complete(selectedTask)} onPreview={() => void openPreview(selectedTask)} onRetry={() => void taskCommand('retryTask', selectedTask)} onStart={() => void taskCommand('startTask', selectedTask)} onCancel={() => void taskCommand('cancelTask', selectedTask)} onApprove={() => void send({ type: 'approve', commandId: id(), projectId: project.id, taskId: selectedTask.id, resultId: selectedTask.result!.id })} onAnswer={answer => send({ type: 'answer', commandId: id(), projectId: project.id, taskId: selectedTask.id, interventionId: selectedTask.intervention!.id, answer })} onFeedback={feedback => send({ type: 'requestChanges', commandId: id(), projectId: project.id, taskId: selectedTask.id, feedback })} onScheduling={(dependsOn, resources) => send({ type: 'updateTaskScheduling', commandId: id(), projectId: project.id, taskId: selectedTask.id, dependsOn, resources })}/>}
    {error && (panel || selectedTask) && <div className="error-toast" role="alert"><Icon name="alert" size={17}/><span>{error}</span><button className="icon-button" aria-label="Dismiss error" onClick={() => setError('')}><Icon name="close" size={15}/></button></div>}
    {busy && <div className="saving-indicator" role="status"><span className="small-spinner"/> Saving your request…</div>}
  </div>;
}

function TaskCard({ task, busy, onOpen, onComplete, onStart, onRetry, onDrag, onDragEnd }: { task: Task; busy: boolean; onOpen: () => void; onComplete: () => void; onStart: () => void; onRetry: () => void; onDrag: () => void; onDragEnd: () => void }) {
  const ready = canComplete(task), issue = needsAnswer(task) || needsRecovery(task);
  return <article data-task-id={task.id} className={`task-card ${issue ? 'needs-attention' : ''} ${task.stage === 'complete' ? 'completed-card' : ''}`} draggable={ready && !busy} onDragStart={event => { event.dataTransfer.setData('text/plain', task.id); event.dataTransfer.effectAllowed = 'move'; onDrag(); }} onDragEnd={onDragEnd}>
    <div className="card-topline"><span className={`task-stage ${issue ? 'amber' : isWaiting(task) ? 'slate' : task.stage === 'complete' ? 'green' : 'blue'}`}>{taskStatus(task)}</span><span className="task-code">{task.id.slice(-6).toUpperCase()}</span></div>
    <button className="card-title" onClick={onOpen}>{task.title}</button><p className="card-summary">{task.result?.summary || task.plan?.summary || task.description}</p>
    {task.stage === 'applying' && task.execution === 'running' && <div className="inline-progress"><span className="small-spinner"/> Applying accepted changes</div>}
    {issue && <button className="card-question" onClick={onOpen}><Icon name="chat" size={15}/><span>{task.intervention?.prompt || task.operation?.error || latestUpdate(task)}</span><Icon name="chevron" size={12}/></button>}
    {isWaiting(task) && <div className="card-waiting"><Icon name="clock" size={14}/><span>{task.waitingReason || (task.execution === 'queued' ? 'Queued for an available slot' : 'Waiting for prerequisite work')}</span></div>}
    {!!task.dependsOn?.length && <button className="dependency-badge" onClick={onOpen}>{task.dependsOn.length} {task.dependsOn.length === 1 ? 'prerequisite' : 'prerequisites'}</button>}
    <div className="card-meta"><span className="agent-avatar"><Icon name={task.stage === 'planning' ? 'spark' : 'activity'} size={12}/></span><span>{task.stage === 'planning' ? 'Boss' : providerNames[task.configuration.provider]}</span><span className="card-time">{timeLabel(task.updatedAt)}</span></div>
    {ready && <div className="card-actions"><button className="secondary-button small" onClick={onOpen}>View result</button><button className="complete-button" disabled={busy} onClick={onComplete}><Icon name="check" size={15}/> Complete</button></div>}
    {task.stage === 'backlog' && <button className="card-start" disabled={busy} onClick={onStart}><Icon name="play" size={14}/> Start task<Icon name="arrow" size={14}/></button>}
    {needsRecovery(task) && !task.intervention && <button className="card-start" disabled={busy} onClick={onRetry}><Icon name="retry" size={14}/> Retry task</button>}
    {task.stage === 'complete' && <div className="complete-note"><Icon name="check" size={14}/> Applied and verified</div>}
  </article>;
}

function TaskComposer({ title, project, providers, busy, onClose, onSubmit }: { title: string; project: ProjectView; providers: ProviderStatus[]; busy: boolean; onClose: () => void; onSubmit: (description: string, start: boolean, configuration: AgentConfig | undefined, dependsOn: string[], resources: string[]) => Promise<void> }) {
  const [description, setDescription] = useState('');
  const [override, setOverride] = useState(false);
  const [dependsOn, setDependsOn] = useState<string[]>([]);
  const [resources, setResources] = useState('');
  const resourceKeys = parseResourceKeys(resources);
  const validTiming = dependsOn.length <= 100 && resourceKeys.length <= 100 && resourceKeys.every(key => key.length <= 200);
  const [configuration, setConfiguration] = useState(project.defaults);
  return <Modal title={title} onClose={onClose}><div className="modal-body"><div className="composer-intro"><div className="boss-avatar"><Icon name="spark" size={22}/></div><div><h3>What would you like to achieve?</h3><p>Share the outcome. Boss will plan the work, ask what matters, and delegate the next steps.</p></div></div><label className="field-label" htmlFor="task-description">Your request</label><textarea id="task-description" autoFocus rows={6} value={description} onChange={event => setDescription(event.target.value)} placeholder="Describe the change you want and what a good result looks like…"/><p className="field-note">Starting a task lets Boss proceed once the plan is clear. Saving to backlog keeps it for later.</p><label className="checkbox-label"><input type="checkbox" checked={override} onChange={event => setOverride(event.target.checked)}/> Choose an agent just for this task</label>{override ? <AgentFields providers={providers} value={configuration} onChange={setConfiguration}/> : <div className="inherited-config"><Icon name="activity" size={15}/>{providerNames[project.defaults.provider]}{project.defaults.model ? ` · ${project.defaults.model}` : ''}<span>Project default</span></div>}<details className="composer-timing"><summary>Timing & shared resources<span>Optional</span></summary><TaskSchedulingFields tasks={project.tasks} dependsOn={dependsOn} resources={resources} onDependencies={setDependsOn} onResources={setResources}/>{!validTiming && <p className="field-error">Use up to 100 prerequisites or resource names, with at most 200 characters per name.</p>}</details></div><div className="modal-footer"><button className="secondary-button" disabled={busy || !description.trim() || !validTiming} onClick={() => void onSubmit(description.trim(), false, override ? configuration : undefined, dependsOn, resourceKeys)}>Save to backlog</button><button className="primary-button" disabled={busy || !description.trim() || !validTiming} onClick={() => void onSubmit(description.trim(), true, override ? configuration : undefined, dependsOn, resourceKeys)}>Start task <Icon name="arrow" size={16}/></button></div></Modal>;
}

function ConnectProject({ providers, busy, chooseDirectory, onConnect, onSample, onClose }: { providers: ProviderStatus[]; busy: boolean; chooseDirectory: () => Promise<string | null>; onConnect: (path: string, provider: ProviderId) => Promise<void>; onSample: (provider: ProviderId) => Promise<void>; onClose: () => void }) {
  const [path, setPath] = useState('');
  const [configuration, setConfiguration] = useState<AgentConfig>({ provider: providers.find(p => p.ready && p.id !== 'fake')?.id || 'fake' });
  const [localError, setLocalError] = useState('');
  return <Modal title="Connect a project" onClose={onClose}><div className="modal-body"><p className="intro-copy">Choose an existing Git repository and the agent you’d like to work with.</p><label className="field-label">Project folder</label><button className="folder-picker" onClick={async () => { try { const folder = await chooseDirectory(); if (folder) setPath(folder); } catch (error) { setLocalError(String(error)); } }}><Icon name="folder"/><span>{path || 'Choose a repository…'}</span><Icon name="chevron" size={16}/></button>{localError && <p role="alert" className="field-error">{localError}</p>}<AgentFields providers={providers} value={configuration} onChange={setConfiguration}/><div className="sample-option"><div><strong>Just looking around?</strong><p>Create a disposable sample project with a demo agent.</p></div><button className="text-button" disabled={busy} onClick={() => void onSample('fake')}>Try sample <Icon name="arrow" size={14}/></button></div></div><div className="modal-footer"><button className="secondary-button" onClick={onClose}>Cancel</button><button className="primary-button" disabled={!path || busy} onClick={() => void onConnect(path, configuration.provider)}>Connect project <Icon name="arrow" size={16}/></button></div></Modal>;
}

function ProjectSettings({ project, scheduling, providers, busy, onClose, onSave }: { project: ProjectView; scheduling?: SchedulingStatus; providers: ProviderStatus[]; busy: boolean; onClose: () => void; onSave: (configuration: AgentConfig, scheduling: SchedulingSettings) => Promise<void> }) {
  const [configuration, setConfiguration] = useState(project.defaults);
  const [limits, setLimits] = useState<SchedulingSettings>({ projectLimit: project.scheduling?.concurrency ?? 2, globalLimit: scheduling?.globalLimit ?? 4, providerLimits: scheduling?.providerLimits ?? {} });
  return <Modal title="Project settings" onClose={onClose}><div className="modal-body"><span className="eyebrow">{project.name}</span><h3>Default task agent</h3><p className="intro-copy">Tasks inherit these choices unless you override them. Active runs keep the configuration they started with.</p><AgentFields providers={providers} value={configuration} onChange={setConfiguration}/><ConcurrencyFields value={limits} onChange={setLimits}/><div className="repository-info"><h3>Repository</h3><p className="mono">{project.repositoryPath}</p><div><span>Primary branch</span><strong>{project.primaryBranch}</strong></div><div><span>Working checkout</span><strong>{project.dirty ? 'Has local changes' : 'Clean'}</strong></div></div><p className="field-note">Agent defaults apply to this project. Concurrency limits marked “all projects” apply across this Mac.</p></div><div className="modal-footer"><button className="secondary-button" onClick={onClose}>Cancel</button><button className="primary-button" disabled={busy || !validScheduling(limits)} onClick={() => void onSave(configuration, limits)}>Save settings</button></div></Modal>;
}

function TaskDetail({ task, project, busy, onClose, onComplete, onPreview, onRetry, onStart, onCancel, onApprove, onAnswer, onFeedback, onScheduling }: { task: Task; project: ProjectView; busy: boolean; onClose: () => void; onComplete: () => void; onPreview: () => void; onRetry: () => void; onStart: () => void; onCancel: () => void; onApprove: () => void; onAnswer: (answer: string) => Promise<boolean>; onFeedback: (feedback: string) => Promise<boolean>; onScheduling: (dependsOn: string[], resources: string[]) => Promise<boolean> }) {
  const [answer, setAnswer] = useState('');
  const [feedback, setFeedback] = useState('');
  const [showFeedback, setShowFeedback] = useState(false);
  const result = task.result;
  const ready = canComplete(task);
  return <Modal drawer title="Task details" onClose={onClose}><div className="drawer-body"><div className="detail-kicker"><span className="eyebrow">{project.name}</span><span className="detail-status">{taskStatus(task)}</span></div><h1>{task.title}</h1><p className="detail-description">{task.description}</p><div className="detail-agent"><span className="agent-avatar"><Icon name="activity" size={13}/></span>{providerNames[task.configuration.provider]}{task.configuration.model && <span> · {task.configuration.model}</span>}{task.configuration.effort && <span> · {task.configuration.effort}</span>}</div>
    {task.intervention && <section className="question-panel"><span className="section-kicker"><Icon name="chat" size={16}/> Needs your answer</span><h3>{task.intervention.prompt}</h3><div className="answer-choices">{task.intervention.choices.map(choice => <button className="secondary-button" key={choice} disabled={busy} onClick={() => { if (task.intervention?.kind === 'recovery') onRetry(); else void onAnswer(choice); }}>{choice}</button>)}</div>{task.intervention.kind === 'question' && <><label className="sr-only" htmlFor="custom-answer">Your answer</label><textarea id="custom-answer" rows={3} value={answer} onChange={event => setAnswer(event.target.value)} placeholder="Or share your answer…"/><button className="primary-button small" disabled={busy || !answer.trim()} onClick={async () => { if (await onAnswer(answer.trim())) setAnswer(''); }}>Send answer <Icon name="arrow" size={15}/></button></>}</section>}
    {task.operation?.error && <div className="detail-error" role="alert"><Icon name="alert"/><div><strong>Integration needs attention</strong><p>{task.operation.error}</p></div></div>}
    {task.stage === 'applying' && task.execution === 'running' && <div className="applying-panel"><span className="spinner"/><div><strong>Applying your accepted result</strong><p>A worker is integrating the change and checking the committed outcome.</p></div></div>}
    {result && <section className="detail-section"><div className="section-heading"><h2>Your result</h2><span className={`result-state ${task.evidence === 'ready' ? 'green' : 'amber'}`}>{task.evidence === 'ready' ? 'Ready' : task.evidence}</span></div><div className="result-summary"><p>{result.summary}</p><div className="written-result">{result.writtenResult}</div></div>{result.preview && <div className="preview-row"><div><Icon name="external" size={17}/><span>Web preview<small>{result.preview.status === 'ready' ? 'Ready to open' : result.preview.message || result.preview.status}</small></span></div><button className="secondary-button small" disabled={result.preview.status === 'starting'} onClick={onPreview}>{result.preview.status === 'stopped' ? 'Restart preview' : result.preview.status === 'failed' ? 'Retry preview' : 'Open preview'} <Icon name="external" size={13}/></button></div>}{result.checks.length > 0 && <div className="checks-list">{result.checks.map((check, index) => <div key={index}><Icon name={check.status === 'passed' ? 'check' : check.status === 'failed' ? 'alert' : 'clock'} size={15}/><span>{check.command}</span><b className={check.status}>{check.status.replace('-', ' ')}</b></div>)}</div>}{task.decision === 'approved' && <p className="approved-note"><Icon name="check" size={14}/> Accepted. Complete this task when you’re ready to apply it.</p>}</section>}
    <TaskSchedulingSection task={task} project={project} busy={busy} onSave={onScheduling}/>
    {task.plan && <section className="detail-section"><h2>The plan</h2><p>{task.plan.summary}</p><ol className="plan-steps">{task.plan.steps.map((step, index) => <li key={index}><span>{index + 1}</span>{step}</li>)}</ol><h3>What success looks like</h3><ul className="criteria">{task.plan.acceptanceCriteria.map((criterion, index) => <li key={index}>{criterion}</li>)}</ul></section>}
    {task.answers.length > 0 && <section className="detail-section"><h2>Decisions</h2>{task.answers.map((entry, index) => <div className="decision-entry" key={index}><strong>{entry.question}</strong><p>{entry.answer}</p></div>)}</section>}
    {showFeedback && <section className="feedback-panel"><h3>What should change?</h3><textarea autoFocus aria-label="Revision feedback" rows={4} value={feedback} onChange={event => setFeedback(event.target.value)} placeholder="Tell Boss what you’d like revised…"/><button className="primary-button small" disabled={busy || !feedback.trim()} onClick={async () => { if (await onFeedback(feedback.trim())) { setShowFeedback(false); setFeedback(''); } }}>Request changes <Icon name="arrow" size={15}/></button></section>}
    <section className="detail-section"><h2>Activity</h2><ol className="timeline">{task.history.slice().reverse().map(entry => <li key={entry.id}><span className="timeline-dot"/><div><p>{entry.message}</p><time>{timeLabel(entry.at)}</time></div></li>)}</ol></section>
    <details className="technical-details"><summary>Technical details</summary><dl><dt>Task</dt><dd>{task.id}</dd><dt>Ticket</dt><dd>{task.ticketId}</dd><dt>Evidence</dt><dd>{task.evidence}</dd><dt>Execution</dt><dd>{task.execution}</dd>{result && <><dt>Source revision</dt><dd>{result.sourceCommit}</dd></>}{task.operation?.appliedCommit && <><dt>Applied commit</dt><dd>{task.operation.appliedCommit}</dd></>}</dl><h3>Runs & usage</h3>{task.runs.map(run => <div className="technical-run" key={run.id}><strong>{run.role} · {run.status}</strong><span>{providerNames[run.configuration.provider]}{run.configuration.model ? ` · ${run.configuration.model}` : ''}</span><span>{run.usage?.totalTokens !== undefined ? `${run.usage.totalTokens.toLocaleString()} tokens · ${run.usage.status}` : 'Token usage unavailable'}</span><span>{run.usage?.cost !== undefined ? `Cost estimate: $${run.usage.cost.toFixed(4)}` : 'Cost unavailable'}</span>{run.summary && <p>{run.summary}</p>}</div>)}{result?.checks.map((check, index) => <details key={index}><summary>{check.command}: {check.status}</summary><pre>{check.output || 'No output recorded.'}</pre></details>)}{result?.artifacts.length ? <><h3>Retained artifacts</h3>{result.artifacts.map(artifact => <p className="mono" key={artifact.path}>{artifact.path} · {artifact.size.toLocaleString()} bytes</p>)}</> : null}</details>
    </div><div className="drawer-footer">{ready ? <><button className="text-button" disabled={busy} onClick={() => setShowFeedback(true)}>Request changes</button><div><button className="secondary-button" disabled={busy || task.decision === 'approved'} onClick={onApprove}>{task.decision === 'approved' ? 'Approved' : 'Approve only'}</button><button className="primary-button" disabled={busy} onClick={onComplete}><Icon name="check" size={16}/> Complete</button></div></> : task.stage === 'backlog' ? <><button className="text-button" disabled={busy} onClick={onCancel}>Cancel task</button><button className="primary-button" disabled={busy} onClick={onStart}>Start task <Icon name="arrow" size={16}/></button></> : needsRecovery(task) ? <><span className="muted">Your task history is preserved.</span><div>{task.stage === 'applying' && task.execution === 'blocked' && task.integration !== 'applied' && <button className="text-button" disabled={busy} onClick={() => setShowFeedback(true)}>Request changes</button>}<button className="primary-button" disabled={busy} onClick={onRetry}><Icon name="retry" size={16}/> Retry</button></div></> : task.stage === 'complete' ? <span className="complete-note"><Icon name="check"/> Applied and verified</span> : task.stage === 'cancelled' ? <span className="muted">Cancelled. Your task records are retained.</span> : <><span className="muted">{task.intervention ? 'Waiting for your answer' : 'Updates appear automatically'}</span><button className="text-button" disabled={busy} onClick={onCancel}>Cancel task</button></>}</div></Modal>;
}

createRoot(document.getElementById('root')!).render(<React.StrictMode><App/></React.StrictMode>);
