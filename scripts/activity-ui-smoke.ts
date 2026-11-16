import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { _electron, expect, type ElectronApplication } from '@playwright/test';
import type { AppCommand, BossbenchAPI } from '../packages/contracts/src/index';

// A sample provider and local commands only; no model inference.
const directory = await mkdtemp('/private/tmp/bossbench-activity-ui-');
const screenshots = resolve('.bossbench-local/activity-ui');
await mkdir(screenshots, { recursive: true });
// Isolate Electron's instance lock too, so this can run beside a user's open app.
const profile = join(directory, 'electron');
await mkdir(profile, { recursive: true });
const entry = join(directory, 'launch.cjs');
await writeFile(entry, `const { app } = require('electron');\napp.setPath('userData', ${JSON.stringify(profile)});\nrequire(${JSON.stringify(resolve('dist/desktop/main.cjs'))});\n`);
let app: ElectronApplication | undefined;
try {
  app = await _electron.launch({ args: [entry], env: { ...process.env, BOSSBENCH_DATA_DIR: join(directory, 'runtime') }, timeout: 60_000 });
  const page = await app.firstWindow();
  const send = (command: AppCommand) => page.evaluate(command => (window as unknown as { bossbench: BossbenchAPI }).bossbench.command(command), command);
  await expect(page.getByRole('button', { name: 'Try the sample', exact: true })).toBeVisible({ timeout: 60_000 });
  const project = (await send({ type: 'createSample', commandId: 'sample', provider: 'fake' })).projects[0];
  await send({ type: 'updateRecipe', commandId: 'recipe', projectId: project.id, recipe: {
    prepare: [{ command: 'node', args: ['-e', 'setTimeout(() => console.log("Prepared"), 5000)'] }],
    check: [{ command: 'node', args: ['-e', 'setTimeout(() => console.log("Verified"), 5000)'] }],
  } });
  const snapshot = await send({ type: 'createTask', commandId: 'task', projectId: project.id, description: 'Prepare a nonvisual written report.', start: true });
  const task = snapshot.projects[0].tasks[0];
  const card = page.locator(`[data-task-id="${task.id}"]`);
  await expect(card.getByRole('button', { name: 'View activity', exact: true })).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('.activity-content')).toHaveCount(0);
  await page.screenshot({ path: join(screenshots, '01-collapsed.png') });
  await card.getByRole('button', { name: 'View activity', exact: true }).click();
  await expect(card.locator('.activity-current')).toContainText('Preparing workspace', { timeout: 30000 });
  await expect(card.locator('.activity-current code')).toContainText('setTimeout');
  await page.screenshot({ path: join(screenshots, '02-open-card.png') });
  await card.getByRole('button', { name: 'Hide activity', exact: true }).click();
  await expect(page.locator('.activity-content')).toHaveCount(0);
  await card.locator('.card-title').click();
  const drawer = page.getByRole('dialog', { name: 'Task details' });
  await expect(drawer.getByRole('button', { name: 'View activity', exact: true })).toHaveAttribute('aria-expanded', 'false');
  await drawer.getByRole('button', { name: 'View activity', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(drawer.locator('.activity-current')).toContainText('Running project command', { timeout: 30000 });
  await expect(drawer.locator('.activity-status')).toContainText('Last update');
  await page.screenshot({ path: join(screenshots, '03-open-details.png') });
  await expect(drawer.locator('.activity-status')).toContainText('Results ready', { timeout: 30000 });
  await expect(drawer.locator('.activity-current')).toHaveCount(0);
  await expect(drawer.locator('.activity-recent')).toContainText('Reviewer is checking the result');
  const completed = await page.evaluate(() => (window as unknown as { bossbench: BossbenchAPI }).bossbench.snapshot());
  assert.deepEqual(completed.projects[0].tasks[0].runs.map(run => run.role), ['boss', 'worker', 'reviewer']);
  const measured = completed.projects[0].tasks[0].timing;
  assert.equal(measured?.partial, false);
  for (const category of ['setup','check']) assert.ok(measured.commands.some(command => command.category === category && command.status === 'complete' && Date.parse(command.finishedAt!) - Date.parse(command.startedAt) >= 5000));
  const usage = drawer.locator('.usage-panel');
  await expect(usage.getByRole('heading', {name:'Where the time went'})).toBeVisible();
  await expect(usage).toContainText('Time to first result');
  await expect(usage).toContainText('Awaiting your review');
  await usage.scrollIntoViewIfNeeded();
  await usage.screenshot({path:join(screenshots,'04-timing.png')});
  await drawer.getByRole('button', { name: 'Close', exact: true }).click();
  await card.locator('.card-title').click();
  await expect(drawer.locator('.activity-content')).toHaveCount(0);
  await writeFile(join(screenshots, 'report.json'), JSON.stringify({ status: 'passed', directory, screenshots, taskId: task.id }, null, 2));
  console.log(JSON.stringify({ status: 'passed', screenshots, taskId: task.id }));
} finally { await app?.close(); }
