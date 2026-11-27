import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { BossChatTurn, BossConversation, BossExecutionEvent, ProjectView, RunRecord, Task } from '../../contracts/src/index';
import { bossCoreState, conversationState } from './components/BossCore';
import { BossConversationPanel, BossTurnStatus } from './components/BossConversationPanel';
import { bossMentions, mentionAtCursor } from './components/BossComposer';
import { bossDraftMessage, editBossDraft, emptyBossDraft, insertBossMention } from './boss-draft';
import { projectRuns, summarizeRuns } from './usage';

const at = '2026-01-01T00:00:00Z';
const turn = (id: string, status: BossChatTurn['status']): BossChatTurn => ({ id, userMessageId: `message-${id}`, status, configuration: { provider: 'fake' }, runIds: [], createdAt: at });
const conversation = (turns: BossChatTurn[] = []): BossConversation => ({ messages: [], turns, runs: [] });
const project: ProjectView = { schemaVersion: 2, id: 'project', name: 'Project', primaryBranch: 'main', defaults: { provider: 'fake' }, recipe: { check: [] }, tasks: [], revision: 1, commandIds: [], createdAt: at, repositoryPath: '/sample', dirty: false };
function render(selected = project): string {
  return renderToStaticMarkup(React.createElement(BossConversationPanel, { project: selected, providers: [{ id: 'fake', installed: true, ready: true }], busy: false, onClose: vi.fn(), onSettings: vi.fn(), onOpenTask: vi.fn(), onSend: async () => true, onRetry: vi.fn(), onCancel: vi.fn() }));
}
function buttons(node: React.ReactNode): React.ReactElement<{ children?: React.ReactNode; onClick?: () => void }>[] {
  if (Array.isArray(node)) return node.flatMap(buttons);
  if (!React.isValidElement<{ children?: React.ReactNode; onClick?: () => void }>(node)) return [];
  return [...(node.type === 'button' ? [node] : []), ...buttons(node.props.children)];
}
describe('persistent project conversation presentation', () => {
  it('provides a conversation rather than task creation controls, rendering persisted replies as safe text', () => {
    const html = render({ ...project, conversation: { ...conversation(), messages: [{ id: 'user', role: 'user', content: 'Consider a small launch.', createdAt: at }, { id: 'assistant', role: 'assistant', content: '<script>outside()</script>\nLet’s discuss the audience.', createdAt: at }] } });
    expect(html).toContain('Conversation with Boss'); expect(html).toContain('Message Boss');
    expect(html).toContain('Consider a small launch.'); expect(html).toContain('&lt;script&gt;outside()&lt;/script&gt;');
    for (const control of ['Save to backlog', 'Start task', 'Timing &amp; shared resources', 'Choose an agent just for this task', 'type="checkbox"']) expect(html).not.toContain(control);
  });
  it('only retries the latest failed or interrupted turn and never while another reply is active', () => {
    expect(conversationState(conversation([turn('old', 'failed'), turn('new', 'complete')])).retryable).toBeUndefined();
    expect(conversationState(conversation([turn('old', 'failed'), turn('new', 'interrupted')])).retryable?.id).toBe('new');
    expect(conversationState(conversation([turn('active', 'queued'), turn('new', 'failed')])).retryable).toBeUndefined();
    expect(conversationState(conversation([turn('stopped', 'cancelled')])).retryable).toBeUndefined();
  });
  it('formats saved Boss replies and keeps task mentions interactive only in prose', () => {
    const task = { id: 'task-42', ticketId: 'T-42', title: 'Ship it', runs: [], answers: [] } as unknown as Task;
    const content = [
      '## Next steps', '', '1. See **@T-42** and *verify* the result.', '2. Type `@T-42` literally.',
      '', '> Keep the current scope.', '', '```js', 'const task = "@T-42";', '```',
      '', '| Status |', '| --- |', '| Ready |', '', '[@T-42](https://example.org/guide)',
      '', '[Local file](file:///tmp/example) ![Diagram](https://example.org/image.png) @unknown',
    ].join('\n');
    const html = render({ ...project, tasks: [task], conversation: { ...conversation(), messages: [
      { id:'user', role:'user', content:'Keep **this** literal.', createdAt:at },
      { id:'reply', role:'assistant', content, createdAt:at },
    ] } });
    for (const fragment of ['Keep **this** literal.', '<h2>Next steps</h2>', '<ol>', '<em>verify</em>', '<blockquote>', '<pre><code', '<code>@T-42</code>', '<table>', '<td>Ready</td>', 'href="https://example.org/guide"', '>@T-42</a>', 'Diagram', '@unknown']) expect(html).toContain(fragment);
    expect(html).toMatch(/<strong><button[^>]*>@Ship it<\/button><\/strong>/);
    expect(html.match(/class="boss-inline-ref"/g)).toHaveLength(1);
    expect(html).not.toContain('file:///tmp/example');
    expect(html).not.toContain('src="https://example.org/image.png"');
  });
  it('distinguishes queued from thinking and routes Stop and Retry to their exact turn', () => {
    const onRetry = vi.fn(), onCancel = vi.fn();
    const props = { busy: false, onRetry, onCancel };
    const queued = BossTurnStatus({ ...props, turn: { ...turn('queued', 'queued'), waitingReason: 'Another conversation is using this agent.' }, retryable: false });
    const html = renderToStaticMarkup(queued);
    expect(html).toContain('Waiting for an available agent'); expect(html).not.toContain('small-spinner');
    buttons(queued)[0].props.onClick!(); expect(onCancel).toHaveBeenCalledExactlyOnceWith('queued');
    const failed = BossTurnStatus({ ...props, turn: { ...turn('failed', 'failed'), error: 'Connection interrupted.' }, retryable: true });
    expect(renderToStaticMarkup(failed)).toContain('Connection interrupted.');
    buttons(failed)[0].props.onClick!(); expect(onRetry).toHaveBeenCalledExactlyOnceWith('failed');
    expect(renderToStaticMarkup(BossTurnStatus({ ...props, turn: turn('thinking', 'running'), retryable: false }))).toContain('Boss is thinking');
    const stopping = renderToStaticMarkup(BossTurnStatus({ ...props, turn: turn('stopping', 'cancelled'), retryable: false }));
    expect(stopping).toContain('Stopping reply'); expect(stopping).not.toContain('Reply stopped');
    expect(renderToStaticMarkup(BossTurnStatus({ ...props, turn: { ...turn('stopped', 'cancelled'), finishedAt: at }, retryable: false }))).toContain('Reply stopped');
  });
  it('keeps archived task links named without suggesting they are currently openable', () => {
    const html = render({ ...project, archives: [{ id: 'archived-task', title: 'Saved launch plan', archivedAt: at, restoreCommit: 'commit' }], conversation: { ...conversation(), messages: [{ id: 'assistant', role: 'assistant', content: 'I created a task.', createdAt: at, taskIds: ['archived-task'] }] } });
    expect(html).toContain('Saved launch plan'); expect(html).toContain('Archived · restore from Archived to open');
  });
  it('includes conversation usage exactly once alongside task and archive runs', () => {
    const run = (id: string, totalTokens: number): RunRecord => ({ id, role: 'boss', configuration: { provider: 'fake' }, status: 'complete', startedAt: at, finishedAt: at, usage: { status: 'measured', totalTokens } });
    const task = run('task', 10), chat = run('chat', 25);
    const runs = projectRuns({ ...project, tasks: [{ runs: [task] } as ProjectView['tasks'][number]], archivedRuns: [task], conversation: { ...conversation(), runs: [chat, chat] } });
    expect(runs.map(run => run.id)).toEqual(['task', 'chat']);
    expect(summarizeRuns(runs)).toMatchObject({ runCount: 2, totalTokens: 35, tokenStatus: 'measured' });
  });
});

describe('Boss workspace views', () => {
  const scoped = (status: BossExecutionEvent['status'], turnStatus: BossChatTurn['status']): ProjectView => ({
    ...project, conversation: {
      messages: [{ id: 'message-one', role: 'user', content: 'Discuss this task specifically', createdAt: at }, { id: 'legacy', role: 'user', content: 'Legacy project discussion', createdAt: at }],
      runs: [], threads: [{ id: 'thread', kind: 'project', title: 'Release', createdAt: at }],
      turns: [{ ...turn('one', turnStatus), conversationId: 'thread' }],
      activity: [{ id: 'event', turnId: 'one', kind: 'updateProjectRequirements', label: 'Change project requirements', status, taskIds: [], startedAt: at,
        previousRequirements: 'Single language', action: { type: 'updateProjectRequirements', requirements: 'Support two languages' } }],
    },
  });

  it('renders exact pending changes only in their thread, with a non-modal workspace region', () => {
    const selected = scoped('awaiting-approval', 'complete');
    const props = { project: selected, providers: [], busy: false, onClose: vi.fn(), onSettings: vi.fn(), onOpenTask: vi.fn(), onSend: async () => true, onRetry: vi.fn(), onCancel: vi.fn(), onReviewActions: vi.fn() };
    const html = renderToStaticMarkup(React.createElement(BossConversationPanel, { ...props, conversationId: 'thread' }));
    for (const expected of ['Execution activity', 'Single language', 'Support two languages', 'Approve action', 'Discuss this task specifically']) expect(html).toContain(expected);
    expect(html).not.toContain('aria-modal'); expect(html).not.toContain('Legacy project discussion');
    const legacy = render(selected);
    expect(legacy).toContain('Legacy project discussion'); expect(legacy).not.toContain('Support two languages');
  });

  it('derives identity from turn and action events in the displayed thread', () => {
    expect(bossCoreState(scoped('running', 'complete'), 'thread')).toBe('executing');
    expect(bossCoreState(scoped('awaiting-approval', 'complete'), 'thread')).toBe('needs-you');
    expect(bossCoreState(scoped('succeeded', 'complete'), 'thread')).toBe('completed');
    expect(bossCoreState(scoped('succeeded', 'running'), 'thread')).toBe('thinking');
    expect(bossCoreState(scoped('failed', 'complete'), 'thread')).toBe('blocked');
    expect(bossCoreState(scoped('running', 'running'), 'project')).toBe('online');
  });

  it('resolves chooser entries to stable references and keeps email addresses out of mention queries', () => {
    const base: Task = { id: 'task-xyz', ticketId: 'ticket-xyz', title: 'Release', description: 'Prepare the release', revision: 1, createdAt: at, updatedAt: at,
      configuration: { provider: 'fake' }, stage: 'planning', execution: 'idle', evidence: 'pending', decision: 'none', attention: 'question', integration: 'none',
      answers: [{ question: 'Which locale?', answer: 'English' }], intervention: { id: 'intervention-1', kind: 'question', prompt: 'Which version?', choices: [], createdAt: at },
      runs: [{ id: 'run-xyz', role: 'worker', status: 'complete', configuration: { provider: 'fake' }, startedAt: at }], history: [] };
    const options = bossMentions({ ...project, tasks: [base] }).map(option => option.value);
    expect(options).toEqual(expect.arrayContaining(['@project', '@task:task-xyz', '@decision:intervention-1', '@decision:task-xyz/1', '@worker:run-xyz']));
    const text = 'Compare @task:task-xyz with the previous release.';
    expect(mentionAtCursor(text, text.indexOf(' with'))).toMatchObject({ start: 8, kind: 'task', query: 'task-xyz' });
    expect(mentionAtCursor('mail@example', 12)).toBeUndefined();
    expect(render({ ...project, tasks: [base] })).toContain('Help resolve blocked tasks');
    expect(render({ ...project, tasks: [{ ...base, attention: 'none', intervention: undefined, stage: 'complete' }] })).toContain('Review the implementation');
  });

  it('shows selected names and sends the selected IDs even when the names are identical', () => {
    const first = insertBossMention(emptyBossDraft, 0, 0, { title: 'Release plan', value: '@task:first' });
    const both = insertBossMention(first, first.text.length, first.text.length, { title: 'Release plan', value: '@task:second' });
    expect(both.text).toBe('@Release plan @Release plan ');
    expect(bossDraftMessage(both)).toBe('@task:first @task:second ');
    expect(bossDraftMessage(editBossDraft(both, first.text, 0))).toBe('@task:second ');
    expect(bossDraftMessage(editBossDraft(both, first.text, first.text.length))).toBe('@task:first ');
  });

  it('preserves surrounding edits and sends a manually changed mention as written', () => {
    const draft = insertBossMention({ text: 'Review @fi', mentions: [] }, 7, 10,
      { title: 'docs/QA plan.md', value: '@file:"docs/QA plan.md"' });
    expect(draft.text).toBe('Review @docs/QA plan.md ');
    const prefixed = editBossDraft(draft, 'Please ' + draft.text, 7);
    const withSuffix = prefixed.text + 'today.';
    const edited = editBossDraft(prefixed, withSuffix, withSuffix.length);
    expect(bossDraftMessage(edited)).toBe('Please Review @file:"docs/QA plan.md" today.');
    const correction = edited.text.replace('QA', 'UX');
    expect(bossDraftMessage(editBossDraft(edited, correction, correction.indexOf('UX') + 2))).toBe(correction);
    const extended = edited.text.replace('.md ', '.mdx ');
    expect(bossDraftMessage(editBossDraft(edited, extended, extended.indexOf('.mdx') + 4))).toBe(extended);
  });
});
