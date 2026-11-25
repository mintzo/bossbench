import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron, expect } from '@playwright/test';

const directory = await mkdtemp(join(tmpdir(), 'bossbench-appearance-'));
const profile = join(directory, 'profile');
const entry = join(directory, 'launch.cjs');
await mkdir(profile);
await writeFile(entry, `const { app } = require('electron');
app.setPath('userData', ${JSON.stringify(profile)});
require(${JSON.stringify(resolve('dist/desktop/main.cjs'))});`);
const app = await _electron.launch({ args: [entry], env: { ...process.env, BOSSBENCH_DATA_DIR: join(directory, 'runtime') } });

try {
  const page = await app.firstWindow();
  const root = page.locator('html');
  const appearance = page.getByRole('button', { name: 'Appearance', exact: true });
  const panel = page.getByRole('dialog', { name: 'Appearance' });
  const select = panel.getByRole('combobox');
  await page.emulateMedia({ colorScheme: 'light' });
  await appearance.click();
  await expect(select).toHaveValue('classic');
  await select.selectOption('evergreen');
  await expect(page.locator('.sidebar')).toHaveCSS('background-color', 'rgb(20, 58, 49)');
  await select.selectOption('sandstone');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(select).toHaveValue('midnight');
  await expect(root).toHaveCSS('color-scheme', 'dark');
  await expect(panel).toHaveCSS('background-color', 'rgb(29, 37, 48)');
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(select).toHaveValue('sandstone');

  const path = join(directory, 'exported.json');
  await app.evaluate(({ session }, target) => {
    session.defaultSession.once('will-download', (_event, item) => item.setSavePath(target));
  }, path);
  await panel.getByRole('link', { name: 'Save theme JSON' }).click();
  await expect.poll(async () => {
    try { return (await readFile(path, 'utf8')).length; } catch { return 0; }
  }).toBeGreaterThan(0);
  const theme = JSON.parse(await readFile(path, 'utf8'));
  expect(theme.id).toBe('my-sandstone');
  theme.colors.surface = '#fff1da';
  const file = panel.locator('input[type="file"]');
  const importJSON = (json: string) => file.setInputFiles({ name: 'test.json', mimeType: 'application/json', buffer: Buffer.from(json) });
  await importJSON(JSON.stringify(theme));
  await expect(select).toHaveValue(theme.id);
  await expect(panel).toHaveCSS('background-color', 'rgb(255, 241, 218)');
  theme.colors.surface = '#ffeedd';
  await importJSON(JSON.stringify(theme));
  await expect(panel).toHaveCSS('background-color', 'rgb(255, 238, 221)');
  await importJSON('{');
  await expect(panel.getByRole('alert')).toContainText('valid JSON');
  await expect(select).toHaveValue(theme.id);
  await page.reload();
  await appearance.click();
  await expect(select).toHaveValue(theme.id);
  await expect(panel.getByRole('radio', { name: 'Light', exact: true })).toBeChecked();
  await panel.getByRole('radio', { name: 'Dark', exact: true }).check();
  await expect(select).toHaveValue('midnight');
  await panel.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'Try the sample', exact: true }).click();
  await expect(page.locator('.operations-bar')).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('.topbar')).toHaveCSS('background-color', 'rgb(29, 37, 48)');
  await page.getByRole('button', { name: 'Talk to Boss', exact: true }).first().click();
  await expect(page.locator('.chat-log')).toHaveCSS('background-color', 'rgb(29, 37, 48)');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Project settings' })).toHaveCSS('background-color', 'rgb(29, 37, 48)');
  await page.keyboard.press('Escape');
  await page.getByRole('navigation', { name: 'Project navigation' }).getByRole('button', { name: 'Add task' }).click();
  await page.getByLabel('Your request').fill('Review the color contrast on the task board');
  await page.getByRole('button', { name: 'Save to backlog' }).click();
  const card = page.locator('.task-card').first();
  await expect(card).toHaveCSS('background-color', 'rgb(29, 37, 48)');
  await card.locator('.card-title').click();
  await expect(page.getByRole('dialog')).toHaveCSS('background-color', 'rgb(29, 37, 48)');
  await page.keyboard.press('Escape');
  const screenshots = resolve('.bossbench-local/appearance-ui');
  await mkdir(screenshots, { recursive: true });
  await page.screenshot({ animations: 'disabled', path: join(screenshots, 'midnight.png') });
  for (const id of ['evergreen', 'sandstone']) {
    await appearance.click();
    await panel.getByRole('radio', { name: 'Light', exact: true }).check();
    await select.selectOption(id);
    await panel.getByRole('button', { name: 'Close' }).click();
    await page.screenshot({ animations: 'disabled', path: join(screenshots, `${id}.png`) });
  }
  console.log('Appearance smoke test passed.');
} finally {
  await app.close();
}
