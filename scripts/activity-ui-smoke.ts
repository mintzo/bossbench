import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { _electron, expect, type ElectronApplication } from '@playwright/test';
import type { AppCommand } from '../packages/contracts/src/index';

// Isolated desktop profile and sample repository. Commands run locally without model inference.
const directory = await mkdtemp('/private/tmp/bossbench-activity-ui-');
const screenshots = resolve(process.env.BOSSBENCH_SCREENSHOT_DIR ?? '.bossbench-local/activity-ui');
const profile = join(directory, 'electron');
await mkdir(screenshots, { recursive: true });
await mkdir(profile, { recursive: true });
const entry = join(directory, 'launch.cjs');
await writeFile(entry, `const { app } = require('electron');\napp.setPath('userData', ${JSON.stringify(profile)});\nrequire(${JSON.stringify(resolve('dist/desktop/main.cjs'))});\n`);

let app: ElectronApplication | undefined;
try {
  app = await _electron.launch({ args: [entry], env: { ...process.env, BOSSBENCH_DATA_DIR: join(directory, 'runtime') }, timeout: 60_000 });
  const page = await app.firstWindow();
  await page.emulateMedia({ colorScheme: 'light' });
  const desktop = await app.browserWindow(page);
  await desktop.evaluate(win => win.setSize(1536, 900));
  const send = (command: AppCommand) => page.evaluate(command => window.bossbench!.command(command), command);
  const snapshot = () => page.evaluate(() => window.bossbench!.snapshot());
  await expect(page.getByRole('button', { name: 'Try the sample', exact: true })).toBeVisible({ timeout: 60_000 });
  const project = (await send({ type: 'createSample', commandId: randomUUID(), provider: 'fake' })).projects[0];
  const state = async (taskId: string) => (await snapshot()).projects[0].tasks.find(task => task.id === taskId)!;
  const create = async (description: string) => {
    const next = await send({ type: 'createTask', commandId: randomUUID(), projectId: project.id, description, start: true });
    return next.projects[0].tasks.find(task => task.description === description)!.id;
  };
  const waitFor = (taskId: string, stage: string) => expect.poll(async () => (await state(taskId)).stage, { timeout: 30_000 }).toBe(stage);

  const done = await create('Add a newsletter signup');
  await waitFor(done, 'results');
  const result = (await state(done)).result!;
  await send({ type: 'complete', commandId: randomUUID(), projectId: project.id, taskId: done, resultId: result.id });
  await waitFor(done, 'complete');
  const question = await create('Choose an accent color for the signup');
  await expect.poll(async () => (await state(question)).intervention?.kind, { timeout: 30_000 }).toBe('question');

  await send({ type: 'updateRecipe', commandId: randomUUID(), projectId: project.id, recipe: {
    prepare: [{ command: 'node', args: ['-e', 'setTimeout(() => console.log("Workspace prepared"), 3000)'] }],
    check: [{ command: 'node', args: ['--test', 'test/signup.test.mjs'] }],
  } });
  const fixture = join(project.repositoryPath, 'test');
  await mkdir(fixture, { recursive: true });
  await writeFile(join(fixture, 'signup.test.mjs'), `import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setTimeout } from 'node:timers/promises';

test('the signup keeps native email validation and submission feedback', async () => {
  const page = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(page, /type="email" required/);
  assert.match(page, /Thanks for subscribing/);
  await setTimeout(10_000);
});
`);
  const { execFileSync } = await import('node:child_process');
  const git = (args: string[]) => execFileSync('git', args, { cwd: project.repositoryPath });
  git(['add', '--', 'test/signup.test.mjs']);
  git(['-c', 'user.name=Bossbench Smoke', '-c', 'user.email=sample@bossbench.local', '-c', 'commit.gpgsign=false', 'commit', '-m', 'Add sample signup regression check']);

  await page.evaluate(() => {
    const observed = new Set<string>();
    document.addEventListener('animationstart', event => {
      if (!event.animationName.startsWith('action-')) return;
      observed.add(event.animationName);
      document.body.dataset.observedMotion = [...observed].join(' ');
    });
    const observer = new MutationObserver(() => {
      for (const animation of document.getAnimations()) if (animation.id) observed.add(animation.id);
      document.body.dataset.observedMotion = [...observed].join(' ');
    });
    observer.observe(document.querySelector('.operations-layout')!, { childList: true, subtree: true, attributes: true });
  });
  const taskId = await create('Verify the signup with a written report');
  const card = page.locator(`[data-task-id="${taskId}"]`);
  const drawer = page.getByRole('dialog', { name: 'Task details' });
  const feed = page.getByRole('complementary', { name: 'Live activity' });
  await expect(card.locator('.current-action')).toContainText('Running project checks', { timeout: 30_000 });
  await expect(card.getByText('Working now')).toBeVisible();
  await expect(card).toHaveCSS('border-top-color', 'rgb(174, 191, 242)');
  await expect(card.locator('.current-action')).toHaveCSS('background-image', 'linear-gradient(120deg, rgb(24, 40, 65), rgb(37, 56, 92))');
  await expect(card.locator('.operation-action-heading')).toHaveCSS('color', 'rgb(188, 205, 236)');
  await expect(card.locator('[aria-current="step"]')).toHaveText('Test');
  await expect(feed.getByRole('button', { name: /Running project checks/ })).toBeVisible();
  await expect(card.locator('.tool-ring')).toHaveCSS('animation-duration', '2.4s');
  await expect(page.locator('.provider-status .working-dot')).toHaveCount(1);
  for (const name of ['action-enter', 'action-exit', 'phase-highlight', 'feed-row-enter', 'feed-row-update', 'feed-row-shift']) {
    await expect(page.locator('body')).toHaveAttribute('data-observed-motion', new RegExp(`\\b${name}\\b`));
  }
  await page.screenshot({ path: join(screenshots, 'bossbench-board.png'), animations: 'disabled' });

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(card.locator('.tool-ring')).toHaveCSS('animation-name', 'none');
  await expect(card.locator('.task-stage')).toHaveCSS('animation-name', 'none');
  await expect.poll(() => feed.evaluate(element => element.getAnimations({ subtree: true }).length)).toBe(0);
  await page.clock.setFixedTime(Date.now() + 40_000);
  await expect(card.locator('.task-stage')).toHaveText('Possibly stalled');
  await expect(card.locator('.current-action')).toHaveCSS('background-color', 'rgb(251, 243, 231)');
  await expect(card.locator('.tool-ring')).toHaveCount(0);
  await expect(page.locator('.provider-status').filter({ hasText: 'Demo agent' })).toContainText('Heartbeat missing');
  await page.clock.setFixedTime(Date.now());
  await expect(card.locator('.task-stage')).toHaveText('Working now');

  await page.getByRole('button', { name: 'Now', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Agents', exact: true })).toBeVisible();
  await expect(page.locator('.now-agents')).toContainText('Running project checks');
  await page.screenshot({ path: join(screenshots, 'bossbench-now.png'), animations: 'disabled' });
  await feed.getByRole('button', { name: /Running project checks/ }).click();
  await expect(drawer.getByRole('tab', { name: 'Activity', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(drawer.locator('.activity-current')).toContainText('Running project command');
  await expect(drawer.locator('.activity-status')).toContainText('Last update');

  await waitFor(taskId, 'results');
  await expect.poll(() => feed.evaluate(element => element.getAnimations({ subtree: true }).length)).toBe(0);
  await expect(drawer.locator('.activity-status')).toContainText('Results ready');
  await expect(drawer.locator('.activity-current')).toHaveCount(0);
  await expect(drawer.getByRole('heading', { name: 'Milestones', exact: true })).toBeVisible();
  await expect(drawer.locator('.activity-history')).toContainText('Agent review finished');
  await page.screenshot({ path: join(screenshots, 'bossbench-task-highlights.png'), animations: 'disabled' });
  await drawer.getByRole('button', { name: 'All events', exact: true }).click();
  await expect(drawer.getByRole('heading', { name: 'Task history', exact: true })).toBeVisible();
  await drawer.locator('.activity-group > summary').filter({ hasText: 'Implementation run' }).click();
  await expect(drawer.getByText('worker started.', { exact: true })).toBeVisible();
  await drawer.getByRole('button', { name: 'Raw logs', exact: true }).click();
  await expect(drawer.getByRole('heading', { name: 'Retained checks' })).toBeVisible();
  await drawer.locator('.raw-logs summary').first().click();
  await expect(drawer.locator('.raw-logs pre').first()).toContainText('submission feedback');
  const measured = (await state(taskId)).timing;
  assert.equal(measured?.partial, false);
  for (const category of ['setup', 'check']) assert.ok(measured.commands.some(command => command.category === category && command.status === 'complete'));
  await drawer.getByRole('tab', { name: 'Intelligence', exact: true }).click();
  await expect(drawer.getByRole('heading', { name: 'Time diagnostics', exact: true })).toBeVisible();
  const command = measured.commands.find(entry => entry.category === 'check')!;
  const trace = drawer.getByRole('group', { name: 'Runtime commands', exact: true });
  const commandBlock = trace.locator(`button[aria-controls="usage-command-${command.id}"]`);
  await commandBlock.focus();
  await expect(page.getByRole('tooltip')).toContainText('Runtime');
  await commandBlock.press('Enter');
  const invocation = drawer.locator(`[id="usage-command-${command.id}"][open]`);
  await expect(invocation).toHaveCount(1);
  await expect(invocation.locator(':scope > summary')).toBeFocused();
  await expect(drawer.locator('.uw-group[open]')).toHaveCount(1);

  await drawer.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'Board', exact: true }).click();
  await page.locator(`[data-task-id="${done}"] .card-title`).click();
  await expect(drawer.getByRole('tab', { name: 'Activity', exact: true })).toHaveAttribute('aria-selected', 'false');
  await drawer.locator('.result-technical > summary').click();
  await drawer.locator('.changed-files > summary').click();
  await expect(drawer.locator('.changed-files > ul > li > code')).toHaveText('index.html');
  console.log(JSON.stringify({ status: 'passed', screenshots, taskId }));
} finally {
  await app?.close();
}
