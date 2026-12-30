const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('amsBridge', {
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (settings) => ipcRenderer.invoke('settings:save', settings),
  getStatus: () => ipcRenderer.invoke('bridge:status'),
  connect: () => ipcRenderer.invoke('bridge:connect'),
  disconnect: () => ipcRenderer.invoke('bridge:disconnect'),
  reconnect: () => ipcRenderer.invoke('bridge:reconnect'),
  testDevice: (device) => ipcRenderer.invoke('bridge:test-device', device),
  getLogs: () => ipcRenderer.invoke('logs:get'),
  clearLogs: () => ipcRenderer.invoke('logs:clear'),
  openLogFolder: () => ipcRenderer.invoke('logs:open-folder'),
  setStartWithWindows: (enabled) => ipcRenderer.invoke('app:set-start-with-windows', enabled),
  onStatus: (callback) => {
    const listener = (_event, status) => callback(status);
    ipcRenderer.on('bridge:status-changed', listener);
    return () => ipcRenderer.removeListener('bridge:status-changed', listener);
  },
  onLog: (callback) => {
    const listener = (_event, entry) => callback(entry);
    ipcRenderer.on('bridge:log', listener);
    return () => ipcRenderer.removeListener('bridge:log', listener);
  },
});
