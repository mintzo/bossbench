import { contextBridge, ipcRenderer } from 'electron';
import type { BossbenchAPI, Snapshot } from '../../../packages/contracts/src/index';

const api: BossbenchAPI = {
  availableDownload: () => ipcRenderer.invoke('bossbench:available-download'),
  snapshot: () => ipcRenderer.invoke('bossbench:snapshot'),
  command: command => ipcRenderer.invoke('bossbench:command', command),
  findProjectFiles: (projectId, query) => ipcRenderer.invoke('bossbench:find-project-files', projectId, query),
  resultDiff: (projectId, taskId, resultId, path) => ipcRenderer.invoke('bossbench:result-diff', projectId, taskId, resultId, path),
  resultFiles: (projectId, taskId, resultId) => ipcRenderer.invoke('bossbench:result-files', projectId, taskId, resultId),
  chooseDirectory: () => ipcRenderer.invoke('bossbench:choose-directory'),
  mountPreview: (token, projectId, taskId, resultId, bounds) => ipcRenderer.invoke('bossbench:mount-preview', token, projectId, taskId, resultId, bounds),
  resizePreview: (token, bounds) => ipcRenderer.invoke('bossbench:resize-preview', token, bounds),
  unmountPreview: token => ipcRenderer.invoke('bossbench:unmount-preview', token),
  onPreviewEscape(listener) {
    const receive = (_event: Electron.IpcRendererEvent, token: string) => listener(token);
    ipcRenderer.on('bossbench:preview-escape', receive);
    return () => ipcRenderer.removeListener('bossbench:preview-escape', receive);
  },
  openPreview: (projectId, taskId, resultId) => ipcRenderer.invoke('bossbench:open-preview', projectId, taskId, resultId),
  exportProject: projectId => ipcRenderer.invoke('bossbench:export-project', projectId),
  importProject: () => ipcRenderer.invoke('bossbench:import-project'),
  openArtifact: (projectId, taskId, resultId, artifactPath) => ipcRenderer.invoke('bossbench:open-artifact', projectId, taskId, resultId, artifactPath),
  readArtifact: (projectId, taskId, resultId, artifactPath) => ipcRenderer.invoke('bossbench:read-artifact', projectId, taskId, resultId, artifactPath),
  saveArtifact: (projectId, taskId, resultId, artifactPath) => ipcRenderer.invoke('bossbench:save-artifact', projectId, taskId, resultId, artifactPath),
  subscribe(listener) {
    const receive = (_event: Electron.IpcRendererEvent, snapshot: Snapshot) => listener(snapshot);
    ipcRenderer.on('bossbench:snapshot-changed', receive);
    return () => ipcRenderer.removeListener('bossbench:snapshot-changed', receive);
  },
};
contextBridge.exposeInMainWorld('bossbench', api);
