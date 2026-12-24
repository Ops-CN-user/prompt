'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  info: () => ipcRenderer.invoke('app:info'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: s => ipcRenderer.invoke('settings:save', s),
  callModel: messages => ipcRenderer.invoke('model:call', messages),
  fetchUrl: url => ipcRenderer.invoke('context:fetchUrl', url),
  hide: () => ipcRenderer.invoke('window:hide'),
  copy: text => ipcRenderer.invoke('clipboard:copy', text),
  replace: text => ipcRenderer.invoke('selection:replace', text),
  feedback: category => ipcRenderer.invoke('shell:feedback', category),
  openHttps: url => ipcRenderer.invoke('shell:openHttps', url),
  onSelection: cb => ipcRenderer.on('selection', (_e, text) => cb(text)),
});
