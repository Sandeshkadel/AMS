// A manual full-history pull temporarily stops the managed K40 connection.
// This is an expected phase of the operation, not a request to reconnect it.
export function isDevicePulling(device, { operation = null, localPulling = false } = {}) {
  if (!device?.id) return false;
  if (localPulling) return true;
  return Boolean(
    operation?.active &&
    operation.type === 'pull-logs' &&
    Number(operation.deviceId) === Number(device.id)
  );
}

export function deviceConnectionDisplay(device, options = {}) {
  if (isDevicePulling(device, options)) {
    return {
      state: 'pulling',
      label: 'Pulling logs...',
      canConnect: false,
      canPull: false,
      canDisconnect: false,
    };
  }
  const online = !!device?.is_online;
  const admsWaiting = device?.connection_transport === 'adms-push';
  return {
    state: online ? 'connected' : (admsWaiting ? 'waiting_for_device' : 'offline'),
    label: online ? 'ADMS connected' : (admsWaiting ? 'Waiting for K40 push' : 'Offline'),
    canConnect: admsWaiting ? false : !online,
    canPull: false,
    canDisconnect: false,
  };
}

const CONNECTION_STATES = new Set(['connected','connecting','reconnecting','offline','disconnected']);
const SYNC_STATES = new Set(['realtime','polling','syncing','error','idle','inactive']);

// A sync failure can occur on an otherwise healthy socket. Conversely,
// a sync-progress message cannot establish that a socket is connected.
export function applyDeviceStatusEvent(device, event) {
  if (!device || Number(device.id) !== Number(event?.deviceId)) return device;
  const status = event.status;
  const previous = device.sync_status || {};
  if (CONNECTION_STATES.has(status)) {
    return {
      ...device,
      is_online: status === 'connected',
      connection_status: status,
      sync_status: {
        ...previous,
        status: status === 'connected' ? 'idle' : status,
        realtime: false,
        lastError: event.error || null,
      },
    };
  }
  if (!SYNC_STATES.has(status)) return device;
  return {
    ...device,
    sync_status: {
      ...previous,
      status: status === 'realtime' && !device.is_online ? 'offline' : status,
      realtime: status === 'realtime' && !!device.is_online,
      lastSyncAt: event.lastSyncAt ?? previous.lastSyncAt,
      lastSyncCount: event.lastSyncCount ?? previous.lastSyncCount ?? 0,
      lastError: event.error || null,
    },
  };
}
