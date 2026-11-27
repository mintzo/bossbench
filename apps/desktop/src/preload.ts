import { contextBridge, ipcRenderer } from 'electron';
import type { BossbenchAPI, Snapshot } from '../../../packages/contracts/src/index';

const api: BossbenchAPI = {
  snapshot: () => ipcRenderer.invoke('bossbench:snapshot'),
  command: command => ipcRenderer.invoke('bossbench:command', command),
  findProjectFiles: (projectId, query) => ipcRenderer.invoke('bossbench:find-project-files', projectId, query),
  resultFiles: (projectId, taskId, resultId) => ipcRenderer.invoke('bossbench:result-files', projectId, taskId, resultId),
  chooseDirectory: () => ipcRenderer.invoke('bossbench:choose-directory'),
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
