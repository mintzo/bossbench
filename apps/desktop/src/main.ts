import { app, BaseWindow, BrowserWindow, dialog, ipcMain, Menu, session, utilityProcess, WebContentsView } from 'electron';
import type { IpcMainInvokeEvent, UtilityProcess } from 'electron';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { isLoopbackUrl, isSameOriginNavigation, validateCommand } from './security';

app.setName('Bossbench');
const hasInstanceLock = app.requestSingleInstanceLock();
if (!hasInstanceLock) app.quit();
let window: BrowserWindow | null = null;
let runtime: UtilityProcess | undefined;
let quitting = false;
let runtimeError: string | undefined;
const pending = new Map<string, { resolve: (value: any) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>();
const previewWindows = new Map<string, BaseWindow>();
const uiFile = path.resolve(__dirname, '../ui/index.html');
const developmentUrl = process.env.VITE_DEV_SERVER_URL;
if (developmentUrl && !isLoopbackUrl(developmentUrl)) throw new Error('Development UI must use a loopback URL.');

function request(method: string, ...args: unknown[]): Promise<any> {
  if (!runtime || runtimeError) return Promise.reject(new Error(runtimeError || 'The local runtime is unavailable. Restart Bossbench to reconnect.'));
  const id = randomUUID();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('The local runtime did not respond. Your recorded work is preserved.')); }, method === 'shutdown' ? 25_000 : 120_000);
    pending.set(id, { resolve, reject, timer });
    runtime!.postMessage({ id, method, args });
  });
}

function assertTrusted(event: IpcMainInvokeEvent) {
  if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame)
    throw new Error('This content cannot access Bossbench.');
  const url = event.senderFrame?.url;
  const allowed = developmentUrl ? !!url && isSameOriginNavigation(url, developmentUrl) : url === pathToFileURL(uiFile).href;
  if (!allowed) throw new Error('Untrusted application origin.');
}

function startRuntime() {
  runtime = utilityProcess.fork(path.join(__dirname, 'runtime-host.cjs'), [process.env.BOSSBENCH_DATA_DIR || path.join(app.getPath('userData'), 'runtime')], { serviceName: 'Bossbench local runtime', stdio: 'inherit' });
  runtime.on('message', message => {
    if (message.type === 'snapshot') {
      if (window && !window.isDestroyed()) window.webContents.send('bossbench:snapshot-changed', message.snapshot);
    } else if (message.type === 'reply') {
      const call = pending.get(message.id);
      if (!call) return;
      clearTimeout(call.timer); pending.delete(message.id);
      if (message.error) call.reject(new Error(message.error)); else call.resolve(message.result);
    } else if (message.type === 'startup-error') runtimeError = message.error;
  });
  runtime.on('exit', code => {
    runtime = undefined;
    runtimeError ||= `The local runtime stopped (exit ${code}). Restart Bossbench to recover your work.`;
    for (const call of pending.values()) { clearTimeout(call.timer); call.reject(new Error(runtimeError)); }
    pending.clear();
  });
}

async function createWindow() {
  window = new BrowserWindow({ width: 1440, height: 940, minWidth: 1040, minHeight: 700, title: 'Bossbench', backgroundColor: '#f7f8fa', titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 20, y: 20 }, webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: false } });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  window.on('closed', () => { window = null; });
  if (developmentUrl) await window.loadURL(developmentUrl); else await window.loadFile(uiFile);
}

async function openPreview(projectId: unknown, taskId: unknown) {
  if (typeof projectId !== 'string' || typeof taskId !== 'string' || projectId.length > 200 || taskId.length > 200) throw new Error('Invalid preview.');
  const previewUrl = await request('getPreviewUrl', projectId, taskId);
  if (typeof previewUrl !== 'string' || !isLoopbackUrl(previewUrl)) throw new Error('This result has no available local preview.');
  const key = `${projectId}:${taskId}`;
  const existing = previewWindows.get(key);
  if (existing && !existing.isDestroyed()) { existing.focus(); return; }
  const previewSession = session.fromPartition(`preview-${randomUUID()}`);
  previewSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  previewSession.setPermissionCheckHandler(() => false);
  previewSession.on('will-download', event => event.preventDefault());
  const preview = new BaseWindow({ title: 'Result preview · Bossbench', width: 1100, height: 800 });
  const view = new WebContentsView({ webPreferences: { session: previewSession, contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: false } });
  preview.contentView.addChildView(view);
  const resize = () => { const [width, height] = preview.getContentSize(); view.setBounds({ x: 0, y: 0, width, height }); };
  resize(); preview.on('resize', resize);
  view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  view.webContents.on('will-navigate', (event, url) => { if (!isSameOriginNavigation(url, previewUrl)) event.preventDefault(); });
  view.webContents.on('will-redirect', (event, url) => { if (!isSameOriginNavigation(url, previewUrl)) event.preventDefault(); });
  view.webContents.on('will-frame-navigate', event => { if (!isSameOriginNavigation(event.url, previewUrl)) event.preventDefault(); });
  previewWindows.set(key, preview);
  preview.on('closed', () => { previewWindows.delete(key); if (!view.webContents.isDestroyed()) view.webContents.close(); });
  try { await view.webContents.loadURL(previewUrl); } catch (error) { preview.close(); throw error; }
}

if (hasInstanceLock) app.whenReady().then(async () => {
  Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' }]));
  startRuntime();
  ipcMain.handle('bossbench:snapshot', event => { assertTrusted(event); return request('snapshot'); });
  ipcMain.handle('bossbench:command', (event, command) => { assertTrusted(event); validateCommand(command); return request('command', command); });
  ipcMain.handle('bossbench:choose-directory', async event => {
    assertTrusted(event);
    const result = await dialog.showOpenDialog(window!, { title: 'Connect a project repository', properties: ['openDirectory'] });
    return result.canceled ? null : result.filePaths[0] ?? null;
  });
  ipcMain.handle('bossbench:open-preview', (event, projectId, taskId) => { assertTrusted(event); return openPreview(projectId, taskId); });
  await createWindow();
});
app.on('second-instance', () => { if (window) { if (window.isMinimized()) window.restore(); window.focus(); } else void createWindow(); });
app.on('activate', () => { if (!window) void createWindow(); });
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('before-quit', event => {
  if (quitting) return;
  event.preventDefault(); quitting = true;
  for (const preview of previewWindows.values()) preview.close();
  void request('shutdown').catch(error => console.error('Managed shutdown:', error)).finally(() => { runtime?.kill(); app.quit(); });
});
