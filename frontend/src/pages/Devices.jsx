import { useEffect, useState, useMemo, useRef } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import api from '../services/api';
import { useDateSystem } from '../context/DateSystemContext';
import { adToBs, bsToAd } from '../utils/bikramSambat';
import BsDatePicker from '../components/ui/BsDatePicker';
import ConfirmDialog from '../components/ui/ConfirmDialog';
import { getSocket } from '../services/socket';
import { useAutoRefresh } from '../hooks/useAutoRefresh';
import Modal from '../components/ui/Modal';
import Button from '../components/ui/Button';
import PageHeader from '../components/ui/PageHeader';
import { Input } from '../components/ui/Input';
import Badge from '../components/ui/Badge';
import EmptyState from '../components/ui/EmptyState';
import { LoadingScreen } from '../components/ui/Spinner';
import { useToast } from '../context/ToastContext';
import DeviceUsersPanel from '../features/devices/DeviceUsersPanel';
import DeviceOverviewPanel from '../features/devices/DeviceOverviewPanel';
import RemoteGatewaysPanel from '../features/devices/RemoteGatewaysPanel';
import { deviceConnectionDisplay, applyDeviceStatusEvent } from '../features/devices/deviceConnectionDisplay';

const SYNC_BADGE = {
  realtime: { variant: 'green', dot: true, label: 'Real-time' },
  polling: { variant: 'blue', dot: false, label: 'Auto-sync' },
  syncing: { variant: 'yellow', dot: true, label: 'Syncing...' },
  connecting: { variant: 'yellow', dot: true, label: 'Connecting...' },
  error: { variant: 'red', dot: false, label: 'Error' },
};

export default function Devices() {
  const navigate = useNavigate();
  const { deviceId } = useParams();
  const isDetailView = !!deviceId;
  const desktopRuntime = typeof window !== 'undefined' && !!window.amsDesktop?.isDesktop;
  const [deviceAccessMode, setDeviceAccessMode] = useState(desktopRuntime ? 'checking' : 'local');
  const [devices, setDevices] = useState([]);
  const [bridgeStatus, setBridgeStatus] = useState(null);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({ name: '', ip_address: '192.168.1.201', port: '4370', model: 'ZKTeco K40 Pro', device_serial: '', location: '' });
  const [activeDevice, setActiveDevice] = useState(null);
  const [connecting, setConnecting] = useState(false);
  const [pulling, setPulling] = useState(false);
  const [deviceOperation, setDeviceOperation] = useState(null);
  const [deviceLogs, setDeviceLogs] = useState([]);
  const [logSummary, setLogSummary] = useState(null);
  const [empSummary, setEmpSummary] = useState([]);
  const [syncResult, setSyncResult] = useState(null);
  const [pullTimings, setPullTimings] = useState(null);
  const [liveFeed, setLiveFeed] = useState([]);
  const [sortField, setSortField] = useState('checkTime');
  const [sortDir, setSortDir] = useState('desc');
  const [filterType, setFilterType] = useState('');
  const [filterDate, setFilterDate] = useState('');
  const [filterSearch, setFilterSearch] = useState('');
  const [activeTab, setActiveTab] = useState('employees');
  const [deviceSection, setDeviceSection] = useState('overview');
  const [connectionTest, setConnectionTest] = useState(null);
  const [testingConnection, setTestingConnection] = useState(false);
  const [deactivateDialog, setDeactivateDialog] = useState({ open: false, id: null, name: '' });
  const feedRef = useRef(null);
  const { isBs, fmtDateTime, fmtDateShortDisp } = useDateSystem();
  const toast = useToast();

  async function loadDevices() {
    try {
      const res = await api.get('/devices');
      const nextDevices = Array.isArray(res.data?.devices) ? res.data.devices : [];
      setDevices(nextDevices);

      if (deviceId) {
        const requested = nextDevices.find((device) => Number(device.id) === Number(deviceId)) || null;
        setActiveDevice(requested);
        setDeviceOperation(requested?.operation_status?.active ? requested.operation_status : null);
      } else {
        setActiveDevice(null);
        setDeviceOperation(null);
      }
    } catch (err) { console.error(err); }
    finally { setLoading(false); }
  }

  async function loadBridgeStatus() {
    try {
      const res = await api.get('/devices/bridge/status');
      setBridgeStatus(res.data?.bridge || null);
    } catch (err) {
      console.error('Bridge status check failed', err);
    }
  }

  useEffect(() => {
    let cancelled = false;
    let timer;

    async function initializeDeviceAccess() {
      if (desktopRuntime) {
        try {
          const status = await window.amsDesktop.gatewayStatus();
          const config = status?.config || {};
          const remoteMode = !!config.relay_url
            && config.gateway_enabled !== true
            && config.private_relay_enabled !== true;
          if (remoteMode) {
            if (!cancelled) {
              setDeviceAccessMode('remote');
              setLoading(false);
              if (deviceId) navigate('/devices', { replace: true });
            }
            return;
          }
        } catch (modeError) {
          console.error('Remote device mode check failed', modeError);
        }
      }

      if (cancelled) return;
      setDeviceAccessMode('local');
      setLoading(true);
      await Promise.all([loadDevices(), loadBridgeStatus()]);
      if (!cancelled) timer = setInterval(loadBridgeStatus, 10000);
    }

    initializeDeviceAccess();
    return () => {
      cancelled = true;
      if (timer) clearInterval(timer);
    };
  }, [desktopRuntime, deviceId, navigate]);

  useEffect(() => {
    const socket = getSocket();
    if (!socket) return;

    function onDeviceStatus(data) {
      setDevices(prev => prev.map(device => applyDeviceStatusEvent(device, data)));
      setActiveDevice(prev => applyDeviceStatusEvent(prev, data));
    }

    function onDeviceOperation(data) {
      if (!data?.deviceId) return;
      setDevices((previous) => previous.map((device) =>
        Number(device.id) === Number(data.deviceId)
          ? { ...device, operation_status: data }
          : device
      ));
      if (Number(data.deviceId) === Number(activeDevice?.id)) {
        setDeviceOperation(data.active ? data : null);
        // Restore is complete before the terminal operation event is emitted.
        // Reconcile with the authoritative managed connection state, even if a
        // realtime socket notification was dropped during the long K40 read.
        if (!data.active && data.type === 'pull-logs') void loadDevices();
      }
    }

    function onAttendanceNew(data) {
      if (data.deviceInfo) {
        setLiveFeed(prev => {
          const item = {
            id: Date.now() + '-' + Math.random().toString(36).slice(2, 6),
            enrollId: data.record.emp_code,
            employeeName: data.record.emp_name,
            checkTime: data.record.check_time,
            checkType: data.record.check_type,
            isOvertime: !!data.record.is_overtime,
            deviceId: data.deviceInfo.id || data.deviceInfo.deviceId || data.deviceId || null,
            deviceName: data.deviceInfo.name,
          };
          return [item, ...prev].slice(0, 100);
        });
      }
    }

    socket.on('device:status', onDeviceStatus);
    socket.on('device:operation', onDeviceOperation);
    socket.on('attendance:new', onAttendanceNew);
    return () => {
      socket.off('device:status', onDeviceStatus);
      socket.off('device:operation', onDeviceOperation);
      socket.off('attendance:new', onAttendanceNew);
    };
  }, [activeDevice?.id]);

  useEffect(() => {
    if (feedRef.current) feedRef.current.scrollTop = 0;
  }, [liveFeed]);

  useAutoRefresh(async () => {
    if (deviceAccessMode !== 'local') return;
    await Promise.all([loadDevices(), loadBridgeStatus()]);
  }, 60000, deviceAccessMode === 'local');

  function openCreate() {
    setEditingId(null);
    setForm({ name: '', ip_address: '192.168.1.201', port: '4370', model: 'ZKTeco K40 Pro', device_serial: '', location: '' });
    setShowForm(true); setError('');
  }

  function openEdit(d) {
    setEditingId(d.id);
    setForm({ name: d.name, ip_address: d.ip_address, port: String(d.port), model: d.model || '', device_serial: d.device_serial || '', location: d.location || '' });
    setShowForm(true); setError('');
  }

  async function handleSubmit(e) {
    e.preventDefault(); setError(''); setSaving(true);
    try {
      const payload = { ...form, device_serial: String(form.device_serial || '').trim().toUpperCase(), port: parseInt(form.port, 10) };
      if (editingId) {
        await api.put(`/devices/${editingId}`, payload);
        toast.success('Device updated.');
      } else {
        await api.post('/devices', payload);
        toast.success('Device added.');
      }
      setShowForm(false); loadDevices();
    } catch (err) { setError(err.response?.data?.error || 'Operation failed'); }
    finally { setSaving(false); }
  }


  async function testSavedConnection(device) {
    setTestingConnection(true);
    setConnectionTest({ deviceId: device.id, status: 'testing', message: 'Checking the last ADMS heartbeat...' });
    try {
      const res = await api.get(`/devices/${device.id}/adms-status`);
      const status = res.data || {};
      setConnectionTest({
        deviceId: device.id,
        status: status.connected ? 'success' : 'pending',
        message: status.connected
          ? `K40 is sending attendance directly to AMS. Last seen ${status.last_seen_at ? new Date(status.last_seen_at).toLocaleString() : 'just now'}.`
          : 'No ADMS heartbeat has arrived yet. Configure the server address and port on the K40 terminal; your desktop does not need to stay on.',
      });
      await loadDevices();
    } catch (err) {
      setConnectionTest({
        deviceId: device.id,
        status: 'error',
        message: err.response?.data?.error || 'Could not read ADMS status.',
      });
    } finally {
      setTestingConnection(false);
    }
  }

  async function testFormConnection() {
    const serial = String(form.device_serial || '').trim();
    setConnectionTest({
      deviceId: 'form',
      status: serial ? 'success' : 'error',
      message: serial
        ? 'Cloud push mode selected. Save this device, then enter the ADMS server settings shown on the K40. The hosted API cannot test a private 192.168.x.x address from the internet.'
        : 'Enter the serial number first. Find it under Menu → System Info → Device Info on the K40.',
    });
  }

  function handleDeactivate(id, name) {
    setDeactivateDialog({ open: true, id, name });
  }

  async function confirmDeactivate() {
    const id = deactivateDialog.id;
    if (!id) return;
    try {
      const result = await api.put(`/devices/${id}`, { is_active: false });
      setDeactivateDialog({ open: false, id: null, name: '' });
      toast.success('Device deactivated in AMS. Mappings, history and physical K40 users were preserved.');
      setActiveDevice((current) => current && Number(current.id) === Number(id)
        ? { ...current, ...result.data.device, is_online: false }
        : current);
      await loadDevices();
    } catch (err) { setError(err.response?.data?.error || 'Could not deactivate device'); }
  }

  async function reactivateDevice(device) {
    try {
      const result = await api.put(`/devices/${device.id}`, { is_active: true });
      setActiveDevice((current) => current && Number(current.id) === Number(device.id)
        ? { ...current, ...result.data.device }
        : current);
      toast.success('Device reactivated in AMS. Connect explicitly when ready.');
      await loadDevices();
    } catch (err) { setError(err.response?.data?.error || 'Could not reactivate device'); }
  }

  async function handleConnect(device) {
    setConnecting(true); setError('');
    try {
      const res = await api.post(`/devices/${device.id}/connect`);
      setActiveDevice((current) => current && Number(current.id) === Number(device.id)
        ? { ...current, adms_online: !!res.data?.connected, is_online: !!res.data?.connected }
        : current);
      setDeviceSection('overview');
      if (res.data?.connected) toast.success(`${device.name} is connected through ADMS push.`);
      else toast.info('AMS is ready. Configure ADMS on the K40; no desktop Bridge is needed.');
      await loadDevices();
    } catch (err) {
      setError(err.response?.data?.error || 'Could not check ADMS status.');
    } finally { setConnecting(false); }
  }

  async function handleDisconnect(device) {
    try {
      await api.post(`/devices/${device.id}/disconnect`);
      if (activeDevice?.id === device.id) {
        setActiveDevice((current) => current ? {
          ...current,
          is_online: false,
          sync_status: { ...current.sync_status, status: 'disconnected' },
        } : current);
        setDeviceLogs([]);
        setSyncResult(null);
        setPullTimings(null);
        setLogSummary(null);
        setEmpSummary([]);
      }
      toast.info(`${device.name} disconnected.`);
      loadDevices();
    } catch (err) { setError(err.response?.data?.error || 'Disconnect failed'); }
  }

  async function handlePullLogs(device) {
    setPulling(true); setDeviceLogs([]); setSyncResult(null); setPullTimings(null); setLogSummary(null); setEmpSummary([]);
    try {
      const res = await api.post(`/devices/${device.id}/pull-logs`, {}, { timeout: 300000 });
      const data = res.data && typeof res.data === 'object' ? res.data : {};
      const nextRecords = Array.isArray(data.records) ? data.records : [];
      const nextEmployeeSummary = Array.isArray(data.employeeSummary) ? data.employeeSummary : [];
      const sync = data.sync && typeof data.sync === 'object' ? data.sync : {};
      setDeviceLogs(nextRecords);
      setLogSummary(data.summary && typeof data.summary === 'object' ? data.summary : null);
      setEmpSummary(nextEmployeeSummary);
      if (data.sync) setSyncResult(sync);
      setPullTimings(data.timings && typeof data.timings === 'object' ? data.timings : null);
      setDeviceSection('activity');
      const imported = sync.imported || 0;
      const unmatched = sync.unmatched || 0;
      const unknown = sync.unknown_state || 0;
      const errors = sync.errors || 0;
      const details = [
        imported ? `${imported} saved` : null,
        unmatched ? `${unmatched} unmatched` : null,
        unknown ? `${unknown} unknown-state` : null,
        errors ? `${errors} errors` : null,
      ].filter(Boolean).join(' · ');
      const shown = nextRecords.length;
      const total = data.records_total ?? shown;
      const truncation = data.records_truncated
        ? ` · showing latest ${shown} of ${total}`
        : '';
      if (data.restore_warning) {
        setError(data.restore_warning);
        toast.warning(data.restore_warning);
      } else if (unmatched || unknown || errors || data.records_truncated) {
        toast.warning(`Pulled ${total} device logs${details ? ` · ${details}` : ''}${truncation}.`);
      } else {
        toast.success(`Pulled ${total} device log${total === 1 ? '' : 's'}${details ? ` · ${details}` : ''}.`);
      }
    } catch (err) {
      const result = err.response?.data;
      const prefix = result?.partial ? `${result.committed_device_events} device events were processed and committed before the failure. Review saved logs before retrying. ` : '';
      setError(prefix + (result?.error || 'Failed to pull logs'));
    }
    finally {
      // Keep the in-progress label until we know the final managed state.
      // Clearing pulling first can briefly flash Connect before this fetch.
      await loadDevices();
      setPulling(false);
    }
  }

  function selectDevice(device, section = 'overview') {
    setDeviceOperation(device?.operation_status?.active ? device.operation_status : null);
    setDeviceLogs([]);
    setLogSummary(null);
    setEmpSummary([]);
    setSyncResult(null);
    setPullTimings(null);
    setFilterType('');
    setFilterDate('');
    setFilterSearch('');
    setActiveTab('employees');
    setConnectionTest(null);
    setDeviceSection(section);
    navigate(`/devices/${device.id}`);
  }

  function toggleSort(field) {
    if (sortField === field) setSortDir(sortDir === 'asc' ? 'desc' : 'asc');
    else { setSortField(field); setSortDir('asc'); }
  }

  function sortIcon(field) {
    if (sortField !== field) return '\u2195';
    return sortDir === 'asc' ? '\u2191' : '\u2193';
  }

  const pullStageLabel = useMemo(() => {
    const stage = deviceOperation?.stage;
    if (!deviceOperation?.active) return null;
    if (stage === 'queued') return 'Waiting for device...';
    if (stage === 'preparing') return 'Preparing K40...';
    if (stage === 'reading') {
      const fetched = Number(deviceOperation.fetched || 0);
      const total = Number(deviceOperation.total || 0);
      return total > 0 ? `Reading logs ${fetched}/${total}` : 'Reading logs...';
    }
    if (stage === 'processing') {
      const processed = Number(deviceOperation.processed || 0);
      const total = Number(deviceOperation.total || 0);
      return total > 0 ? `Processing ${processed}/${total}` : 'Processing logs...';
    }
    if (stage === 'restoring') return 'Restoring realtime...';
    return deviceOperation.message || 'Working...';
  }, [deviceOperation]);

  const dateRange = useMemo(() => {
    if (!deviceLogs.length) return '';
    const times = deviceLogs.map(l => new Date(l.checkTime).getTime()).filter(t => !isNaN(t));
    if (!times.length) return '';
    const min = new Date(Math.min(...times));
    const max = new Date(Math.max(...times));
    return `${isBs ? fmtDateShortDisp(min) : min.toLocaleDateString()} \u2013 ${isBs ? fmtDateShortDisp(max) : max.toLocaleDateString()}`;
  }, [deviceLogs, isBs, fmtDateShortDisp]);

  const filteredLogs = deviceLogs
    .filter((l) => {
      if (filterType && l.checkType !== filterType) return false;
      if (filterDate) {
        const logDate = l.checkTime ? l.checkTime.split(' ')[0] : '';
        if (logDate !== filterDate) return false;
      }
      if (filterSearch) {
        const s = filterSearch.toLowerCase();
        const matchId = (l.enrollId || '').toLowerCase().includes(s);
        const matchName = (l.employeeName || '').toLowerCase().includes(s);
        if (!matchId && !matchName) return false;
      }
      return true;
    })
    .sort((a, b) => {
      let av, bv;
      if (sortField === 'checkTime') { av = new Date(a.checkTime).getTime(); bv = new Date(b.checkTime).getTime(); }
      else if (sortField === 'employeeName') { av = (a.employeeName || 'zzz').toLowerCase(); bv = (b.employeeName || 'zzz').toLowerCase(); }
      else { av = a[sortField] || ''; bv = b[sortField] || ''; }
      if (av < bv) return sortDir === 'asc' ? -1 : 1;
      if (av > bv) return sortDir === 'asc' ? 1 : -1;
      return 0;
    });

  const tabBtn = (t) => `${activeTab === t ? 'tab tab-active' : 'tab'}`;
  const activeSyncBadge = activeDevice?.sync_status && activeDevice.sync_status.status !== 'disconnected'
    ? SYNC_BADGE[activeDevice.sync_status.status]
    : null;
  const activeConnection = deviceConnectionDisplay(activeDevice, {
    operation: deviceOperation,
    localPulling: pulling,
  });
  const activeLiveFeed = activeDevice
    ? liveFeed.filter((item) =>
        item.deviceId != null
          ? Number(item.deviceId) === Number(activeDevice.id)
          : item.deviceName === activeDevice.name
      )
    : [];

  if (deviceAccessMode === 'checking') {
    return <LoadingScreen message="Checking office connection..." />;
  }

  if (deviceAccessMode === 'remote') {
    return (
      <div className="space-y-6">
        <PageHeader
          title="Office Devices"
          subtitle="Use the biometric devices connected to your office PC."
        />
        <RemoteGatewaysPanel />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title={isDetailView ? (activeDevice?.name || 'Biometric Device') : 'Biometric Devices'}
        subtitle={isDetailView
          ? (activeDevice
              ? `${activeDevice.ip_address}:${activeDevice.port}${activeDevice.model ? ` · ${activeDevice.model}` : ''}`
              : 'Loading device...')
          : 'Configure a K40 for direct ADMS attendance uploads. No desktop Bridge is required once the terminal is connected.'}
        actions={isDetailView ? (
          <Button variant="secondary" onClick={() => navigate('/devices')}>
            <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
            </svg>
            Back to devices
          </Button>
        ) : (
          <Button onClick={openCreate}>
            <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
            </svg>
            Add device
          </Button>
        )}
      />

      {!isDetailView && <RemoteGatewaysPanel />}

      {bridgeStatus?.required && (
        <div className={`card !p-4 flex flex-wrap items-center justify-between gap-3 ${
          bridgeStatus.connected
            ? 'border-emerald-200 bg-emerald-50/70'
            : 'border-amber-200 bg-amber-50/70'
        }`}>
          <div className="flex min-w-0 items-center gap-3">
            <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${
              bridgeStatus.connected ? 'bg-emerald-500' : 'bg-amber-500'
            }`} />
            <div className="min-w-0">
              <p className="text-sm font-semibold text-slate-900">
                Office Bridge {bridgeStatus.connected ? 'connected' : 'offline'}
              </p>
              <p className="mt-0.5 text-xs text-slate-600">
                {bridgeStatus.connected
                  ? [
                      bridgeStatus.bridge?.machine_name,
                      bridgeStatus.bridge?.app_version
                        ? `AMS Bridge ${bridgeStatus.bridge.app_version}`
                        : null,
                    ].filter(Boolean).join(' · ') || 'Local device gateway is ready.'
                  : 'Live biometric-device actions need AMS Bridge running on a PC that can reach the device.'}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {bridgeStatus.download_available && (
              <a
                href={bridgeStatus.download_url || '/downloads/AMS-Bridge-Setup.exe'}
                className="btn-secondary btn-sm"
                download
              >
                Download AMS Bridge
              </a>
            )}
            <Badge variant={bridgeStatus.connected ? 'green' : 'yellow'} dot={bridgeStatus.connected}>
              {bridgeStatus.connected ? 'Bridge online' : 'Bridge required'}
            </Badge>
          </div>
        </div>
      )}

      {error && (
        <div className="card !p-4 flex items-center gap-3 border-red-200 bg-red-50">
          <svg className="h-5 w-5 shrink-0 text-red-500" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4.5c-.77-.833-2.694-.833-3.464 0L3.34 16.5c-.77.833.192 2.5 1.732 2.5z" />
          </svg>
          <p className="flex-1 text-sm text-red-600">{error}</p>
          <Button variant="ghost" size="sm" onClick={() => setError('')}>Dismiss</Button>
        </div>
      )}

      <Modal
        open={showForm}
        title={editingId ? 'Edit Device' : 'Add New Device'}
        subtitle={editingId ? 'Update device connection settings' : 'Register a new biometric device'}
        onClose={() => setShowForm(false)}
        width="max-w-lg"
        footer={
          <>
            <Button variant="secondary" onClick={() => setShowForm(false)}>Cancel</Button>
            <Button variant="secondary" onClick={testFormConnection}>Connection setup</Button>
            <Button type="submit" form="deviceForm" loading={saving}>{editingId ? 'Update' : 'Create'}</Button>
          </>
        }
      >
        <form id="deviceForm" onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Input label="Name *" required value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} placeholder="Front Door" />
            <Input label="IP Address *" required value={form.ip_address} onChange={(event) => setForm({ ...form, ip_address: event.target.value })} className="font-mono" />
            <Input label="Port" value={form.port} onChange={(event) => setForm({ ...form, port: event.target.value })} className="font-mono" />
            <Input label="Model" value={form.model} onChange={(event) => setForm({ ...form, model: event.target.value })} />
          </div>
          {connectionTest?.deviceId === 'form' && (
            <div className={`rounded-xl border px-3 py-2 text-xs ${connectionTest.status === 'success'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
              : connectionTest.status === 'error'
                ? 'border-red-200 bg-red-50 text-red-700'
                : 'border-blue-200 bg-blue-50 text-blue-700'}`}>
              {connectionTest.message}
            </div>
          )}
          <Input label="Device serial number *" required value={form.device_serial} onChange={(event) => setForm({ ...form, device_serial: event.target.value.toUpperCase() })} className="font-mono" placeholder="Read from System Info → Device Info" />
          <p className="-mt-2 text-xs leading-5 text-slate-500">Required to pair this K40 with the cloud receiver. Find the exact serial on the terminal under Menu → System Info → Device Info.</p>
          <Input label="Location" value={form.location} onChange={(event) => setForm({ ...form, location: event.target.value })} placeholder="Main Entrance" />
        </form>
      </Modal>

      {loading ? (
        <LoadingScreen message={isDetailView ? "Loading device..." : "Loading devices..."} />
      ) : devices.length === 0 ? (
        <div className="card">
          <EmptyState
            title="No devices configured"
            message="Add the first biometric device to begin connection and attendance synchronization."
            action={!isDetailView ? <Button size="sm" onClick={openCreate}>Add device</Button> : null}
          />
        </div>
      ) : !isDetailView ? (
        <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
          {devices.map((device) => {
            const syncBadge = device.sync_status && device.sync_status.status !== 'disconnected'
              ? SYNC_BADGE[device.sync_status.status]
              : null;
            const connection = deviceConnectionDisplay(device, {
              operation: device.operation_status,
            });

            return (
              <button
                key={device.id}
                type="button"
                onClick={() => selectDevice(device)}
                className="card group flex min-h-40 flex-col justify-between p-5 text-left transition-all hover:-translate-y-0.5 hover:border-blue-200 hover:shadow-md"
              >
                <div>
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="truncate text-base font-semibold text-slate-900">{device.name}</h3>
                        {connection.state === 'pulling'
                          ? <Badge variant="yellow" dot>Pulling logs...</Badge>
                          : connection.state === 'connected'
                            ? <Badge variant="green" dot>Online</Badge>
                            : <Badge variant="gray">Waiting for ADMS</Badge>}
                      </div>
                      <p className="mt-2 font-mono text-xs text-slate-500">{device.ip_address}:{device.port} · {device.device_serial || 'Serial not set'}</p>
                      <p className="mt-1 text-xs text-slate-500">
                        {device.model || 'Unknown model'}{device.location ? ` · ${device.location}` : ''}
                      </p>
                    </div>
                    <svg className="h-5 w-5 shrink-0 text-slate-300 transition-colors group-hover:text-blue-500" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                    </svg>
                  </div>
                </div>

                <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-4">
                  {syncBadge
                    ? <Badge variant={syncBadge.variant} dot={syncBadge.dot}>{syncBadge.label}</Badge>
                    : <span className="text-[11px] text-slate-400">No active sync</span>}
                  {device.sync_status?.lastSyncAt && (
                    <span className="text-[11px] text-slate-400">
                      Last sync {new Date(device.sync_status.lastSyncAt).toLocaleTimeString()}
                    </span>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      ) : !activeDevice ? (
        <div className="card">
          <EmptyState
            title="Device not found"
            message="This biometric device no longer exists or the URL is invalid."
            action={<Button size="sm" onClick={() => navigate('/devices')}>Back to devices</Button>}
          />
        </div>
      ) : (
        <section className="card min-w-0 overflow-hidden">
            {!activeDevice ? (
              <EmptyState
                title="Select a device"
                message="Choose a device from the list to manage connection, users, and attendance activity."
              />
            ) : (
              <>
                <div className="card-header">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="card-title">{activeDevice.name}</h3>
                      {activeDevice.adms_online
                        ? <Badge variant="green" dot>ADMS online</Badge>
                        : <Badge variant="gray">Waiting for K40 push</Badge>}
                      {activeSyncBadge && (
                        <Badge variant={activeSyncBadge.variant} dot={activeSyncBadge.dot}>{activeSyncBadge.label}</Badge>
                      )}
                    </div>
                    <p className="card-subtitle">
                      <span className="font-mono">{activeDevice.device_serial || 'Serial not set'}</span>
                      {activeDevice.model ? ` · ${activeDevice.model}` : ''}
                      {activeDevice.location ? ` · ${activeDevice.location}` : ''}
                    </p>
                  </div>

                  <div className="flex max-w-2xl flex-wrap items-center justify-end gap-2">
                    {Number(activeDevice.is_active) !== 1 ? (
                      <Button variant="success" size="sm" onClick={() => reactivateDevice(activeDevice)}>
                        Reactivate
                      </Button>
                    ) : (
                      <Button variant="success" size="sm" onClick={() => testSavedConnection(activeDevice)} loading={testingConnection}>
                        {activeDevice.adms_online ? 'Refresh ADMS status' : 'Check ADMS setup'}
                      </Button>
                    )}
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => testSavedConnection(activeDevice)}
                      loading={testingConnection && connectionTest?.deviceId === activeDevice.id}
                    >
                      ADMS status
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => setDeviceSection('users')} disabled={activeConnection.state === 'pulling'}>Manage users</Button>
                    <Button variant="ghost" size="sm" onClick={() => openEdit(activeDevice)} disabled={activeConnection.state === 'pulling'}>Edit</Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="!text-red-600 hover:!bg-red-50"
                      onClick={() => handleDeactivate(activeDevice.id, activeDevice.name)}
                      disabled={activeConnection.state === 'pulling' || Number(activeDevice.is_active) !== 1}
                    >
                      Deactivate
                    </Button>
                  </div>
                </div>

                <div className="mx-4 my-4 rounded-xl border border-blue-200 bg-blue-50/70 p-4 sm:mx-5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h4 className="text-sm font-semibold text-slate-900">Direct K40 cloud connection · no desktop Bridge</h4>
                      <p className="mt-1 text-xs leading-5 text-slate-600">The terminal sends attendance punches outbound to AMS. Keep the terminal connected to the internet.</p>
                    </div>
                    <Badge variant={activeDevice.adms_online ? 'green' : 'blue'} dot={!!activeDevice.adms_online}>
                      {activeDevice.adms_online ? 'Device reporting' : 'Awaiting first push'}
                    </Badge>
                  </div>
                  <div className="mt-3 grid gap-2 text-xs sm:grid-cols-2">
                    <div className="rounded-lg bg-white p-3"><span className="block font-semibold text-slate-500">K40 menu</span><span className="mt-1 block font-mono text-slate-900">Menu → Comm. → ADMS</span></div>
                    <div className="rounded-lg bg-white p-3"><span className="block font-semibold text-slate-500">Enable Domain Name</span><span className="mt-1 block font-mono text-slate-900">ON</span></div>
                    <div className="rounded-lg bg-white p-3"><span className="block font-semibold text-slate-500">Server Address</span><span className="mt-1 block break-all font-mono text-slate-900">mih-ams-attendance.vercel.app</span></div>
                    <div className="rounded-lg bg-white p-3"><span className="block font-semibold text-slate-500">Server Port / Proxy</span><span className="mt-1 block font-mono text-slate-900">443 / OFF</span></div>
                    <div className="rounded-lg bg-white p-3"><span className="block font-semibold text-slate-500">HTTPS / SSL</span><span className="mt-1 block font-mono text-slate-900">ON (if available)</span></div>
                  </div>
                  <p className="mt-3 text-xs leading-5 text-slate-600">Save these settings on the K40 itself. The first ADMS heartbeat changes the status to online. ADMS is optional on the K40 Pro. Vercel accepts HTTPS only: enable HTTPS/SSL on the terminal if your firmware offers that setting. If the K40 only supports plain HTTP, this direct endpoint cannot receive its uploads and an HTTP-capable public ingress is needed.</p>
                </div>
                {connectionTest?.deviceId === activeDevice.id && (
                  <div className={`border-b px-5 py-3 text-sm ${connectionTest.status === 'success'
                    ? 'border-emerald-100 bg-emerald-50 text-emerald-700'
                    : connectionTest.status === 'error'
                      ? 'border-red-100 bg-red-50 text-red-700'
                      : 'border-blue-100 bg-blue-50 text-blue-700'}`}>
                    {connectionTest.message}
                  </div>
                )}

                {deviceOperation?.active && (
                  <div className="border-b border-indigo-100 bg-indigo-50 px-5 py-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="text-sm font-semibold text-indigo-900">
                          {pullStageLabel || 'Device operation in progress'}
                        </p>
                        <p className="mt-0.5 text-xs text-indigo-700">
                          {deviceOperation.message || 'AMS is communicating with the biometric terminal.'}
                        </p>
                      </div>
                      {Number(deviceOperation.total || 0) > 0 && (
                        <span className="font-mono text-xs font-semibold text-indigo-700">
                          {deviceOperation.stage === 'processing'
                            ? `${deviceOperation.processed || 0}/${deviceOperation.total}`
                            : `${deviceOperation.fetched || 0}/${deviceOperation.total}`}
                        </span>
                      )}
                    </div>
                  </div>
                )}

                <div className="border-b border-slate-100 px-4 py-3">
                  <div className="flex flex-wrap gap-1 rounded-xl bg-slate-100 p-1">
                    {[
                      ['overview', 'Overview'],
                      ['users', 'Users & mappings'],
                      ['activity', `Activity${activeLiveFeed.length ? ` (${activeLiveFeed.length})` : ''}`],
                    ].map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setDeviceSection(key)}
                        className={deviceSection === key ? 'tab tab-active' : 'tab'}
                        aria-pressed={deviceSection === key}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="min-w-0">
                  {deviceSection === 'overview' && (
                    <DeviceOverviewPanel device={activeDevice} pullInProgress={activeConnection.state === 'pulling'} onError={setError} embedded />
                  )}

                  {deviceSection === 'users' && (
                    <DeviceUsersPanel device={activeDevice} onError={setError} embedded />
                  )}

                  {deviceSection === 'activity' && (
                    <div>
                      <div className="border-b border-slate-100 px-5 py-4">
                        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                          <div>
                            <h4 className="text-sm font-semibold text-slate-900">Live activity</h4>
                            <p className="mt-1 text-xs text-slate-500">Realtime scans from {activeDevice.name} while this page is open.</p>
                          </div>
                          {activeLiveFeed.length > 0 && <Badge variant="purple">{activeLiveFeed.length} recent</Badge>}
                        </div>
                      </div>

                      {activeLiveFeed.length === 0 ? (
                        <EmptyState
                          title="No live scans yet"
                          message="New scans from the selected device will appear here automatically."
                        />
                      ) : (
                        <div ref={feedRef} className="table-wrap max-h-72 overflow-y-auto border-b border-slate-100">
                          <table className="table">
                            <thead>
                              <tr>
                                <th className="th">Employee</th>
                                <th className="th">Type</th>
                                <th className="th">Time</th>
                              </tr>
                            </thead>
                            <tbody>
                              {activeLiveFeed.map((item) => (
                                <tr key={item.id} className="tr-hover">
                                  <td className="td">
                                    <span className="text-xs font-medium text-slate-800">{item.employeeName}</span>
                                    <span className="ml-2 font-mono text-[10px] text-slate-400">{item.enrollId}</span>
                                  </td>
                                  <td className="td">
                                    <Badge variant={item.checkType === 'check_in' ? (item.isOvertime ? 'orange' : 'green') : (item.isOvertime ? 'orange' : 'blue')}>
                                      {item.checkType === 'check_in'
                                        ? (item.isOvertime ? 'Overtime In' : 'Check In')
                                        : (item.isOvertime ? 'Overtime Out' : 'Check Out')}
                                    </Badge>
                                  </td>
                                  <td className="td font-mono text-[11px] text-slate-600">{new Date(item.checkTime).toLocaleTimeString()}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}

                      <div className="border-b border-slate-100 px-5 py-4">
                        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                          <div>
                            <h4 className="text-sm font-semibold text-slate-900">Pulled device logs</h4>
                            <p className="mt-1 text-xs text-slate-500">
                              {deviceLogs.length > 0
                                ? `${deviceLogs.length} logs loaded · ${dateRange || 'date range unavailable'}`
                                : 'Pull logs explicitly when you want to read and sync attendance from the terminal.'}
                            </p>
                            {pullTimings?.total_ms != null && (
                              <p className="mt-1 text-[11px] text-slate-400">
                                Last pull: {(pullTimings.total_ms / 1000).toFixed(1)}s total
                                {' · '}K40 read {(Number(pullTimings.read_ms || 0) / 1000).toFixed(1)}s
                                {' · '}local processing {(Number(pullTimings.process_ms || 0) / 1000).toFixed(1)}s
                                {' · '}restore {(Number(pullTimings.restore_ms || 0) / 1000).toFixed(1)}s
                              </p>
                            )}
                          </div>
                          {activeConnection.state === 'pulling' ? (
                            <Button variant="secondary" size="sm" loading disabled>
                              {pullStageLabel || 'Pulling logs...'}
                            </Button>
                          ) : activeConnection.canPull ? (
                            <Button variant="secondary" size="sm" onClick={() => handlePullLogs(activeDevice)} loading={pulling}>
                              {pullStageLabel || (deviceLogs.length > 0 ? 'Re-sync logs' : 'Pull logs')}
                            </Button>
                          ) : null}
                        </div>
                      </div>

                      {deviceLogs.length === 0 ? (
                        <EmptyState
                          title="No pulled logs loaded"
                          message="Nothing is read from the physical device until you choose Pull logs."
                        />
                      ) : (
                        <>
                          <div className="grid grid-cols-2 border-b border-slate-100 sm:grid-cols-3 lg:grid-cols-6">
                            {[
                              ['Records', logSummary?.totalRecords || deviceLogs.length],
                              ['Employees', logSummary?.totalEmployees || empSummary.length],
                              ['Check-ins', logSummary?.totalCheckIns || deviceLogs.filter((log) => log.checkType === 'check_in').length],
                              ['Check-outs', logSummary?.totalCheckOuts || deviceLogs.filter((log) => log.checkType === 'check_out').length],
                              ['Date range', dateRange || '—'],
                              ['Synced', syncResult ? `${syncResult.imported} OK` : 'Not yet'],
                            ].map(([label, value]) => (
                              <div key={label} className="border-r border-t border-slate-100 px-4 py-3 last:border-r-0">
                                <p className="text-[11px] font-medium text-slate-500">{label}</p>
                                <p className="mt-1 break-words text-sm font-semibold text-slate-900">{value}</p>
                              </div>
                            ))}
                          </div>

                          {syncResult && (
                            <div className={`border-b px-5 py-3 text-sm ${syncResult.unmatched > 0
                              ? 'border-amber-100 bg-amber-50 text-amber-800'
                              : 'border-emerald-100 bg-emerald-50 text-emerald-700'}`}>
                              <div className="flex flex-wrap items-center justify-between gap-3">
                                <p>
                                  Synced {syncResult.imported} new record{syncResult.imported === 1 ? '' : 's'}.
                                  {syncResult.skipped > 0 ? ` ${syncResult.skipped} duplicate record${syncResult.skipped === 1 ? '' : 's'} skipped.` : ''}
                                  {syncResult.unmatched > 0 ? ` ${syncResult.unmatched} record${syncResult.unmatched === 1 ? '' : 's'} had no device-specific employee mapping.` : ''}
                                  {syncResult.unknown_state > 0 ? ` ${syncResult.unknown_state} record${syncResult.unknown_state === 1 ? '' : 's'} had an unknown device state and was quarantined.` : ''}
                                  {syncResult.errors > 0 ? ` ${syncResult.errors} record${syncResult.errors === 1 ? '' : 's'} failed to import and remain staged for retry.` : ''}
                                </p>
                                {syncResult.unmatched > 0 && (
                                  <Button
                                    type="button"
                                    size="xs"
                                    variant="secondary"
                                    onClick={() => setDeviceSection('users')}
                                  >
                                    Map device users
                                  </Button>
                                )}
                              </div>
                            </div>
                          )}

                          <div className="border-b border-slate-100 px-4 py-3">
                            <div className="flex w-fit flex-wrap gap-1 rounded-lg bg-slate-100 p-1">
                              <button type="button" onClick={() => setActiveTab('employees')} className={tabBtn('employees')}>
                                Employee summary ({empSummary.length})
                              </button>
                              <button type="button" onClick={() => setActiveTab('details')} className={tabBtn('details')}>
                                Detailed logs ({filteredLogs.length})
                              </button>
                            </div>
                          </div>

                          {activeTab === 'employees' && (
                            <div className="table-wrap">
                              <table className="table">
                                <thead>
                                  <tr>
                                    <th className="th">#</th>
                                    <th className="th">Enroll ID</th>
                                    <th className="th">Employee Name</th>
                                    <th className="th text-center">Total</th>
                                    <th className="th text-center">Check-ins</th>
                                    <th className="th text-center">Check-outs</th>
                                    <th className="th text-center">Active Days</th>
                                    <th className="th">First Seen</th>
                                    <th className="th">Last Seen</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {empSummary.map((employee, index) => (
                                    <tr key={employee.enrollId} className="tr-hover">
                                      <td className="td text-xs text-slate-400">{index + 1}</td>
                                      <td className="td font-mono text-xs font-semibold text-slate-700">{employee.enrollId}</td>
                                      <td className="td">
                                        <div className="flex items-center gap-2">
                                          <div className="flex h-8 w-8 items-center justify-center rounded-full bg-indigo-100 text-xs font-bold text-indigo-600">
                                            {(employee.employeeName || '?')[0].toUpperCase()}
                                          </div>
                                          <div>
                                            <p className="text-sm font-medium text-slate-800">{employee.employeeName || 'Unknown'}</p>
                                            {employee.employeeCode && <p className="text-xs text-slate-400">{employee.employeeCode}</p>}
                                          </div>
                                        </div>
                                      </td>
                                      <td className="td text-center"><span className="badge-blue">{employee.total}</span></td>
                                      <td className="td text-center"><span className="badge-green">{employee.checkIns}</span></td>
                                      <td className="td text-center"><span className="badge-orange">{employee.checkOuts}</span></td>
                                      <td className="td text-center"><span className="badge-purple">{employee.uniqueDays}</span></td>
                                      <td className="td text-xs text-slate-600">{isBs ? fmtDateShortDisp(employee.firstDate) : (employee.firstDate || '—')}</td>
                                      <td className="td text-xs text-slate-600">{isBs ? fmtDateShortDisp(employee.lastDate) : (employee.lastDate || '—')}</td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          )}

                          {activeTab === 'details' && (
                            <div>
                              <div className="flex flex-wrap items-center gap-3 border-b border-slate-100 bg-slate-50 px-5 py-3">
                                <div className="relative min-w-[180px] max-w-xs flex-1">
                                  <svg className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                                  </svg>
                                  <input
                                    type="search"
                                    value={filterSearch}
                                    onChange={(event) => setFilterSearch(event.target.value)}
                                    placeholder="Search by ID or name"
                                    className="input !py-1.5 !pl-9 !text-xs"
                                  />
                                </div>
                                {isBs ? (
                                  <BsDatePicker
                                    value={filterDate ? adToBs(filterDate) : ''}
                                    onChange={(bs) => setFilterDate(bsToAd(bs))}
                                    className="!w-32"
                                    placeholder="All dates"
                                  />
                                ) : (
                                  <input
                                    type="date"
                                    value={filterDate}
                                    onChange={(event) => setFilterDate(event.target.value)}
                                    className="input !w-auto !py-1.5 !text-xs"
                                  />
                                )}
                                <select
                                  value={filterType}
                                  onChange={(event) => setFilterType(event.target.value)}
                                  className="select !w-auto !py-1.5 !text-xs"
                                >
                                  <option value="">All types</option>
                                  <option value="check_in">Check In</option>
                                  <option value="check_out">Check Out</option>
                                </select>
                                {(filterSearch || filterDate || filterType) && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setFilterSearch('');
                                      setFilterDate('');
                                      setFilterType('');
                                    }}
                                    className="text-xs font-medium text-red-500 hover:text-red-700"
                                  >
                                    Clear
                                  </button>
                                )}
                              </div>

                              <div className="max-h-[32rem] overflow-x-auto overflow-y-auto">
                                <table className="table">
                                  <thead className="sticky top-0 z-10 bg-slate-50">
                                    <tr>
                                      <th onClick={() => toggleSort('enrollId')} className="th cursor-pointer select-none hover:bg-slate-100">
                                        ID {sortIcon('enrollId')}
                                      </th>
                                      <th onClick={() => toggleSort('employeeName')} className="th cursor-pointer select-none hover:bg-slate-100">
                                        Name {sortIcon('employeeName')}
                                      </th>
                                      <th onClick={() => toggleSort('checkTime')} className="th cursor-pointer select-none hover:bg-slate-100">
                                        Date & Time {sortIcon('checkTime')}
                                      </th>
                                      <th onClick={() => toggleSort('checkType')} className="th cursor-pointer select-none hover:bg-slate-100">
                                        Type {sortIcon('checkType')}
                                      </th>
                                      <th className="th">Verify</th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {filteredLogs.length === 0 ? (
                                      <tr><td colSpan={5}><EmptyState title="No records match filters" /></td></tr>
                                    ) : filteredLogs.map((log, index) => (
                                      <tr key={index} className="tr-hover">
                                        <td className="td font-mono text-xs font-semibold text-slate-700">{log.enrollId}</td>
                                        <td className="td text-sm text-slate-700">
                                          {log.employeeName || <span className="italic text-slate-400">Unknown</span>}
                                        </td>
                                        <td className="td whitespace-nowrap text-xs text-slate-600">
                                          {isBs ? fmtDateTime(log.checkTime) : (log.checkTimeFormatted || new Date(log.checkTime).toLocaleString())}
                                        </td>
                                        <td className="td">
                                          <Badge variant={log.checkType === 'check_in' ? 'green' : 'blue'}>{log.typeLabel || log.checkType}</Badge>
                                        </td>
                                        <td className="td text-xs text-slate-500">{log.verifyMode}</td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  )}
                </div>
              </>
            )}
        </section>
      )}

      <ConfirmDialog
        open={deactivateDialog.open}
        title={`Deactivate Device "${deactivateDialog.name}"`}
        message="This stops AMS auto-sync for the device and disconnects it. Device configuration, mappings, employee data, K40 biometric users, and attendance history remain preserved. You can reactivate later."
        confirmLabel="Deactivate Device"
        confirmColor="red"
        onConfirm={confirmDeactivate}
        onCancel={() => setDeactivateDialog({ open: false, id: null, name: '' })}
      />
    </div>
  );
}
