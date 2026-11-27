import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron, expect, type ElectronApplication } from '@playwright/test';
import type { BossbenchAPI } from '../packages/contracts/src/index';

// Runs only the explicit deterministic sample. No model requests or account changes.
const directory = process.env.BOSSBENCH_UI_SMOKE_DIR || await mkdtemp(join(tmpdir(), 'bossbench-ui-smoke-'));
await mkdir(directory, { recursive: true });
const dataDirectory = join(directory, 'data');
const screenshots: string[] = [];
const launch = () => _electron.launch({
  args: [resolve('dist/desktop/main.cjs')],
  env: { ...process.env, BOSSBENCH_DATA_DIR: dataDirectory },
  timeout: 60_000,
});
let app: ElectronApplication | undefined;
try {
  app = await launch();
  let page = await app.firstWindow();
  const capture = async (name: string) => {
    const destination = join(directory, `${name}.png`);
    await page.screenshot({ path: destination }); screenshots.push(destination);
  };
  await expect(page.getByRole('button', { name: 'Try the sample', exact: true })).toBeVisible({ timeout: 60_000 });
  await capture('01-welcome');
  await page.getByRole('button', { name: 'Try the sample', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Add task', exact: true })).toBeVisible({ timeout: 60_000 });
  await page.getByRole('button', { name: 'Add task', exact: true }).click();
  await page.getByLabel('Your request', { exact: true }).fill('Add a newsletter signup and ask me which accent color to use.');
  await page.getByRole('button', { name: 'Start task', exact: true }).click();
  await page.getByRole('button', { name: /Which accent color should/ }).click({ timeout: 60_000 });
  await expect(page.getByRole('heading', { name: 'Which accent color should the signup form use?' })).toBeVisible();
  await capture('02-question');
  await page.getByRole('dialog', { name: 'Task details' }).getByRole('button', { name: 'Blue', exact: true }).click();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Complete', exact: true })).toBeVisible({ timeout: 60_000 });
  await capture('03-ready-for-review');
  const before = await page.evaluate(() => (window as unknown as { bossbench: BossbenchAPI }).bossbench.snapshot());
  assert.equal(before.projects[0].tasks[0].evidence, 'ready');
  assert.equal(app.windows().length, 1, 'No preview window has been opened before acceptance.');
  await page.getByRole('button', { name: 'Complete', exact: true }).click();
  await expect.poll(async () => {
    const snapshot = await page.evaluate(() => (window as unknown as { bossbench: BossbenchAPI }).bossbench.snapshot());
    return snapshot.projects[0].tasks[0].stage;
  }, { timeout: 60_000 }).toBe('complete');
  await capture('04-complete');
  await app.close(); app = undefined;

  app = await launch(); page = await app.firstWindow();
  await expect(page.getByText('Applied and verified', { exact: true }).last()).toBeVisible({ timeout: 60_000 });
  const restored = await page.evaluate(() => (window as unknown as { bossbench: BossbenchAPI }).bossbench.snapshot());
  const task = restored.projects[0].tasks[0];
  assert.equal(task.stage, 'complete');
  assert.equal(task.integration, 'applied');
  assert.ok(task.operation?.appliedCommit);
  assert.equal(task.acceptedResultId, task.result?.id);
  await capture('05-restored-board');
  await page.getByRole('button', { name: task.title, exact: true }).click();
  await page.getByRole('button', { name: 'Open live preview', exact: false }).click();
  await expect.poll(async () => app!.evaluate(({ webContents }) =>
    webContents.getAllWebContents().some(contents => contents.getURL().startsWith('http://127.0.0.1:'))
  ), { timeout: 30_000 }).toBe(true);
  const isolation = await app.evaluate(async ({ webContents }) => {
    const preview = webContents.getAllWebContents().find(contents => contents.getURL().startsWith('http://127.0.0.1:'));
    if (!preview) throw new Error('Preview not found.');
    return preview.executeJavaScript('({ bridge: typeof window.bossbench, require: typeof require, process: typeof process })');
  });
  assert.deepEqual(isolation, { bridge: 'undefined', require: 'undefined', process: 'undefined' });
  const report = { status: 'passed', dataDirectory, screenshots, taskId: task.id, appliedCommit: task.operation.appliedCommit, previewIsolation: isolation };
  await writeFile(join(directory, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally {
  await app?.close();
}
