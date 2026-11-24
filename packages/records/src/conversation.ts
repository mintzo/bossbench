import { isDeepStrictEqual } from 'node:util';
import type { ProjectRecord } from '../../contracts/src/index.js';
import { RepositoryError } from '../../git/src/index.js';

const invalid = (message: string): never => { throw new RepositoryError('INVALID_RECORD', message); };
const validId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]+$/.test(value);
const uniqueIds = (items: {id:string}[]) => items.every(item => validId(item.id)) && new Set(items.map(item => item.id)).size === items.length;

export function validateConversation(record: ProjectRecord): void {
  const chat = record.conversation;
  if (!chat) return;
  if (![chat.messages, chat.turns, chat.runs].every(Array.isArray) || !uniqueIds(chat.messages) || !uniqueIds(chat.turns) || !uniqueIds(chat.runs)) invalid('Conversation records require unique message, turn, and run IDs.');
  const users = new Map(chat.messages.filter(message => message.role === 'user').map(message => [message.id, message]));
  const taskIds = new Set([...record.tasks.map(task => task.id), ...(record.archives ?? []).map(task => task.id)]);
  for (const message of chat.messages) {
    if (!['user','assistant'].includes(message.role) || typeof message.content !== 'string' || !message.content.trim() || message.content.length > 20000 || typeof message.createdAt !== 'string') invalid('Conversation messages need a role, timestamp, and nonempty bounded content.');
    if (message.role === 'assistant' && (!message.inReplyTo || !users.has(message.inReplyTo))) invalid('A Boss reply must reference its retained user message.');
    if (message.role === 'user' && (message.inReplyTo || message.taskIds?.length)) invalid('Task links belong to a validated Boss reply.');
    if (message.taskIds && (!Array.isArray(message.taskIds) || new Set(message.taskIds).size !== message.taskIds.length || message.taskIds.some(id => !validId(id) || !taskIds.has(id)))) invalid('Conversation task links must reference retained project tasks.');
  }
  if (new Set(chat.turns.map(turn => turn.userMessageId)).size !== chat.turns.length || chat.turns.length !== users.size) invalid('Each user message must have exactly one conversation turn.');
  const runIds = new Set(chat.runs.map(run => run.id));
  for (const turn of chat.turns) {
    if (!users.has(turn.userMessageId) || !['queued','running','complete','failed','interrupted','cancelled'].includes(turn.status) || !Array.isArray(turn.runIds) || new Set(turn.runIds).size !== turn.runIds.length || turn.runIds.some(id => !runIds.has(id))) invalid('Conversation turns must retain their message and run references.');
    if (!turn.configuration || !['fake','codex','claude'].includes(turn.configuration.provider)) invalid('Conversation turns must retain their requested configuration.');
    const replies = chat.messages.filter(message => message.inReplyTo === turn.userMessageId);
    if (replies.length !== (turn.status === 'complete' ? 1 : 0)) invalid('Completed conversation turns require exactly one saved Boss reply.');
  }
  if (chat.runs.some(run => run.role !== 'boss' || !chat.turns.some(turn => turn.runIds.includes(run.id)))) invalid('Conversation runs must belong to a Boss turn.');
}

export function assertConversationRetained(previous: ProjectRecord, next: ProjectRecord): void {
  const old = previous.conversation;
  if (!old) return;
  const current = next.conversation;
  if (!current || !isDeepStrictEqual(old.messages, current.messages.slice(0, old.messages.length))) throw new RepositoryError('CONVERSATION_IMMUTABLE','Keep saved conversation messages and task links unchanged.');
  for (const turn of old.turns) {
    const retained = current.turns.find(item => item.id === turn.id);
    if (!retained || retained.userMessageId !== turn.userMessageId || retained.createdAt !== turn.createdAt || !isDeepStrictEqual(retained.configuration, turn.configuration) || turn.runIds.some(id => !retained.runIds.includes(id)) || (turn.status === 'complete' && !isDeepStrictEqual(turn, retained))) throw new RepositoryError('CONVERSATION_IMMUTABLE','Retain conversation intent, completed decisions, and prior run attempts.');
  }
  if (old.runs.some(run => !current.runs.some(item => item.id === run.id))) throw new RepositoryError('CONVERSATION_IMMUTABLE','Retain conversation runs and their usage history.');
}

export function conversationMarkdown(record: ProjectRecord): string {
  const archived = new Set(record.archives?.map(task => task.id));
  return '# Talk to Boss\n\n' + record.conversation!.messages.map(message => `## ${message.role === 'user' ? 'You' : 'Boss'} · ${message.createdAt}\n\n${message.content}\n${message.taskIds?.length ? '\nLinked tasks: ' + message.taskIds.map(id => `[${id}](${archived.has(id) ? `../archive/${id}.json` : `../tasks/${id}/brief.md`})`).join(', ') + '\n' : ''}`).join('\n');
}
