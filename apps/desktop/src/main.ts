import { app, BaseWindow, BrowserWindow, dialog, ipcMain, Menu, session, utilityProcess, WebContentsView } from 'electron';
import type { IpcMainInvokeEvent, UtilityProcess } from 'electron';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import type { ArtifactContent } from '../../../packages/contracts/src/index';
import { isLoopbackUrl, isSameOriginNavigation, isSafeArtifactPath, validateCommand } from './security';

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
    } else if (message.type === 'startup-error') {
      runtimeError = message.error;
      for (const call of pending.values()) { clearTimeout(call.timer); call.reject(new Error(runtimeError)); }
      pending.clear();
    }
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

async function openPreview(projectId: unknown, taskId: unknown, resultId?: unknown) {
  if (typeof projectId !== 'string' || typeof taskId !== 'string' || projectId.length > 200 || taskId.length > 200) throw new Error('Invalid preview.');
  if (resultId !== undefined && (typeof resultId !== 'string' || resultId.length > 200)) throw new Error('Invalid result revision.');
  const previewUrl = await request('getPreviewUrl', projectId, taskId, resultId);
  if (typeof previewUrl !== 'string' || !isLoopbackUrl(previewUrl)) throw new Error('This result has no available local preview.');
  const key = `${projectId}:${taskId}:${resultId || 'current'}`;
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

const validId = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 200;
const escapeHtml = (value: string) => value.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]!));
async function readArtifact(projectId: unknown, taskId: unknown, resultId: unknown, artifactPath: unknown): Promise<ArtifactContent> {
  if (![projectId, taskId, resultId].every(validId) || !isSafeArtifactPath(artifactPath)) throw new Error('Invalid artifact reference.');
  const content = await request('readArtifact', projectId, taskId, resultId, artifactPath) as ArtifactContent;
  if (!content || typeof content.base64 !== 'string' || content.base64.length > 20_000_000 || !/^[A-Za-z0-9+/]*={0,2}$/.test(content.base64)) throw new Error('The artifact could not be loaded safely.');
  return { ...content, filename: content.filename.replace(/^[a-f0-9]{64}-/i, '') };
}
async function showArtifact(content: ArtifactContent) {
  const artifactSession = session.fromPartition(`artifact-${randomUUID()}`);
  artifactSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  artifactSession.setPermissionCheckHandler(() => false); artifactSession.on('will-download', event => event.preventDefault());
  const artifact = new BaseWindow({ title: `${path.basename(content.filename)} · Bossbench`, width: 1000, height: 800 });
  const view = new WebContentsView({ webPreferences: { session: artifactSession, sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false } });
  artifact.contentView.addChildView(view);
  const resize = () => { const [width, height] = artifact.getContentSize(); view.setBounds({ x: 0, y: 0, width, height }); };
  resize(); artifact.on('resize', resize);
  view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  view.webContents.on('will-navigate', event => event.preventDefault()); view.webContents.on('will-redirect', event => event.preventDefault());
  const artifactKey = `artifact-${view.webContents.id}`;
  artifact.on('closed', () => { previewWindows.delete(artifactKey); if (!view.webContents.isDestroyed()) view.webContents.close(); });
  previewWindows.set(artifactKey, artifact);
  let body: string;
  const type = content.mediaType.toLowerCase();
  const data = `data:${type};base64,${content.base64}`;
  if (type === 'application/pdf') { await view.webContents.loadURL(data); return; }
  if (['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml'].includes(type)) body = `<img alt="${escapeHtml(content.filename)}" src="${data}">`;
  else if (['video/mp4', 'video/webm'].includes(type)) body = `<video controls src="${data}"></video>`;
  else if (['audio/mpeg', 'audio/wav', 'audio/ogg'].includes(type)) body = `<audio controls src="${data}"></audio>`;
  else if (type.startsWith('text/') || ['application/json', 'application/xml'].includes(type)) body = `<pre>${escapeHtml(Buffer.from(content.base64, 'base64').toString('utf8'))}</pre>`;
  else body = '<p>This file type is available through Save a copy.</p>';
  const html = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; media-src data:; style-src 'unsafe-inline'"><title>${escapeHtml(content.filename)}</title><style>body{font:14px system-ui;margin:32px;color:#34425a;background:#f8f9fb}h1{font-size:18px}pre{white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.7;background:white;padding:24px;border:1px solid #e0e5ee;border-radius:10px}img,video{max-width:100%;max-height:80vh}audio{width:100%}</style><h1>${escapeHtml(content.filename)}</h1>${body}`;
  await view.webContents.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
}

if (hasInstanceLock) app.whenReady().then(async () => {
  Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' }]));
  startRuntime();
  ipcMain.handle('bossbench:snapshot', event => { assertTrusted(event); return request('snapshot'); });
  ipcMain.handle('bossbench:command', (event, command) => { assertTrusted(event); validateCommand(command); return request('command', command); });
  ipcMain.handle('bossbench:result-files', (event, projectId, taskId, resultId) => {
    assertTrusted(event);
    if (![projectId, taskId, resultId].every(validId)) throw new Error('Invalid result reference.');
    return request('resultFiles', projectId, taskId, resultId);
  });
  ipcMain.handle('bossbench:choose-directory', async event => {
    assertTrusted(event);
    const result = await dialog.showOpenDialog(window!, { title: 'Connect a project repository', properties: ['openDirectory'] });
    return result.canceled ? null : result.filePaths[0] ?? null;
  });
  ipcMain.handle('bossbench:open-preview', (event, projectId, taskId, resultId) => { assertTrusted(event); return openPreview(projectId, taskId, resultId); });
  ipcMain.handle('bossbench:export-project', async (event, projectId) => {
    assertTrusted(event); if (!validId(projectId)) throw new Error('Invalid project.');
    const result = await dialog.showSaveDialog(window!, { title: 'Export project and retained history', defaultPath: 'project.bossbench.bundle', filters: [{ name: 'Bossbench project bundle', extensions: ['bundle'] }] });
    if (!result.canceled && result.filePath) await request('exportProject', projectId, result.filePath);
  });
  ipcMain.handle('bossbench:import-project', async event => {
    assertTrusted(event);
    const file = await dialog.showOpenDialog(window!, { title: 'Import a Bossbench project bundle', filters: [{ name: 'Bossbench project bundle', extensions: ['bundle'] }], properties: ['openFile'] });
    if (file.canceled || !file.filePaths[0]) return null;
    const destination = await dialog.showOpenDialog(window!, { title: 'Choose an empty folder for this project', properties: ['openDirectory', 'createDirectory'] });
    if (destination.canceled || !destination.filePaths[0]) return null;
    return request('importProject', file.filePaths[0], destination.filePaths[0]);
  });
  ipcMain.handle('bossbench:open-artifact', async (event, ...references) => { assertTrusted(event); const [projectId, taskId, resultId, artifactPath] = references; await showArtifact(await readArtifact(projectId, taskId, resultId, artifactPath)); });
  ipcMain.handle('bossbench:read-artifact', async (event, projectId, taskId, resultId, artifactPath) => {
    assertTrusted(event);
    const content = await readArtifact(projectId, taskId, resultId, artifactPath);
    if (!['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml', 'video/mp4', 'video/webm'].includes(content.mediaType)) throw new Error('This file is available through Open or Save a copy.');
    return content;
  });
  ipcMain.handle('bossbench:save-artifact', async (event, ...references) => {
    assertTrusted(event); const [projectId, taskId, resultId, artifactPath] = references;
    const content = await readArtifact(projectId, taskId, resultId, artifactPath);
    const result = await dialog.showSaveDialog(window!, { title: 'Save a copy of this result', defaultPath: path.basename(content.filename) });
    if (!result.canceled && result.filePath) await writeFile(result.filePath, Buffer.from(content.base64, 'base64'));
  });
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
