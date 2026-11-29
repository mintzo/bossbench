import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { BossChatTurn, BossExecutionEvent, BossThread, ProjectView, ProviderStatus } from '../../../contracts/src/index';
import { projectAgentConfiguration } from '../../../contracts/src/agents';
import { bossThreadMessages, bossThreads, groupBossMessages, DEFAULT_BOSS_THREAD } from '../../../domain/src/boss-context';
import { providerNames, timeLabel } from '../model';
import { motionTiming, useMotionAllowed } from '../motion';
import { agentConfigurationIssue } from './AgentFields';
import { BossActivity } from './BossActivity';
import { BossComposer } from './BossComposer';
import { emptyBossDraft, type BossDraft } from '../boss-draft';
import { BossMessageContent } from './BossMessageContent';
import { BossCore, bossStateLabels, bossCoreState, conversationState } from './BossCore';
import { BossExecution, BossTaskLinks, type BossActionControls } from './BossExecution';
import { BossHome } from './BossHome';
import { Icon } from './primitives';

export function BossTurnStatus({ turn, retryable, busy, onRetry, onCancel, executing = false }: { turn: BossChatTurn; retryable: boolean; busy: boolean; onRetry: (id: string) => void; onCancel: (id: string) => void; executing?: boolean }) {
  if (turn.status === 'complete') return null;
  const pending = turn.status === 'queued' || turn.status === 'running';
  const stopping = turn.status === 'cancelled' && !turn.finishedAt;
  return <div className={`chat-turn-status ${pending || stopping ? 'chat-pending' : 'chat-stopped'}`} data-turn-id={turn.id} role={pending || stopping ? 'status' : undefined}>
    {turn.status === 'running' || stopping ? <span className="small-spinner"/> : <Icon name={turn.status === 'queued' ? 'clock' : turn.status === 'cancelled' ? 'check' : 'alert'} size={15}/>}
    <div><strong>{turn.status === 'running' ? executing ? 'Boss is performing actions…' : 'Boss is thinking…' : turn.status === 'queued' ? 'Waiting for an available agent' : stopping ? 'Stopping reply…' : turn.status === 'cancelled' ? 'Reply stopped' : turn.status === 'interrupted' ? 'This reply was interrupted' : 'Boss couldn’t finish this reply'}</strong>
      {turn.waitingReason && pending && <p>{turn.waitingReason}</p>}
      {!pending && turn.error && <p>{turn.error}</p>}
      {!pending && !retryable && turn.status !== 'cancelled' && <p>Continue the conversation with a new message.</p>}
    </div>
    {pending && <button className="text-button" disabled={busy} onClick={() => onCancel(turn.id)}>Stop reply</button>}
    {retryable && <button className="text-button" disabled={busy} onClick={() => onRetry(turn.id)}><Icon name="retry" size={14}/> Retry reply</button>}
  </div>;
}

function ThreadHistory({ project, current, onSelect }: { project: ProjectView; current: string; onSelect: (id: string) => void }) {
  const [query, setQuery] = useState('');
  const threads = useMemo(() => {
    const groups = groupBossMessages(project);
    return bossThreads(project).map(thread => {
      const messages = groups.get(thread.id) ?? [];
      return { thread, messages, recent: messages.at(-1)?.createdAt ?? thread.createdAt };
    }).sort((a, b) => b.recent.localeCompare(a.recent));
  }, [project]);
  const search = query.trim().toLowerCase();
  const results = threads.filter(({ thread, messages }) => !search || [thread.title, thread.kind, thread.taskId, ...messages.map(message => message.content)].some(value => value?.toLowerCase().includes(search)));
  const today = new Date().toDateString();
  const groups = [
    { label: 'Today', items: results.filter(row => new Date(row.recent).toDateString() === today) },
    { label: 'Previous conversations', items: results.filter(row => new Date(row.recent).toDateString() !== today) },
  ];
  return <section className="boss-scroll boss-history" aria-label="Conversations">
    <h3>Conversations</h3><input type="search" value={query} placeholder="Search conversations…" aria-label="Search conversations" onChange={event => setQuery(event.target.value)}/>
    {groups.filter(group => group.items.length).map(group => <section key={group.label}><h4 className="boss-kicker">{group.label}</h4>
      {group.items.map(({ thread, messages, recent }) => {
        const pending = thread.kind === 'decision' && project.tasks.some(task => task.id === thread.taskId && task.intervention?.id === thread.interventionId);
        return <button key={thread.id} className="boss-history-row" aria-current={current === thread.id ? 'true' : undefined} onClick={() => onSelect(thread.id)}>
          <Icon name={thread.kind === 'project' ? 'chat' : thread.kind === 'decision' ? 'branch' : 'grid'} size={16}/>
          <span><strong>{thread.title}</strong><small>{pending ? 'Waiting for your input' : threadLabel(thread)} · {messages.length} {messages.length === 1 ? 'message' : 'messages'}</small></span>
          <time dateTime={recent}>{new Date(recent).toDateString() === today ? timeLabel(recent) : new Date(recent).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</time>
        </button>;
      })}
    </section>)}
    {!results.length && <p>No conversations match your search.</p>}
  </section>;
}
function threadLabel(thread?: BossThread) {
  return thread?.kind === 'task' ? 'Task conversation' : thread?.kind === 'decision' ? 'Decision conversation' : 'Project conversation';
}

interface Props extends BossActionControls {
  reviewLabel?: string; project: ProjectView; providers: ProviderStatus[]; busy: boolean;
  onClose: () => void; onSettings: () => void; onOpenTask: (id: string) => void;
  onSend: (message: string) => Promise<boolean>; onRetry: (turnId: string) => void; onCancel: (turnId: string) => void;
  conversationId?: string; navigationVersion?: number; focusEventId?: string; onSelectConversation?: (id: string) => void; onNewConversation?: () => void;
  visible?: boolean; expanded?: boolean; onToggleExpanded?: () => void; notifications?: React.ReactNode;
  onOpenDecision?: (taskId: string, interventionId: string) => void;
  decisionControls?: React.ReactNode; onOpenTaskThread?: (taskId: string) => void; connected?: boolean; now?: number;
  findFiles?: (query: string) => Promise<string[]>;
}

// In-progress text belongs to the project and conversation through workspace navigation.
const sessionDrafts = new Map<string, BossDraft>();

export function BossConversationPanel(props: Props) {
  const { project, conversationId = DEFAULT_BOSS_THREAD } = props;
  const [, updateDraft] = useState(0);
  const key = project.id + '/' + conversationId;
  const draft = sessionDrafts.get(key) ?? emptyBossDraft;
  const setDraft = (value: BossDraft) => {
    if (value.text) sessionDrafts.set(key, value);
    else sessionDrafts.delete(key);
    updateDraft(revision => revision + 1);
  };
  return <BossWorkspace {...props} key={key} conversationId={conversationId} draft={draft} setDraft={setDraft}
    onSend={async text => {
      const accepted = await props.onSend(text);
      if (accepted && sessionDrafts.get(key) === draft) setDraft(emptyBossDraft);
      return accepted;
    }}/>;
}

function BossWorkspace({ reviewLabel, project, providers, busy, conversationId, onClose, onSettings, onOpenTask, onSend, onRetry, onCancel, visible = true, expanded, onToggleExpanded,
  notifications, decisionControls, navigationVersion, focusEventId, onOpenTaskThread, onOpenDecision, onOpenArchives, onSelectConversation, onNewConversation, onReviewActions, onUndoAction, now, connected = true, draft, setDraft, findFiles }: Props & {
  conversationId: string; draft: BossDraft; setDraft: (value: BossDraft) => void;
}) {
  const [view, setView] = useState<'conversation' | 'activity' | 'history'>('conversation');
  const log = useRef<HTMLDivElement>(null), input = useRef<HTMLTextAreaElement>(null);
  const follow = useRef(true);
  const visibleLog = useRef<HTMLDivElement | null>(null);
  const scrollTarget = useRef<number | null>(null);
  const chat = project.conversation;
  const thread = useMemo(() => bossThreads(project).find(item => item.id === conversationId), [project, conversationId]);
  const task = project.tasks.find(item => item.id === thread?.taskId);
  const messages = useMemo(() => bossThreadMessages(project, conversationId), [project, conversationId]);
  const previousMessages = useRef(messages);
  const motionAllowed = useMotionAllowed();
  const { active, retryable } = conversationState(chat, conversationId);
  const configuration = projectAgentConfiguration(project, 'boss');
  const provider = providers.find(item => item.id === configuration.provider);
  const issue = agentConfigurationIssue(providers, configuration) || (!provider?.ready ? `${providerNames[configuration.provider]} needs setup before Boss can reply.` : !connected ? 'Reconnecting to the project runtime.' : undefined);
  const state = bossCoreState(project, conversationId, !!issue);
  const { turnsByMessage, eventsByTurn, activityVersion } = useMemo(() => {
    const turnsByMessage = new Map<string, BossChatTurn[]>();
    const eventsByTurn = new Map<string, BossExecutionEvent[]>();
    for (const turn of chat?.turns ?? []) {
      if ((turn.conversationId ?? DEFAULT_BOSS_THREAD) !== conversationId) continue;
      const turns = turnsByMessage.get(turn.userMessageId) ?? [];
      turns.push(turn);
      turnsByMessage.set(turn.userMessageId, turns);
      eventsByTurn.set(turn.id, []);
    }
    const version: string[] = [];
    for (const event of chat?.activity ?? []) {
      const events = eventsByTurn.get(event.turnId);
      if (events) { events.push(event); version.push(event.id + event.status); }
    }
    return { turnsByMessage, eventsByTurn, activityVersion: version.join('/') };
  }, [chat, conversationId]);
  useLayoutEffect(() => {
    if (!navigationVersion) return;
    setView('conversation');
    follow.current = !focusEventId;
    const frame = requestAnimationFrame(() => {
      const event = focusEventId && log.current?.querySelector<HTMLElement>(`[data-event-id="${CSS.escape(focusEventId)}"]`);
      if (event) {
        const activity = event.closest('details');
        if (activity) activity.open = true;
        event.scrollIntoView({ block: 'center', behavior: 'instant' });
        event.focus({ preventScroll: true });
      } else input.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [navigationVersion, focusEventId]);
  useLayoutEffect(() => {
    const previous = previousMessages.current;
    previousMessages.current = messages;
    if (!visible || !motionAllowed || !log.current || messages === previous) return;
    const existingIds = new Set(previous.map(message => message.id));
    for (const message of messages) {
      if (existingIds.has(message.id)) continue;
      const bubble = log.current.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(message.id)}"]`);
      if (!bubble) continue;
      const offset = message.role === 'user' ? 8 : -8;
      bubble.animate([
        { transform: `translate(${offset}px, 16px) scale(.98)`, opacity: .5 },
        { transform: 'none', opacity: 1 },
      ], { ...motionTiming(bubble, 'message'), fill: 'backwards' }).id = 'chat-message-enter';
    }
  }, [messages, motionAllowed, visible]);
  useLayoutEffect(() => {
    const node = visible ? log.current : null;
    const opened = node !== visibleLog.current;
    visibleLog.current = node;
    if (opened) scrollTarget.current = null;
    if (!node || !messages.length || !follow.current) return;
    const bottom = node.scrollHeight - node.clientHeight;
    const moving = Math.abs(bottom - node.scrollTop) > 1;
    const smooth = moving && !opened && motionAllowed;
    if (smooth && scrollTarget.current === bottom) return;
    if (moving || scrollTarget.current !== null) node.scrollTo({ top: bottom, behavior: smooth ? 'smooth' : 'instant' });
    scrollTarget.current = smooth ? bottom : null;
  }, [visible, view, messages.length, active?.status, retryable?.id, activityVersion, motionAllowed]);
  const updateFollow = (node: HTMLDivElement) => {
    if (visible && scrollTarget.current === null) follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 80;
  };
  const interruptScroll = (node: HTMLDivElement) => {
    if (scrollTarget.current === null) return;
    scrollTarget.current = null;
    follow.current = false;
    node.scrollTo({ top: node.scrollTop, behavior: 'instant' });
  };
  const select = (id: string) => { setView('conversation'); onSelectConversation?.(id); };
  const suggest = (value: string) => { setDraft({ text: value, mentions: [] }); input.current?.focus(); };
  return <section className="boss-panel" aria-label="Talk to Boss" data-state={state}>
    <header className="boss-heading">
      <BossCore state={state} size={41}/><div className="boss-title"><h2>Boss</h2><div><span className="boss-presence" data-state={state}><i/>{bossStateLabels[state]}</span><span>·</span>
        <button className="boss-provider" title="Configure Boss agent" aria-label="Change Boss agent in project settings" onClick={onSettings}>{providerNames[configuration.provider]}{configuration.model && ` · ${configuration.model}`}</button></div></div>
      <div className="boss-heading-actions">
        {onSelectConversation && <button className="icon-button" aria-label="Conversation history" title="Conversation history" aria-pressed={view === 'history'} onClick={() => setView(view === 'history' ? 'conversation' : 'history')}><Icon name="clock" size={16}/></button>}
        {onNewConversation && <button className="icon-button" aria-label="New conversation" title="New conversation" disabled={busy} onClick={() => { setView('conversation'); onNewConversation(); }}><Icon name="plus" size={17}/></button>}
        {onToggleExpanded && <button className="icon-button" aria-label={expanded ? 'Restore docked panel' : 'Expand Boss panel'} title={expanded ? 'Restore docked panel' : 'Expand Boss panel'} onClick={onToggleExpanded}><Icon name={expanded ? 'collapse' : 'expand'} size={15}/></button>}
        <button className="icon-button" aria-label="Collapse Boss panel" title="Collapse Boss panel" onClick={onClose}><Icon name="close" size={16}/></button>
      </div>
    </header>
    <div className="boss-tabs" role="group" aria-label="Boss views">
      <button aria-pressed={view === 'conversation'} onClick={() => setView('conversation')}><Icon name="chat" size={14}/>Conversation</button>
      <button aria-pressed={view === 'activity'} onClick={() => setView('activity')}><Icon name="activity" size={15}/>Activity</button>
      <span className="boss-project" title={project.name}><Icon name="folder" size={12}/>{project.name}</span>
    </div>
    {view === 'history' ? <ThreadHistory project={project} current={conversationId} onSelect={select}/> :
      view === 'activity' ? <BossActivity project={project} connected={connected} now={now ?? Date.now()} onOpenTask={onOpenTask} onOpenTaskThread={onOpenTaskThread} onSelectConversation={select}/> : <>
      {messages.length > 0 && thread && thread.kind !== 'project' && <div className="boss-thread-heading"><span className="boss-kicker">{threadLabel(thread)}</span><strong>{task?.title ?? thread?.title}</strong>{thread?.kind === 'decision' && <p>{thread.question ?? thread.title}</p>}</div>}
      {thread?.kind === 'task' && task?.intervention && onOpenDecision && <section className="boss-task-decision" aria-label="Outstanding decision">
        <div><strong>{task.intervention.kind === 'recovery' ? 'Recovery needed' : 'Worker needs a decision'}</strong><p title={task.intervention.prompt}>{task.intervention.prompt}</p></div>
        <button className="text-button" onClick={() => onOpenDecision(task.id, task.intervention!.id)}>Review decision<Icon name="arrow" size={13}/></button>
      </section>}
      {reviewLabel && <section className="boss-review-context"><span><Icon name="grid" size={13}/> Reviewing {reviewLabel}</span>
        <div>{['Is this safe to approve?', 'Explain what changed', 'Check for potential regressions', 'Request another improvement'].map(prompt =>
          <button type="button" key={prompt} onClick={() => suggest(prompt)}>{prompt}</button>)}</div></section>}
      <div className="chat-log boss-scroll" role="log" aria-label="Conversation with Boss" aria-live="polite" aria-relevant="additions" ref={log}
        onScroll={event => updateFollow(event.currentTarget)}
        onScrollEnd={event => { scrollTarget.current = null; updateFollow(event.currentTarget); }}
        onWheel={event => { if (event.deltaY && !event.ctrlKey) interruptScroll(event.currentTarget); }}
        onPointerDown={event => { if (event.pointerType === 'touch' || event.target === event.currentTarget) interruptScroll(event.currentTarget); }}
        onKeyDown={event => { if (['ArrowUp', 'PageUp', 'Home'].includes(event.key)) interruptScroll(event.currentTarget); }}>
        {!messages.length && reviewLabel && <div className="boss-review-intro"><BossCore state={state} size={36}/><h3>{task?.title}</h3><p>Ask about this revision, its evidence, or its verification results.</p></div>}
        {!messages.length && !reviewLabel && <BossHome project={project} task={task} thread={thread} state={state} decisionControls={decisionControls} notifications={notifications} onOpenArchives={onOpenArchives} onSuggestion={suggest} onOpenTask={onOpenTask}/>}
        {messages.map(entry => <React.Fragment key={entry.id}>
          <article className={`chat-message chat-${entry.role}`} data-message-id={entry.id} aria-label={entry.role === 'user' ? 'Your message' : 'Boss reply'}>
            <div className="chat-message-heading">{entry.role === 'assistant' && <BossCore size={20} state="online"/>}<strong>{entry.role === 'user' ? 'You' : 'Boss'}</strong><time dateTime={entry.createdAt}>{timeLabel(entry.createdAt)}</time></div>
            <BossMessageContent message={entry} tasks={project.tasks} onOpenTask={onOpenTask}/>
            {entry.taskIds && <BossTaskLinks ids={entry.taskIds} project={project} onOpenTask={onOpenTask}/>}
          </article>
          {entry.role === 'user' && turnsByMessage.get(entry.id)?.map(turn => {
            const activity = eventsByTurn.get(turn.id) ?? [];
            return <React.Fragment key={turn.id}>
              <BossExecution events={activity} pending={active?.id === turn.id || (turn.status === 'cancelled' && !turn.finishedAt)}
                project={project} busy={busy} onOpenTask={onOpenTask} onReviewActions={onReviewActions} onUndoAction={onUndoAction} onOpenArchives={onOpenArchives}/>
              <BossTurnStatus turn={turn} executing={activity.some(event => event.status === 'running')} busy={busy} retryable={retryable?.id === turn.id} onRetry={onRetry} onCancel={onCancel}/>
            </React.Fragment>;
          })}
        </React.Fragment>)}
        {messages.length > 0 && thread?.kind === 'decision' && decisionControls}
      </div>
      <BossComposer review={!!reviewLabel} project={project} task={task} decision={thread?.kind === 'decision'} input={input} draft={draft} onChange={setDraft}
        busy={busy} active={!!active} unavailable={issue} onOpenTask={onOpenTask} onSettings={onSettings} findFiles={findFiles}
        onSend={async value => { follow.current = true; return onSend(value); }}/>
    </>}
  </section>;
}
