import api from './api.js';

export const POLLING_MODE = true;

let socket = null;
let desktopBridgeReady = false;
let pollTimer = null;
let pollBusy = false;
let knownAttendanceIds = null;
let previousDeviceSnapshot = '';
let authFailureRaised = false;
const desktopHandlers = new Map();
const browserHandlers = new Map();

function isDesktopRuntime() {
  return typeof window !== 'undefined' && !!window.amsDesktop?.isDesktop;
}

function emitTo(handlersMap, event, data) {
  const handlers = handlersMap.get(event);
  if (!handlers) return;
  for (const handler of handlers) {
    try { handler(data); } catch (error) {
      console.error('[AMS Events] Handler failed:', error);
    }
  }
}

function emitDesktopEvent(event, data) {
  emitTo(desktopHandlers, event, data);
}

function createDesktopSocket() {
  return {
    connected: true,
    on(event, handler) {
      if (!desktopHandlers.has(event)) desktopHandlers.set(event, new Set());
      desktopHandlers.get(event).add(handler);
      return this;
    },
    off(event, handler) {
      const handlers = desktopHandlers.get(event);
      if (!handlers) return this;
      if (handler) handlers.delete(handler);
      else handlers.clear();
      if (handlers.size === 0) desktopHandlers.delete(event);
      return this;
    },
    connect() { this.connected = true; return this; },
    disconnect() { this.connected = false; return this; },
  };
}

function createHostedSocket() {
  const hosted = {
    connected: true,
    on(event, handler) {
      if (!browserHandlers.has(event)) browserHandlers.set(event, new Set());
      browserHandlers.get(event).add(handler);
      return this;
    },
    off(event, handler) {
      const handlers = browserHandlers.get(event);
      if (!handlers) return this;
      if (handler) handlers.delete(handler);
      else handlers.clear();
      if (handlers.size === 0) browserHandlers.delete(event);
      return this;
    },
    connect() {
      if (this.connected && pollTimer) return this;
      this.connected = true;
      authFailureRaised = false;
      emitTo(browserHandlers, 'connect');
      void pollHostedApi();
      pollTimer = window.setInterval(() => void pollHostedApi(), 20000);
      return this;
    },
    disconnect() {
      this.connected = false;
      if (pollTimer) window.clearInterval(pollTimer);
      pollTimer = null;
      knownAttendanceIds = null;
      previousDeviceSnapshot = '';
      return this;
    },
  };
  return hosted;
}

async function pollHostedApi() {
  if (pollBusy || !socket?.connected || isDesktopRuntime()) return;
  pollBusy = true;
  try {
    const [attendanceResponse, devicesResponse] = await Promise.all([
      api.get('/attendance', { params: { page: 1, page_size: 100 } }),
      api.get('/devices'),
    ]);
    const records = Array.isArray(attendanceResponse.data?.records)
      ? attendanceResponse.data.records
      : [];
    const devices = Array.isArray(devicesResponse.data?.devices)
      ? devicesResponse.data.devices
      : [];

    const ids = new Set(records.map((record) => String(record.id)));
    if (knownAttendanceIds === null) {
      knownAttendanceIds = ids;
    } else {
      const added = records.filter((record) => !knownAttendanceIds.has(String(record.id)));
      if (added.length) {
        const deviceById = new Map(devices.map((device) => [String(device.id), device]));
        for (const record of [...added].reverse()) {
          const device = deviceById.get(String(record.device_id));
          emitTo(browserHandlers, 'attendance:new', {
            record,
            deviceId: record.device_id,
            deviceInfo: device ? {
              id: device.id,
              deviceId: device.id,
              name: device.name,
            } : null,
          });
        }
        emitTo(browserHandlers, 'attendance:changed', {
          type: 'attendance',
          count: added.length,
        });
      }
      knownAttendanceIds = ids;
    }

    const deviceSnapshot = JSON.stringify(devices.map((device) => ({
      id: device.id,
      is_online: device.is_online,
      connection_status: device.connection_status,
      last_sync_at: device.last_sync_at,
      last_seen_at: device.adms_last_seen_at,
    })));
    if (previousDeviceSnapshot !== deviceSnapshot) {
      for (const device of devices) {
        emitTo(browserHandlers, 'device:status', {
          deviceId: Number(device.id),
          id: Number(device.id),
          deviceName: device.name,
          status: device.is_online ? 'connected' : 'offline',
          lastSyncAt: device.sync_status?.lastSyncAt || device.last_sync_at || null,
          lastSyncCount: Number(device.sync_status?.lastSyncCount || 0),
        });
      }
      previousDeviceSnapshot = deviceSnapshot;
    }
    authFailureRaised = false;
  } catch (error) {
    if (error.response?.status === 401 && !authFailureRaised) {
      authFailureRaised = true;
      window.dispatchEvent(new Event('ams:auth-required'));
    } else if (!error.response || error.response.status >= 500) {
      console.warn('[AMS Polling] Refresh failed:', error.message);
    }
  } finally {
    pollBusy = false;
  }
}

function ensureDesktopEventBridge() {
  if (desktopBridgeReady || !window.amsDesktop?.onEvent) return;
  desktopBridgeReady = true;

  window.amsDesktop.onEvent((payload) => {
    if (!payload?.event) return;
    emitDesktopEvent(payload.event, payload.data);
  });

  window.amsDesktop.getDeviceStatuses?.().then((statuses) => {
    for (const [deviceId, state] of Object.entries(statuses || {})) {
      emitDesktopEvent('device:status', {
        deviceId: Number(deviceId),
        deviceName: state?.deviceName || null,
        status: state?.status || 'disconnected',
        error: state?.lastError || null,
      });
    }
  }).catch(() => {});
}

export function connectSocket() {
  if (isDesktopRuntime()) {
    if (!socket) socket = createDesktopSocket();
    socket.connect();
    ensureDesktopEventBridge();
    return socket;
  }

  if (!socket) socket = createHostedSocket();
  socket.connect();
  return socket;
}

export function getSocket() {
  return socket;
}

export function disconnectSocket() {
  if (!socket) return;
  socket.disconnect();

  if (isDesktopRuntime()) {
    desktopHandlers.clear();
    window.amsDesktop?.clearEventListener?.();
    desktopBridgeReady = false;
  } else {
    browserHandlers.clear();
  }
  socket = null;
}

export default { connectSocket, getSocket, disconnectSocket };
