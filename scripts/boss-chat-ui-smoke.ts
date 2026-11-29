import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron, expect, type ElectronApplication, type Page } from '@playwright/test';
import type { BossConversation, ProjectAgentOverrides, Snapshot } from '../packages/contracts/src/index';

// Exercise the actual desktop bridge, persisted runtime records, and deterministic provider.
const directory = process.env.BOSSBENCH_CHAT_UI_DIR || await mkdtemp(join(tmpdir(), 'bossbench-chat-ui-'));
await mkdir(directory, { recursive: true });
const dataDirectory = join(directory, 'data');
const screenshots: string[] = [];
const snapshot = (page: Page): Promise<Snapshot> => page.evaluate(() => window.bossbench!.snapshot());
const launch = () => _electron.launch({ args: [resolve('dist/desktop/main.cjs'), `--user-data-dir=${join(directory, 'profile')}`], env: { ...process.env, BOSSBENCH_DATA_DIR: dataDirectory }, timeout: 60000 });
let app: ElectronApplication | undefined;
try {
  app = await launch(); let page = await app.firstWindow();
  const capture = async (name: string) => { const path = join(directory, `${name}.png`); await page.screenshot({ path }); screenshots.push(path); };
  await expect(page.getByRole('button', { name: 'Try the sample', exact: true })).toBeVisible({ timeout: 60000 });
  await page.getByRole('button', { name: 'Try the sample', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Talk to Boss', exact: true })).toBeVisible({ timeout: 120000 });
  const project = async () => (await snapshot(page)).projects[0];
  const dock = () => page.getByRole('region', { name: 'Talk to Boss', exact: true });
  const transcript = () => dock().getByRole('log', { name: 'Conversation with Boss' });
  const distanceFromBottom = () => transcript().evaluate(log => log.scrollHeight - log.clientHeight - log.scrollTop);
  const open = async () => {
    const launcher = page.getByRole('button', { name: 'Talk to Boss', exact: true });
    if (await launcher.getAttribute('aria-expanded') !== 'true') await launcher.click();
    await expect(dock()).toBeVisible();
  };
  const observeMessageEntrances = () => dock().evaluate(panel => {
    const observer = new MutationObserver(() => {
      for (const message of panel.querySelectorAll<HTMLElement>('[data-message-id]')) {
        if (message.dataset.chatAnimated || !message.getAnimations().some(animation => animation.id === 'chat-message-enter')) continue;
        const log = message.closest('.chat-log')!;
        const from = log.scrollTop;
        const to = log.scrollHeight - log.clientHeight;
        const start = performance.now();
        message.dataset.chatAnimated = 'true';
        const sampler = {
          frame() {
            if (!message.isConnected || performance.now() - start > 800) return;
            if (log.scrollTop > from + 1 && log.scrollTop < to - 1) message.dataset.chatScrolled = 'true';
            const box = message.getBoundingClientRect();
            const viewport = log.getBoundingClientRect();
            const { opacity, transform } = getComputedStyle(message);
            if (box.top < viewport.bottom && box.bottom > viewport.top && Number(opacity) > .5 && Number(opacity) < 1 && transform !== 'none') {
              message.dataset.chatVisibleMotion = 'true';
            }
            if (!message.dataset.chatScrolled || !message.dataset.chatVisibleMotion) requestAnimationFrame(sampler.frame);
          },
        };
        requestAnimationFrame(sampler.frame);
      }
    });
    observer.observe(panel, { childList: true, subtree: true });
  });
  const send = async (message?: string) => {
    const before = (await project()).conversation?.messages.filter(message => message.role === 'user').length || 0;
    if (message !== undefined) await page.getByLabel('Message Boss', { exact: true }).fill(message);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(dock()).toBeVisible();
    await expect.poll(async () => (await project()).conversation?.messages.filter(message => message.role === 'user').length, { timeout: 60000 }).toBe(before + 1);
    await expect.poll(async () => (await project()).conversation?.turns.at(-1)?.status, { timeout: 60000 }).toBe('complete');
    await expect(page.getByLabel('Message Boss', { exact: true })).toHaveValue('');
    const conversation = (await project()).conversation!;
    const reply = conversation.messages.filter(message => message.role === 'assistant').at(-1)!;
    await expect(page.locator(`[data-message-id="${reply.id}"]`)).toBeVisible();
    return reply;
  };
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Project settings' });
  await settings.getByRole('group', { name: 'Default agent' }).getByLabel('Agent', { exact: true }).selectOption('codex');
  const agentOverrides: ProjectAgentOverrides = { boss: { provider: 'fake' }, planning: { provider: 'fake' }, coding: { provider: 'fake' } };
  for (const name of ['Boss agent', 'Planning agent', 'Coding agent']) {
    const role = settings.getByRole('group', { name });
    await role.getByRole('checkbox', { name: 'Use default agent' }).uncheck();
    await role.getByLabel('Agent', { exact: true }).selectOption('fake');
  }
  const model = (await snapshot(page)).providers.find(provider => provider.id === 'codex')?.models?.find(item => item.efforts.length);
  if (model) {
    const coding = settings.getByRole('group', { name: 'Coding agent' });
    const effort = model.efforts.at(-1)!;
    await coding.getByLabel('Agent', { exact: true }).selectOption('codex');
    await coding.getByLabel('Model', { exact: true }).selectOption(model.id);
    await coding.getByLabel('Effort', { exact: true }).selectOption(effort);
    agentOverrides.coding = { provider: 'codex', model: model.id, effort };
  }
  await settings.getByRole('group', { name: 'Boss agent' }).scrollIntoViewIfNeeded();
  await capture('00-project-agent-settings');
  await settings.getByRole('button', { name: 'Save settings', exact: true }).click();
  await expect(settings).toHaveCount(0, { timeout: 60000 });
  assert.equal((await project()).defaults.provider, 'codex');
  assert.deepEqual((await project()).agentOverrides, agentOverrides);

  await open();
  await expect(page.getByRole('button', { name: 'Change Boss agent in project settings' })).toHaveText('Demo agent');
  await expect(page.getByRole('button', { name: 'Start task', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Save to backlog', exact: true })).toHaveCount(0);
  await expect(page.getByRole('checkbox')).toHaveCount(0);
  const resize = page.getByRole('separator', { name: 'Resize Boss panel' });
  const initialWidth = Number(await resize.getAttribute('aria-valuenow'));
  await resize.focus(); await page.keyboard.press('ArrowLeft');
  await expect(resize).toHaveAttribute('aria-valuenow', String(initialWidth + 24));
  await dock().getByRole('button', { name: 'Expand Boss panel' }).click();
  await expect(page.locator('#boss-dock')).toHaveAttribute('data-layout', 'expanded');
  await dock().getByRole('button', { name: 'Restore docked panel' }).click();
  await capture('01-project-conversation');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await observeMessageEntrances();
  const preference = 'I prefer a calm **blue** accent.\n\n- Keep `npm start` simple.\n\n[Style guide](https://example.org/guide)';
  await send(preference);
  for (const name of ['Your message', 'Boss reply']) {
    await expect(dock().getByRole('article', { name })).toHaveAttribute('data-chat-animated', 'true');
  }
  assert.equal((await project()).tasks.length, 0, 'Ordinary conversation must not create work');
  await capture('02-conversation-without-tasks');
  const views = dock().getByRole('group', { name: 'Boss views' });
  await views.getByRole('button', { name: 'Activity', exact: true }).click();
  await views.getByRole('button', { name: 'Conversation', exact: true }).click();
  await expect(dock().getByRole('article')).toHaveCount(2);
  await expect(dock().locator('[data-chat-animated]')).toHaveCount(0);
  await dock().getByRole('button', { name: 'Collapse Boss panel' }).click();
  await open();
  await expect(dock().getByRole('article', { name: 'Your message' }).getByText(preference, { exact: true })).toBeVisible();
  const saved = (await project()).conversation!;
  await app.close(); app = undefined;

  app = await launch(); page = await app.firstWindow();
  await expect(page.getByRole('button', { name: 'Talk to Boss', exact: true })).toBeVisible({ timeout: 60000 });
  assert.deepEqual((await project()).conversation?.messages, saved.messages, 'Restart preserves exact message IDs and content');
  assert.deepEqual((await project()).agentOverrides, agentOverrides, 'Restart preserves the role-specific project agents');
  await open();
  await expect(dock().getByRole('article', { name: 'Your message' }).getByText(preference, { exact: true })).toBeVisible();
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await transcript().evaluate(log => { log.style.maxHeight = '180px'; log.scrollTop = log.scrollHeight; });
  await observeMessageEntrances();
  const recalled = await send('What color did I mention?');
  for (const name of ['Your message', 'Boss reply']) {
    const latest = transcript().getByRole('article', { name }).last();
    await expect(latest).toHaveAttribute('data-chat-scrolled', 'true');
    await expect(latest).toHaveAttribute('data-chat-visible-motion', 'true');
  }
  await expect.poll(distanceFromBottom).toBeLessThan(2);
  await transcript().evaluate(log => { log.style.removeProperty('max-height'); });
  assert.match(recalled.content, /blue/i, 'Follow-up must use the conversation saved before restart');
  const formatted = dock().locator(`[data-message-id="${recalled.id}"]`);
  await expect(formatted.locator('.chat-markdown strong')).toHaveText('blue');
  await expect(formatted.locator('li code')).toHaveText('npm start');
  const webLink = formatted.getByRole('link', {name:'Style guide'});
  await expect(webLink).toHaveAttribute('href','https://example.org/guide');
  // Observe the native handoff without launching a real browser during the smoke.
  await app.evaluate(({ shell }) => {
    const open = shell.openExternal;
    shell.openExternal = async url => { shell.openExternal = open; process.env.BOSSBENCH_SMOKE_OPENED_LINK = url; };
  });
  await webLink.click();
  await expect.poll(() => app!.evaluate(() => process.env.BOSSBENCH_SMOKE_OPENED_LINK)).toBe('https://example.org/guide');
  assert.equal((await project()).tasks.length, 0);
  await capture('03-context-after-restart');

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await transcript().evaluate(log => { log.style.maxHeight = '180px'; log.scrollTop = log.scrollHeight; });
  const action = await send('Add to backlog: Parallel demo: alpha');
  await expect(transcript().getByRole('article', { name: 'Your message' }).last()).not.toHaveAttribute('data-chat-animated');
  await expect(transcript().getByRole('article', { name: 'Boss reply' }).last()).not.toHaveAttribute('data-chat-animated');
  assert.ok(await distanceFromBottom() < 2, 'Reduced motion keeps the latest chat visible without a glide');
  await transcript().evaluate(log => { log.style.removeProperty('max-height'); });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  assert.equal(action.taskIds?.length, 1);
  const createdId = action.taskIds![0];
  const created = (await project()).tasks.find(task => task.id === createdId); assert.ok(created); assert.equal(created.stage, 'backlog'); assert.equal(created.runs.length, 0);
  const taskLink = page.locator(`[data-message-id="${action.id}"]`).getByRole('button');
  await expect(taskLink).toContainText(created.title);
  await capture('04-assistant-created-linked-task');
  await taskLink.click();
  const detail = page.getByRole('region', { name: 'Task details', exact: true });
  await expect(detail.getByRole('heading', { name: created.title, exact: true })).toBeVisible();
  await dock().getByLabel('Message Boss').fill('Draft while reviewing the task');
  await expect(detail).toBeVisible();
  await capture('04-task-details-beside-boss');
  await dock().getByLabel('Message Boss').fill('');
  await detail.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'Add task', exact: true }).click();
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Start task', exact: true })).toBeVisible();
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Save to backlog', exact: true })).toBeVisible();
  await page.getByLabel('Your request', { exact: true }).fill('A separately requested written report');
  await page.getByRole('button', { name: 'Save to backlog', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 60000 });
  assert.equal((await project()).tasks.length, 2);
  assert.equal((await project()).conversation?.messages.length, 6, 'Explicit Add task does not add conversation messages');

  const card = page.locator('.task-card').filter({ has: page.getByRole('button', { name: created.title, exact: true }) });
  await card.getByRole('button', { name: 'Ask Boss', exact: true }).click();
  await expect(dock().getByText('Task conversation', { exact: true })).toBeVisible();
  await expect(dock().getByText(preference, { exact: true })).toHaveCount(0);
  const composer = dock().getByLabel('Message Boss', { exact: true });
  await composer.fill('Review progress on @task:Parallel');
  await expect(dock().getByRole('option').first()).toContainText(created.title);
  await composer.press('Enter');
  await expect(composer).toHaveValue(`Review progress on @${created.title} `);
  await dock().getByRole('button', { name: 'Add context' }).click();
  await dock().getByRole('button', { name: 'file', exact: true }).click();
  await dock().getByLabel('Search context', { exact: true }).fill('index.html');
  await dock().getByRole('option').filter({ hasText: 'index.html' }).first().click();
  const visibleDraft = `Review progress on @${created.title} @index.html `;
  await expect(composer).toHaveValue(visibleDraft);
  await dock().getByRole('button', { name: 'Collapse Boss panel' }).click();
  await open();
  await expect(composer).toHaveValue(visibleDraft);
  const referenced = await send();
  const sentMention = (await project()).conversation!.messages.find(message => message.id === referenced.inReplyTo)!;
  assert.equal(sentMention.content, `Review progress on @task:${createdId} @file:index.html`);
  await expect(page.locator(`[data-message-id="${sentMention.id}"]`).getByRole('button', { name: `@${created.title}`, exact: true })).toBeVisible();
  assert.match(referenced.content, /index\.html/);
  const scoped = await send('Review the worker’s progress on this task.');
  assert.match(scoped.content, /Parallel demo: alpha/);
  await dock().getByRole('button', { name: 'New conversation' }).click();
  await expect(dock().getByRole('heading', { name: 'Suggested commands' })).toBeVisible();
  await expect(dock().locator('[data-message-id]')).toHaveCount(0);
  await dock().getByRole('button', { name: 'Conversation history' }).click();
  await dock().getByLabel('Search conversations').fill('Parallel demo');
  await dock().getByRole('button').filter({ hasText: created.title }).filter({ hasText: 'Task conversation' }).click();
  await expect(dock().getByText(scoped.content, { exact: true })).toBeVisible();
  await dock().getByRole('button', { name: 'Activity', exact: true }).click();
  await expect(dock().getByRole('region', { name: 'Project activity' })).toBeVisible();
  await capture('05-boss-activity');
  await card.getByRole('button', { name: 'Ask Boss', exact: true }).click();
  await send('Rename this task to Alpha review');
  const editActivity = dock().locator('.boss-execution').filter({ hasText: 'Update task details' });
  await expect(editActivity).toHaveJSProperty('open', false);
  const undoEdit = editActivity.getByRole('button', { name: 'Undo edit' });
  await expect(undoEdit).toBeHidden();
  await editActivity.locator('summary').press('Enter');
  await expect(undoEdit).toBeVisible();
  await undoEdit.click();
  await expect.poll(async () => (await project()).tasks.find(task => task.id === createdId)?.title).toBe(created.title);
  await expect(editActivity.getByText('Undone', { exact: true })).toBeVisible();
  const archiveReply = await send('Archive this task');
  const archiveActivity = dock().locator('.boss-execution').filter({ hasText: 'Archive task' });
  await expect(archiveActivity).toHaveJSProperty('open', true);
  await expect(archiveActivity.getByRole('button', { name: 'Approve action' })).toBeVisible();
  assert.ok((await project()).tasks.some(task => task.id === createdId));
  await archiveActivity.getByRole('button', { name: 'Decline' }).click();
  await expect(archiveActivity).toHaveJSProperty('open', false);
  await expect(dock().locator(`[data-message-id="${archiveReply.id}"]`)).toBeVisible();

  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const distinctRuns = new Set((await project()).conversation!.runs.map(run => run.id)).size;
  await expect(page.getByText(`Across ${distinctRuns} runs`, { exact: true })).toBeVisible();
  await page.locator('.usage-panel').scrollIntoViewIfNeeded();
  await capture('05-project-usage-includes-conversation');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await capture('06-board-only-explicit-tasks');
  const currentProject = await project();
  await page.evaluate(async projectId => window.bossbench!.command({ type: 'updateDefaults', commandId: crypto.randomUUID(), projectId, configuration: { provider: 'fake' }, agentOverrides: {} }), currentProject.id);
  await page.evaluate(async projectId => window.bossbench!.command({ type: 'createTask', commandId: crypto.randomUUID(), projectId,
    description: 'Add a signup form. Ask me which accent color to use.', start: true }), currentProject.id);
  const review = page.locator('.boss-inbox');
  await expect(review).toBeVisible({ timeout: 60000 });
  await review.locator('summary').click();
  await review.getByRole('button', { name: 'Review decision' }).click();
  await expect(dock().getByText('Decision conversation', { exact: true })).toBeVisible();
  await dock().getByRole('button', { name: 'Blue', exact: true }).click();
  await expect(dock().getByText('Decision recorded', { exact: true })).toBeVisible({ timeout: 30000 });
  assert.ok((await project()).tasks.some(task => task.answers.some(answer => answer.answer === 'Blue')));
  await capture('07-resolved-decision');
  const completed = await snapshot(page);
  const conversation: BossConversation = completed.projects[0].conversation!;
  assert.equal(conversation.runs.every(run => run.configuration.provider === 'fake'), true);
  await app.close(); app = undefined;
  const report = { status: 'passed', directory, dataDirectory, screenshots, createdTaskId: createdId, checks: ['Project settings save role-specific agents through the desktop bridge and preserve them after restart', 'Talk to Boss uses the configured Boss agent and has no task form controls', 'Send keeps chat open and clears only the sent text', 'Ordinary discussion and context follow-up create zero tasks', 'Exact conversation survives close and desktop restart', 'Post-restart follow-up uses saved conversation context', 'Explicit assistant action creates one linked backlog task', 'Task details and the editable conversation stay visible together', 'Add task keeps its separate explicit backlog/start controls', 'Project usage includes distinct conversation runs', 'Resize, expand, history and contextual task resumption', 'Structured edit undo and archive approval', 'Intervention notification and recorded decision', 'No real model inference used'], completed };
  report.checks.push('Keyboard and mouse mention selections show names in reopened drafts and send the selected references');
  report.checks.push('New user and Boss messages visibly animate as the transcript glides to them and respect reduced motion', 'Completed execution activity collapses, reopens with the keyboard, and stays open for pending approvals');
  await writeFile(join(directory, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ directory, screenshots, checks: report.checks }, null, 2));
} catch (error) {
  const page = app?.windows()[0];
  if (page && !page.isClosed()) { await page.screenshot({ path: join(directory, 'failure.png') }).catch(() => undefined); await snapshot(page).then(state => writeFile(join(directory, 'failure-state.json'), JSON.stringify(state, null, 2))).catch(() => undefined); }
  console.error(`Boss chat UI evidence: ${directory}`); throw error;
} finally { await app?.close(); }
