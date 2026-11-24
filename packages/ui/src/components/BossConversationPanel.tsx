import React, { useEffect, useRef, useState } from 'react';
import type { BossChatTurn, BossConversation, ProjectView, ProviderStatus } from '../../../contracts/src/index';
import { projectAgentConfiguration } from '../../../contracts/src/agents';
import { providerNames, taskStatus, timeLabel } from '../model';
import { agentConfigurationIssue } from './AgentFields';
import { Icon, Modal } from './primitives';

export function conversationState(conversation?: BossConversation) {
  const turns = conversation?.turns || [];
  const active = turns.find(turn => turn.status === 'queued' || turn.status === 'running');
  const latest = turns.at(-1);
  return { active, retryable: !active && latest && ['failed', 'interrupted'].includes(latest.status) ? latest : undefined };
}

export function BossTurnStatus({ turn, retryable, busy, onRetry, onCancel }: { turn: BossChatTurn; retryable: boolean; busy: boolean; onRetry: (id: string) => void; onCancel: (id: string) => void }) {
  if (turn.status === 'complete') return null;
  const pending = turn.status === 'queued' || turn.status === 'running';
  const stopping = turn.status === 'cancelled' && !turn.finishedAt;
  return <div className={`chat-turn-status ${pending || stopping ? 'chat-pending' : 'chat-stopped'}`} data-turn-id={turn.id} role={pending || stopping ? 'status' : undefined}>
    {turn.status === 'running' || stopping ? <span className="small-spinner"/> : <Icon name={turn.status === 'queued' ? 'clock' : turn.status === 'cancelled' ? 'check' : 'alert'} size={16}/>}
    <div><strong>{turn.status === 'running' ? 'Boss is thinking…' : turn.status === 'queued' ? 'Waiting for an available agent' : stopping ? 'Stopping reply…' : turn.status === 'cancelled' ? 'Reply stopped' : turn.status === 'interrupted' ? 'This reply was interrupted' : 'Boss couldn’t finish this reply'}</strong>
      {turn.waitingReason && pending && <p>{turn.waitingReason}</p>}
      {!pending && turn.error && <p>{turn.error}</p>}
      {!pending && !retryable && turn.status !== 'cancelled' && <p>Continue the conversation with a new message.</p>}
    </div>
    {pending && <button className="text-button" disabled={busy} onClick={() => onCancel(turn.id)}>Stop reply</button>}
    {retryable && <button className="text-button" disabled={busy} onClick={() => onRetry(turn.id)}><Icon name="retry" size={14}/> Retry reply</button>}
  </div>;
}

interface Props {
  project: ProjectView; providers: ProviderStatus[]; busy: boolean;
  onClose: () => void; onSettings: () => void; onOpenTask: (id: string) => void;
  onSend: (message: string) => Promise<boolean>;
  onRetry: (turnId: string) => void; onCancel: (turnId: string) => void;
}
export function BossConversationPanel({ project, providers, busy, onClose, onSettings, onOpenTask, onSend, onRetry, onCancel }: Props) {
  const [message, setMessage] = useState('');
  const log = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const follow = useRef(true);
  const conversation = project.conversation;
  const messages = conversation?.messages || [];
  const { active, retryable } = conversationState(conversation);
  const configuration = projectAgentConfiguration(project, 'boss');
  const provider = providers.find(provider => provider.id === configuration.provider);
  const issue = agentConfigurationIssue(providers, configuration);
  const unavailable = !provider?.ready || !!issue;
  const sendDisabled = busy || !!active || unavailable || !message.trim() || message.length > 20_000;
  useEffect(() => { input.current?.focus(); }, []);
  useEffect(() => {
    if (follow.current && log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [messages.length, active?.status, retryable?.id, conversation?.turns.at(-1)?.status]);
  const send = async () => {
    if (sendDisabled) return;
    follow.current = true;
    if (await onSend(message.trim())) { setMessage(''); input.current?.focus(); }
  };
  return <Modal title="Talk to Boss" onClose={onClose} drawer>
    <div className="chat-context"><div><span className="eyebrow">{project.name}</span><p>A place to think, ask questions, and decide what to do next.</p></div><button className="chat-agent" onClick={onSettings} aria-label="Change Boss agent in project settings"><span className={`status-dot ${provider?.ready ? 'green' : 'amber'}`}/>{providerNames[configuration.provider]}{configuration.model && ` · ${configuration.model}`}<Icon name="settings" size={14}/></button></div>
    <div className="chat-log" role="log" aria-label="Conversation with Boss" aria-live="polite" aria-relevant="additions text" ref={log} onScroll={() => { const element = log.current; if (element) follow.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80; }}>
      {!messages.length && <div className="chat-empty"><div className="boss-avatar"><Icon name="spark" size={26}/></div><h3>Let’s talk about your project.</h3><p>Ask about progress, explore an idea, or ask Boss to start, update, or archive a task.</p><div className="chat-suggestions">{['What should we focus on next?', 'Help me think through an idea.', 'Where does the project stand?'].map(suggestion => <button key={suggestion} onClick={() => { setMessage(suggestion); input.current?.focus(); }}>{suggestion}<Icon name="arrow" size={14}/></button>)}</div></div>}
      {messages.map(entry => <React.Fragment key={entry.id}>
        <article className={`chat-message chat-${entry.role}`} data-message-id={entry.id} aria-label={entry.role === 'user' ? 'Your message' : 'Boss reply'}>
          <div className="chat-message-heading"><strong>{entry.role === 'user' ? 'You' : 'Boss'}</strong><time dateTime={entry.createdAt}>{timeLabel(entry.createdAt)}</time></div>
          <div className="chat-message-content">{entry.content}</div>
          {!!entry.taskIds?.length && <div className="chat-task-links" aria-label="Tasks from this reply">{entry.taskIds.map(taskId => {
            const task = project.tasks.find(task => task.id === taskId);
            const archived = project.archives?.find(task => task.id === taskId);
            return <button key={taskId} disabled={!task} onClick={() => onOpenTask(taskId)}><Icon name="grid" size={16}/><span><strong>{task?.title || archived?.title || 'Task unavailable'}</strong><small>{task ? taskStatus(task, project.tasks) : archived ? 'Archived · restore from Archived to open' : 'This linked task is unavailable'}</small></span>{task && <Icon name="arrow" size={15}/>}</button>;
          })}</div>}
        </article>
        {entry.role === 'user' && conversation?.turns.filter(turn => turn.userMessageId === entry.id && turn.status !== 'complete').map(turn => <BossTurnStatus key={turn.id} turn={turn} busy={busy} retryable={retryable?.id === turn.id} onRetry={onRetry} onCancel={onCancel}/>) }
      </React.Fragment>)}
    </div>
    <form className="chat-composer" onSubmit={event => { event.preventDefault(); void send(); }}>
      {unavailable && <div className="chat-readiness"><Icon name="alert" size={16}/><span>{issue || `${providerNames[configuration.provider]} needs setup before Boss can reply.`} <button type="button" className="text-button" onClick={onSettings}>Open settings</button></span></div>}
      <label htmlFor="boss-message">Message Boss</label>
      <textarea id="boss-message" ref={input} rows={3} value={message} maxLength={20_000} onChange={event => setMessage(event.target.value)} placeholder="Ask a question, share an idea, or ask Boss to organize work…" onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); } }}/>
      <div className="chat-composer-footer"><span>{active ? 'You can draft your next message while Boss replies.' : 'Enter to send · Shift + Enter for a new line'}<small>Conversation saved with this project.</small></span><button className="primary-button" type="submit" disabled={sendDisabled}>Send <Icon name="arrow" size={16}/></button></div>
    </form>
  </Modal>;
}
