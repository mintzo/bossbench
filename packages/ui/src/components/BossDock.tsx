import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { AppCommand, BossThread, ProjectView, Task, RecoveryAction } from '../../../contracts/src/index';
import { bossDecisionThreadId, bossTaskThreadId, bossThreadMessages } from '../../../domain/src/boss-context';
import { bossNotices, type BossNotice } from '../boss-notices';
import { providerNames } from '../model';
import { taskConfiguration } from '../operations';
import { QuestionActions } from './QuestionActions';
import { RecoveryPanel } from './RecoveryPanel';

function preference(key: string) {
  try { return window.localStorage.getItem(key); } catch { return null; }
}
function save(key: string, value: string) {
  try { window.localStorage.setItem(key, value); } catch { /* Keep the current session usable without storage. */ }
}
function dismissedNotices(projectId: string): string[] {
  try {
    const value: unknown = JSON.parse(preference('bossbench.boss-dismissed.' + projectId) || '[]');
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
  } catch { return []; }
}

export function useBossDock(project: ProjectView | undefined, send: (command: AppCommand) => Promise<boolean>) {
  const [mode, setMode] = useState<'unopened' | 'closed' | 'docked' | 'expanded'>(() => preference('bossbench.boss-open') === 'yes' ? 'docked' : 'unopened');
  const [selected, setSelected] = useState<Record<string, string>>({});
  const [dismissed, setDismissed] = useState<Record<string, string[]>>({});
  const navigation = useRef(0);
  const [focusEventId, setFocusEventId] = useState<string>();
  const [navigationVersion, setNavigationVersion] = useState(0);
  const projectId = project?.id ?? '';
  useEffect(() => { navigation.current++; }, [projectId]);
  const savedSelection = useMemo(() => preference('bossbench.boss-thread.' + projectId), [projectId]);
  const requested = selected[projectId] ?? savedSelection;
  const conversationId = project?.conversation?.threads?.some(thread => thread.id === requested) ? requested! : 'project';
  const allNotices = useMemo(() => project ? bossNotices(project) : [], [project]);
  const notices = useMemo(() => {
    const hidden = new Set(dismissed[projectId] ?? dismissedNotices(projectId));
    return allNotices.filter(notice => !hidden.has(notice.id));
  }, [allNotices, dismissed, projectId]);

  function open() {
    setMode(current => current === 'expanded' ? current : 'docked');
    save('bossbench.boss-open', 'yes');
  }
  function close() {
    navigation.current++;
    setMode('closed');
    save('bossbench.boss-open', 'no');
    requestAnimationFrame(() => document.getElementById('boss-launcher')?.focus());
  }
  function select(id: string, eventId?: string) {
    setFocusEventId(eventId);
    save('bossbench.boss-thread.' + projectId, id);
    navigation.current++;
    setNavigationVersion(current => current + 1);
    setSelected(current => ({ ...current, [projectId]: id }));
    open();
  }
  async function openThread(kind: BossThread['kind'], taskId?: string, interventionId?: string) {
    if (!project) return;
    const conversationId = interventionId ? bossDecisionThreadId(interventionId) : taskId ? bossTaskThreadId(taskId) : crypto.randomUUID();
    if (project.conversation?.threads?.some(thread => thread.id === conversationId)) { select(conversationId); return conversationId; }
    const current = ++navigation.current;
    if (await send({ type: 'openBossConversation', projectId, commandId: crypto.randomUUID(), conversationId, kind, taskId, interventionId }) && navigation.current === current) {
      select(conversationId);
      return conversationId;
    }
  }
  function dismiss(notice: BossNotice) {
    const activeIds = new Set(allNotices.map(notice => notice.id));
    const next = [...new Set([...(dismissed[projectId] ?? dismissedNotices(projectId)).filter(id => activeIds.has(id)), notice.id])];
    setDismissed(current => ({ ...current, [projectId]: next }));
    save('bossbench.boss-dismissed.' + projectId, JSON.stringify(next));
  }
  async function reviewNotice(notice: BossNotice) {
    if (notice.conversationId) { select(notice.conversationId, notice.eventId); return; }
    const conversationId = await openThread(notice.interventionId ? 'decision' : 'task', notice.taskId, notice.interventionId);
    if (!project || !conversationId || !notice.compareWith?.length) return;
    const related = [notice.taskId, ...notice.compareWith].map(id => '@task:' + id).join(', ');
    const message = 'Compare the briefs, dependencies, and worker progress on ' + related + '. Explain the overlap and recommend how to coordinate the work before making changes.';
    if (bossThreadMessages(project, conversationId).some(item => item.role === 'user' && item.content === message)) return;
    await send({ type: 'sendBossMessage', commandId: crypto.randomUUID(), projectId, conversationId, message });
  }
  return { mode, conversationId, navigationVersion, focusEventId, open, close, select, openThread, notices, dismiss, reviewNotice,
    toggleExpanded: () => setMode(current => current === 'expanded' ? 'docked' : 'expanded') };
}

export function BossDock({ mode, children }: { mode: 'closed' | 'docked' | 'expanded'; children: React.ReactNode }) {
  const dock = useRef<HTMLDivElement>(null);
  const [preferred, setPreferred] = useState(() => Number(preference('bossbench.boss-width')) || 476);
  const [maximum, setMaximum] = useState(800);
  const minimum = 340;
  const width = Math.min(maximum, Math.max(minimum, preferred));
  useEffect(() => {
    const container = dock.current?.parentElement;
    if (!container) return;
    const observer = new ResizeObserver(() => setMaximum(Math.max(minimum, Math.min(900, Math.floor(container.clientWidth * .62)))));
    observer.observe(container);
    return () => observer.disconnect();
  }, []);
  function resize(value: number) {
    const width = Math.min(maximum, Math.max(minimum, value));
    setPreferred(width);
    save('bossbench.boss-width', String(width));
  }
  return <div id="boss-dock" className="boss-dock" data-layout={mode} ref={dock} hidden={mode === 'closed'} style={{ width }}>
    {mode === 'docked' && <div className="boss-divider" role="separator" aria-label="Resize Boss panel" aria-orientation="vertical"
      aria-valuemin={minimum} aria-valuemax={maximum} aria-valuenow={width} tabIndex={0}
      onPointerDown={event => { if (event.button === 0) { event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId); } }}
      onPointerMove={event => {
        if (event.currentTarget.hasPointerCapture(event.pointerId) && dock.current) resize(dock.current.getBoundingClientRect().right - event.clientX);
      }}
      onPointerUp={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); }}
      onKeyDown={event => {
        const sizes: Record<string, number> = { ArrowLeft: width + 24, ArrowRight: width - 24, Home: minimum, End: maximum };
        if (event.key in sizes) { event.preventDefault(); resize(sizes[event.key]!); }
      }}/>}
    {children}
  </div>;
}

export function BossDecision({ thread, task, project, busy, onAnswer, onRecover, onActivity }: {
  thread: BossThread; task?: Task; project: ProjectView; busy: boolean;
  onAnswer: (task: Task, answer: string) => Promise<boolean>;
  onRecover: (task: Task, action: RecoveryAction, instructions?: string) => Promise<boolean>;
  onActivity: (id: string) => void;
}) {
  const intervention = task?.intervention;
  if (!task || !intervention || intervention.id !== thread.interventionId) {
    const answers = task?.answers ?? project.archives?.find(item => item.id === thread.taskId)?.answers;
    const saved = answers?.find(answer => answer.interventionId === thread.interventionId) ??
      answers?.findLast(answer => !answer.interventionId && answer.question === thread.question);
    return <div className="boss-resolution"><strong>{saved ? 'Decision recorded' : 'Decision closed'}</strong><p>{saved?.answer || 'This request is no longer waiting for your input.'}</p></div>;
  }
  if (intervention.kind === 'recovery') return <RecoveryPanel task={task} busy={busy} onActivity={() => onActivity(task.id)}
    onResolve={(action, instructions) => void onRecover(task, action, instructions)}/>;
  return <div className="boss-decision-controls">
    {intervention.kind === 'permission'
      ? <div className="answer-choices">{intervention.choices.map(choice => <button key={choice} className="secondary-button" disabled={busy} onClick={() => void onAnswer(task, choice)}>{choice}</button>)}</div>
      : <QuestionActions intervention={intervention} provider={providerNames[taskConfiguration(task, project).provider]} busy={busy} onAnswer={answer => onAnswer(task, answer)}/>}
  </div>;
}
