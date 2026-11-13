import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron, expect, type ElectronApplication, type Page } from '@playwright/test';
import type { BossbenchAPI, Snapshot, Task } from '../packages/contracts/src/index';

// Real desktop/runtime/Git effects in a disposable sample; deterministic provider only.
const directory = process.env.BOSSBENCH_M3_UI_DIR || await mkdtemp(join(tmpdir(), 'bossbench-m3-ui-'));
await mkdir(directory, { recursive: true });
const dataDirectory = join(directory, 'data');
const screenshots: string[] = [];
const snapshot = (page: Page): Promise<Snapshot> => page.evaluate(() => window.bossbench!.snapshot());
const launch = () => _electron.launch({ args: [resolve('dist/desktop/main.cjs'), `--user-data-dir=${join(directory, 'profile')}`], env: { ...process.env, BOSSBENCH_DATA_DIR: dataDirectory }, timeout: 60000 });
let app: ElectronApplication | undefined;
try {
  app = await launch(); let page = await app.firstWindow();
  const capture = async (name: string) => { const path = join(directory, `${name}.png`); await page.screenshot({ path, fullPage: await page.getByRole('dialog').count() === 0 }); screenshots.push(path); };
  await expect(page.getByRole('button', { name: 'Try the sample', exact: true })).toBeVisible({ timeout: 60000 });
  await page.getByRole('button', { name: 'Try the sample', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Add task', exact: true })).toBeVisible({ timeout: 60000 });
  const create = async (description: string, start = true) => {
    await page.getByRole('button', { name: 'Add task', exact: true }).click();
    await page.getByLabel('Your request', { exact: true }).fill(description);
    await page.getByRole('button', { name: start ? 'Start task' : 'Save to backlog', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 60000 });
    const task = (await snapshot(page)).projects[0].tasks.find(task => task.description === description); assert.ok(task); return task.id;
  };
  const state = async (id: string): Promise<Task> => { const task = (await snapshot(page)).projects[0].tasks.find(task => task.id === id); assert.ok(task); return task; };
  const card = (id: string) => page.locator(`article[data-task-id="${id}"]`);
  const taskId = await create('Add an email signup and ask me for the accent color.');
  await expect.poll(async () => (await state(taskId)).intervention?.kind, { timeout: 60000 }).toBe('question');
  await card(taskId).locator('.card-title').click();
  await page.getByRole('button', { name: 'Green', exact: true }).click();
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Complete', exact: true })).toBeVisible({ timeout: 60000 });
  const original = (await state(taskId)).result!;
  await expect.poll(async () => (await state(taskId)).result?.preview?.status, { timeout: 60000 }).toBe('ready');
  await page.getByRole('button', { name: 'Open preview', exact: false }).click();
  await expect.poll(async () => await app!.evaluate(({ webContents }) => webContents.getAllWebContents().filter(contents => /^http:\/\/(127\.0\.0\.1|localhost):/.test(contents.getURL())).length), { timeout: 30000 }).toBe(1);
  const previewEvidence = await app.evaluate(async ({ webContents }) => {
    const contents = webContents.getAllWebContents().find(contents => /^http:\/\/(127\.0\.0\.1|localhost):/.test(contents.getURL()))!;
    return contents.executeJavaScript(`(() => { const input=document.querySelector('input[type="email"]'); input.value='sample@example.com'; input.form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})); return {url:location.href,bridge:typeof window.bossbench,node:typeof require,process:typeof process,text:document.body.innerText}; })()`);
  });
  assert.equal(previewEvidence.bridge, 'undefined'); assert.equal(previewEvidence.node, 'undefined'); assert.equal(previewEvidence.process, 'undefined'); assert.match(previewEvidence.text, /Thanks for subscribing/);
  const previewImage = await app.evaluate(async ({ webContents }) => (await webContents.getAllWebContents().find(contents => /^http:\/\/(127\.0\.0\.1|localhost):/.test(contents.getURL()))!.capturePage()).toPNG().toString('base64'));
  const previewPath = join(directory, '01-inspected-preview.png'); await writeFile(previewPath, Buffer.from(previewImage, 'base64')); screenshots.push(previewPath);
  await page.getByRole('button', { name: 'Request changes', exact: true }).click();
  await page.getByLabel('Revision feedback', { exact: true }).fill('Please keep the signup accessible and recheck its confirmation.');
  await page.locator('.feedback-panel').getByRole('button', { name: 'Request changes', exact: false }).click();
  await expect.poll(async () => { const task = await state(taskId); return task.result?.id !== original.id && task.evidence === 'ready' && task.execution === 'idle'; }, { timeout: 60000 }).toBe(true);
  await expect(page.getByLabel('Result revision', { exact: true })).toBeVisible();
  await page.getByLabel('Result revision', { exact: true }).selectOption(original.id);
  await expect(page.getByText('Viewing an earlier revision', { exact: true })).toBeVisible();
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Complete', exact: true })).toHaveCount(0, { timeout: 60000 });
  await capture('02-retained-earlier-revision');
  await page.getByRole('button', { name: 'Return to current result', exact: true }).click();
  await expect(page.getByText('This result changed.', { exact: false })).toBeVisible();
  await capture('03-current-revision-and-feedback');
  await page.getByRole('button', { name: 'Approve only', exact: true }).click();
  await expect.poll(async () => (await state(taskId)).decision).toBe('approved');
  await page.getByRole('dialog').getByRole('button', { name: 'Complete', exact: true }).click();
  await expect.poll(async () => (await state(taskId)).stage, { timeout: 60000 }).toBe('complete');
  await page.getByRole('button', { name: 'Close', exact: true }).click();

  const backlogId = await create('A written report about the sample project.', false);
  await card(backlogId).locator('.card-title').click();
  await page.getByRole('button', { name: 'Change agent', exact: true }).click();
  await page.getByRole('checkbox', { name: 'Use project defaults', exact: true }).uncheck();
  await page.getByRole('button', { name: 'Save task agent', exact: true }).click();
  await expect.poll(async () => (await state(backlogId)).configurationMode).toBe('override');
  await page.getByRole('button', { name: 'Change agent', exact: true }).click();
  await page.getByRole('checkbox', { name: 'Use project defaults', exact: true }).check();
  await page.getByRole('button', { name: 'Save task agent', exact: true }).click();
  await expect.poll(async () => (await state(backlogId)).configurationMode).toBe('inherit');
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await card(backlogId).getByRole('button', { name: 'Start task', exact: true }).click();
  await expect(card(backlogId).getByRole('button', { name: 'Complete', exact: true })).toBeVisible({ timeout: 60000 });
  await card(backlogId).dragTo(page.locator('[data-column="complete"]'));
  await expect.poll(async () => (await state(backlogId)).stage, { timeout: 60000 }).toBe('complete');

  const parentId = await create('Delegated demo: prepare alpha, beta, and their combined output.');
  await expect.poll(async () => (await state(parentId)).result?.kind, { timeout: 120000 }).toBe('combined');
  await expect(card(parentId).getByRole('button', { name: 'Complete', exact: true })).toBeVisible({ timeout: 60000 });
  await card(parentId).getByRole('button', { name: /Show tickets/ }).click();
  const parent = await state(parentId); assert.equal(parent.childTaskIds?.length, 3);
  for (const childId of parent.childTaskIds!) await expect(card(childId)).toBeVisible();
  await capture('04-expanded-delegated-outcome');
  await card(parentId).getByRole('button', { name: 'View result', exact: true }).click();
  await expect(page.getByText('Completing this result accepts exactly these included ticket revisions.', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Feature usage', exact: true })).toBeVisible();
  await capture('05-combined-evidence');
  await page.getByRole('dialog').getByRole('button', { name: 'Complete', exact: true }).click();
  await expect.poll(async () => (await state(parentId)).stage, { timeout: 120000 }).toBe('complete');
  await expect(card(parentId).getByText('Applied and verified', { exact: true })).toBeVisible({ timeout: 60000 });
  const completedParent = await state(parentId);
  for (const childId of completedParent.childTaskIds!) { const child = await state(childId); assert.equal(child.stage, 'complete'); assert.equal(child.operation?.appliedCommit, completedParent.operation?.appliedCommit); }
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(page.getByText('Unavailable from provider', { exact: true }).first()).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Project usage', exact: true })).toBeVisible();
  await capture('06-settings-usage-and-connections');
  await page.locator('.account-panel').scrollIntoViewIfNeeded();
  await capture('06b-project-usage-and-account-limits');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await capture('07-complete-board');
  const completed = await snapshot(page);
  await app.close(); app = undefined; app = await launch(); page = await app.firstWindow();
  await expect.poll(async () => (await snapshot(page)).projects[0]?.tasks.filter(task => task.stage === 'complete').length, { timeout: 60000 }).toBe(6);
  assert.equal((await state(taskId)).feedbackHistory?.length, 1);
  assert.equal((await state(taskId)).resultHistory?.some(result => result.id === original.id), true);
  await card(taskId).locator('.card-title').click();
  await page.getByLabel('Result revision', { exact: true }).selectOption(original.id);
  await page.getByRole('button', { name: 'Open recorded preview', exact: true }).click();
  await expect.poll(async () => app!.evaluate(({ webContents }) => webContents.getAllWebContents().filter(contents => /^http:\/\/(127\.0\.0\.1|localhost):/.test(contents.getURL())).length), { timeout: 30000 }).toBe(1);
  let historicalPreview: { key: string; cwd: string; taskId: string } | undefined;
  await expect.poll(async () => {
    const directory = join(dataDirectory, 'processes', 'manifests');
    const records = await Promise.all((await readdir(directory)).filter(name => name.endsWith('.json')).map(async name => JSON.parse(await readFile(join(directory, name), 'utf8'))));
    historicalPreview = records.find(record => record.kind === 'preview' && record.state === 'running' && record.taskId === taskId && record.key?.endsWith(`/${original.id}`));
    return !!historicalPreview;
  }, { timeout: 30000 }).toBe(true);
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await capture('08-restarted-board');
  const report = { status: 'passed', directory, dataDirectory, screenshots, taskId, backlogId, parentId, previewEvidence, historicalPreview, checks: ['Inspected functional preview in isolated window', 'Feedback produces retained result revision', 'Historical evidence cannot accept current result', 'Historical preview reopens the exact retained result after restart', 'Current revision newly approved and completed', 'Task override and inherit reset persisted', 'Written result dragged directly to Complete without evidence opening', 'Delegated tickets visible with combined evidence', 'Parent Complete accepted exact child revisions with shared commit', 'Usage unknown and account unavailability presented', 'Completed state and revision history restored after restart'], completed };
  await writeFile(join(directory, 'report.json'), JSON.stringify(report, null, 2)); console.log(JSON.stringify({ directory, screenshots, checks: report.checks }, null, 2));
} catch (error) {
  const page = app?.windows()[0]; if (page && !page.isClosed()) { await page.screenshot({ path: join(directory, 'failure.png') }).catch(() => undefined); await snapshot(page).then(state => writeFile(join(directory, 'failure-state.json'), JSON.stringify(state, null, 2))).catch(() => undefined); }
  console.error(`M3 UI evidence: ${directory}`); throw error;
} finally { await app?.close(); }
