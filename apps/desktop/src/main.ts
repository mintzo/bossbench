import { app, BaseWindow, BrowserWindow, dialog, ipcMain, Menu, powerSaveBlocker, session, shell, utilityProcess, WebContentsView } from 'electron';
import type { IpcMainInvokeEvent, UtilityProcess } from 'electron';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import type { ArtifactContent, PreviewBounds } from '../../../packages/contracts/src/index';
import { externalWebLink } from '../../../packages/contracts/src/web-link';
import { checkForDownload, releaseRepository } from './releases';
import { isLoopbackUrl, isSameOriginNavigation, isSafeArtifactPath, validateCommand } from './security';

app.setName('Bossbench');
const hasInstanceLock = app.requestSingleInstanceLock();
if (!hasInstanceLock) app.quit();
let window: BrowserWindow | null = null;
let runtime: UtilityProcess | undefined;
let quitting = false;
let runtimeError: string | undefined;
let sleepBlockerId: number | undefined;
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

function preventIdleSleep(active: boolean): void {
  if (active) {
    sleepBlockerId ??= powerSaveBlocker.start('prevent-app-suspension');
  } else if (sleepBlockerId !== undefined) {
    powerSaveBlocker.stop(sleepBlockerId);
    sleepBlockerId = undefined;
  }
}

function startRuntime() {
  runtime = utilityProcess.fork(path.join(__dirname, 'runtime-host.cjs'), [process.env.BOSSBENCH_DATA_DIR || path.join(app.getPath('userData'), 'runtime')], { serviceName: 'Bossbench local runtime', stdio: 'inherit' });
  runtime.on('message', message => {
    if (message.type === 'jobs-active') {
      preventIdleSleep(message.active === true && !runtimeError);
    } else if (message.type === 'snapshot') {
      if (window && !window.isDestroyed()) window.webContents.send('bossbench:snapshot-changed', message.snapshot);
    } else if (message.type === 'reply') {
      const call = pending.get(message.id);
      if (!call) return;
      clearTimeout(call.timer); pending.delete(message.id);
      if (message.error) call.reject(new Error(message.error)); else call.resolve(message.result);
    } else if (message.type === 'startup-error') {
      runtimeError = message.error;
      preventIdleSleep(false);
      for (const call of pending.values()) { clearTimeout(call.timer); call.reject(new Error(runtimeError)); }
      pending.clear();
    }
  });
  runtime.on('exit', code => {
    preventIdleSleep(false);
    runtime = undefined;
    runtimeError ||= `The local runtime stopped (exit ${code}). Restart Bossbench to recover your work.`;
    for (const call of pending.values()) { clearTimeout(call.timer); call.reject(new Error(runtimeError)); }
    pending.clear();
  });
}

async function createWindow() {
  window = new BrowserWindow({ width: 1440, height: 940, minWidth: 1040, minHeight: 700, title: 'Bossbench', show: false, titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 20, y: 20 }, webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: false } });
  window.once('ready-to-show', () => window?.show());
  window.webContents.setWindowOpenHandler(({ frameName, url }) => {
    const webLink = frameName === 'bossbench-web-link' && externalWebLink(url);
    if (webLink) void shell.openExternal(webLink).catch(() => dialog.showErrorBox('Could not open link', webLink));
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  window.webContents.on('did-start-navigation', details => { if (details.isMainFrame && !details.isSameDocument) closeMountedPreview(); });
  window.on('closed', () => { closeMountedPreview(); window = null; });
  if (developmentUrl) await window.loadURL(developmentUrl); else await window.loadFile(uiFile);
}

async function previewAddress(projectId: unknown, taskId: unknown, resultId?: unknown) {
  if (typeof projectId !== 'string' || typeof taskId !== 'string' || projectId.length > 200 || taskId.length > 200) throw new Error('Invalid preview.');
  if (resultId !== undefined && (typeof resultId !== 'string' || resultId.length > 200)) throw new Error('Invalid result revision.');
  const previewUrl = await request('getPreviewUrl', projectId, taskId, resultId);
  if (typeof previewUrl !== 'string' || !isLoopbackUrl(previewUrl)) throw new Error('This result has no available local preview.');
  return previewUrl;
}

function isolatedPreviewView(previewUrl: string) {
  const previewSession = session.fromPartition(`preview-${randomUUID()}`);
  previewSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  previewSession.setPermissionCheckHandler(() => false);
  previewSession.on('will-download', event => event.preventDefault());
  const view = new WebContentsView({ webPreferences: { session: previewSession, contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: false } });
  view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  view.webContents.on('will-navigate', (event, url) => { if (!isSameOriginNavigation(url, previewUrl)) event.preventDefault(); });
  view.webContents.on('will-redirect', (event, url) => { if (!isSameOriginNavigation(url, previewUrl)) event.preventDefault(); });
  view.webContents.on('will-frame-navigate', event => { if (!isSameOriginNavigation(event.url, previewUrl)) event.preventDefault(); });
  return view;
}

async function openPreview(projectId: unknown, taskId: unknown, resultId?: unknown) {
  const previewUrl = await previewAddress(projectId, taskId, resultId);
  const key = `${projectId}:${taskId}:${resultId || 'current'}`;
  const existing = previewWindows.get(key);
  if (existing && !existing.isDestroyed()) { existing.focus(); return; }
  const preview = new BaseWindow({ title: 'Result preview · Bossbench', width: 1100, height: 800 });
  const view = isolatedPreviewView(previewUrl);
  preview.contentView.addChildView(view);
  const resize = () => { const [width, height] = preview.getContentSize(); view.setBounds({ x: 0, y: 0, width, height }); };
  resize(); preview.on('resize', resize);
  previewWindows.set(key, preview);
  preview.on('closed', () => { previewWindows.delete(key); if (!view.webContents.isDestroyed()) view.webContents.close(); });
  try { await view.webContents.loadURL(previewUrl); } catch (error) { preview.close(); throw error; }
}

// A live review uses a separate, unprivileged webContents in the review dialog's viewport.
let mounted: { token: string; bounds: PreviewBounds; view?: WebContentsView } | undefined;
function closeMountedPreview() {
  const view = mounted?.view;
  mounted = undefined;
  if (!view || view.webContents.isDestroyed()) return;
  if (window && !window.isDestroyed() && window.contentView.children.includes(view)) window.contentView.removeChildView(view);
  view.webContents.close();
}
function previewBounds(bounds: PreviewBounds): PreviewBounds {
  if (!window || !bounds || ![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite)) throw new Error('Invalid preview viewport.');
  const zoom = window.webContents.getZoomFactor();
  const [width, height] = window.getContentSize();
  const x = Math.max(0, Math.min(width, Math.round(bounds.x * zoom)));
  const y = Math.max(0, Math.min(height, Math.round(bounds.y * zoom)));
  return {x, y, width: Math.max(0, Math.min(width - x, Math.round(bounds.width * zoom))),
    height: Math.max(0, Math.min(height - y, Math.round(bounds.height * zoom)))};
}
async function mountPreview(token: string, projectId: string, taskId: string, resultId: string, bounds: PreviewBounds) {
  if (![token, projectId, taskId, resultId].every(validId)) throw new Error('Invalid preview reference.');
  closeMountedPreview();
  const current: NonNullable<typeof mounted> = { token, bounds: previewBounds(bounds) };
  mounted = current;
  try {
    const url = await previewAddress(projectId, taskId, resultId);
    if (mounted !== current || !window) return;
    const view = isolatedPreviewView(url);
    current.view = view;
    view.webContents.on('before-input-event', (event, input) => {
      if (input.key === 'Escape' && input.type === 'keyDown') {
        event.preventDefault();
        window?.webContents.send('bossbench:preview-escape', token);
      }
    });
    await view.webContents.loadURL(url);
    if (mounted !== current || !window) return;
    view.setBounds(current.bounds);
    window.contentView.addChildView(view);
  } catch (error) {
    if (mounted === current) { closeMountedPreview(); throw error; }
  }
}

const validId = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 200;
const escapeHtml = (value: string) => value.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]!));
async function readArtifact(projectId: unknown, taskId: unknown, resultId: unknown, artifactPath: unknown): Promise<ArtifactContent> {
  if (![projectId, taskId, resultId].every(validId) || !isSafeArtifactPath(artifactPath)) throw new Error('Invalid artifact reference.');
  const content = await request('readArtifact', projectId, taskId, resultId, artifactPath) as ArtifactContent;
  if (!content || typeof content.base64 !== 'string' || content.base64.length > 20_000_000 || !/^[A-Za-z0-9+/]*={0,2}$/.test(content.base64)) throw new Error('The artifact could not be loaded safely.');
  return { ...content, filename: content.filename.replace(/^[a-f0-9]{64}-/i, '') };
}

function artifactImagePage(title: string, data: string) {
  const nonce = randomUUID();
  return `<!doctype html><html lang="en"><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'">
    <title>${title}</title>
    <style>
      * { box-sizing: border-box }
      body { margin: 0; height: 100vh; display: grid; grid-template-rows: auto minmax(0, 1fr); background: #edf2f9; color: #34425a; font: 14px system-ui }
      header { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px; padding: 12px 16px; background: #fff; border-bottom: 1px solid #dce5f1 }
      h1 { margin: 0; font-size: 14px; overflow-wrap: anywhere }
      nav { display: flex; align-items: center; flex-wrap: wrap; gap: 6px }
      button { padding: 5px 9px; border: 1px solid #cbd7eb; border-radius: 5px; background: #fff; color: #34425a; font: inherit; cursor: pointer }
      button[aria-pressed=true] { background: #eef3ff; border-color: #839ce7; color: #2946a0 }
      output { min-width: 44px; padding-inline: 4px; text-align: center; font-variant-numeric: tabular-nums }
      #viewport { overflow: auto; scrollbar-gutter: stable }
      #viewport.pannable { cursor: grab }
      #viewport.dragging { cursor: grabbing }
      #surface { display: grid; place-items: center; width: max-content; min-width: 100%; min-height: 100% }
      img { display: block; width: min(100vw, 100%); height: auto; user-select: none }
      :focus-visible { outline: 2px solid #5473d3; outline-offset: -2px }
    </style>
    <header><h1>${title}</h1><nav aria-label="Image zoom">
      <button id="fullscreen">Fullscreen</button><button id="fit" aria-pressed="true">Fit</button><button id="actual" aria-pressed="false">Actual size</button>
      <button id="out" aria-label="Zoom out">−</button><output id="scale" aria-label="Zoom level"></output><button id="in" aria-label="Zoom in">+</button>
    </nav></header>
    <main id="viewport" tabindex="0" aria-label="Image viewport">
      <div id="surface"><img id="image" draggable="false" alt="${title}" src="${data}"></div>
    </main>
    <script nonce="${nonce}">
      const viewport = document.getElementById('viewport');
      const surface = document.getElementById('surface');
      const image = document.getElementById('image');
      const fit = document.getElementById('fit');
      const actual = document.getElementById('actual');
      const zoomOut = document.getElementById('out');
      const zoomIn = document.getElementById('in');
      const scale = document.getElementById('scale');
      let mode = 'fit';
      let zoom = 1;
      let drag;
      function render() {
        if (!image.naturalWidth) return;
        const x = (viewport.scrollLeft + viewport.clientWidth / 2) / surface.offsetWidth;
        const y = (viewport.scrollTop + viewport.clientHeight / 2) / surface.offsetHeight;
        if (mode === 'fit') zoom = Math.min(viewport.clientWidth / image.naturalWidth, viewport.clientHeight / image.naturalHeight, 1);
        image.style.width = Math.max(1, Math.floor(image.naturalWidth * zoom)) + 'px';
        viewport.scrollLeft = x * surface.offsetWidth - viewport.clientWidth / 2;
        viewport.scrollTop = y * surface.offsetHeight - viewport.clientHeight / 2;
        viewport.classList.toggle('pannable', viewport.scrollWidth > viewport.clientWidth || viewport.scrollHeight > viewport.clientHeight);
        scale.value = Math.max(1, Math.round(zoom * 100)) + '%';
        fit.setAttribute('aria-pressed', mode === 'fit');
        actual.setAttribute('aria-pressed', mode === 'manual' && zoom === 1);
        zoomOut.disabled = zoom <= 0.1;
        zoomIn.disabled = zoom >= 8;
      }
      function setZoom(value) {
        mode = 'manual';
        zoom = Math.min(8, Math.max(0.1, value));
        render();
      }
      const fullscreen = document.getElementById('fullscreen');
      fullscreen.onclick = () => window.open('about:blank', 'bossbench-image-fullscreen');
      fit.onclick = () => { mode = 'fit'; render(); };
      actual.onclick = () => setZoom(1);
      zoomOut.onclick = () => setZoom(zoom / 1.25);
      zoomIn.onclick = () => setZoom(zoom * 1.25);
      image.addEventListener('load', render);
      new ResizeObserver(render).observe(viewport);
      viewport.addEventListener('pointerdown', event => {
        if (event.pointerType !== 'mouse' || event.button !== 0 || !viewport.classList.contains('pannable') || event.target !== image) return;
        drag = { x: event.clientX, y: event.clientY, left: viewport.scrollLeft, top: viewport.scrollTop };
        viewport.setPointerCapture(event.pointerId);
        viewport.classList.add('dragging');
      });
      viewport.addEventListener('pointermove', event => {
        if (!drag) return;
        viewport.scrollLeft = drag.left + drag.x - event.clientX;
        viewport.scrollTop = drag.top + drag.y - event.clientY;
      });
      viewport.addEventListener('lostpointercapture', () => { drag = undefined; viewport.classList.remove('dragging'); });
      render();
    </script></html>`;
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
  if (['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml'].includes(type)) {
    const fullscreenLabel = (active: boolean) => {
      if (!view.webContents.isDestroyed()) void view.webContents.executeJavaScript(
        active ? "document.getElementById('fullscreen').textContent='Exit fullscreen'" : "document.getElementById('fullscreen').textContent='Fullscreen'",
      ).catch(() => {});
    };
    const fullscreen = () => process.platform === 'darwin' ? artifact.isSimpleFullScreen() : artifact.isFullScreen();
    const setFullscreen = (active: boolean) => {
      if (process.platform === 'darwin') {
        artifact.setSimpleFullScreen(active);
        fullscreenLabel(artifact.isSimpleFullScreen());
      } else artifact.setFullScreen(active);
    };
    // Only this generated image inspector receives the named window action.
    view.webContents.setWindowOpenHandler(({url, frameName}) => {
      if (url === 'about:blank' && frameName === 'bossbench-image-fullscreen') setFullscreen(!fullscreen());
      return {action:'deny'};
    });
    view.webContents.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && input.key === 'Escape' && fullscreen()) { event.preventDefault(); setFullscreen(false); }
    });
    artifact.on('enter-full-screen', () => fullscreenLabel(true));
    artifact.on('leave-full-screen', () => fullscreenLabel(false));
    const imagePage = artifactImagePage(escapeHtml(content.filename), data);
    await view.webContents.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(imagePage)}`);
    return;
  }
  if (['video/mp4', 'video/webm'].includes(type)) body = `<video controls src="${data}"></video>`;
  else if (['audio/mpeg', 'audio/wav', 'audio/ogg'].includes(type)) body = `<audio controls src="${data}"></audio>`;
  else if (type.startsWith('text/') || ['application/json', 'application/xml'].includes(type)) body = `<pre>${escapeHtml(Buffer.from(content.base64, 'base64').toString('utf8'))}</pre>`;
  else body = '<p>This file type is available through Save a copy.</p>';
  const html = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; media-src data:; style-src 'unsafe-inline'"><title>${escapeHtml(content.filename)}</title><style>body{font:14px system-ui;margin:32px;color:#34425a;background:#f8f9fb}h1{font-size:18px}pre{white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.7;background:white;padding:24px;border:1px solid #e0e5ee;border-radius:10px}img,video{max-width:100%;max-height:80vh}audio{width:100%}</style><h1>${escapeHtml(content.filename)}</h1>${body}`;
  await view.webContents.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
}

if (hasInstanceLock) app.whenReady().then(async () => {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { role: 'appMenu' }, { role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' },
    { role: 'help', submenu: [{ label: 'View Bossbench releases', click: () => shell.openExternal(`https://github.com/${releaseRepository}/releases/latest`) }] },
  ]));
  startRuntime();
  ipcMain.handle('bossbench:available-download', event => {
    assertTrusted(event);
    return app.isPackaged && process.platform === 'darwin' ? checkForDownload(app.getVersion()).catch(() => null) : null;
  });
  ipcMain.handle('bossbench:snapshot', event => { assertTrusted(event); return request('snapshot'); });
  ipcMain.handle('bossbench:command', (event, command) => { assertTrusted(event); validateCommand(command); return request('command', command); });
  ipcMain.handle('bossbench:find-project-files', (event, projectId, query) => {
    assertTrusted(event);
    if (!validId(projectId) || typeof query !== 'string' || query.length > 1024) throw new Error('Invalid project file search.');
    return request('findProjectFiles', projectId, query);
  });
  ipcMain.handle('bossbench:result-diff', (event, projectId, taskId, resultId, path) => {
    assertTrusted(event);
    if (![projectId, taskId, resultId].every(validId) || typeof path !== 'string' || path.length > 4096) throw new Error('Invalid diff reference.');
    return request('resultDiff', projectId, taskId, resultId, path);
  });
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
  ipcMain.handle('bossbench:mount-preview', (event, token, projectId, taskId, resultId, bounds) => {
    assertTrusted(event); return mountPreview(token, projectId, taskId, resultId, bounds);
  });
  ipcMain.handle('bossbench:resize-preview', (event, token, bounds) => {
    assertTrusted(event);
    if (mounted && mounted.token === token) { mounted.bounds = previewBounds(bounds); mounted.view?.setBounds(mounted.bounds); }
  });
  ipcMain.handle('bossbench:unmount-preview', (event, token) => {
    assertTrusted(event); if (mounted?.token === token) closeMountedPreview();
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
app.on('will-quit', () => preventIdleSleep(false));
app.on('before-quit', event => {
  if (quitting) return;
  event.preventDefault(); quitting = true;
  for (const preview of previewWindows.values()) preview.close();
  void request('shutdown').catch(error => console.error('Managed shutdown:', error)).finally(() => { runtime?.kill(); app.quit(); });
});
