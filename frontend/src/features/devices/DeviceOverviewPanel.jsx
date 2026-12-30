import { useEffect, useState } from 'react';
import api from '../../services/api';
import Badge from '../../components/ui/Badge';
import Button from '../../components/ui/Button';
import EmptyState from '../../components/ui/EmptyState';
import { LoadingScreen } from '../../components/ui/Spinner';
import SpotlightCard from '../../components/effects/SpotlightCard';

function displayValue(value) {
  if (value === null || value === undefined || value === '') return 'Not reported by device';
  if (value instanceof Date) return value.toLocaleString();
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

export default function DeviceOverviewPanel({ device, onError, embedded = false, pullInProgress = false }) {
  const [info, setInfo] = useState(null);
  const [loading, setLoading] = useState(false);

  async function loadInfo() {
    if (pullInProgress) return;
    if (!device?.id || !device?.is_online) {
      setInfo(null);
      return;
    }
    setLoading(true);
    try {
      const res = await api.get(`/devices/${device.id}/info`);
      setInfo(res.data.device || res.data.info || null);
    } catch (err) {
      onError?.(err.response?.data?.error || 'Unable to read device information');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadInfo();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [device?.id, device?.is_online, pullInProgress]);

  if (!device) return null;

  if (pullInProgress) {
    return (
      <section className={embedded ? 'overflow-hidden' : 'card overflow-hidden'}>
        <div className="card-header">
          <div>
            <h3 className="card-title">Device Overview</h3>
            <p className="card-subtitle">{device.name} · {device.ip_address}:{device.port}</p>
          </div>
          <Badge variant="yellow" dot>Pulling logs...</Badge>
        </div>
        <p className="p-5 text-sm text-slate-600">
          AMS has temporarily paused the normal K40 session to read attendance history.
          The managed connection will be restored when the pull finishes.
        </p>
      </section>
    );
  }

  if (!device.is_online) {
    return (
      <section className={embedded ? 'overflow-hidden' : 'card overflow-hidden'}>
        <div className="card-header">
          <div>
            <h3 className="card-title">Device Overview</h3>
            <p className="card-subtitle">{device.name} · {device.ip_address}:{device.port}</p>
          </div>
          <Badge variant="gray">{device.connection_transport === 'adms-push' ? 'Waiting for ADMS' : 'Offline'}</Badge>
        </div>
        <EmptyState
          title={device.connection_transport === 'adms-push' ? 'Waiting for the K40 to contact AMS' : 'Connect the device to read live information'}
          message={device.connection_transport === 'adms-push'
            ? 'The hosted receiver is ready. Configure ADMS on the terminal to send attendance directly to AMS. Your desktop does not need to stay running.'
            : 'Connectivity testing is non-destructive and does not import attendance.'}
        />
      </section>
    );
  }

  return (
    <section className={embedded ? 'overflow-hidden' : 'card overflow-hidden'}>
      <div className="card-header">
        <div>
          <div className="flex items-center gap-2">
            <h3 className="card-title">Device Overview</h3>
            <Badge variant="green" dot>{device.connection_transport === 'adms-push' ? 'ADMS reporting' : 'Connected'}</Badge>
          </div>
          <p className="card-subtitle">{device.name} · {device.ip_address}:{device.port}</p>
        </div>
        <Button variant="secondary" size="sm" onClick={loadInfo} loading={loading}>Refresh device info</Button>
      </div>

      {loading && !info ? <LoadingScreen message="Reading device information..." /> : (
        <div className="p-5">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            {[
              ['Network Endpoint', [device.ip_address, Number(device.port || 4370)].join(':')],
              ['Connection Status', device.connection_transport === 'adms-push' ? 'Connected by device upload' : info?.connection?.status || 'Connected'],
              ['Connection Type', device.connection_transport === 'adms-push' ? 'ADMS push (device initiated)' : info?.transport === 'bridge' ? 'Office Bridge' : 'Direct TCP'],
              ['Bridge Status', device.connection_transport === 'adms-push' ? 'Not required' : info?.transport === 'bridge' ? (info?.bridge?.connected ? 'Connected' : 'Offline') : 'Not required'],
              ['Bridge Machine', device.connection_transport === 'adms-push' ? null : (info?.bridge?.bridge?.machine_name || info?.bridge?.bridge?.machineName)],
              ['Bridge Protocol', device.connection_transport === 'adms-push' ? null : info?.bridge?.bridge?.protocol_version],
              ['Configured Model', device.model],
              ['Device Name', info?.device_name],
              ['Serial Number', device.device_serial || info?.serial_number || info?.capacity?.serialNumber || info?.capacity?.serial_number],
              ['ADMS Attendance Uploads', device.connection_transport === 'adms-push' ? Number(device.adms_last_event_count || 0) : null],
              ['Last ADMS Heartbeat', device.connection_transport === 'adms-push' ? device.adms_last_seen_at : null],
              ['Firmware / Version', info?.version],
              ['Platform', info?.platform],
              ['Operating System', info?.os],
              ['Vendor', info?.vendor],
              ['MAC Address', info?.mac_address],
              ['Attendance Records', info?.attendance_size ?? info?.capacity?.logCounts ?? info?.capacity?.logCount],
              ['Last Connection Error', info?.connection?.lastError],
            ].map(([label, value]) => (
              <SpotlightCard key={label} className="rounded-2xl border border-slate-200 bg-slate-50/60 p-4 min-w-0">
                <p className="text-[11px] uppercase tracking-wide font-semibold text-slate-400">{label}</p>
                <p className="mt-1 text-sm font-semibold text-slate-800 break-words">{displayValue(value)}</p>
              </SpotlightCard>
            ))}
          </div>

          {device.connection_transport !== 'adms-push' && info?.bridge?.last_seen_at && (
            <div className="mt-4 rounded-2xl border border-gray-200 bg-white p-4">
              <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide">Office bridge last seen</p>
              <p className="text-sm font-medium text-gray-800 mt-1">{new Date(info.bridge.last_seen_at).toLocaleString()}</p>
            </div>
          )}
          <div className="mt-4 rounded-2xl border border-gray-200 bg-white p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide">Device clock</p>
                <p className="text-sm font-medium text-gray-800 mt-1">{info?.device_time ? new Date(info.device_time).toLocaleString() : '—'}</p>
              </div>
              <div className="text-right">
                <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide">{device.connection_transport === 'adms-push' ? 'Last ADMS upload' : 'Last heartbeat'}</p>
                <p className="text-sm font-medium text-gray-800 mt-1">{device.connection_transport === 'adms-push'
                  ? (device.adms_last_seen_at ? new Date(device.adms_last_seen_at).toLocaleString() : '—')
                  : (info?.connection?.lastPingAt ? new Date(info.connection.lastPingAt).toLocaleString() : '—')}</p>
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
