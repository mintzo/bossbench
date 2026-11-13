import { contextBridge, ipcRenderer } from 'electron';
import type { BossbenchAPI, Snapshot } from '../../../packages/contracts/src/index';

const api: BossbenchAPI = {
  snapshot: () => ipcRenderer.invoke('bossbench:snapshot'),
  command: command => ipcRenderer.invoke('bossbench:command', command),
  chooseDirectory: () => ipcRenderer.invoke('bossbench:choose-directory'),
  openPreview: (projectId, taskId) => ipcRenderer.invoke('bossbench:open-preview', projectId, taskId),
  subscribe(listener) {
    const receive = (_event: Electron.IpcRendererEvent, snapshot: Snapshot) => listener(snapshot);
    ipcRenderer.on('bossbench:snapshot-changed', receive);
    return () => ipcRenderer.removeListener('bossbench:snapshot-changed', receive);
  },
};
contextBridge.exposeInMainWorld('bossbench', api);
