const { contextBridge, ipcRenderer } = require('electron');

let eventHandler = null;

contextBridge.exposeInMainWorld('amsDesktop', Object.freeze({
  isDesktop: true,
  request: (request) => ipcRenderer.invoke('ams:request', request),
  runtime: () => ipcRenderer.invoke('ams:runtime'),
  getDeviceStatuses: () => ipcRenderer.invoke('ams:device-statuses'),
  gatewayStatus: () => ipcRenderer.invoke('ams:gateway-status'),
  updateGatewayConfig: (config) => ipcRenderer.invoke('ams:gateway-config', config),
  cloudRelayStart: (settings) => ipcRenderer.invoke('ams:cloud-relay-start', settings),
  cloudRelayStop: () => ipcRenderer.invoke('ams:cloud-relay-stop'),
  createGatewayPairingCode: () => ipcRenderer.invoke('ams:gateway-pairing'),
  gatewayClients: () => ipcRenderer.invoke('ams:gateway-clients'),
  decidePairing: (clientId, approved) => ipcRenderer.invoke('ams:pairing-decision', {clientId, approved}),
  revokeGatewayClient: (clientId) => ipcRenderer.invoke('ams:gateway-revoke', clientId),
  pairRemoteGateway: (code) => ipcRenderer.invoke('ams:remote-pair', code),
  remoteGateways: () => ipcRenderer.invoke('ams:remote-gateways'),
  trustOfficeKey: (request) => ipcRenderer.invoke('ams:office-key-trust', request),
  remoteCommand: (request) => ipcRenderer.invoke('ams:remote-command', request),
  receiveAttendance: (request) => ipcRenderer.invoke('ams:remote-attendance-receive', request),
  listPendingAttendance: (request) => ipcRenderer.invoke('ams:remote-attendance-pending', request),
  reviewReceivedAttendance: (request) => ipcRenderer.invoke('ams:remote-attendance-review', request),
  approveReceivedEmployee: (request) => ipcRenderer.invoke('ams:remote-attendance-approve-employee', request),
  importReceivedAttendance: (request) => ipcRenderer.invoke('ams:remote-attendance-import', request),
  importExistingDatabase: () => ipcRenderer.invoke('ams:import-database'),
  onEvent: (listener) => {
    if (typeof listener !== 'function') return;
    if (eventHandler) ipcRenderer.removeListener('ams:event', eventHandler);
    eventHandler = (_event, payload) => listener(payload);
    ipcRenderer.on('ams:event', eventHandler);
  },
  clearEventListener: () => {
    if (eventHandler) ipcRenderer.removeListener('ams:event', eventHandler);
    eventHandler = null;
  },
}));
