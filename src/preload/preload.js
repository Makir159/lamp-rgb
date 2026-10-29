'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('lamp', {
  setInteractive: (value) => ipcRenderer.send('lamp:set-interactive', value),
  pull: () => ipcRenderer.invoke('lamp:pull'),
  getState: () => ipcRenderer.invoke('lamp:get-state'),
  reconnect: () => ipcRenderer.invoke('lamp:reconnect'),
  setSound: (value) => ipcRenderer.send('lamp:set-sound', value),
  showMenu: () => ipcRenderer.send('lamp:menu'),
  quit: () => ipcRenderer.send('lamp:quit'),

  dragStart: () => ipcRenderer.send('lamp:drag-start'),
  dragEnd: () => ipcRenderer.send('lamp:drag-end'),

  onState: (cb) => ipcRenderer.on('backend:status', (_event, state) => cb(state)),
  onSettings: (cb) => ipcRenderer.on('lamp:settings', (_event, settings) => cb(settings)),
  onExternalTrigger: (cb) => ipcRenderer.on('lamp:external-trigger', (_event, result) => cb(result)),
});
