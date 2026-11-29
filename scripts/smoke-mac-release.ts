import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron, expect } from '@playwright/test';
import type { BossbenchAPI } from '../packages/contracts/src/index';
import manifest from '../package.json' with { type: 'json' };

// Exercise the actual archived app with an empty profile, including its utility process.
const profile = await mkdtemp(join(tmpdir(), 'bossbench-release-'));
try {
  const app = await _electron.launch({
    executablePath: resolve(process.argv[2], 'Contents/MacOS/Bossbench'),
    args: [`--user-data-dir=${profile}`],
    env: { ...process.env, BOSSBENCH_DATA_DIR: join(profile, 'runtime') },
    timeout: 60_000,
  });
  try {
    assert.equal(await app.evaluate(({ app }) => app.isPackaged && app.getVersion()), manifest.version);
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.bossbench);
    const snapshot = await page.evaluate(() => (window.bossbench as BossbenchAPI).snapshot());
    assert.deepEqual(snapshot.projects, []);
    await page.getByRole('button', { name: 'Try the sample', exact: true }).click({ timeout: 60_000 });
    await expect(page.getByRole('button', { name: 'Add task', exact: true })).toBeEnabled({ timeout: 60_000 });
  } finally {
    await app.close();
  }
} finally {
  await rm(profile, { recursive: true, force: true });
}
