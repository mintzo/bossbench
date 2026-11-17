import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron, expect, type ElectronApplication, type Page } from '@playwright/test';
import type { BossbenchAPI, Snapshot } from '../packages/contracts/src/index';

// All tasks use the deterministic provider in a disposable sample. No model requests.
const directory = process.env.BOSSBENCH_M2_UI_DIR || await mkdtemp(join(tmpdir(), 'bossbench-m2-ui-'));
await mkdir(directory, { recursive: true });
const dataDirectory = join(directory, 'data');
const screenshots: string[] = [];
const readSnapshot = (page: Page): Promise<Snapshot> => page.evaluate(() => (window as unknown as { bossbench: BossbenchAPI }).bossbench.snapshot());
const launch = () => _electron.launch({ args: [resolve('dist/desktop/main.cjs'), `--user-data-dir=${join(directory, 'electron-profile')}`], env: { ...process.env, BOSSBENCH_DATA_DIR: dataDirectory }, timeout: 60_000 });
let app: ElectronApplication | undefined;
try {
  app = await launch();
  let page = await app.firstWindow();
  const capture = async (name: string) => { const path = join(directory, `${name}.png`); await page.screenshot({ path, fullPage: await page.getByRole('dialog').count() === 0 }); screenshots.push(path); };
  await expect(page.getByRole('button', { name: 'Try the sample', exact: true })).toBeVisible({ timeout: 60_000 });
  await page.getByRole('button', { name: 'Try the sample', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Add task', exact: true })).toBeVisible({ timeout: 60_000 });

  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByLabel('Project concurrency limit', { exact: true }).fill('2');
  await page.getByLabel('Global concurrency limit', { exact: true }).fill('4');
  await page.getByLabel('Demo agent concurrency limit', { exact: true }).fill('2');
  await capture('01-concurrency-settings');
  await page.getByRole('button', { name: 'Save settings', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  let snapshot = await readSnapshot(page);
  assert.equal(snapshot.projects[0].scheduling?.concurrency, 2);
  assert.equal(snapshot.scheduling?.providerLimits.fake, 2);

  const createBacklog = async (name: string, dependencies: string[] = [], resource = '') => {
    await page.getByRole('button', { name: 'Add task', exact: true }).click();
    await page.getByLabel('Your request', { exact: true }).fill(`Parallel demo: ${name}`);
    if (dependencies.length || resource) {
      await page.locator('summary').filter({ hasText: 'Timing & shared resources' }).click();
      for (const dependency of dependencies) await page.getByRole('checkbox', { name: new RegExp(`Parallel demo: ${dependency}`) }).check();
      if (resource) await page.getByRole('textbox', { name: 'Shared resources Optional', exact: true }).fill(resource);
    }
    if (name === 'combined') await capture('02-dependent-task');
    await page.getByRole('button', { name: 'Save to backlog', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const state = await readSnapshot(page);
    const task = state.projects[0].tasks.find(task => task.description === `Parallel demo: ${name}`);
    assert.ok(task); assert.equal(task.stage, 'backlog'); assert.equal(task.runs.length, 0);
    return task.id;
  };
  const alphaId = await createBacklog('alpha', [], 'alpha-data');
  const betaId = await createBacklog('beta', [], 'beta-data');
  const combinedId = await createBacklog('combined', ['alpha', 'beta']);
  const card = (taskId: string) => page.locator(`article[data-task-id="${taskId}"]`);
  await card(combinedId).locator('.card-title').click();
  await page.getByRole('button', { name: 'Task configuration', exact: true }).click();
  await page.getByRole('button', { name: 'Edit timing', exact: true }).click();
  await page.getByRole('textbox', { name: 'Shared resources Optional', exact: true }).fill('combined-data');
  await page.getByRole('button', { name: 'Task configuration', exact: true }).click();
  await page.getByRole('button', { name: 'Task configuration', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Shared resources Optional', exact: true })).toHaveValue('combined-data');
  await page.getByRole('button', { name: 'Save timing', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Edit timing', exact: true })).toBeVisible();
  assert.deepEqual((await readSnapshot(page)).projects[0].tasks.find(task => task.id === combinedId)?.resources, ['combined-data']);
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await card(combinedId).getByRole('button', { name: 'Start task', exact: true }).click();
  await expect.poll(async () => (await readSnapshot(page)).projects[0].tasks.find(task => task.id === combinedId)?.execution).toBe('waiting');
  await expect(card(combinedId).getByText('Waiting', { exact: true })).toBeVisible();
  await card(alphaId).getByRole('button', { name: 'Start task', exact: true }).click();
  await card(betaId).getByRole('button', { name: 'Start task', exact: true }).click();
  let overlap: Snapshot | undefined;
  await expect.poll(async () => {
    const state = await readSnapshot(page);
    const workers = state.projects[0].tasks.filter(task => [alphaId, betaId].includes(task.id) && task.runs.some(run => run.role === 'worker' && run.status === 'running'));
    if (workers.length === 2) overlap = state;
    return workers.length;
  }, { timeout: 30_000, intervals: [50, 100, 100, 200] }).toBe(2);
  assert.ok(overlap);
  assert.equal(overlap.projects[0].tasks.find(task => task.id === combinedId)?.runs.length, 0);
  await expect.poll(async () => Promise.all([alphaId, betaId].map(taskId => card(taskId).locator('.task-stage').getAttribute('data-working'))),
    { timeout: 10_000, intervals: [50, 100, 100] }).toEqual(['true', 'true']);
  await capture('03-parallel-workers-and-waiting');

  await expect(card(alphaId).getByRole('button', { name: 'Complete', exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(card(betaId).getByRole('button', { name: 'Complete', exact: true })).toBeVisible({ timeout: 60_000 });
  await expect.poll(async () => (await readSnapshot(page)).projects[0].tasks.filter(task =>
    [alphaId, betaId].includes(task.id) && task.result?.preview?.status === 'ready' && task.result.preview.url
  ).length, { timeout: 60_000 }).toBe(2);
  snapshot = await readSnapshot(page);
  const previews = [alphaId, betaId].map(taskId => snapshot.projects[0].tasks.find(task => task.id === taskId)?.result?.preview?.url);
  assert.ok(previews[0] && previews[1] && previews[0] !== previews[1], 'Independent results need different preview URLs.');
  const dependentBefore = snapshot.projects[0].tasks.find(task => task.id === combinedId)!;
  assert.equal(dependentBefore.execution, 'waiting'); assert.equal(dependentBefore.runs.length, 0);
  await card(alphaId).getByRole('button', { name: 'Complete', exact: true }).click();
  await card(betaId).getByRole('button', { name: 'Complete', exact: true }).click();
  await expect.poll(async () => (await readSnapshot(page)).projects[0].tasks.filter(task => [alphaId, betaId].includes(task.id) && task.stage === 'complete').length, { timeout: 60_000 }).toBe(2);
  await expect(card(combinedId).getByRole('button', { name: 'Complete', exact: true })).toBeVisible({ timeout: 60_000 });
  await capture('04-prerequisites-complete');
  await card(combinedId).getByRole('button', { name: 'Complete', exact: true }).click();
  await expect.poll(async () => (await readSnapshot(page)).projects[0].tasks.filter(task => task.stage === 'complete').length, { timeout: 60_000 }).toBe(3);
  await capture('05-all-complete');
  snapshot = await readSnapshot(page);
  const repository = snapshot.projects[0].repositoryPath;
  const files = await Promise.all(['alpha.txt', 'beta.txt', 'combined.txt'].map(file => readFile(join(repository, file), 'utf8')));
  assert.ok(files.every(text => text.trim().length > 0));
  await app.close(); app = undefined;
  app = await launch(); page = await app.firstWindow();
  for (const taskId of [alphaId, betaId, combinedId]) {
    await expect(card(taskId).getByText('Applied and verified', { exact: true })).toBeVisible({ timeout: 60_000 });
  }
  snapshot = await readSnapshot(page);
  assert.equal(snapshot.projects[0].tasks.filter(task => task.stage === 'complete').length, 3);
  assert.deepEqual(snapshot.projects[0].tasks.find(task => task.id === combinedId)?.dependsOn?.slice().sort(), [alphaId, betaId].sort());
  assert.equal(snapshot.projects[0].scheduling?.concurrency, 2);
  assert.equal(snapshot.scheduling?.providerLimits.fake, 2);
  await capture('06-restored-board');
  const report = { status: 'passed', dataDirectory, repository, screenshots, taskIds: { alphaId, betaId, combinedId }, previews,
    checks: ['Dependencies selected by outcome title', 'Backlog timing edited through task details', 'Scoped concurrency saved', 'Two worker runs overlapped', 'Dependent had no run before both prerequisites completed', 'Independent previews used different URLs', 'All three results integrated and verified', 'Completed work, dependency graph, and limits restored after restart'],
    overlap, completed: snapshot.projects[0].tasks.map(task => ({ id: task.id, stage: task.stage, appliedCommit: task.operation?.appliedCommit })) };
  await writeFile(join(directory, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ ...report, overlap: 'Recorded in report.json' }, null, 2));
} catch (error) {
  const page = app?.windows()[0];
  if (page && !page.isClosed()) {
    await page.screenshot({ path: join(directory, 'failure.png') }).catch(() => undefined);
    await readSnapshot(page).then(snapshot => writeFile(join(directory, 'failure-state.json'), JSON.stringify(snapshot, null, 2))).catch(() => undefined);
  }
  console.error(`M2 UI evidence: ${directory}`);
  throw error;
} finally { await app?.close(); }
