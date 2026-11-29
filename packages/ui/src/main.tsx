import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { AgentConfig, AppCommand, BossbenchAPI, ProjectView, ProviderId, ProviderStatus, RecoveryAction, SchedulingSettings, SchedulingStatus, Snapshot, Task } from '../../contracts/src/index';
import { canComplete, columnDropAction, columnDropLabels, columnFor, columns, latestUpdate, needsAnswer, needsRecovery, parseResourceKeys, providerNames, stageNames, timeLabel, type ColumnId } from './model';
import { Icon, Modal } from './components/primitives';
import { TaskCard } from './components/TaskCard';
import { TaskComposer } from './components/TaskComposer';
import { BossDock, BossDecision, useBossDock } from './components/BossDock';
import { projectAgentConfiguration } from '../../contracts/src/agents';
import { BossCore, bossCoreState } from './components/BossCore';
import { BossInbox, BossNotices } from './components/BossNotices';
import { projectRuns } from './usage';
import { analysisMessage } from './task-intelligence';
import { ConnectProject } from './components/ConnectProject';
import { AppearancePanel, useAppearance } from './components/Appearance';
import { ProjectSettings } from './components/ProjectSettings';
import { ProjectList } from './components/ProjectList';
import type { ReviewReference } from '../../contracts/src/presentation';
import { resultRevisions } from './components/ResultPanel';
import { TaskDetail, type TaskDetailTab } from './components/TaskDetail';
import { transitionTask } from './task-transition';
import { ArchivePanel } from './components/ArchivePanel';
import { FeedbackDialog } from './components/FeedbackDialog';
import { UsagePanel } from './components/UsagePanel';
import { ActivityToggle, OperationsBar } from './components/Operations';
import { LiveFeed } from './components/EventStream';
import { MissionControl } from './components/MissionControl';
import { heartbeatMissing, isWorking, projectFeed, taskConfiguration } from './operations';
import './styles.css';
import './features.css';
import './chat.css';
import './operations.css';
import './operations-console.css';
import './attention.css';
import './components/task-detail.css';
import './boss-dock.css';

declare global { interface Window { bossbench?: BossbenchAPI } }
const BossConversationPanel = React.lazy(async () => {
  const panel = await import('./components/BossConversationPanel');
  return { default: panel.BossConversationPanel };
});
const id = () => crypto.randomUUID();
const taskViewPreference = 'bossbench.task-view';
const activityPreference = 'bossbench.board-activity';
type AttentionUpdate = { projectId: string; taskId: string; kind: 'answer' | 'recovery'; acceptedAt?: number };
function App() {
  const appearance = useAppearance();
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [pendingRequests, setPendingRequests] = useState(0);
  const busy = pendingRequests > 0;
  const taskRequests = useRef(new Map<string, AppCommand['type']>());
  const [pendingTasks, setPendingTasks] = useState(() => new Map(taskRequests.current));
  const [archiveErrors, setArchiveErrors] = useState<Record<string, string>>({});
  const [projectId, setProjectId] = useState('');
  const [panel, setPanel] = useState<'task' | 'settings' | 'connect' | 'status' | 'appearance' | 'archive' | null>(null);
  const [taskId, setTaskId] = useState<string | null>(null);
  const taskOriginCard = useRef<string>(undefined);
  const [taskResultId, setTaskResultId] = useState<string | null>(null);
  const [reviewContext, setReviewContext] = useState<ReviewReference>();
  const [taskTab, setTaskTab] = useState<TaskDetailTab>();
  const [activityRunId, setActivityRunId] = useState<string>();
  const [taskExpanded, setTaskExpanded] = useState(() => {
    try { return window.localStorage.getItem(taskViewPreference) !== 'quick'; }
    catch { return true; }
  });
  const [view, setView] = useState<'board' | 'now'>('board');
  const [boardActivityOpen, setBoardActivityOpen] = useState(() => {
    try { return window.localStorage.getItem(activityPreference) !== 'hidden'; }
    catch { return true; }
  });
  const [attentionUpdate, setAttentionUpdate] = useState<AttentionUpdate>();
  const [now, setNow] = useState(Date.now);
  const activityOpen = view === 'now' || boardActivityOpen;
  const toggleBoardActivity = () => {
    const open = !boardActivityOpen;
    setBoardActivityOpen(open);
    try { window.localStorage.setItem(activityPreference, open ? 'shown' : 'hidden'); }
    catch { /* The toggle still works when local storage is unavailable. */ }
  };
  const changeTaskView = (expanded: boolean) => {
    setTaskExpanded(expanded);
    try { window.localStorage.setItem(taskViewPreference, expanded ? 'expanded' : 'quick'); }
    catch { /* Keep the preference in memory when local storage is unavailable. */ }
  };
  const [draggedTask, setDraggedTask] = useState<string | null>(null);
  const [feedbackTaskId, setFeedbackTaskId] = useState<string | null>(null);
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, []);
  useEffect(() => {
    if (!attentionUpdate?.acceptedAt) return;
    const timeout = setTimeout(() => setAttentionUpdate(undefined), 6500);
    return () => clearTimeout(timeout);
  }, [attentionUpdate]);
  const api = window.bossbench;
  const [download, setDownload] = useState<{ version: string; url: string } | null>(null);
  useEffect(() => {
    if (!api?.availableDownload) return;
    let mounted = true;
    const check = async () => {
      const update = await api.availableDownload!().catch(() => null);
      if (mounted) setDownload(update);
    };
    void check();
    const timer = setInterval(check, 6 * 60 * 60 * 1000);
    return () => { mounted = false; clearInterval(timer); };
  }, [api]);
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
  const project = snapshot?.projects.find(p => p.id === projectId) ?? snapshot?.projects[0];
  const selectedProjectId = project?.id ?? '';
  useEffect(() => {
    if (snapshot && selectedProjectId !== projectId) setProjectId(selectedProjectId);
  }, [snapshot, selectedProjectId, projectId]);
  const selectedTask = project?.tasks.find(t => t.id === taskId);
  const dragged = project?.tasks.find(task => task.id === draggedTask);
  const taskKey = (taskId: string) => `${selectedProjectId}/${taskId}`;
  const taskBusy = (task: Task) => busy || pendingTasks.has(taskKey(task.id)) || task.childTaskIds?.some(id => pendingTasks.has(taskKey(id))) || task.archiveState === 'archiving';
  useEffect(() => { setDraggedTask(null); }, [projectId]);
  async function send(command: AppCommand): Promise<boolean> {
    if (!api) return false;
    const keys: string[] = [];
    if ('taskId' in command && command.taskId && command.type !== 'openBossConversation') {
      const targetProject = snapshot?.projects.find(item => item.id === command.projectId);
      const family = targetProject?.tasks.find(task => task.id === command.taskId)?.childTaskIds ?? [];
      const ids = [command.taskId];
      if (['archiveTask', 'cancelTask', 'moveToBacklog', 'startTask'].includes(command.type)) ids.push(...family);
      if (command.type === 'restoreTask') ids.push(...(targetProject?.archives ?? []).filter(item => item.parentTaskId === command.taskId).map(item => item.id));
      keys.push(...ids.map(taskId => `${command.projectId}/${taskId}`));
      if (keys.some(key => taskRequests.current.has(key))) return false;
      for (const key of keys) taskRequests.current.set(key, command.type);
      setPendingTasks(new Map(taskRequests.current));
    } else setPendingRequests(count => count + 1);
    const archiveKey = command.type === 'archiveTask' ? keys[0] : undefined;
    if (archiveKey) setArchiveErrors(previous => { const next = { ...previous }; delete next[archiveKey]; return next; });
    setError('');
    try {
      const next = await api.command(command);
      if (command.type === 'connectProject' || command.type === 'createSample') {
        const connected = next.projects.find(candidate => !snapshot?.projects.some(existing => existing.id === candidate.id));
        if (connected) setProjectId(connected.id);
      }
      acceptSnapshot(next); return true;
    }
    catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (archiveKey) setArchiveErrors(previous => ({ ...previous, [archiveKey]: message }));
      else setError(message);
      return false;
    }
    finally {
      if (keys.length) {
        for (const key of keys) taskRequests.current.delete(key);
        setPendingTasks(new Map(taskRequests.current));
      } else setPendingRequests(count => count - 1);
    }
  }
  const findProjectFiles = useCallback((query: string) => api?.findProjectFiles?.(selectedProjectId, query) ?? Promise.resolve([]), [api, selectedProjectId]);
  const boss = useBossDock(project, send);
  const bossOpen = boss.mode === 'docked' || boss.mode === 'expanded';
  const embeddedTask = boss.mode === 'docked' && !!selectedTask;
  function openTask(id: string, { resultId, tab, runId, originCard }: {
    resultId?: string; tab?: TaskDetailTab; runId?: string; originCard?: string;
  } = {}) {
    taskOriginCard.current = originCard;
    const show = () => {
      if (boss.mode === 'expanded') boss.toggleExpanded();
      setActivityRunId(runId); setTaskTab(tab); setTaskResultId(resultId ?? null); setTaskId(id);
    };
    if (selectedTask) show();
    else transitionTask('open', originCard, show);
  }
  const closeTask = () => transitionTask('close', taskOriginCard.current, () => setTaskId(null));
  const openProjectTask = (projectId: string, taskId: string, activity = false) => {
    setProjectId(projectId); setPanel(null); openTask(taskId, { tab: activity ? 'activity' : undefined });
  };
  const bossThread = project?.conversation?.threads?.find(thread => thread.id === boss.conversationId);
  const decisionTask = project?.tasks.find(task => task.id === bossThread?.taskId);
  const discussedRevision = reviewContext && selectedTask && selectedTask.id === bossThread?.taskId && bossThread.kind === 'task'
    ? resultRevisions(selectedTask).find(result => result.id === reviewContext.resultId) : undefined;
  const reviewLabel = discussedRevision && selectedTask && reviewContext ? [
    'Revision ' + (resultRevisions(selectedTask).findIndex(result => result.id === discussedRevision.id) + 1),
    reviewContext.file || discussedRevision.presentation?.artifacts.find(item => item.path === reviewContext.evidencePath)?.label,
  ].filter(Boolean).join(' · ') : undefined;
  const noticeProps = { notices: boss.notices, onOpen: boss.reviewNotice, onDismiss: boss.dismiss };
  const bossProvider = project && projectAgentConfiguration(project, 'boss').provider;
  const bossState = project ? bossCoreState(project, undefined, !snapshot?.providers.find(provider => provider.id === bossProvider)?.ready) : 'online';
  function askAboutTask(taskId: string) {
    void boss.openThread('task', taskId);
  }
  const analysisRequests = useRef(new Set<string>());
  async function analyzeTask(task: Task) {
    if (!project) return;
    const key = taskKey(task.id);
    if (analysisRequests.current.has(key)) return;
    analysisRequests.current.add(key);
    try {
      const family = [task, ...project.tasks.filter(child => task.childTaskIds?.includes(child.id))];
      const measuredAt = connected ? now : Date.parse(snapshot!.updatedAt);
      const message = analysisMessage(task, family, measuredAt, project.tasks);
      const conversationId = await boss.openThread('task', task.id);
      if (conversationId) await send({ type: 'sendBossMessage', projectId: project.id, commandId: id(), conversationId, message });
    } finally { analysisRequests.current.delete(key); }
  }
  const taskCommand = (type: 'startTask' | 'retryTask' | 'cancelTask' | 'moveToBacklog', task: Task) => send({ type, commandId: id(), projectId: project!.id, taskId: task.id });
  async function sendAttention(command: Extract<AppCommand, { type: 'answer' | 'resolveRecovery' }>, kind: AttentionUpdate['kind']) {
    const update = { projectId: command.projectId, taskId: command.taskId, kind };
    setAttentionUpdate(update);
    const accepted = await send(command);
    setAttentionUpdate(current => current === update ? (accepted ? { ...update, acceptedAt: Date.now() } : undefined) : current);
    return accepted;
  }
  async function answerTask(task: Task, answer: string): Promise<boolean> {
    if (!project || !task.intervention) return false;
    return sendAttention({ type: 'answer', commandId: id(), projectId: project.id, taskId: task.id, interventionId: task.intervention.id, answer }, 'answer');
  }
  function recoverTask(task: Task, action: RecoveryAction, instructions?: string): Promise<boolean> {
    const intervention = task.intervention;
    if (intervention?.kind !== 'recovery') return taskCommand('retryTask', task);
    return sendAttention({ type: 'resolveRecovery', commandId: id(), projectId: project!.id, taskId: task.id, interventionId: intervention.id, action, instructions }, 'recovery');
  }
  const complete = (task: Task) => {
    if (canComplete(task)) void send({ type: 'complete', commandId: id(), projectId: project!.id, taskId: task.id, resultId: task.result!.id });
  };
  const dropTask = (column: ColumnId) => {
    setDraggedTask(null);
    if (!dragged || taskBusy(dragged)) return;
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
    setPendingRequests(count => count + 1); setError('');
    try { await action(); } catch (error) { setError(error instanceof Error ? error.message : String(error)); }
    finally { setPendingRequests(count => count - 1); }
  }
  const importProject = () => void nativeAction(async () => {
    const next = await api?.importProject?.();
    if (next) { const imported = next.projects.find(candidate => !snapshot?.projects.some(existing => existing.id === candidate.id)); acceptSnapshot(next); if (imported) setProjectId(imported.id); setPanel(null); setTaskId(null); }
  });
  const exportProject = () => void nativeAction(() => api!.exportProject!(project!.id));
  const archiveTask = async (task: Task) => {
    if (await send({ type: 'archiveTask', commandId: id(), projectId: project!.id, taskId: task.id })) {
      setTaskId(current => current === task.id ? null : current);
    }
  };
  const approveTask = (task: Task) => { if (task.result && canComplete(task)) void send({ type: 'approve', commandId: id(), projectId: project!.id, taskId: task.id, resultId: task.result.id }); };
  const feedbackTask = project?.tasks.find(task => task.id === feedbackTaskId);
  const rootTasks = project?.tasks.filter(task => !task.parentTaskId) || [];
  const ticketCount = project?.tasks.filter(task => !!task.parentTaskId).length || 0;
  const questions = project?.tasks.filter(needsAnswer) || [];
  const recoveries = project?.tasks.filter(task => needsRecovery(task) || task.intervention?.kind === 'recovery') || [];
  const active = project?.tasks.filter(isWorking) ?? [];
  const results = rootTasks.filter(canComplete);
  const done = rootTasks.filter(task => task.stage === 'complete');
  const projects = snapshot?.projects ?? [];
  const openingWorkspace = loading && !snapshot;
  const events = useMemo(() => projectFeed(snapshot?.projects ?? []), [snapshot]);
  const viewProjects = view === 'now' ? projects : project ? [project] : [];
  const viewEvents = view === 'now' ? events : events.filter(event => event.project.id === project?.id);
  const connected = !!snapshot && now - Date.parse(snapshot.updatedAt) < 45_000;
  const updatedProject = projects.find(project => project.id === attentionUpdate?.projectId);
  const updatedTask = updatedProject?.tasks.find(task => task.id === attentionUpdate?.taskId);
  const resumed = !!(attentionUpdate?.acceptedAt && now - attentionUpdate.acceptedAt >= 700 && connected && updatedTask &&
    isWorking(updatedTask) && !heartbeatMissing(updatedProject?.taskActivity?.[updatedTask.id], now));
  const attentionStatus = attentionUpdate && (resumed ? 'Resuming task' : attentionUpdate.acceptedAt
    ? attentionUpdate.kind === 'answer' ? 'Answer received' : 'Recovery requested'
    : attentionUpdate.kind === 'answer' ? 'Sending answer…' : 'Sending recovery request…');
  const workerHealth = new Map<ProviderId, boolean>();
  for (const project of projects) for (const task of project.tasks.filter(isWorking)) {
    const provider = taskConfiguration(task, project).provider;
    const healthy = !heartbeatMissing(project.taskActivity?.[task.id], now);
    workerHealth.set(provider, workerHealth.get(provider) || healthy);
  }
  const ticketQuestions = questions.filter(task => task.parentTaskId);
  const ticketRecoveries = recoveries.filter(task => task.parentTaskId);
  const lanes = columns.map(column => ({
    ...column, tasks: rootTasks.filter(task => columnFor(task, project?.tasks) === column.id),
    action: dragged && !taskBusy(dragged) ? columnDropAction(dragged, column.id) : undefined,
  }));
  const populated = lanes.filter(lane => lane.tasks.length);
  const empty = lanes.filter(lane => !lane.tasks.length);
  const attentionInbox = populated.length === 1 && populated[0].id === 'attention';
  const laneWidths = populated.map(lane => {
    if (lane.id === 'attention') return 'minmax(310px, 1.5fr)';
    if (lane.id === 'progress') return 'minmax(275px, 1.25fr)';
    return 'minmax(195px, 1fr)';
  }).join(' ');

  const renderCard = (task: Task) => <TaskCard key={task.id} task={task} project={project!}
    children={project!.tasks.filter(child => task.childTaskIds?.includes(child.id))} providers={snapshot?.providers} busy={taskBusy(task)} archiving={pendingTasks.get(taskKey(task.id)) === 'archiveTask'} archiveError={archiveErrors[taskKey(task.id)]} now={now} connected={connected}
    onAskBoss={() => askAboutTask(task.id)} onOpen={() => openTask(task.id, { originCard: task.id })}
    onOpenOverview={() => openTask(task.id, { tab: 'overview', originCard: task.id })} onOpenActivity={taskId => openTask(taskId, { tab: 'activity', originCard: task.id })} onComplete={() => complete(task)} onStart={() => void taskCommand('startTask', task)}
    onMoveToBacklog={() => void taskCommand('moveToBacklog', task)} onAnswer={answer => answerTask(task, answer)} onDrag={() => setDraggedTask(task.id)} onDragEnd={() => setDraggedTask(null)}
    onRecover={(action, instructions) => recoverTask(task, action, instructions)}
    onApprove={() => approveTask(task)} onRequestChanges={() => setFeedbackTaskId(task.id)} onArchive={() => void archiveTask(task)}/>;

  const renderLane = (lane: typeof lanes[number]) => <div key={lane.id} data-column={lane.id}
    className={`board-column ${lane.tasks.length ? 'populated-lane' : 'collapsed-lane'} ${lane.action ? 'drop-target' : ''}`}
    onDragOver={event => { event.dataTransfer.dropEffect = lane.action ? 'move' : 'none'; if (lane.action) event.preventDefault(); }}
    onDrop={event => { event.preventDefault(); dropTask(lane.id); }}>
    {!(attentionInbox && lane.id === 'attention') && <div className="column-heading">
      <span className={`status-dot ${lane.dot}`}/><h2>{lane.label}</h2><span className="column-count">{lane.tasks.length}</span>
      {lane.id === 'backlog' && <button className="icon-button" aria-label="Add task to backlog" onClick={() => setPanel('task')}><Icon name="plus" size={16}/></button>}
    </div>}
    {lane.action && <p className="column-description">{columnDropLabels[lane.action]}</p>}
    {!!lane.tasks.length && <div className="column-cards">{lane.tasks.map(renderCard)}</div>}
  </div>;
  return <div className="app">
    <aside className="sidebar">
      <div className="sidebar-titlebar" aria-hidden="true"/>
      <div className="brand"><span className="brand-mark">b<span/></span><span>bossbench<span className="brand-dot">.</span></span></div>
      <div className="workspace-label"><span className="workspace-avatar">Y</span><div>Your workspace<small>Local on this Mac</small></div><span className="live-dot"/></div>
      <div className="sidebar-label">PROJECTS<button aria-label="Connect project" className="icon-button" onClick={() => setPanel('connect')} disabled={!snapshot}><Icon name="plus" size={16}/></button></div>
      <ProjectList projects={projects} selectedId={selectedProjectId} busy={busy} loading={openingWorkspace}
        onSelect={projectId => { setProjectId(projectId); setTaskId(null); setPanel(null); setView('board'); }}
        onReorder={(projectId, beforeProjectId) => send({ type: 'reorderProject', commandId: id(), projectId, beforeProjectId })}/>
      <button className="sidebar-add" onClick={() => setPanel('connect')} disabled={!snapshot}><Icon name="plus" size={16}/> Connect a project</button>
      <div className="sidebar-bottom"><div className="sidebar-label">YOUR AGENTS</div>{snapshot?.providers.map(provider => {
        const healthy = workerHealth.get(provider.id);
        const working = connected && healthy === true;
        const tone = working ? 'blue' : healthy !== undefined ? 'amber' : provider.ready ? 'green' : 'slate';
        const status = working ? 'Working' : healthy === false ? 'Heartbeat missing' : healthy ? 'Reconnecting' : provider.ready ? 'Idle' : 'Unavailable';
        return <div className="provider-status" key={provider.id}><span className={`status-dot ${tone}${working ? ' working-dot' : ''}`}/>
          <span>{providerNames[provider.id]}</span><small className={working ? 'provider-working' : ''}>{status}</small>
        </div>;
      })}{download && <a className="sidebar-add" href={download.url} target="bossbench-web-link" rel="noopener noreferrer"><Icon name="external" size={16}/> Download v{download.version}</a>}
      <button className="sidebar-add appearance-button" onClick={() => setPanel('appearance')}><Icon name="settings" size={16}/> Appearance</button><div className="local-note"><Icon name="folder" size={15}/><span>Your projects stay on your computer.</span></div></div>
    </aside>
    <main className="main">
      <header className="topbar"><div className="breadcrumb"><Icon name="folder" size={16}/><span>Workspace</span><Icon name="chevron" size={12}/><strong>{openingWorkspace ? 'Loading workspace…' : view === 'now' ? 'Mission Control' : project?.name || 'Getting started'}</strong></div>
        {project && <div className="boss-header-presence">
          <button type="button" className="boss-launcher" id="boss-launcher" aria-label="Talk to Boss" aria-expanded={bossOpen} aria-controls="boss-dock"
            onClick={bossOpen ? boss.close : boss.open}><BossCore state={bossState} size={28}/>Talk to Boss</button>
          <BossInbox {...noticeProps}/>
        </div>}
        {!project && <span className="local-badge"><span className="status-dot green"/> Local workspace</span>}</header>
      {project && <nav className="project-tabs" aria-label="Project navigation"><div className="tabs"><button className={`tab ${view === 'board' ? 'active' : ''}`} aria-current={view === 'board' ? 'page' : undefined} onClick={() => { setTaskId(null); setView('board'); }}><Icon name="grid" size={16}/> Board</button><button className={`tab ${view === 'now' ? 'active' : ''}`} aria-current={view === 'now' ? 'page' : undefined} onClick={() => { setTaskId(null); setView('now'); }}><Icon name="activity" size={16}/> Now</button><button className="tab" onClick={() => setPanel('status')}><Icon name="activity" size={16}/> Project status</button><button className="tab" onClick={() => setPanel('archive')}><Icon name="folder" size={16}/> Archived{project.archives?.length ? ` (${project.archives.length})` : ''}</button></div><div className="project-actions"><button className="tab settings-tab" onClick={() => setPanel('settings')}><Icon name="settings" size={16}/> Settings</button><button className="primary-button small" onClick={() => setPanel('task')}><Icon name="plus" size={16}/> Add task</button></div></nav>}
      <div className="workspace-split" data-boss-open={bossOpen && !!project}>
      <div className="workspace-content" hidden={embeddedTask} key={view === 'now' ? 'now' : project?.id || 'welcome'}>
      {error && !bossOpen && <div className="error-banner" role="alert"><Icon name="alert"/><span>{error}</span><button className="text-button" onClick={() => void refresh()}>Reconnect</button><button className="icon-button" aria-label="Dismiss error" onClick={() => setError('')}><Icon name="close" size={16}/></button></div>}
      {loading && !snapshot ? <div className="center-state"><div className="spinner"/><h2>Opening your workspace</h2><p>Connecting to your local team…</p></div> : !snapshot ? <div className="center-state"><div className="empty-symbol"><Icon name="folder" size={30}/></div><h1>Your workspace is offline</h1><p>Launch the desktop app to work with your local agents and repositories.</p><button className="primary-button" onClick={() => void refresh()}><Icon name="retry"/> Try again</button></div> : !project ? <div className="welcome"><span className="eyebrow">A LITTLE DIRECTION. A LOT OF PROGRESS.</span><h1>Make room for<br/>your next big idea.</h1><p>Bring a project. Tell Boss what you want to achieve.<br/>Your team will take it from there.</p><div className="welcome-readiness">{snapshot.readiness?.git.ready === false && <div className="detail-error"><Icon name="alert"/><div><strong>Git needs setup</strong><p>{snapshot.readiness.git.message || "Install Git or the macOS command line tools, then refresh connections."}</p><button className="text-button" disabled={busy} onClick={refreshProviders}>Refresh connections</button></div></div>}</div><div className="welcome-actions"><button className="primary-button" onClick={() => setPanel('connect')}><Icon name="folder"/> Connect a project</button><button className="secondary-button" disabled={busy || snapshot.readiness?.git.ready === false} onClick={() => void send({ type: 'createSample', commandId: id(), provider: 'fake' })}>Try the sample <Icon name="arrow"/></button></div><div className="welcome-steps"><div><span>01</span><h3>Describe the outcome</h3><p>Boss turns your idea into a clear plan.</p></div><div><span>02</span><h3>Let your team work</h3><p>Follow the progress, answer what matters.</p></div><div><span>03</span><h3>Make it complete</h3><p>Review if you like. Apply when you’re ready.</p></div></div><div className="welcome-footnote"><Icon name="spark" size={16}/> The sample uses a demo agent. No account required.</div></div> : <>
        <div className={`operations-layout${activityOpen ? '' : ' activity-collapsed'}`}>
          <OperationsBar projects={viewProjects} providers={snapshot.providers} workerHealth={workerHealth} events={viewEvents} connected={connected} workspace={view === 'now'} now={now} onOpen={openProjectTask}/>
          <div className="operations-main">
            {view === 'now' ? <MissionControl projects={projects} providers={snapshot.providers} connected={connected} now={now} onOpen={openProjectTask}/> : <>
              {ticketQuestions.length > 0 && <section className="attention-strip" aria-label="Needs your answer"><span><span className="status-dot amber"/> Needs your answer</span>{ticketQuestions.map(task => <button key={task.id} onClick={() => openTask(task.id)}>{task.title}<Icon name="arrow" size={14}/></button>)}</section>}
              {ticketRecoveries.length > 0 && <section className="attention-strip recovery-strip" aria-label="Recovery needed"><span><Icon name="alert" size={14}/> Needs attention</span>{ticketRecoveries.map(task => <button key={task.id} onClick={() => openTask(task.id)}>{task.title}<Icon name="arrow" size={14}/></button>)}</section>}
              <div className="board-toolbar"><div><h1>{attentionInbox ? 'Attention inbox' : 'Task board'}</h1><span className={attentionInbox ? 'inbox-count' : undefined}>{rootTasks.length} {attentionInbox ? 'to review' : rootTasks.length === 1 ? 'task' : 'tasks'}{ticketCount > 0 && ` · ${ticketCount} tickets`}</span></div>
                <div className="board-tools"><span className="updated" title="Primary branch"><Icon name="branch" size={14}/>{project.primaryBranch}</span><ActivityToggle open={activityOpen} onToggle={toggleBoardActivity}/></div>
              </div>
              <section className={`board${populated.length === 1 ? ' single-lane' : ''}${attentionInbox ? ' attention-inbox' : ''}`} aria-label="Task board">
                {populated.length > 0 && <div className="populated-lanes" style={populated.length === 1 ? undefined : { gridTemplateColumns: laneWidths }}>{populated.map(renderLane)}</div>}
                {empty.length > 0 && <div className="collapsed-lanes" aria-label="Empty columns">{empty.map(renderLane)}</div>}
                {!populated.length && <div className="empty-board"><p>There are no tasks on this board yet.</p><button className="secondary-button small" onClick={() => setPanel('task')}><Icon name="plus" size={15}/> Add a task</button></div>}
              </section>
            </>}
          </div>
          <LiveFeed projects={viewProjects} events={viewEvents} connected={connected} now={now} onOpen={openProjectTask} workspace={view === 'now'} hidden={!activityOpen}/>
        </div>
      </>}
      </div>
    {selectedTask && project && <TaskDetail lastSnapshotAt={connected ? undefined : Date.parse(snapshot!.updatedAt)} onAnalyze={() => void analyzeTask(selectedTask)} onReviewContext={setReviewContext} embedded={embeddedTask} onAskBoss={() => askAboutTask(selectedTask.id)} key={`${project.id}:${selectedTask.id}:${taskResultId || 'current'}`} now={now} expanded={taskExpanded} onExpandedChange={changeTaskView} initialTab={taskTab} initialActivityRunId={activityRunId} initialResultId={taskResultId || undefined} task={selectedTask} project={project} providers={snapshot!.providers} busy={taskBusy(selectedTask)} archiving={pendingTasks.get(taskKey(selectedTask.id)) === 'archiveTask'} archiveError={archiveErrors[taskKey(selectedTask.id)]} onClose={closeTask} onComplete={() => complete(selectedTask)} onPreview={resultId => void openPreview(selectedTask, resultId)} onRecover={(action, instructions) => recoverTask(selectedTask, action, instructions)} onProjectSettings={() => { setTaskId(null); setPanel('settings'); }} onStart={() => void taskCommand('startTask', selectedTask)} onMoveToBacklog={() => void taskCommand('moveToBacklog', selectedTask)} onCancel={() => void taskCommand('cancelTask', selectedTask)} onApprove={() => void send({ type: 'approve', commandId: id(), projectId: project.id, taskId: selectedTask.id, resultId: selectedTask.result!.id })} onAnswer={answer => answerTask(selectedTask, answer)} onFeedback={(feedback, resultId) => send({ type: 'requestChanges', commandId: id(), projectId: project.id, taskId: selectedTask.id, feedback, resultId })} onScheduling={(dependsOn, resources) => send({ type: 'updateTaskScheduling', commandId: id(), projectId: project.id, taskId: selectedTask.id, dependsOn, resources })} onConfiguration={configuration => send({ type: 'updateTaskConfiguration', commandId: id(), projectId: project.id, taskId: selectedTask.id, configuration })} onArchive={() => void archiveTask(selectedTask)} onCombined={() => void send({ type: 'prepareCombinedResult', commandId: id(), projectId: project.id, taskId: selectedTask.id })} onOpenTask={(id, resultId, tab, runId) => openTask(id, { resultId, tab, runId })} onOpenArtifact={(resultId, path) => void nativeAction(() => api!.openArtifact!(project.id, selectedTask.id, resultId, path))} onSaveArtifact={(resultId, path) => void nativeAction(() => api!.saveArtifact!(project.id, selectedTask.id, resultId, path))}/>}
      {project && boss.mode !== 'unopened' && <BossDock mode={boss.mode}>
        <React.Suspense fallback={<div className="boss-loading" role="status">Opening Boss…</div>}>
        <BossConversationPanel reviewLabel={reviewLabel} key={project.id} project={project} providers={snapshot!.providers} busy={busy} connected={connected} now={now} visible={bossOpen}
          findFiles={api?.findProjectFiles ? findProjectFiles : undefined}
          focusEventId={boss.focusEventId} navigationVersion={boss.navigationVersion} conversationId={boss.conversationId} onSelectConversation={boss.select} onNewConversation={() => void boss.openThread('project')}
          notifications={<BossNotices {...noticeProps}/>} expanded={boss.mode === 'expanded'} onToggleExpanded={() => { if (embeddedTask) setTaskId(null); boss.toggleExpanded(); }}
          decisionControls={bossThread?.kind === 'decision' && <BossDecision key={bossThread.id} thread={bossThread} task={decisionTask}
            project={project} busy={decisionTask ? taskBusy(decisionTask) : busy} onAnswer={answerTask} onRecover={recoverTask} onActivity={taskId => openTask(taskId, { tab: 'activity' })}/>}
          onClose={boss.close} onSettings={() => setPanel('settings')} onOpenTask={openTask} onOpenArchives={() => setPanel('archive')} onOpenTaskThread={askAboutTask}
          onOpenDecision={(taskId, interventionId) => void boss.openThread('decision', taskId, interventionId)}
          onSend={message => send({ type: 'sendBossMessage', commandId: id(), projectId: project.id, conversationId: boss.conversationId, message, ...(discussedRevision && {review:reviewContext}) })}
          onRetry={turnId => void send({ type: 'retryBossMessage', commandId: id(), projectId: project.id, turnId })}
          onCancel={turnId => void send({ type: 'cancelBossMessage', commandId: id(), projectId: project.id, turnId })}
          onReviewActions={(turnId, approve) => void send({ type: 'reviewBossActions', commandId: id(), projectId: project.id, turnId, approve })}
          onUndoAction={eventId => void send({ type: 'undoBossAction', commandId: id(), projectId: project.id, eventId })}/>
        </React.Suspense>
      </BossDock>}
      </div>
    </main>
    {panel === 'task' && project && <TaskComposer title="Add a task" project={project} providers={snapshot!.providers} busy={busy} onClose={() => setPanel(null)} onSubmit={async (description, start, configuration, dependsOn, resources) => { if (await send({ type: 'createTask', commandId: id(), projectId: project.id, description, start, configuration, dependsOn, resources })) setPanel(null); }}/>}

    {panel === 'appearance' && <AppearancePanel settings={appearance} onClose={() => setPanel(null)}/>}
    {panel === 'connect' && snapshot && <ConnectProject providers={snapshot.providers} readiness={snapshot.readiness} onRefresh={refreshProviders} onImport={api?.importProject ? importProject : undefined} busy={busy} chooseDirectory={() => api!.chooseDirectory()} onClose={() => setPanel(null)} onConnect={async (path, provider, recipe) => { if (await send({ type: 'connectProject', commandId: id(), path, provider, recipe })) setPanel(null); }} onSample={async provider => { if (await send({ type: 'createSample', commandId: id(), provider })) setPanel(null); }}/>}
    {panel === 'settings' && project && <ProjectSettings key={project.id} project={project} scheduling={snapshot!.scheduling} providers={snapshot!.providers} allowances={snapshot!.allowances} onRefresh={refreshProviders} onExport={api?.exportProject ? exportProject : undefined} onImport={api?.importProject ? importProject : undefined} busy={busy} onClose={() => setPanel(null)}
      onRename={name => send({ type: 'renameProject', commandId: id(), projectId: project.id, name })}
      onSave={async (configuration, agentOverrides, scheduling, recipe) => { if (await send({ type: 'updateDefaults', commandId: id(), projectId: project.id, configuration, agentOverrides }) && await send({ type: 'updateScheduling', commandId: id(), projectId: project.id, ...scheduling }) && await send({ type: 'updateRecipe', commandId: id(), projectId: project.id, recipe })) setPanel(null); }}/>}
    {panel === 'status' && project && <Modal title="Project status" onClose={() => setPanel(null)}><div className="modal-body"><p className="intro-copy">Recorded activity for {project.name}. Updated {timeLabel(snapshot!.updatedAt)}.</p><div className="status-grid">{[['In progress', active.length], ['Results ready', results.length], ['Needs your answer', questions.length], ['Complete', done.length]].map(([label, value]) => <div key={label}><strong>{value}</strong><span>{label}</span></div>)}</div><h3>Latest updates</h3><div className="activity-list">{project.tasks.slice().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 6).map(task => <button key={task.id} onClick={() => { setPanel(null); openTask(task.id); }}><span><strong>{task.title}</strong><small>{latestUpdate(task)}</small></span><span>{timeLabel(task.updatedAt)}</span></button>)}{!project.tasks.length && <p className="muted">There’s no recorded work yet. Add a task to get started.</p>}</div><UsagePanel title="Project usage" runs={projectRuns(project)} incompleteReason={project.archivedUsageError}/></div></Modal>}
    {panel === 'archive' && project && <ArchivePanel project={project} busy={busy} isRestoring={taskId => pendingTasks.get(taskKey(taskId)) === 'restoreTask'} onClose={() => setPanel(null)} onRestore={taskId => send({ type: 'restoreTask', commandId: id(), projectId: project.id, taskId })} onExport={api?.exportProject ? exportProject : undefined}/>}
    {feedbackTask && project && <FeedbackDialog title={feedbackTask.title} busy={taskBusy(feedbackTask)} onClose={() => setFeedbackTaskId(null)} onSubmit={feedback => send({ type: 'requestChanges', commandId: id(), projectId: project.id, taskId: feedbackTask.id, feedback })}/>}

    {error && (bossOpen || panel || selectedTask || feedbackTask) && <div className="error-toast" role="alert"><Icon name="alert" size={17}/><span>{error}</span><button className="icon-button" aria-label="Dismiss error" onClick={() => setError('')}><Icon name="close" size={15}/></button></div>}
    <div className={attentionStatus ? 'saving-indicator attention-update' : 'sr-only'} role="status" aria-atomic="true">
      {attentionStatus && <>{resumed ? <span className="working-dot"/> : attentionUpdate?.acceptedAt ? <Icon name="check" size={17}/> : <span className="small-spinner"/>}{attentionStatus}</>}
    </div>
    {busy && !attentionStatus && <div className="saving-indicator" role="status"><span className="small-spinner"/> Saving your request…</div>}
  </div>;
}

createRoot(document.getElementById('root')!).render(<React.StrictMode><App/></React.StrictMode>);
