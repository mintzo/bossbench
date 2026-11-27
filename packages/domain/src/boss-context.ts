import type { AppCommand, BossChatMessage, BossChatTurn, BossThread, ProjectRecord, Task } from '../../contracts/src/index.js';

export const DEFAULT_BOSS_THREAD = 'project';
export const bossTaskThreadId = (taskId: string) => `task_${taskId}`;
export const bossDecisionThreadId = (interventionId: string) => `decision_${interventionId}`;
export function bossFileMention(path: string): string {
  const simple = /^[\w./-]+$/u.test(path) && !path.endsWith('.');
  return '@file:' + (simple ? path : JSON.stringify(path));
}
const threadOf = (turn: BossChatTurn) => turn.conversationId ?? DEFAULT_BOSS_THREAD;
const excerpt = (value: string, limit: number) => value.length <= limit ? value : `${value.slice(0, limit - 1).trimEnd()}…`;
const oneLine = (value: string) => value.replace(/\s+/gu, ' ').trim();

function originalThread(record: ProjectRecord): BossThread {
  return { id: DEFAULT_BOSS_THREAD, kind: 'project', title: 'Project conversation', createdAt: record.createdAt };
}

/** The original transcript belongs to the default project thread, including records predating threads. */
export function bossThreads(record: ProjectRecord): BossThread[] {
  const chat = record.conversation;
  const threads = [originalThread(record), ...(chat?.threads ?? [])];
  if (!chat) return threads;
  const firstMessages = new Map<string, string>();
  for (const turn of chat.turns) {
    if (!firstMessages.has(threadOf(turn))) firstMessages.set(threadOf(turn), turn.userMessageId);
  }
  const titles = new Map(chat.messages.filter(message => message.role === 'user').map(message => [message.id, message.content]));
  return threads.map(thread => {
    if (thread.kind !== 'project') return thread;
    const title = titles.get(firstMessages.get(thread.id) ?? '');
    return title ? { ...thread, title: excerpt(oneLine(title), 80) } : thread;
  });
}

export function groupBossMessages(record: ProjectRecord): Map<string, BossChatMessage[]> {
  const groups = new Map<string, BossChatMessage[]>();
  const chat = record.conversation;
  if (!chat) return groups;
  // All unscoped legacy messages belong to the first project conversation.
  const membership = new Map(chat.turns.map(turn => [turn.userMessageId, threadOf(turn)]));
  for (const message of chat.messages) {
    const id = membership.get(message.inReplyTo ?? message.id) ?? DEFAULT_BOSS_THREAD;
    const group = groups.get(id) ?? [];
    group.push(message);
    groups.set(id, group);
  }
  return groups;
}

export function bossThreadMessages(record: ProjectRecord, conversationId: string): BossChatMessage[] {
  return groupBossMessages(record).get(conversationId) ?? [];
}

type OpenThread = Extract<AppCommand, { type: 'openBossConversation' }>;

export function openBossThread(record: ProjectRecord, command: OpenThread): BossThread {
  const { conversationId, kind, taskId, interventionId } = command;
  if (command.projectId !== record.id || !/^[a-zA-Z0-9_-]{1,200}$/.test(conversationId) || !['project', 'task', 'decision'].includes(kind)) throw new Error('Choose a valid conversation in this project.');
  const chat = record.conversation ??= { messages: [], turns: [], runs: [] };
  const existing = conversationId === DEFAULT_BOSS_THREAD ? originalThread(record) : chat.threads?.find(thread => thread.id === conversationId);
  if (existing) {
    if (existing.kind !== kind || existing.taskId !== taskId || existing.interventionId !== interventionId) throw new Error('This conversation belongs to another context.');
    return existing;
  }
  const createdAt = new Date().toISOString();
  let thread: BossThread;
  if (kind === 'project') {
    if (taskId || interventionId || /^(task_|decision_)/.test(conversationId)) throw new Error('Choose a project conversation ID outside the task and decision namespaces.');
    thread = { id: conversationId, kind, title: 'Project conversation', createdAt };
  } else {
    const task = record.tasks.find(item => item.id === taskId);
    if (!task) throw new Error('This task is no longer on the board.');
    if (kind === 'task') {
      if (conversationId !== bossTaskThreadId(task.id) || interventionId) throw new Error('Open the conversation associated with this task.');
      thread = { id: conversationId, kind, taskId: task.id, title: excerpt(task.title, 200), createdAt };
    } else {
      if (!interventionId || conversationId !== bossDecisionThreadId(interventionId) || task.intervention?.id !== interventionId) throw new Error('This decision is no longer awaiting input.');
      const question = task.intervention.prompt;
      thread = { id: conversationId, kind, taskId: task.id, interventionId, question, title: excerpt(oneLine(question), 120), createdAt };
    }
  }
  (chat.threads ??= []).push(thread);
  return thread;
}

export interface BossReference {
  kind: 'project' | 'task' | 'worker' | 'decision' | 'file';
  value: string;
  taskId?: string;
  answer?: string;
  question?: string;
  runId?: string;
  archived?: boolean;
  missing?: boolean;
}

function decisionOwners(record: ProjectRecord) {
  return [...record.tasks, ...(record.archives ?? []).filter(task => task.answers?.length)].map(task => ({
    id: task.id, title: task.title, answers: task.answers ?? [],
  }));
}

// Keep a reference attached for follow-ups within the recent conversation. New mentions take priority.
function resolveReferences(record: ProjectRecord, messages: BossChatMessage[]): BossReference[] {
  const references: BossReference[] = [];
  const seen = new Set<string>();
  const tasks = record.tasks;
  const decisions = decisionOwners(record);
  for (const message of [...messages].reverse()) {
    if (message.role !== 'user') continue;
    const terms = message.content.matchAll(/(?:^|[\s(\[{,])[@#](?:(task|worker|decision|file|project):(?:"((?:\\["\\]|[^"\\\r\n])+)"|([^\s"'<>)}\],;!?]+))|([\w-]+))/giu);
    for (const match of terms) {
      let kind = match[1]?.toLowerCase() as BossReference['kind'] | undefined;
      const value = match[2]?.replace(/\\(["\\])/gu, '$1') ?? (match[3] ?? match[4]).replace(/\.+$/, '');
      if (!kind) kind = value.toLowerCase() === 'project' ? 'project' : 'task';
      const key = kind + ':' + value;
      if (seen.has(key)) continue;
      seen.add(key);
      const ref: BossReference = { kind, value };
      if (kind === 'project') ref.missing = !['project', record.id.toLowerCase()].includes(value.toLowerCase());
      if (kind === 'task') {
        const task = tasks.find(item => [item.id, item.ticketId].some(id => id.toLowerCase() === value.toLowerCase()));
        const archived = record.archives?.find(item => item.id.toLowerCase() === value.toLowerCase());
        ref.taskId = task?.id ?? archived?.id;
        if (archived) ref.archived = true;
        if (!ref.taskId) ref.missing = true;
      }
      if (kind === 'worker') {
        const owner = tasks.find(task => task.runs.some(run => run.id === value));
        ref.taskId = owner?.id;
        ref.runId = owner?.runs.find(run => run.id === value)?.id;
        if (!ref.runId) ref.missing = true;
      }
      if (kind === 'decision') {
        const open = tasks.find(task => task.intervention?.id === value);
        const thread = record.conversation?.threads?.find(thread => thread.interventionId === value);
        const [taskId, index] = value.split('/');
        const owner = open ?? decisions.find(task => task.answers.some(answer => answer.interventionId === value)) ?? decisions.find(task => task.id === (thread?.taskId ?? taskId));
        const saved = index && /^\d+$/.test(index) ? owner?.answers[Number(index) - 1]
          : owner?.answers.find(answer => answer.interventionId === value || (thread?.question && !answer.interventionId && answer.question === thread.question));
        ref.taskId = owner?.id ?? thread?.taskId;
        ref.question = open?.intervention?.prompt ?? saved?.question ?? thread?.question;
        ref.answer = saved?.answer;
        if (!ref.question) ref.missing = true;
      }
      references.push(ref);
      if (references.length === 16) return references;
    }
  }
  return references;
}

// Estimate the encoded size, including message metadata and non-ASCII text. This stays provider-independent.
const encoder = new TextEncoder();
const estimatedTokens = (message: BossChatMessage) => Math.ceil(encoder.encode(JSON.stringify(message)).length / 3);
const terms = (text: string) => Array.from(new Set(text.toLowerCase().match(/[\p{L}\d_-]{3,}/gu) ?? []))
  .filter(word => !['the', 'and', 'for', 'that', 'with', 'what', 'this', 'from', 'does', 'how', 'should', 'task', 'project', 'boss', 'can', 'you', 'our'].includes(word));

function taskContext(record: ProjectRecord, task: Task, references: BossReference[]) {
  const dependency = (id: string) => {
    const entry = record.tasks.find(item => item.id === id);
    return entry ? { id, title: entry.title, stage: entry.stage, execution: entry.execution, waitingReason: entry.waitingReason } : { id, archived: record.archives?.some(item => item.id === id) ?? false };
  };
  const runIds = new Set([...task.runs.slice(-3).map(run => run.id), ...references.filter(ref => ref.taskId === task.id).map(ref => ref.runId)]);
  const runs = task.runs.filter(run => runIds.has(run.id));
  return {
    id: task.id, ticketId: task.ticketId, title: task.title, description: excerpt(task.description, 6000),
    descriptionTruncated: task.description.length > 6000, stage: task.stage, execution: task.execution, attention: task.attention,
    evidence: task.evidence, decision: task.decision, waitingReason: task.waitingReason,
    parentTaskId: task.parentTaskId, dependencies: (task.dependsOn ?? []).map(dependency), childTaskIds: task.childTaskIds,
    acceptanceCriteria: task.plan?.acceptanceCriteria.map(text => excerpt(text, 600)),
    intervention: task.intervention && { id: task.intervention.id, kind: task.intervention.kind, prompt: excerpt(task.intervention.prompt, 2000), choices: task.intervention.choices, guidance: task.intervention.recovery?.guidance },
    answers: task.answers.slice(-8).map(answer => ({ ...answer, question: excerpt(answer.question, 500), answer: excerpt(answer.answer, 1000) })),
    updates: task.history.slice(-6).map(item => ({ at: item.at, message: excerpt(item.message, 600) })),
    runs: runs.map(run => ({ id: run.id, role: run.role, status: run.status, startedAt: run.startedAt, finishedAt: run.finishedAt, configuration: run.actualConfiguration ?? run.configuration, summary: run.summary && excerpt(run.summary, 800) })),
    result: task.result && { id: task.result.id, summary: excerpt(task.result.summary, 1000) },
  };
}

function relevance(text: string, keywords: string[]) {
  const words = new Set(terms(text));
  return keywords.reduce((score, word) => score + Number(words.has(word)), 0);
}

const hasDecisionLanguage = (text: string) => /\b(?:decided|agreed|requirement|remember|must|always|prefer)\b/i.test(text);

function relevantExcerpt(content: string, limit: number, keywords: string[]) {
  const text = oneLine(content);
  if (text.length <= limit) return text;
  const sentences = content.split(/(?<=[.!?])\s+|\n+/u).map(oneLine).filter(Boolean);
  const best = sentences.map(sentence => ({sentence, score: relevance(sentence, keywords) + Number(hasDecisionLanguage(sentence))}))
    .sort((a, b) => b.score - a.score)[0];
  return excerpt(best?.score ? best.sentence : text, limit);
}

function conversationSummary(older: BossChatMessage[], keywords: string[]) {
  if (!older.length) return undefined;
  const selected = older.map((message, index) => ({
    index, message, score: relevance(message.content, keywords) + Number(Boolean(message.taskIds?.length)) + Number(hasDecisionLanguage(message.content)),
  })).sort((a, b) => b.score - a.score || b.index - a.index).slice(0, 10).sort((a, b) => a.index - b.index);
  return { earlierMessageCount: older.length, excerpts: selected.map(({ message }) => ({ id: message.id, role: message.role, text: relevantExcerpt(message.content, 240, keywords), taskIds: message.taskIds })) };
}

/** A predictable token budget for dialogue; decisions, linked records and current state have independent bounds. */
export function buildBossContext(record: ProjectRecord, turn: BossChatTurn) {
  const chat = record.conversation;
  const conversationId = threadOf(turn);
  const thread = bossThreads(record).find(item => item.id === conversationId);
  const position = chat?.turns.findIndex(item => item.id === turn.id) ?? -1;
  if (!chat || !thread || position < 0) throw new Error('The conversation or Boss message is no longer available.');
  // A queued follow-up is not permission to execute its request in this turn.
  const turns = chat.turns.slice(0, position + 1);
  const eligible = new Map(turns.map(item => [item.userMessageId, threadOf(item)]));
  const all = chat.messages.filter(message => eligible.has(message.inReplyTo ?? message.id));
  const messages = new Map(all.map(message => [message.id, message]));
  const replies = new Map(all.filter(message => message.inReplyTo).map(message => [message.inReplyTo, message]));
  const history = turns.filter(item => threadOf(item) === conversationId).flatMap(item =>
    [messages.get(item.userMessageId), replies.get(item.userMessageId)].filter((message): message is BossChatMessage => Boolean(message)));
  const current = history.find(message => message.id === turn.userMessageId);
  if (!current) throw new Error('The user message is no longer available.');
  const others = history.filter(message => message.id !== current.id);
  let budget = 6000 - estimatedTokens(current);
  let first = others.length;
  while (first > 0) {
    const cost = estimatedTokens(others[first - 1]);
    if (cost > budget) break;
    budget -= cost;
    first--;
  }
  const conversation = [...others.slice(first), current];
  const older = others.slice(0, first);
  const keywords = terms(current.content);
  const references = resolveReferences(record, conversation);
  const attached = new Set<string>(thread.taskId ? [thread.taskId] : []);
  for (const ref of references) if (ref.taskId) attached.add(ref.taskId);
  for (const message of [...conversation].reverse()) for (const id of message.taskIds ?? []) attached.add(id);
  const taskById = new Map(record.tasks.map(task => [task.id, task]));
  const decisions = decisionOwners(record).flatMap(task => task.answers.map((answer, index) => ({
    id: answer.interventionId ?? `${task.id}/${index + 1}`, taskId: task.id, title: task.title,
    question: excerpt(answer.question, 500), answer: excerpt(answer.answer, 1000),
    rank: (attached.has(task.id) ? 5 : 0) + relevance(task.title + ' ' + answer.question + ' ' + answer.answer, keywords),
  }))).sort((a, b) => b.rank - a.rank).slice(0, 10).map(({ rank: _, ...decision }) => decision);

  // Retrieve prior user intent across threads as attributed quotations, never as new instructions.
  const recentIds = new Set(conversation.map(message => message.id));
  const discussions = all.filter(message => message.role === 'user' && !recentIds.has(message.id)).map((message, order) => ({
    message, order, score: relevance(message.content, keywords) + Number(hasDecisionLanguage(message.content)),
  })).filter(item => item.score > 0).sort((a, b) => b.score - a.score || b.order - a.order).slice(0, 6)
    .map(({ message }) => ({ conversationId: eligible.get(message.id), messageId: message.id, at: message.createdAt, userExcerpt: relevantExcerpt(message.content, 400, keywords) }));

  const eligibleTurns = new Map(turns.map(item => [item.id, threadOf(item)]));
  const recentActions = (chat.activity ?? []).filter(event => eligibleTurns.has(event.turnId) && event.kind !== 'providerTool' && event.kind !== 'inspectContext' &&
    (eligibleTurns.get(event.turnId) === conversationId || event.taskIds.some(id => attached.has(id))))
    .slice(-12).map(event => ({ id: event.id, action: event.kind, status: event.status, taskIds: event.taskIds,
      label: event.label, detail: event.detail && excerpt(event.detail, 500), at: event.finishedAt ?? event.startedAt }));

  return {
    thread, conversation, conversationTruncated: Boolean(older.length), conversationSummary: conversationSummary(older, keywords),
    references, taskContext: [...attached].slice(0, 12).flatMap(id => { const task = taskById.get(id); return task ? [taskContext(record, task, references)] : []; }),
    archivedContext: record.archives?.filter(task => attached.has(task.id)).map(task => ({ id: task.id, title: task.title, archivedAt: task.archivedAt })),
    projectMemory: { requirements: record.requirements, decisions, discussions }, recentActions,
  };
}
