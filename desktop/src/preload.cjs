'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('mrvDesktop', {
  isDesktop: true,
  getInfo: () => ipcRenderer.invoke('mrv:get-info'),
  switchWorkspace: () => ipcRenderer.invoke('mrv:switch-workspace'),
  revealFolder: (kind) => ipcRenderer.invoke('mrv:reveal-folder', kind),
  retryBoot: () => ipcRenderer.invoke('mrv:retry-boot'),
  onBootProgress: (cb) => {
    const listener = (_evt, payload) => cb(payload);
    ipcRenderer.on('mrv:boot-progress', listener);
    return () => ipcRenderer.removeListener('mrv:boot-progress', listener);
  },
});
