import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { _electron, expect, type ElectronApplication } from '@playwright/test';
import type { BossbenchAPI } from '../packages/contracts/src/index';

// Read and inspect an already completed real-provider result. This starts no agent runs.
const workflow = JSON.parse(await readFile('.bossbench-local/codex-workflow.json', 'utf8')) as {
  dataDirectory: string; taskId: string; appliedCommit: string;
};
await mkdir('.bossbench-local', { recursive: true });
let app: ElectronApplication | undefined;
try {
  app = await _electron.launch({ args: [resolve('dist/desktop/main.cjs')], env: { ...process.env, BOSSBENCH_DATA_DIR: workflow.dataDirectory }, timeout: 60_000 });
  const board = await app.firstWindow();
  await expect(board.getByText('Applied and verified', { exact: true }).last()).toBeVisible({ timeout: 60_000 });
  const snapshot = await board.evaluate(() => (window as unknown as { bossbench: BossbenchAPI }).bossbench.snapshot());
  const task = snapshot.projects.flatMap(project => project.tasks).find(task => task.id === workflow.taskId);
  assert.ok(task);
  assert.equal(task.stage, 'complete');
  assert.equal(task.integration, 'applied');
  assert.equal(task.operation?.appliedCommit, workflow.appliedCommit);
  assert.ok(task.runs.every(run => run.status !== 'running'));
  const runCount = task.runs.length;
  await board.screenshot({ path: '.bossbench-local/real-board.png' });
  await board.getByRole('button', { name: task.title, exact: true }).click();
  await board.getByRole('button', { name: /Restart preview|Open preview/ }).click();
  await expect.poll(() => app!.context().pages().filter(page => page.url().startsWith('http://127.0.0.1:')).length, { timeout: 30_000 }).toBe(1);
  const preview = app.context().pages().find(page => page.url().startsWith('http://127.0.0.1:'))!;
  await expect(preview.getByLabel('Email address', { exact: true })).toBeVisible();
  const isolation = await preview.evaluate(() => ({ bridge: typeof (window as any).bossbench, require: typeof (window as any).require, process: typeof (window as any).process }));
  assert.deepEqual(isolation, { bridge: 'undefined', require: 'undefined', process: 'undefined' });
  const input = preview.getByLabel('Email address', { exact: true });
  const submit = preview.getByRole('button', { name: 'Sign up', exact: true });
  const status = preview.getByRole('status');
  const requests: string[] = [];
  preview.on('request', request => requests.push(request.url()));
  const startingUrl = preview.url();
  await submit.click();
  await expect(status).toBeEmpty();
  assert.equal(await input.evaluate((node: HTMLInputElement) => node.checkValidity()), false);
  await input.fill('not-an-email');
  await submit.click();
  await expect(status).toBeEmpty();
  assert.equal(await input.evaluate((node: HTMLInputElement) => node.checkValidity()), false);
  await input.fill('sample@example.com');
  await submit.click();
  await expect(status).toHaveText('Thanks for trying the newsletter signup! No email was sent.');
  assert.equal(preview.url(), startingUrl);
  assert.deepEqual(requests, [], 'Submitting the local demonstration must not send a network request.');
  await preview.screenshot({ path: '.bossbench-local/real-preview.png' });
  const after = await board.evaluate(() => (window as unknown as { bossbench: BossbenchAPI }).bossbench.snapshot());
  assert.equal(after.projects.flatMap(project => project.tasks).find(task => task.id === workflow.taskId)?.runs.length, runCount);
  const report = { status: 'passed', taskId: workflow.taskId, appliedCommit: workflow.appliedCommit, runCount, additionalAgentRuns: 0,
    checks: ['Complete persisted after restart', 'Empty email rejected', 'Malformed email rejected', 'Valid email shows accessible local success', 'No signup network request or navigation', 'Preview has no privileged bridge or Node globals'],
    isolation, screenshots: [resolve('.bossbench-local/real-board.png'), resolve('.bossbench-local/real-preview.png')] };
  await writeFile('.bossbench-local/real-ui-verification.json', JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally {
  await app?.close();
}
