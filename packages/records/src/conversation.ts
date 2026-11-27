import { reviewReferenceSchema } from '../../contracts/src/presentation.js';
import { isDeepStrictEqual } from 'node:util';
import type { BossExecutionEvent, ProjectRecord } from '../../contracts/src/index.js';
import { bossDecisionThreadId, bossTaskThreadId, DEFAULT_BOSS_THREAD, groupBossMessages } from '../../domain/src/boss-context.js';
import { parseBossChatResponse } from '../../domain/src/chat.js';
import { RepositoryError } from '../../git/src/index.js';

const invalid = (message: string): never => { throw new RepositoryError('INVALID_RECORD', message); };
const validId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]+$/.test(value);
const uniqueIds = (items: {id:string}[]) => items.every(item => validId(item.id)) && new Set(items.map(item => item.id)).size === items.length;
const textWithin = (value: unknown, limit: number) => typeof value === 'string' && value.trim().length > 0 && value.length <= limit;

function validateEvent(event: BossExecutionEvent, taskIds: Set<string>, turnIds: Set<string>): void {
  if (!turnIds.has(event.turnId) || !['inspectContext','providerTool','createTask','startTask','moveToBacklog','archiveTask','cancelTask','updateDependencies','updateTask','answerQuestion','updateProjectRequirements'].includes(event.kind) ||
    !['running','succeeded','failed','awaiting-approval','declined','undone'].includes(event.status) || !textWithin(event.label, 1000) || typeof event.startedAt !== 'string' ||
    !Array.isArray(event.taskIds) || event.taskIds.some(id => !taskIds.has(id))) invalid('Execution activity must identify its Boss turn, operation, state, and affected tasks.');
  if (event.action) {
    if (event.action.type !== event.kind) invalid('A Boss preview must match its recorded operation.');
    try { parseBossChatResponse({ reply: 'Preview', actions: [event.action] }); } catch { invalid('A Boss activity contains an invalid proposed action.'); }
  }
  if (event.status === 'awaiting-approval' && !event.action) invalid('A pending approval must retain the proposed action.');
  if (event.expectedRevisions && Object.entries(event.expectedRevisions).some(([id, revision]) => !taskIds.has(id) || !Number.isSafeInteger(revision) || revision < 0)) invalid('Approval revisions must identify retained tasks.');
  if (event.undo && (event.kind !== 'updateTask' || typeof event.undo.title !== 'string' || typeof event.undo.description !== 'string' || !Number.isSafeInteger(event.undo.revision))) invalid('Task undo must retain its original fields and revision.');
}

export function validateConversation(record: ProjectRecord): void {
  const chat = record.conversation;
  if (!chat) return;
  if (![chat.messages, chat.turns, chat.runs].every(Array.isArray) || !uniqueIds(chat.messages) || !uniqueIds(chat.turns) || !uniqueIds(chat.runs)) invalid('Conversation records require unique message, turn, and run IDs.');
  const replies = new Map<string, number>();
  const users = new Map(chat.messages.filter(message => message.role === 'user').map(message => [message.id, message]));
  const taskIds = new Set([...record.tasks.map(task => task.id), ...(record.archives ?? []).map(task => task.id)]);
  if (chat.threads !== undefined && (!Array.isArray(chat.threads) || !uniqueIds(chat.threads))) invalid('Conversations must have unique portable IDs.');
  const threads = new Set([DEFAULT_BOSS_THREAD]);
  for (const thread of chat.threads ?? []) {
    if (thread.id.length > 200 || thread.id === DEFAULT_BOSS_THREAD || !['project','task','decision'].includes(thread.kind) || !textWithin(thread.title, 200) || typeof thread.createdAt !== 'string') invalid('Invalid conversation metadata.');
    if (thread.kind === 'project') {
      if (thread.taskId || thread.interventionId || thread.question || /^(task_|decision_)/.test(thread.id)) invalid('Project conversations cannot own a task or an intervention.');
    } else {
      if (!thread.taskId || !taskIds.has(thread.taskId)) invalid('Contextual conversations must retain their task.');
      if (thread.kind === 'task' && (thread.id !== bossTaskThreadId(thread.taskId!) || thread.interventionId || thread.question)) invalid('Use one conversation per task.');
      if (thread.kind === 'decision' && (!validId(thread.interventionId) || thread.id !== bossDecisionThreadId(thread.interventionId!) || typeof thread.question !== 'string')) invalid('Decision conversations must retain their original intervention.');
    }
    threads.add(thread.id);
  }
  for (const message of chat.messages) {
    if (!['user','assistant'].includes(message.role) || typeof message.content !== 'string' || !message.content.trim() || message.content.length > 20000 || typeof message.createdAt !== 'string') invalid('Conversation messages need a role, timestamp, and nonempty bounded content.');
    if (message.inReplyTo) replies.set(message.inReplyTo, (replies.get(message.inReplyTo) ?? 0) + 1);
    if (message.role === 'assistant' && (!message.inReplyTo || !users.has(message.inReplyTo))) invalid('A Boss reply must reference its retained user message.');
    if (message.role === 'user' && (message.inReplyTo || message.taskIds?.length)) invalid('Task links belong to a validated Boss reply.');
    if (message.taskIds && (!Array.isArray(message.taskIds) || new Set(message.taskIds).size !== message.taskIds.length || message.taskIds.some(id => !validId(id) || !taskIds.has(id)))) invalid('Conversation task links must reference retained project tasks.');
  }
  if (new Set(chat.turns.map(turn => turn.userMessageId)).size !== chat.turns.length || chat.turns.length !== users.size) invalid('Each user message must have exactly one conversation turn.');
  const runIds = new Set(chat.runs.map(run => run.id));
  for (const turn of chat.turns) {
    if (turn.review !== undefined && !reviewReferenceSchema.safeParse(turn.review).success) invalid('Invalid revision reference.');
    if (!threads.has(turn.conversationId ?? DEFAULT_BOSS_THREAD)) invalid('Conversation turns must belong to a retained conversation.');
    if (!users.has(turn.userMessageId) || !['queued','running','complete','failed','interrupted','cancelled'].includes(turn.status) || !Array.isArray(turn.runIds) || new Set(turn.runIds).size !== turn.runIds.length || turn.runIds.some(id => !runIds.has(id))) invalid('Conversation turns must retain their message and run references.');
    if (!turn.configuration || !['fake','codex','claude'].includes(turn.configuration.provider)) invalid('Conversation turns must retain their requested configuration.');
    if ((replies.get(turn.userMessageId) ?? 0) !== (turn.status === 'complete' ? 1 : 0)) invalid('Completed conversation turns require exactly one saved Boss reply.');
  }
  const referencedRuns = new Set(chat.turns.flatMap(turn => turn.runIds));
  if (chat.runs.some(run => run.role !== 'boss' || !referencedRuns.has(run.id))) invalid('Conversation runs must belong to a Boss turn.');
  if (chat.activity !== undefined && (!Array.isArray(chat.activity) || !uniqueIds(chat.activity))) invalid('Execution activity must retain unique event IDs.');
  const turnIds = new Set(chat.turns.map(turn => turn.id));
  for (const event of chat.activity ?? []) validateEvent(event, taskIds, turnIds);
}

export function assertConversationRetained(previous: ProjectRecord, next: ProjectRecord): void {
  const old = previous.conversation;
  if (!old) return;
  const current = next.conversation;
  if (!current || !isDeepStrictEqual(old.messages, current.messages.slice(0, old.messages.length))) throw new RepositoryError('CONVERSATION_IMMUTABLE','Keep saved conversation messages and task links unchanged.');
  if (!isDeepStrictEqual(old.threads ?? [], (current.threads ?? []).slice(0, old.threads?.length ?? 0))) throw new RepositoryError('CONVERSATION_IMMUTABLE','Retain conversation identities and their original context.');
  const turnsById = new Map(current.turns.map(turn => [turn.id, turn]));
  for (const turn of old.turns) {
    const retained = turnsById.get(turn.id);
    if (!retained || !isDeepStrictEqual(retained.review, turn.review) || retained.userMessageId !== turn.userMessageId || retained.conversationId !== turn.conversationId || retained.createdAt !== turn.createdAt || !isDeepStrictEqual(retained.configuration, turn.configuration) || turn.runIds.some(id => !retained.runIds.includes(id)) || (turn.status === 'complete' && !isDeepStrictEqual(turn, retained))) throw new RepositoryError('CONVERSATION_IMMUTABLE','Retain conversation intent, completed decisions, and prior run attempts.');
  }
  const runIds = new Set(current.runs.map(run => run.id));
  if (old.runs.some(run => !runIds.has(run.id))) throw new RepositoryError('CONVERSATION_IMMUTABLE','Retain conversation runs and their usage history.');
  const activityById = new Map(current.activity?.map(event => [event.id, event]));
  for (const event of old.activity ?? []) {
    const next = activityById.get(event.id);
    if (!next || event.turnId !== next.turnId || event.kind !== next.kind || event.startedAt !== next.startedAt ||
      (event.action && !isDeepStrictEqual(event.action, next.action)) ||
      (event.expectedRevisions && !isDeepStrictEqual(event.expectedRevisions, next.expectedRevisions))) throw new RepositoryError('CONVERSATION_IMMUTABLE','Retain Boss actions, previews and their audit trail.');
    if (event.status === 'running' || event.status === 'awaiting-approval') continue;
    const undone = event.status === 'succeeded' && event.undo && next.status === 'undone';
    if (!isDeepStrictEqual(undone ? { ...event, status: 'undone', finishedAt: next.finishedAt } : event, next)) throw new RepositoryError('CONVERSATION_IMMUTABLE','Retain completed Boss execution events.');
  }
}

/** Existing transcript blobs remain in the Git tree on unrelated worker or activity updates. */
export function conversationTranscripts(record: ProjectRecord, previous: ProjectRecord | null): Map<string, string> {
  const files = new Map<string, string>();
  const chat = record.conversation;
  if (!chat) return files;
  const old = previous?.conversation;
  const archived = new Set(record.archives?.map(task => task.id));
  const previouslyArchived = new Set(previous?.archives?.map(task => task.id));
  const archiveChanged = !isDeepStrictEqual(archived, previouslyArchived);
  const addedThreads = chat.threads?.slice(old?.threads?.length ?? 0) ?? [];
  if (old && !archiveChanged && old.messages.length === chat.messages.length && !addedThreads.length) return files;

  const changed = new Set(addedThreads.map(thread => thread.id));
  if (!old) changed.add(DEFAULT_BOSS_THREAD);
  const groups = groupBossMessages(record);
  const added = new Set(chat.messages.slice(old?.messages.length ?? 0).map(message => message.id));
  for (const [id, group] of groups) {
    if (group.some(message => added.has(message.id) || (archiveChanged && message.taskIds?.some(id => archived.has(id) !== previouslyArchived.has(id))))) changed.add(id);
  }
  const titles = new Map(chat.threads?.map(thread => [thread.id, thread.title]));
  for (const id of changed) {
    const filename = id === DEFAULT_BOSS_THREAD ? 'boss' : 'thread-' + id;
    const messages = (groups.get(id) ?? []).map(message => {
      const links = (message.taskIds ?? []).map(id => `[${id}](${archived.has(id) ? `../archive/${id}.json` : `../tasks/${id}/brief.md`})`);
      return `## ${message.role === 'user' ? 'You' : 'Boss'} · ${message.createdAt}\n\n${message.content}\n${links.length ? '\nLinked tasks: ' + links.join(', ') + '\n' : ''}`;
    });
    files.set(`.boss/conversations/${filename}.md`, `# ${titles.get(id) ?? 'Talk to Boss'}\n\n` + messages.join('\n'));
  }
  return files;
}
