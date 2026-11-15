import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { _electron, expect, type ElectronApplication, type Page } from '@playwright/test';
import type { AppCommand } from '../packages/contracts/src/index';

// Real desktop drag events and restart persistence using disposable projects; no model calls.
const directory = await mkdtemp('/private/tmp/bossbench-project-order-ui-');
const screenshots = resolve('.bossbench-local/project-order-ui');
await mkdir(screenshots, { recursive: true });
const profile = join(directory, 'profile');
await mkdir(profile);
const entry = join(directory, 'launch.cjs');
await writeFile(entry, `const { app } = require('electron');\napp.setPath('userData', ${JSON.stringify(profile)});\nrequire(${JSON.stringify(resolve('dist/desktop/main.cjs'))});\n`);
const launch = () => _electron.launch({ args: [entry], env: { ...process.env, BOSSBENCH_DATA_DIR: join(directory, 'runtime') }, timeout: 60_000 });
let app: ElectronApplication | undefined;
let page: Page;
const send = (command: AppCommand) => page.evaluate(command => window.bossbench!.command(command), command);
const order = () => page.locator('.project-link').evaluateAll(rows => rows.map(row => row.getAttribute('data-project-id')));
const row = (id: string) => page.locator(`.project-link[data-project-id="${id}"]`);
const assertOrder = (ids: string[]) => expect.poll(order).toEqual(ids);
const cleanDrag = async () => { await expect(page.locator('.is-dragging, .drop-before, .drop-after, .is-reordering')).toHaveCount(0); };
async function beginDrag(sourceId: string, targetId: string, side: 'before' | 'after') {
  const source = await row(sourceId).boundingBox(), target = await row(targetId).boundingBox();
  assert(source && target);
  await page.mouse.move(source.x + source.width - 12, source.y + source.height / 2);
  await page.mouse.down();
  await page.mouse.move(source.x + source.width - 20, source.y + source.height / 2, { steps: 5 });
  await page.mouse.move(target.x + target.width / 2, target.y + (side === 'before' ? 4 : target.height - 4), { steps: 12 });
  await expect(row(sourceId)).toHaveClass(/is-dragging/);
  await expect(page.locator('.drop-before, .drop-after')).toHaveCount(1);
}
try {
  app = await launch(); page = await app.firstWindow();
  await expect(page.getByRole('button', { name: 'Try the sample', exact: true })).toBeVisible({ timeout: 60_000 });
  await send({ type: 'createSample', commandId: randomUUID(), provider: 'fake' });
  await expect(page.locator('.project-link')).toHaveAttribute('draggable', 'false');
  await send({ type: 'createSample', commandId: randomUUID(), provider: 'fake' });
  const initial = await send({ type: 'createSample', commandId: randomUUID(), provider: 'fake' });
  const [a, b, c] = initial.projects.map(project => project.id);
  await assertOrder([a, b, c]);
  await send({ type: 'createTask', commandId: randomUUID(), projectId: b, description: 'Keep this project selected while rearranging the sidebar.', start: false });
  await row(b).click();
  await expect(row(b)).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('.task-card')).toHaveCount(1);

  await beginDrag(c, a, 'before');
  await page.screenshot({ path: join(screenshots, '01-insertion-feedback.png') });
  await page.mouse.up();
  await assertOrder([c, a, b]); await cleanDrag();
  await expect(row(b)).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('.task-card')).toHaveCount(1);

  await beginDrag(c, b, 'after'); await page.mouse.up();
  await assertOrder([a, b, c]); await cleanDrag();
  await expect(row(b)).toHaveAttribute('aria-current', 'page');

  // Both Escape and dropping outside the list must leave the order untouched.
  await beginDrag(c, a, 'before');
  await page.keyboard.press('Escape'); await page.mouse.up();
  await assertOrder([a, b, c]); await cleanDrag();
  await beginDrag(a, c, 'after');
  await page.mouse.move(500, 500, { steps: 8 }); await page.mouse.up();
  await assertOrder([a, b, c]); await cleanDrag();

  // An unrelated file/task drag cannot be interpreted as a project move.
  const transfer = await page.evaluateHandle(() => { const data = new DataTransfer(); data.setData('text/plain', 'unrelated'); return data; });
  await page.locator('.project-list').dispatchEvent('dragover', { dataTransfer: transfer, clientY: 0 });
  await page.locator('.project-list').dispatchEvent('drop', { dataTransfer: transfer, clientY: 0 });
  await transfer.dispose();
  await assertOrder([a, b, c]); await cleanDrag();

  // Keyboard reordering preserves focus and selection; Enter still selects normally.
  await row(c).focus(); await page.keyboard.press('Alt+ArrowUp');
  await assertOrder([a, c, b]); await expect(row(c)).toBeFocused();
  await expect(row(b)).toHaveAttribute('aria-current', 'page');
  await expect(page.getByText('Project order saved.', { exact: false })).toBeAttached();
  await page.keyboard.press('Enter');
  await expect(row(c)).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('.task-card')).toHaveCount(0);
  await page.keyboard.press('Alt+ArrowDown'); await assertOrder([a, b, c]);
  await row(a).click(); await expect(row(a)).toHaveAttribute('aria-current', 'page');
  await beginDrag(b, a, 'before'); await page.mouse.up();
  await assertOrder([b, a, c]); await expect(row(a)).toHaveAttribute('aria-current', 'page');
  await row(c).click(); await expect(row(c)).toHaveAttribute('aria-current', 'page');
  await page.screenshot({ path: join(screenshots, '02-reordered-projects.png') });

  const added = await send({ type: 'createSample', commandId: randomUUID(), provider: 'fake' });
  const d = added.projects.at(-1)!.id;
  await assertOrder([b, a, c, d]);
  await app.close(); app = undefined;
  app = await launch(); page = await app.firstWindow();
  await expect(page.locator('.project-link')).toHaveCount(4, { timeout: 60_000 });
  await assertOrder([b, a, c, d]); await cleanDrag();
  await row(b).click(); await expect(page.locator('.task-card')).toHaveCount(1);
  await page.screenshot({ path: join(screenshots, '03-order-after-restart.png') });
  const report = { status: 'passed', directory, screenshots, checks: ['Drag up and down with insertion feedback', 'Active project and tasks preserved', 'Escape and outside drops cancel', 'External drags ignored', 'Keyboard reorder and selection', 'Click selection after dragging', 'New projects append', 'Order survives a full desktop restart'] };
  await writeFile(join(screenshots, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  await app?.windows()[0]?.screenshot({ path: join(screenshots, 'failure.png') }).catch(() => undefined);
  throw error;
} finally { await app?.close(); }
