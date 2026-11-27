import { describe, expect, it } from 'vitest';
import type { BossChatTurn, ProjectRecord, Task } from '../../contracts/src/index.js';
import { bossFileMention, bossDecisionThreadId, bossTaskThreadId, bossThreadMessages, bossThreads, buildBossContext, openBossThread } from './boss-context.js';

const at = '2026-11-27T12:00:00Z';
const task = (id: string): Task => ({
  id, ticketId: 'ticket-' + id, title: 'Build ' + id, description: 'Implement the search index.', createdAt: at, updatedAt: at, revision: 1,
  configuration: { provider: 'fake' }, stage: 'backlog', execution: 'idle', evidence: 'pending', attention: 'none', decision: 'none', integration: 'none',
  answers: [], runs: [], history: [],
});
function project(): ProjectRecord {
  return { schemaVersion: 2, id: 'sample', name: 'Project', primaryBranch: 'main', defaults: { provider: 'fake' }, recipe: { check: [] }, tasks: [task('TASK-024'), task('TASK-018')], revision: 1, commandIds: [], createdAt: at, conversation: { messages: [], turns: [], runs: [] } };
}
function addMessage(record: ProjectRecord, content: string, conversationId?: string) {
  const chat = record.conversation!;
  const id = String(chat.messages.length);
  const turn: BossChatTurn = { id: 'turn-' + id, userMessageId: 'user-' + id, conversationId, createdAt: at, configuration: { provider: 'fake' }, runIds: [], status: 'queued' };
  chat.turns.push(turn);
  chat.messages.push({ id: turn.userMessageId, role: 'user', content, createdAt: at });
  return turn;
}
const open = (record: ProjectRecord, id: string) => openBossThread(record, { type:'openBossConversation', projectId:'sample', commandId:'open', conversationId:bossTaskThreadId(id), kind:'task', taskId:id });

describe('contextual Boss conversations', () => {
  it('resolves picker file references containing routing segments, spaces, and quotation marks', () => {
    const record = project();
    const paths = ['app/[id]/page.tsx', 'notes/"Daily brief".md', 'README.md'];
    const turn = addMessage(record, 'Inspect ' + paths.map(bossFileMention).join(', ') + '.');
    expect(buildBossContext(record, turn).references.map(ref => ref.value)).toEqual(paths);
  });
  it('keeps legacy messages in the original project thread and resumes one thread per task and decision', () => {
    const record = project();
    addMessage(record, 'Initial project discussion');
    const taskId = record.tasks[0].id;
    const thread = open(record, taskId);
    expect(open(record, taskId)).toEqual(thread);
    addMessage(record, 'What is holding this up?', thread.id);
    const intervention = record.tasks[0].intervention = { id:'clarify', kind:'question', choices:[], createdAt:at, prompt:'Which storage engine?' };
    const command = { type:'openBossConversation' as const, projectId:'sample', commandId:'open-decision', conversationId:bossDecisionThreadId(intervention.id), kind:'decision' as const, taskId, interventionId:intervention.id };
    const decision = openBossThread(record, command);
    delete record.tasks[0].intervention;
    expect(openBossThread(record, command)).toEqual(decision);
    expect(bossThreads(record).map(thread => thread.title)).toEqual(['Initial project discussion', 'Build TASK-024', 'Which storage engine?']);
    expect(bossThreadMessages(record, 'project').map(message => message.content)).toEqual(['Initial project discussion']);
    expect(bossThreadMessages(record, thread.id)).toHaveLength(1);
    expect(() => openBossThread(record, { ...command, taskId:'TASK-018' })).toThrow('another context');
  });

  it('loads live task and dependency state, worker progress and resolved decisions across tasks', () => {
    const record = project();
    record.requirements = 'Support offline indexing.';
    const [primary, dependency] = record.tasks;
    primary.dependsOn = [dependency.id];
    primary.plan = { title:'Indexing', summary:'', acceptanceCriteria:['Queries stay local'], steps:[] };
    dependency.runs.push({ id:'worker-1', role:'worker', status:'running', configuration:{ provider:'fake' }, startedAt:at, summary:'Index rebuilt.' });
    dependency.answers.push({ interventionId:'storage', question:'Storage engine?', answer:'SQLite' });
    dependency.history.push({ id:'progress', at, message:'Index rebuilt.' });
    const thread = open(record, primary.id);
    const turn = addMessage(record, 'Check #task-018 with @worker:worker-1 and @decision:storage. Read @file:"source files/index.ts" for @project.', thread.id);
    dependency.stage = 'complete';
    const result = buildBossContext(record, turn);
    expect(result.references).toEqual(expect.arrayContaining([
      expect.objectContaining({kind:'task', taskId:'TASK-018'}), expect.objectContaining({kind:'worker', taskId:'TASK-018', runId:'worker-1'}),
      expect.objectContaining({kind:'decision', answer:'SQLite'}), expect.objectContaining({kind:'file', value:'source files/index.ts'}), expect.objectContaining({kind:'project', missing:false}),
    ]));
    expect(result.taskContext[0]).toMatchObject({ id:'TASK-024', acceptanceCriteria:['Queries stay local'], dependencies:[{id:'TASK-018',stage:'complete'}] });
    expect(result.taskContext[1]).toMatchObject({ id:'TASK-018', updates:[{message:'Index rebuilt.'}], runs:[{id:'worker-1'}] });
    expect(result.projectMemory).toMatchObject({ requirements:'Support offline indexing.', decisions:[{id:'storage',answer:'SQLite'}] });
  });

  it('uses a dialogue budget, retrieves older decisions and relevant discussions, and excludes queued future requests', () => {
    const record = project();
    addMessage(record, 'We decided to use SQLite for local search.');
    const old = addMessage(record, 'Remember the index defaults to offline mode.');
    record.conversation!.messages.push({id:'reply-old',role:'assistant',inReplyTo:old.userMessageId,content:'Understood.',createdAt:at});
    for (let index = 0; index < 42; index++) addMessage(record, 'Small follow-up');
    const within = addMessage(record, 'Summarize the index');
    expect(buildBossContext(record, within).conversation.length).toBeGreaterThan(40);
    addMessage(record, 'x'.repeat(18000));
    const turn = addMessage(record, 'What did we agree for the index?');
    addMessage(record, 'Future request to replace search.');
    const result = buildBossContext(record, turn);
    expect(result.conversation).toHaveLength(1);
    expect(result.conversationSummary?.excerpts).toEqual(expect.arrayContaining([expect.objectContaining({text:'Remember the index defaults to offline mode.'})]));
    const other = open(record, record.tasks[0].id);
    const scoped = addMessage(record, 'What does offline indexing require?', other.id);
    const separate = buildBossContext(record, scoped);
    expect(separate.conversation.map(message => message.content)).toEqual(['What does offline indexing require?']);
    expect(separate.projectMemory.discussions).toEqual(expect.arrayContaining([expect.objectContaining({conversationId:'project', messageId:old.userMessageId})]));
    expect(JSON.stringify(result)).not.toContain('Future request');
    expect(record.conversation!.messages.some(message => message.content === 'x'.repeat(18000))).toBe(true);
  });
});
