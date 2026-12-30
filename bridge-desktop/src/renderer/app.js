const ui = {
  views: Array.from(document.querySelectorAll('.view')),
  navButtons: Array.from(document.querySelectorAll('.nav-button')),
  setupShortcut: document.querySelector('#setupShortcut'),
  settingsForm: document.querySelector('#settingsForm'),
  serverUrl: document.querySelector('#serverUrl'),
  bridgeKey: document.querySelector('#bridgeKey'),
  keyHint: document.querySelector('#keyHint'),
  autoConnect: document.querySelector('#autoConnect'),
  startWithWindows: document.querySelector('#startWithWindows'),
  minimizeToTray: document.querySelector('#minimizeToTray'),
  statusPill: document.querySelector('#statusPill'),
  statusText: document.querySelector('#statusText'),
  heroIcon: document.querySelector('#heroIcon'),
  heroTitle: document.querySelector('#heroTitle'),
  heroMessage: document.querySelector('#heroMessage'),
  serverDisplay: document.querySelector('#serverDisplay'),
  lastActivity: document.querySelector('#lastActivity'),
  statusError: document.querySelector('#statusError'),
  connectButton: document.querySelector('#connectButton'),
  reconnectButton: document.querySelector('#reconnectButton'),
  disconnectButton: document.querySelector('#disconnectButton'),
  diagnosticForm: document.querySelector('#diagnosticForm'),
  deviceIp: document.querySelector('#deviceIp'),
  devicePort: document.querySelector('#devicePort'),
  testDeviceButton: document.querySelector('#testDeviceButton'),
  diagnosticResult: document.querySelector('#diagnosticResult'),
  logs: document.querySelector('#logs'),
  openLogsButton: document.querySelector('#openLogsButton'),
  clearLogsButton: document.querySelector('#clearLogsButton'),
  toast: document.querySelector('#toast'),
};

let toastTimer = null;

function showView(name) {
  for (const view of ui.views) {
    view.classList.toggle('active', view.id === `view-${name}`);
  }
  for (const button of ui.navButtons) {
    button.classList.toggle('active', button.dataset.view === name);
  }
}

for (const button of ui.navButtons) {
  button.addEventListener('click', () => showView(button.dataset.view));
}

ui.setupShortcut.addEventListener('click', () => showView('settings'));

function showToast(message) {
  ui.toast.textContent = message;
  ui.toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ui.toast.classList.add('hidden'), 3500);
}

function friendlyError(error) {
  return error?.message || String(error || 'Something went wrong.');
}

function timeLabel(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString();
}

function stateLabel(state) {
  switch (state) {
    case 'connected': return 'Connected';
    case 'connecting': return 'Connecting';
    case 'reconnecting': return 'Reconnecting';
    case 'authorization_error': return 'Authorization failed';
    case 'configuration_error': return 'Configuration required';
    case 'stopping': return 'Stopping';
    case 'stopped': return 'Stopped';
    default: return 'Idle';
  }
}

function stateClass(state) {
  if (state === 'connected') return 'connected';
  if (state === 'connecting') return 'connecting';
  if (state === 'reconnecting') return 'reconnecting';
  if (state === 'authorization_error' || state === 'configuration_error') return 'error';
  return 'idle';
}

function homeCopy(status) {
  switch (status?.state) {
    case 'connected':
      return {
        title: 'Bridge connected',
        message: 'This PC is ready to relay supported AMS device requests to the office network.',
      };
    case 'connecting':
      return { title: 'Connecting to AMS…', message: 'Establishing the secure bridge connection.' };
    case 'reconnecting':
      return { title: 'Reconnecting…', message: 'The bridge will recover automatically when the connection is available.' };
    case 'authorization_error':
      return { title: 'Bridge key rejected', message: 'Open Settings and check the AMS server and bridge key.' };
    case 'configuration_error':
      return { title: 'Setup required', message: 'Open Settings and configure the AMS server and bridge key.' };
    case 'stopped':
      return { title: 'Bridge stopped', message: 'AMS is still available, but live device requests cannot use this PC.' };
    default:
      return { title: 'Bridge not connected', message: 'Connect this PC to your hosted AMS to relay office device requests.' };
  }
}

function renderStatus(status) {
  const label = stateLabel(status?.state);
  const stateClassName = stateClass(status?.state);
  const copy = homeCopy(status);

  ui.statusText.textContent = label;
  ui.statusPill.className = `status-pill ${stateClassName}`;
  ui.heroIcon.className = `hero-icon ${stateClassName}`;
  ui.heroTitle.textContent = copy.title;
  ui.heroMessage.textContent = copy.message;
  ui.lastActivity.textContent = timeLabel(status?.lastActivityAt);

  if (status?.lastError) {
    ui.statusError.textContent = status.lastError;
    ui.statusError.classList.remove('hidden');
  } else {
    ui.statusError.textContent = '';
    ui.statusError.classList.add('hidden');
  }

  const busy = ['connecting', 'reconnecting', 'stopping'].includes(status?.state);
  ui.connectButton.disabled = busy || status?.connected === true;
  ui.reconnectButton.disabled = busy;
  ui.disconnectButton.disabled = status?.state === 'stopped' || status?.state === 'idle';
}

function renderLog(entry) {
  const line = document.createElement('div');
  line.className = `log-line ${entry.level || 'info'}`;
  const at = entry.at ? new Date(entry.at).toLocaleTimeString() : '';
  line.textContent = `[${at}] ${String(entry.level || 'info').toUpperCase()}  ${entry.message}`;
  ui.logs.appendChild(line);
  while (ui.logs.children.length > 200) ui.logs.firstChild.remove();
  ui.logs.scrollTop = ui.logs.scrollHeight;
}

async function loadInitialState() {
  const [settings, status, logs] = await Promise.all([
    window.amsBridge.getSettings(),
    window.amsBridge.getStatus(),
    window.amsBridge.getLogs(),
  ]);

  ui.serverUrl.value = settings.serverUrl || '';
  ui.serverDisplay.textContent = settings.serverUrl || 'Not configured';
  ui.autoConnect.checked = settings.autoConnect !== false;
  ui.startWithWindows.checked = settings.startWithWindows === true;
  ui.minimizeToTray.checked = settings.minimizeToTray !== false;

  if (settings.hasToken) {
    ui.bridgeKey.placeholder = 'Saved securely — enter only to replace';
    ui.keyHint.textContent = 'A bridge key is already saved with Windows protected storage.';
  }

  if (settings.credentialError) {
    showToast(settings.credentialError);
  }

  renderStatus(status);
  ui.logs.replaceChildren();
  logs.forEach(renderLog);

  if (!settings.serverUrl || !settings.hasToken || settings.credentialError) {
    showView('settings');
  } else {
    showView('home');
  }
}

ui.settingsForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = ui.settingsForm.querySelector('button[type="submit"]');
  button.disabled = true;

  try {
    const settings = await window.amsBridge.saveSettings({
      serverUrl: ui.serverUrl.value,
      token: ui.bridgeKey.value,
      autoConnect: ui.autoConnect.checked,
      startWithWindows: ui.startWithWindows.checked,
      minimizeToTray: ui.minimizeToTray.checked,
    });

    ui.serverDisplay.textContent = settings.serverUrl;
    ui.bridgeKey.value = '';
    ui.bridgeKey.placeholder = 'Saved securely — enter only to replace';
    ui.keyHint.textContent = 'Bridge key saved with Windows protected storage.';
    showView('home');
    showToast('Bridge settings saved.');
  } catch (error) {
    showToast(friendlyError(error));
  } finally {
    button.disabled = false;
  }
});

ui.connectButton.addEventListener('click', async () => {
  try {
    renderStatus({ state: 'connecting' });
    renderStatus(await window.amsBridge.connect());
  } catch (error) {
    showToast(friendlyError(error));
    renderStatus(await window.amsBridge.getStatus());
  }
});

ui.reconnectButton.addEventListener('click', async () => {
  try {
    renderStatus({ state: 'reconnecting' });
    renderStatus(await window.amsBridge.reconnect());
  } catch (error) {
    showToast(friendlyError(error));
    renderStatus(await window.amsBridge.getStatus());
  }
});

ui.disconnectButton.addEventListener('click', async () => {
  try {
    renderStatus(await window.amsBridge.disconnect());
  } catch (error) {
    showToast(friendlyError(error));
  }
});

ui.diagnosticForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  ui.testDeviceButton.disabled = true;
  ui.diagnosticResult.className = 'diagnostic-result muted';
  ui.diagnosticResult.textContent = 'Testing device…';

  try {
    const result = await window.amsBridge.testDevice({
      ip_address: ui.deviceIp.value,
      port: Number(ui.devicePort.value || 4370),
    });

    ui.diagnosticResult.className = 'diagnostic-result success';
    ui.diagnosticResult.textContent = [
      '✓ Device reachable',
      '✓ ZKTeco handshake successful',
      `Latency: ${result.latency_ms} ms`,
      result.device_name ? `Device: ${result.device_name}` : null,
      result.version ? `Version: ${result.version}` : null,
      result.device_time ? `Device time: ${result.device_time}` : null,
    ].filter(Boolean).join('\n');
  } catch (error) {
    ui.diagnosticResult.className = 'diagnostic-result failure';
    ui.diagnosticResult.textContent = `Device test failed:\n${friendlyError(error)}`;
  } finally {
    ui.testDeviceButton.disabled = false;
  }
});

ui.openLogsButton.addEventListener('click', () => window.amsBridge.openLogFolder());

ui.clearLogsButton.addEventListener('click', async () => {
  await window.amsBridge.clearLogs();
  ui.logs.replaceChildren();
  showToast('Local bridge logs cleared.');
});

window.amsBridge.onStatus(renderStatus);
window.amsBridge.onLog(renderLog);

loadInitialState().catch((error) => showToast(friendlyError(error)));
