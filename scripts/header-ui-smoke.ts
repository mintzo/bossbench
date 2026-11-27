import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { _electron, expect, type ElectronApplication } from '@playwright/test';
import type { AppCommand, BossbenchAPI } from '../packages/contracts/src/index';

// Isolated sample data; no model requests or changes to the user's workspace.
const directory = await mkdtemp('/private/tmp/bossbench-header-ui-');
const screenshots = resolve('.bossbench-local/header-ui');
await mkdir(screenshots, { recursive: true });
const profile = join(directory, 'electron');
await mkdir(profile);
const entry = join(directory, 'launch.cjs');
await writeFile(entry, `const { app } = require('electron');\napp.setPath('userData', ${JSON.stringify(profile)});\nrequire(${JSON.stringify(resolve('dist/desktop/main.cjs'))});\n`);

let app: ElectronApplication | undefined;
try {
  app = await _electron.launch({ args: [entry], env: { ...process.env, BOSSBENCH_DATA_DIR: join(directory, 'runtime') }, timeout: 60_000 });
  const page = await app.firstWindow();
  const desktopWindow = await app.browserWindow(page);
  const send = (command: AppCommand) => page.evaluate(command => (window as unknown as { bossbench: BossbenchAPI }).bossbench.command(command), command);
  const topbar = page.locator('.topbar');
  const content = page.locator('.workspace-content');
  const navigation = page.getByRole('navigation', { name: 'Project navigation' });

  await expect(page.getByRole('button', { name: 'Try the sample', exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(topbar).toHaveCSS('app-region', 'drag');
  const project = (await send({ type: 'createSample', commandId: randomUUID(), provider: 'fake' })).projects[0];
  for (let i = 1; i <= 18; i++) {
    await send({ type: 'createTask', commandId: randomUUID(), projectId: project.id, description: `Backlog item ${i}: polish the workspace experience.`, start: false });
  }
  await expect(navigation).toBeVisible();
  await expect(page.getByRole('heading', { name: project.name, exact: true })).toHaveCount(0);
  await expect(page.getByText('YOUR PROJECT AT A GLANCE', { exact: true })).toHaveCount(0);
  await expect(page.getByText('A clear view of what’s moving, what’s ready, and what needs you.', { exact: true })).toHaveCount(0);

  for (const [width, height] of [[1440, 940], [1040, 700]]) {
    await desktopWindow.evaluate((win, size) => win.setSize(size.width, size.height), { width, height });
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
    await content.evaluate(element => { element.scrollTop = 0; });
    const beforeTopbar = await topbar.boundingBox();
    const beforeNavigation = await navigation.boundingBox();
    assert(beforeTopbar && beforeNavigation);
    assert.equal(beforeTopbar.y, 0);
    assert(beforeNavigation.y + beforeNavigation.height <= 120, 'Project header stays compact.');
    await page.screenshot({ path: join(screenshots, `${width}-top.png`) });

    await content.hover();
    await page.mouse.wheel(0, 1400);
    await expect.poll(() => content.evaluate(element => element.scrollTop)).toBeGreaterThan(500);
    await content.evaluate(element => { element.scrollTop = element.scrollHeight; });
    assert.deepEqual(await topbar.boundingBox(), beforeTopbar, 'Titlebar must not move when the board scrolls.');
    assert.deepEqual(await navigation.boundingBox(), beforeNavigation, 'Project controls must remain visible.');
    assert.equal(await page.evaluate(() => window.scrollY), 0);
    await expect(topbar).toHaveCSS('app-region', 'drag');
    assert(await topbar.evaluate(element => {
      const rect = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
    }), 'Scrolled content cannot cover the window drag region.');

    // Check that controls still receive clicks after scrolling to the bottom.
    for (const [button, dialog] of [['Add task', 'Add a task'], ['Project status', 'Project status'], ['Archived', 'Archived tasks'], ['Settings', 'Project settings']]) {
      await navigation.getByRole('button', { name: button, exact: true }).click();
      const panel = page.getByRole('dialog', { name: dialog, exact: true });
      await expect(panel).toBeVisible();
      await panel.getByRole('button', { name: 'Close', exact: true }).click();
    }
    await topbar.getByRole('button', { name: 'Talk to Boss' }).click();
    const boss = page.getByRole('region', { name: 'Talk to Boss' });
    await expect(boss).toBeVisible();
    await boss.getByRole('button', { name: 'Collapse Boss panel' }).click();
    await expect.poll(() => content.evaluate(element => element.scrollTop)).toBeGreaterThan(500);
    await page.screenshot({ path: join(screenshots, `${width}-scrolled.png`) });
  }

  // Opt-in OS check: drag this isolated window using native input while it is scrolled.
  // A DOM mouse drag alone does not prove that macOS moved the window.
  let nativeDrag: { before: { x: number; y: number }; after: { x: number; y: number } } | undefined;
  if (process.env.BOSSBENCH_VERIFY_NATIVE_DRAG === '1') {
    await desktopWindow.evaluate(win => { win.setTitle('Bossbench — Header smoke test'); win.show(); win.focus(); });
    const before = await desktopWindow.evaluate(win => win.getBounds());
    console.log(JSON.stringify({ status: 'awaiting-native-drag', before, screenshots }));
    await expect.poll(async () => {
      const after = await desktopWindow.evaluate(win => win.getBounds());
      return Math.abs(after.x - before.x) + Math.abs(after.y - before.y);
    }, { timeout: 120_000 }).toBeGreaterThan(20);
    const after = await desktopWindow.evaluate(win => win.getBounds());
    assert(await content.evaluate(element => element.scrollTop > 500));
    nativeDrag = { before, after };
  }
  const report = { status: 'passed', directory, screenshots, nativeDrag: nativeDrag || 'Not requested; use BOSSBENCH_VERIFY_NATIVE_DRAG=1 for OS verification.' };
  await writeFile(join(screenshots, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally {
  await app?.close();
}
