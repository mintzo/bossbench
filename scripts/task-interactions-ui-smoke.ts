import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { _electron, expect, type ElectronApplication, type Locator } from '@playwright/test';
import type { AppCommand } from '../packages/contracts/src/index';

// Disposable desktop profile and sample provider; no model calls or user project changes.
const directory = await mkdtemp('/private/tmp/bossbench-task-interactions-ui-');
const evidence = resolve('.bossbench-local/task-interactions-ui');
await mkdir(evidence, { recursive: true });
const profile = join(directory, 'electron');
await mkdir(profile);
const entry = join(directory, 'launch.cjs');
const archiveGate = join(directory, 'hold-archive');
await writeFile(entry, `
const { app, ipcMain } = require('electron');
const { existsSync } = require('node:fs');
const { setTimeout: delay } = require('node:timers/promises');
app.setPath('userData', ${JSON.stringify(profile)});
const handle = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (channel, listener) => handle(channel, async (event, ...args) => {
  if (channel === 'bossbench:command' && args[0].type === 'archiveTask') {
    while (existsSync(${JSON.stringify(archiveGate)})) await delay(25);
  }
  return listener(event, ...args);
});
require(${JSON.stringify(resolve('dist/desktop/main.cjs'))});
`);
const launch = () => _electron.launch({ args: [entry], env: { ...process.env, BOSSBENCH_DATA_DIR: join(directory, 'runtime') }, timeout: 60_000 });

let app: ElectronApplication | undefined;
try {
  app = await launch();
  const page = await app.firstWindow();
  const desktopWindow = await app.browserWindow(page);
  const send = (command: AppCommand) => page.evaluate(command => window.bossbench!.command(command), command);
  const snapshot = () => page.evaluate(() => window.bossbench!.snapshot());
  const drawer = page.getByRole('dialog', { name: 'Task details', exact: true });
  const noDialog = () => expect(page.getByRole('dialog')).toHaveCount(0);
  const closeDrawer = async () => {
    await expect(drawer).toBeVisible();
    // The native titlebar can swallow clicks even when DOM hit testing succeeds.
    await expect(page.locator('.drawer-overlay')).toHaveCSS('app-region', 'no-drag');
    await drawer.getByRole('button', { name: 'Close', exact: true }).click();
    await noDialog();
  };
  await expect(page.getByRole('button', { name: 'Try the sample', exact: true })).toBeVisible({ timeout: 60_000 });
  const project = (await send({ type: 'createSample', commandId: randomUUID(), provider: 'fake' })).projects[0];
  const first = (await send({ type: 'createTask', commandId: randomUUID(), projectId: project.id, description: 'Prepare a nonvisual written report.\n- Include findings\n- List limitations', start: false })).projects[0].tasks[0];
  const second = (await send({ type: 'createTask', commandId: randomUUID(), projectId: project.id, description: 'Keep this cancelled written report for later.', start: false })).projects[0].tasks.find(task => task.id !== first.id)!;
  await send({ type: 'cancelTask', commandId: randomUUID(), projectId: project.id, taskId: second.id });
  const card = page.locator(`[data-task-id="${first.id}"]`);
  const other = page.locator(`[data-task-id="${second.id}"]`);
  const title = card.locator('.card-title');
  const close = drawer.getByRole('button', { name: 'Close', exact: true });
  const sharedGroups = (trigger: Locator) => trigger.evaluate(async element => {
    (element as HTMLElement).click();
    const transition = document.activeViewTransition;
    if (!transition) return null;
    await transition.ready;
    const moving = ['task-surface', 'task-title'].filter(name =>
      getComputedStyle(document.documentElement, `::view-transition-group(${name})`).animationName !== 'none');
    await transition.finished;
    return moving;
  });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  assert.deepEqual(await sharedGroups(title), ['task-surface', 'task-title']);
  await expect(drawer.getByRole('button', { name: 'Restore quick view', exact: true })).toBeVisible();
  assert.deepEqual(await sharedGroups(close), ['task-surface', 'task-title']);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal(await sharedGroups(title), null);
  await expect(drawer).toBeVisible();
  assert.equal(await sharedGroups(close), null);
  await noDialog();
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await title.evaluate(async button => {
    (button as HTMLElement).click();
    const opening = document.activeViewTransition!;
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await opening.finished;
  });
  await noDialog();

  for (const [width, height] of [[1440, 940], [1040, 700]]) {
    await desktopWindow.evaluate((win, size) => win.setSize(size.width, size.height), { width, height });
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
    for (const selector of ['.card-meta strong', '.task-stage', '.card-time', '.agent-avatar svg', '.card-title']) {
      await card.locator(selector).click();
      await expect(drawer.getByRole('heading', { name: first.title, exact: true })).toBeVisible();
      await closeDrawer();
    }
    await card.click({ position: { x: 5, y: 5 } });
    await closeDrawer();
    await expect(page.locator('.topbar')).toHaveCSS('app-region', 'drag');
  }
  await card.locator('.card-title').focus();
  await page.keyboard.press('Enter');
  await closeDrawer();
  await expect(card.locator('.card-title')).toBeFocused();
  await card.locator('.card-meta strong').click();
  await page.keyboard.press('Escape');
  await noDialog();
  await card.locator('.card-meta strong').click();
  await page.locator('.drawer-overlay').click({ position: { x: 5, y: 200 } });
  await noDialog();

  const draftPath = join(project.repositoryPath, 'local-draft.txt');
  await writeFile(draftPath, 'Uncommitted user work\n');
  // Local drafts do not interrupt starting a task from the board.
  await card.getByRole('button', { name: 'Start task', exact: true }).locator('svg').first().click();
  await noDialog();
  await expect(card.getByRole('button', { name: 'View result', exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('button', { name: 'Start from the last commit', exact: true })).toHaveCount(0);
  const finishedTask = (await snapshot()).projects[0].tasks.find(task => task.id === first.id);
  assert.deepEqual(finishedTask?.answers, []);
  assert.equal(await readFile(draftPath, 'utf8'), 'Uncommitted user work\n');
  await rm(draftPath);
  await card.getByRole('button', { name: 'View result', exact: true }).click();
  const resultTab = drawer.getByRole('tab', { name: 'Review', exact: true });
  const briefTab = drawer.getByRole('tab', { name: 'Brief', exact: true });
  const activityTab = drawer.getByRole('tab', { name: 'Activity', exact: true });
  const usageTab = drawer.getByRole('tab', { name: 'Intelligence', exact: true });
  const settings = drawer.getByRole('button', { name: 'Task configuration', exact: true });
  await expect(resultTab).toHaveAttribute('aria-selected', 'true');
  const header = drawer.locator('.task-drawer-header');
  for (const tab of [briefTab, activityTab, usageTab, resultTab]) {
    await tab.click();
    await expect(header.getByRole('heading', { name: finishedTask!.title, exact: true })).toBeVisible();
    await expect(header.getByRole('img', { name: /^Demo agent · / })).toBeVisible();
    await expect(header.getByText('Demo agent', { exact: true })).toBeVisible();
    await expect(header.getByRole('list', { name: 'Task lifecycle' })).toBeVisible();
  }
  await resultTab.focus();
  await page.keyboard.press('ArrowRight');
  await expect(activityTab).toBeFocused();
  await expect(drawer.getByRole('tabpanel', { name: 'Activity', exact: true }).locator('.activity-content')).toBeVisible();
  await expect(drawer.getByRole('tabpanel')).toHaveCount(1);
  await page.keyboard.press('End');
  await expect(usageTab).toBeFocused();
  await expect(usageTab).toHaveAttribute('aria-selected', 'true');
  await expect(drawer.locator('.activity-content')).toHaveCount(0);
  await page.keyboard.press('Tab');
  await expect(drawer.getByRole('tabpanel', { name: 'Intelligence', exact: true })).toBeFocused();
  await settings.click();
  await expect(drawer.getByRole('region', { name: 'Task configuration', exact: true })).toBeVisible();
  await expect(settings).toHaveAttribute('aria-expanded', 'true');
  await expect(drawer.getByRole('tabpanel')).toHaveCount(0);
  await expect(drawer.getByRole('button', { name: 'Approve & apply', exact: true })).toBeVisible();
  await page.screenshot({ path: join(evidence, 'task-configuration.png'), animations: 'disabled' });
  await settings.click();
  await expect(usageTab).toHaveAttribute('aria-selected', 'true');
  await briefTab.click();
  const brief = drawer.getByRole('tabpanel', { name: 'Brief', exact: true });
  await expect(brief.getByText('2 requested items', { exact: true })).toBeVisible();
  const firstStep = brief.locator('.brief-stepper details').first();
  await expect(firstStep).not.toHaveAttribute('open');
  await firstStep.locator('summary').click();
  await expect(firstStep).toHaveAttribute('open', '');
  await drawer.getByRole('button', { name: 'Restore quick view', exact: true }).click();
  const compactWidth = (await drawer.boundingBox())!.width;
  await drawer.getByRole('button', { name: 'Expand task view', exact: true }).click();
  assert((await drawer.boundingBox())!.width > compactWidth);
  await expect(firstStep).toHaveAttribute('open', '');
  await expect(briefTab).toHaveAttribute('aria-selected', 'true');
  await page.screenshot({ path: join(evidence, 'task-brief-expanded.png'), animations: 'disabled' });
  await drawer.getByRole('button', { name: 'Restore quick view', exact: true }).click();
  await usageTab.click();
  const tabList = drawer.getByRole('tablist', { name: 'Task sections' });
  const completeButton = drawer.getByRole('button', { name: 'Approve & apply', exact: true });
  const usagePanel = drawer.getByRole('tabpanel', { name: 'Intelligence', exact: true });
  await usagePanel.getByRole('button', { name: 'Execution time', exact: true }).click();
  const allocationSegment = usagePanel.locator('.allocation-dial-segment').first();
  await expect(allocationSegment).toBeVisible();
  assert.notEqual(await allocationSegment.evaluate(segment => getComputedStyle(segment).stroke), 'none');
  await usagePanel.getByRole('combobox', { name: 'Resource grouping' }).selectOption('run');
  await expect(usagePanel.getByRole('list', { name: 'Allocation by individual run' }).getByRole('button')).toHaveCount(finishedTask!.runs.length);
  await usagePanel.getByRole('button', { name: 'Table', exact: true }).click();
  const runTable = usagePanel.getByRole('table', { name: 'Agent run details' });
  await expect(runTable.getByRole('row')).toHaveCount(finishedTask!.runs.length + 1);
  await runTable.getByRole('button', { name: /Worker run details/ }).first().click();
  await expect(runTable.getByRole('button', { name: 'View run activity' })).toBeVisible();
  const workerTrace = usagePanel.getByRole('group', { name: 'Worker runs' }).getByRole('button').first();
  await workerTrace.focus();
  await expect(page.getByRole('tooltip')).toContainText('Implementation');
  await workerTrace.press('Enter');
  await expect(activityTab).toHaveAttribute('aria-selected', 'true');
  await expect(drawer.getByRole('button', { name: 'All events', exact: true })).toHaveAttribute('aria-pressed', 'true');
  const selectedRun = drawer.locator('.activity-group[data-selected] summary[data-run-start]');
  await expect(selectedRun).toBeFocused();
  await expect(selectedRun).toContainText('Implementation run');
  await usageTab.click();
  const settleHeader = () => header.evaluate(async element => {
    const transitions = element.getAnimations({ subtree: true }).filter(animation => animation instanceof CSSTransition);
    await Promise.all(transitions.map(transition => transition.finished));
  });
  await usagePanel.evaluate(panel => { panel.scrollTop = 0; });
  await expect(drawer).not.toHaveClass(/studio-scrolled/);
  await settleHeader();
  const tabListPosition = await tabList.boundingBox();
  const completePosition = await completeButton.boundingBox();
  assert(tabListPosition && completePosition);
  await usagePanel.evaluate(panel => { panel.scrollTop = panel.scrollHeight; });
  await expect(drawer).toHaveClass(/studio-scrolled/);
  await settleHeader();
  const compactTabs = await tabList.boundingBox();
  assert(compactTabs && compactTabs.y < tabListPosition.y);
  await usagePanel.evaluate(panel => { panel.scrollTop = 160; });
  assert.deepEqual(await tabList.boundingBox(), compactTabs);
  assert.deepEqual(await completeButton.boundingBox(), completePosition);
  await usagePanel.evaluate(panel => { panel.scrollTop = 0; });
  await expect(drawer).not.toHaveClass(/studio-scrolled/);
  await settleHeader();
  assert.deepEqual(await tabList.boundingBox(), tabListPosition);
  await closeDrawer();

  const menu = card.locator('.card-menu');
  const trigger = menu.locator('summary');
  const menuClosed = () => expect(menu).not.toHaveAttribute('open');
  await trigger.click();
  await expect(menu).toHaveAttribute('open');
  await noDialog();
  await page.locator('.board-toolbar').click();
  await menuClosed();
  await trigger.click();
  await card.click({ position: { x: 5, y: 5 } });
  await menuClosed();
  await closeDrawer();
  await trigger.click();
  await page.keyboard.press('Escape');
  await menuClosed();
  await expect(trigger).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(menu).toHaveAttribute('open');
  await page.keyboard.press('Shift+Tab');
  await menuClosed();
  await trigger.click();
  await other.locator('.card-menu > summary').click();
  await menuClosed();
  await expect(other.locator('.card-menu')).toHaveAttribute('open');
  await trigger.click();
  await expect(other.locator('.card-menu')).not.toHaveAttribute('open');
  await menu.locator('div').click({ position: { x: 2, y: 2 } });
  await expect(menu).toHaveAttribute('open');
  await noDialog();
  await menu.getByRole('button', { name: 'Approve only', exact: true }).click();
  await menuClosed();
  await noDialog();
  await expect.poll(async () => (await snapshot()).projects[0].tasks.find(task => task.id === first.id)?.decision).toBe('approved');
  await trigger.click();
  await menu.getByRole('button', { name: 'Request changes', exact: true }).click();
  await menuClosed();
  await expect(drawer).toHaveCount(0);
  await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click();
  await noDialog();

  // A real drag/drop completes the result without triggering the card's click action.
  await desktopWindow.evaluate(win => win.setSize(1440, 940));
  await expect.poll(() => page.evaluate(() => innerWidth)).toBe(1440);
  const destination = page.locator('[data-column="complete"]');
  const sourceBox = await card.boundingBox();
  assert(sourceBox);
  await page.mouse.move(sourceBox.x + 10, sourceBox.y + 10);
  await page.mouse.down();
  await page.mouse.move(sourceBox.x + 30, sourceBox.y + 15, { steps: 5 });
  await expect(destination).toHaveClass(/drop-target/);
  const targetBox = await destination.boundingBox();
  assert(targetBox);
  await page.mouse.move(targetBox.x + targetBox.width / 2, targetBox.y + targetBox.height / 2, { steps: 12 });
  await page.mouse.up();
  await noDialog();
  await expect(page.locator(`[data-column="complete"] [data-task-id="${first.id}"]`)).toBeVisible({ timeout: 60_000 });
  await noDialog();
  await page.screenshot({ path: join(evidence, 'board.png') });

  // Cancelled tasks expose both actions directly, retaining the same task on restart.
  await expect(other.locator('.card-actions').getByRole('button', { name: 'Archive task', exact: true })).toBeVisible();
  await other.getByRole('button', { name: 'Restart task', exact: true }).click();
  await noDialog();
  await expect(other.getByRole('button', { name: 'View result', exact: true })).toBeVisible({ timeout: 60_000 });
  const cancelSecond = async () => {
    await send({ type: 'cancelTask', commandId: randomUUID(), projectId: project.id, taskId: second.id });
    await expect(other.getByRole('button', { name: 'Restart task', exact: true })).toBeEnabled();
  };
  await cancelSecond();
  await other.locator('.card-title').click();
  await expect(drawer.getByRole('button', { name: 'Expand task view', exact: true })).toBeVisible();
  await expect(drawer.getByRole('button', { name: 'Archive task', exact: true })).toBeVisible();
  await page.screenshot({ path: join(evidence, 'cancelled-task.png') });
  await drawer.getByRole('button', { name: 'Restart task', exact: true }).click();
  await expect(drawer.getByRole('button', { name: 'Approve & apply', exact: true })).toBeVisible({ timeout: 60_000 });
  await closeDrawer();
  await cancelSecond();
  const progress = page.locator('[data-column="progress"]');
  const restartSource = await other.boundingBox();
  assert(restartSource);
  await page.mouse.move(restartSource.x + 10, restartSource.y + 10);
  await page.mouse.down();
  await page.mouse.move(restartSource.x + 30, restartSource.y + 15, { steps: 5 });
  await expect(progress).toHaveClass(/drop-target/);
  const restartTarget = await progress.boundingBox();
  assert(restartTarget);
  await page.mouse.move(restartTarget.x + restartTarget.width / 2, restartTarget.y + restartTarget.height / 2, { steps: 12 });
  await page.mouse.up();
  await noDialog();
  await expect(other.getByRole('button', { name: 'View result', exact: true })).toBeVisible({ timeout: 60_000 });
  await cancelSecond();
  const independent = (await send({ type: 'createTask', commandId: randomUUID(), projectId: project.id, description: 'Prepare an independent written report.', start: false })).projects[0].tasks.at(-1)!;
  const independentCard = page.locator(`[data-task-id="${independent.id}"]`);
  await writeFile(archiveGate, '');
  try {
    await other.locator('.card-actions').getByRole('button', { name: 'Archive task', exact: true }).click();
    await expect(other.locator('.card-actions').getByRole('button', { name: 'Archiving…', exact: true })).toBeDisabled();
    await expect(other.getByRole('button', { name: 'Restart task', exact: true })).toBeDisabled();
    await independentCard.getByRole('button', { name: 'Start task', exact: true }).click();
    await expect(independentCard.getByRole('button', { name: 'View result', exact: true })).toBeVisible({ timeout: 60_000 });
  } finally { await rm(archiveGate, { force: true }); }
  await expect(other).toHaveCount(0, { timeout: 30_000 });
  await noDialog();
  assert((await snapshot()).projects[0].archives?.some(task => task.id === second.id));
  await page.getByRole('button', { name: /^Archived \(/ }).click();
  const archives = page.getByRole('dialog', { name: 'Archived tasks' });
  await archives.getByRole('button', { name: 'Restore', exact: true }).click();
  await expect(archives.getByText('No archived tasks', { exact: true })).toBeVisible();
  await archives.getByRole('button', { name: 'Close', exact: true }).click();
  await other.locator('.card-title').click();
  await drawer.getByRole('button', { name: 'Archive task', exact: true }).click();
  await expect(other).toHaveCount(0, { timeout: 30_000 });
  await noDialog();

  const createTask = async (description: string) => (await send({
    type: 'createTask', commandId: randomUUID(), projectId: project.id, description, start: true,
  })).projects[0].tasks.at(-1)!;
  const archiveFromMenu = async (taskId: string, label: string) => {
    const taskCard = page.locator(`[data-task-id="${taskId}"]`);
    const actions = taskCard.locator('.card-menu');
    await actions.locator('summary').click();
    await actions.getByRole('button', { name: label, exact: true }).click();
    await expect(taskCard).toHaveCount(0, { timeout: 30_000 });
    await noDialog();
    assert((await snapshot()).projects[0].archives?.some(task => task.id === taskId));
  };
  const waiting = await createTask('Ask me which accent color the signup form should use.');
  await expect(page.locator(`[data-column="attention"] [data-task-id="${waiting.id}"]`)).toBeVisible({ timeout: 60_000 });
  await archiveFromMenu(waiting.id, 'Archive task');

  await send({ type: 'updateRecipe', commandId: randomUUID(), projectId: project.id, recipe: {
    check: [{ command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'] }],
  } });
  const running = await createTask('Prepare a running nonvisual written report.');
  const runningCard = page.locator(`[data-column="progress"] [data-task-id="${running.id}"]`);
  await expect(runningCard.getByText('Running project checks', { exact: true })).toBeVisible({ timeout: 60_000 });
  await archiveFromMenu(running.id, 'Stop and archive');
  assert.equal((await snapshot()).scheduling?.activeJobs, 0);

  // DOM input bypasses macOS hit testing. Opt in to also click the X with native input.
  const nativeClose = process.env.BOSSBENCH_VERIFY_NATIVE_CLOSE === '1';
  if (nativeClose) {
    await card.locator('.card-title').click();
    await desktopWindow.evaluate(win => { win.setTitle('Bossbench — Task interaction smoke test'); win.show(); win.focus(); });
    await expect(drawer).toBeVisible();
    console.log(JSON.stringify({ status: 'awaiting-native-close', directory }));
    await expect(drawer).toHaveCount(0, { timeout: 120_000 });
  }
  await app.close();
  app = undefined;
  app = await launch();
  const reopened = await app.firstWindow();
  const reopenedCard = reopened.locator(`[data-task-id="${first.id}"] .card-title`);
  const reopenedDrawer = reopened.getByRole('dialog', { name: 'Task details', exact: true });
  await reopenedCard.click({ timeout: 60_000 });
  await expect(reopenedDrawer.getByRole('button', { name: 'Expand task view', exact: true })).toBeVisible();
  await reopenedDrawer.getByRole('button', { name: 'Expand task view', exact: true }).click();
  await reopenedDrawer.getByRole('button', { name: 'Close', exact: true }).click();
  await reopenedCard.click();
  await expect(reopenedDrawer.getByRole('button', { name: 'Restore quick view', exact: true })).toBeVisible();

  const report = { status: 'passed', directory, nativeClose, checks: ['Card and title animate together when opening and closing', 'Immediate reduced-motion navigation and Escape during opening', 'Expanded task view by default', 'View choice retained across tasks and an app restart', 'Whole-card opening at two window sizes', 'Close button, Escape, and backdrop dismissal', 'Keyboard opening and focus restoration', 'Keyboard tab navigation with a single active panel and persistent completion actions', 'Menu dismissal outside, on Escape, on focus change, and on action', 'Switching menus and opening a task dismiss the previous menu', 'Approve and request changes without opening task details', 'Start a task with local edits and reach its result without a checkout question', 'Drag/drop completion without opening details', 'Restart cancelled tasks from card, details, and drag/drop', 'Archive cancelled tasks from card and details with records retained', 'Start an unrelated same-project task while an archive request is pending', 'Restore the task through the Archived panel', 'Archive tasks that need attention and stop and archive running tasks from the card menu'] };
  await writeFile(join(evidence, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  await app?.windows()[0]?.screenshot({ path: join(evidence, 'failure.png') }).catch(() => undefined);
  throw error;
} finally { await app?.close(); }
