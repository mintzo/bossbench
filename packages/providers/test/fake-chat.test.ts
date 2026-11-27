import { describe, expect, it } from 'vitest';
import { tmpdir } from 'node:os';
import { fakeProjectChat } from '../src/fake-chat.js';
import { FakeAdapter } from '../src/fake.js';
import { parseBossChatResponse } from '../../domain/src/chat.js';
import { BOSS_CHAT_SCHEMA, type BossChatMessage } from '../../contracts/src/index.js';

const user = (content: string): BossChatMessage => ({ id: `message-${content}`, role: 'user', content, createdAt: '2026-11-14T00:00:00.000Z' });
const chat = async (message: string, conversation: BossChatMessage[] = [], tasks: unknown[] = []) => parseBossChatResponse((await new FakeAdapter().run({ id: 'chat-test', role: 'boss', cwd: tmpdir(), config: { provider: 'fake' }, prompt: 'The explicit project-chat mode owns intent, not this fallback prompt.', outputSchema: BOSS_CHAT_SCHEMA, context: { mode: 'project-chat', message, conversation: [...conversation, user(message)], tasks } })).structured);

describe('sample project conversation', () => {
  it.each([
    'Hello!', 'Thanks!', 'I prefer a calm blue accent.', 'How should we fix the signup bug?',
    'Can you explain how the fix would work?', 'Should we investigate the preview?',
    'We should add dark mode someday.', 'Don’t create a task.', 'Start the existing task.',
    'Complete this task.', 'Change project settings.', 'Publish the project.',
  ])('keeps ordinary discussion or unsupported controls out of the task board: %s', async message => {
    expect((await chat(message)).actions).toEqual([]);
  });
  it('answers from supplied task state and remembered conversation without proposing work', async () => {
    const status = await chat('What is the status?', [], [{ title: 'Signup', stage: 'results', execution: 'idle' }]);
    expect(status.actions).toEqual([]); expect(status.reply).toContain('Signup — results (idle)');
    const remembered = await chat('What color did I mention?', [user('I prefer a calm blue accent.')]);
    expect(remembered.actions).toEqual([]); expect(remembered.reply).toContain('calm blue accent');
  });
  it.each(['Fix the signup button.', 'Please investigate the blank preview.', 'Can you fix the progress indicator?', 'Thanks, now fix the footer.'])('proposes work only for explicit work requests: %s', async message => {
    const response = await chat(message); expect(response.actions).toHaveLength(1); expect(response.actions[0]).toMatchObject({ start: true });
  });
  it.each(['Add to backlog: Parallel demo: alpha', 'Create a task to fix signup, but do not start yet.', 'Save Fix the footer for later'])('preserves explicit backlog intent: %s', async message => {
    const response = await chat(message); expect(response.actions).toHaveLength(1); expect(response.actions[0]).toMatchObject({ start: false });
  });
  it('uses a clarifying follow-up to finish an explicit request without losing backlog intent', async () => {
    const first = await chat('Create a backlog task'); expect(first.actions).toEqual([]);
    const history = [user('Create a backlog task'), { ...user(first.reply), role: 'assistant' as const }];
    const followup = await chat('Parallel demo: beta', history);
    expect(followup.actions).toEqual([{ type: 'createTask', title: 'Parallel demo: beta', description: 'Parallel demo: beta', start: false }]);
    expect((await chat('Thanks!', history)).actions).toEqual([]);
  });
  it('uses attached task state, shared decisions and explicit requirements in the demo', () => {
    const scope = { thread: { taskId: 'task-1' }, taskContext: [{ id: 'task-1', ticketId: 'ticket-1', title: 'Import data', stage: 'planning', execution: 'blocked',
      intervention: { id: 'format', kind: 'question', prompt: 'Which format?', choices: ['CSV', 'JSON'] }, answers: [], dependencies: [], updates: [] }],
      tasks: [{ id: 'task-1', title: 'Import data', availableActions: ['updateTask'] }] };
    expect(fakeProjectChat({ ...scope, message: 'Why is this task blocked?' }).reply).toContain('Which format?');
    expect(fakeProjectChat({ ...scope, message: 'Answer the worker question: CSV' }).actions).toEqual([{ type: 'answerQuestion', taskId: 'task-1', interventionId: 'format', answer: 'CSV' }]);
    expect(fakeProjectChat({ ...scope, message: 'Rename this task to Import CSV' }).actions[0]).toMatchObject({ type: 'updateTask', taskId: 'task-1', title: 'Import CSV' });
    expect(fakeProjectChat({ ...scope, message: 'Set project requirements to Use UTF-8.' }).actions).toEqual([{ type: 'updateProjectRequirements', requirements: 'Use UTF-8.' }]);
    expect(fakeProjectChat({ message: 'What color did I mention?', projectMemory: { discussions: [{ userExcerpt: 'I prefer teal.' }] } }).reply).toContain('I prefer teal.');
  });
  it('uses real task IDs for demo coordination and bulk cancellations', () => {
    const tasks = [{ id: 'a', title: 'Extraction', dependsOn: ['c'], availableActions: ['updateDependencies'] }, { id: 'b', title: 'Schema' }];
    expect(fakeProjectChat({ tasks, message: 'Make @task:a depend on @task:b' }).actions).toEqual([{ type: 'updateDependencies', taskId: 'a', dependsOn: ['c', 'b'] }]);
    expect(fakeProjectChat({ tasks, message: 'Make @task:a depend on @task:unknown' }).actions).toEqual([]);
    const running = tasks.map(task => ({ ...task, execution: 'running', availableActions: ['cancelTask'] }));
    expect(fakeProjectChat({ tasks: running, message: 'Cancel both workers' }).actions).toEqual([{ type: 'cancelTask', taskId: 'a' }, { type: 'cancelTask', taskId: 'b' }]);
    expect(fakeProjectChat({ tasks: running, message: 'Should we cancel both workers?' }).actions).toEqual([]);
  });
  it('clarifies unresolved references and does not duplicate an existing task', async () => {
    expect((await chat('Please fix it')).actions).toEqual([]);
    const first = await chat('Fix the signup button.');
    const again = await chat('Fix the signup button.', [], [first.actions[0]]);
    expect(again.actions).toEqual([]); expect(again.reply).toContain('already on the board');
  });
  it('uses the existing task ID for explicit requests and asks about ambiguous titles', async () => {
    const existing = { id: 'task-1', title: 'Signup fix', stage: 'backlog', availableActions: ['startTask', 'updateTask', 'archiveTask'], canEditDescription: true };
    expect((await chat('Can you start working on Signup fix?', [], [existing])).actions).toEqual([{ type: 'startTask', taskId: existing.id }]);
    expect((await chat('Move Signup fix to In progress', [], [existing])).actions).toEqual([{ type: 'startTask', taskId: existing.id }]);
    expect((await chat('Can you start working on Signup fix?', [], [existing, { ...existing, id: 'task-2' }])).actions).toEqual([]);
    expect((await chat('Should we start working on Signup fix?', [], [existing])).actions).toEqual([]);
    expect((await chat('Rename Signup fix to Signup feedback', [], [existing])).actions).toEqual([{ type: 'updateTask', taskId: existing.id, title: 'Signup feedback', description: null }]);
    expect((await chat('Remove Signup fix from the board', [], [existing])).actions).toEqual([{ type: 'archiveTask', taskId: existing.id }]);
    const running = { ...existing, stage: 'execution', availableActions: ['moveToBacklog'] };
    const reply = { ...user('I’ll queue Signup fix.'), role: 'assistant' as const, taskIds: [existing.id] };
    expect((await chat('Move it back to backlog', [reply], [running])).actions).toEqual([{ type: 'moveToBacklog', taskId: existing.id }]);
  });
});
