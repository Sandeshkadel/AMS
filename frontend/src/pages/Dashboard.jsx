import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import api from '../services/api';
import { useAutoRefresh } from '../hooks/useAutoRefresh';
import { getSocket } from '../services/socket';
import { useDateSystem } from '../context/DateSystemContext';
import { todayLocal, toDateStrLocal } from '../utils/date';
import { adToBs, bsToAd } from '../utils/bikramSambat';
import BsDatePicker from '../components/ui/BsDatePicker';
import Alert from '../components/ui/Alert';
import Badge from '../components/ui/Badge';
import Button from '../components/ui/Button';
import Card from '../components/ui/Card';
import PageHeader from '../components/ui/PageHeader';
import Section from '../components/ui/Section';
import StatCard from '../components/ui/StatCard';
import { LoadingScreen } from '../components/ui/Spinner';

function lastNDays(n) {
  return Array.from({ length: n }, (_, i) => {
    const date = new Date();
    date.setDate(date.getDate() - (n - 1 - i));
    return toDateStrLocal(date);
  });
}

const PRESENT_STATUSES = new Set([
  'present',
  'partial',
  'half_day',
  'official_duty',
  'work_from_home',
  'training',
  'business_trip',
]);

export default function Dashboard() {
  const [stats, setStats] = useState(null);
  const [summary, setSummary] = useState([]);
  const [recentRecords, setRecentRecords] = useState([]);
  const [trend, setTrend] = useState([]);
  const [dayInfo, setDayInfo] = useState({ is_weekend: false, is_holiday: false });
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadWarning, setLoadWarning] = useState('');
  const [date, setDate] = useState(todayLocal());
  const [deviceInfo, setDeviceInfo] = useState({
    status: 'offline',
    lastSyncAt: null,
    lastSyncCount: 0,
    deviceName: null,
  });
  const [settings, setSettings] = useState(null);
  const [liveFeed, setLiveFeed] = useState([]);
  const { isBs, fmtDate, fmtDateShort } = useDateSystem();
  const feedRef = useRef(null);

  const loadDashboardData = useCallback(async () => {
    setRefreshing(true);
    try {
      const results = await Promise.allSettled([
        api.get('/attendance/stats', { params: { date } }),
        api.get('/attendance/summary', { params: { date } }),
        api.get('/attendance', { params: { date } }),
        api.get('/settings'),
        Promise.all(lastNDays(7).map((day) => api.get('/attendance/stats', { params: { date: day } }))),
        api.get('/devices'),
      ]);

      const [statsRes, summaryRes, recordsRes, settingsRes, trendRes, devicesRes] = results;
      const resources = [
        ['attendance stats', statsRes],
        ['attendance summary', summaryRes],
        ['attendance records', recordsRes],
        ['settings', settingsRes],
        ['attendance trend', trendRes],
        ['device status', devicesRes],
      ];

      const failed = resources.filter(([, result]) => result.status === 'rejected');
      failed.forEach(([resource, result]) => {
        console.error(`[Dashboard] Failed to load ${resource}:`, result.reason);
      });
      setLoadWarning(
        failed.length > 0
          ? `${failed.length} dashboard source${failed.length === 1 ? '' : 's'} could not be refreshed. Existing data is kept where available.`
          : ''
      );

      if (statsRes.status === 'fulfilled') {
        const data = statsRes.value?.data;
        setStats(data && typeof data === 'object' && !Array.isArray(data) ? data : null);
      }

      if (summaryRes.status === 'fulfilled') {
        const data = summaryRes.value?.data && typeof summaryRes.value.data === 'object'
          ? summaryRes.value.data
          : {};
        setSummary(Array.isArray(data.summary) ? data.summary : []);
        setDayInfo({
          is_weekend: !!data.is_weekend,
          is_holiday: !!data.is_holiday,
        });
      }

      if (recordsRes.status === 'fulfilled') {
        setRecentRecords(Array.isArray(recordsRes.value?.data?.records) ? recordsRes.value.data.records : []);
      }

      if (settingsRes.status === 'fulfilled') {
        const data = settingsRes.value?.data?.settings;
        setSettings(data && typeof data === 'object' && !Array.isArray(data) ? data : null);
      }

      if (trendRes.status === 'fulfilled') {
        const days = lastNDays(7);
        setTrend(days.map((day, index) => {
          const responseData = trendRes.value?.[index]?.data;
          const data = responseData && typeof responseData === 'object' ? responseData : {};
          return {
            day: new Date(day + 'T00:00:00').toLocaleDateString('en-US', { weekday: 'short' }),
            date: day,
            Present: data.presentCount || 0,
            Absent: (data.is_weekend || data.is_holiday) ? 0 : (data.absentCount || 0),
          };
        }));
      }

      if (devicesRes.status === 'fulfilled') {
        const devices = Array.isArray(devicesRes.value?.data?.devices) ? devicesRes.value.data.devices : [];
        const device = devices.find((item) => item.is_online) || devices[0];
        setDeviceInfo(device ? {
          status: device.sync_status?.status && device.sync_status.status !== 'inactive'
            ? device.sync_status.status
            : device.connection_status || (device.is_online ? 'connected' : 'offline'),
          lastSyncAt: device.sync_status?.lastSyncAt || device.last_sync_at || null,
          lastSyncCount: device.sync_status?.lastSyncCount || 0,
          deviceName: device.name,
        } : {
          status: 'offline',
          lastSyncAt: null,
          lastSyncCount: 0,
          deviceName: null,
        });
      }
    } catch (error) {
      console.error(error);
      setLoadWarning('Dashboard data could not be refreshed.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [date]);

  useEffect(() => {
    loadDashboardData();
  }, [loadDashboardData]);

  useAutoRefresh(loadDashboardData, 60000);

  useEffect(() => {
    const socket = getSocket();
    if (!socket) return undefined;

    function onAttendanceNew(data) {
      const { record } = data;
      if (!record) return;

      const recordDate = record.check_time
        ? toDateStrLocal(new Date(record.check_time))
        : null;

      if (recordDate === date) {
        setRecentRecords((previous) => {
          if (previous.some((item) => item.id === record.id)) return previous;
          return [record, ...previous].slice(0, 100);
        });
      }

      setLiveFeed((previous) => {
        const item = {
          id: String(record.id) + '-' + String(Date.now()),
          emp_name: record.emp_name,
          emp_code: record.emp_code,
          check_type: record.check_type,
          check_time: record.check_time,
          source: record.source,
          device_name: data.deviceInfo?.name || null,
        };
        return [item, ...previous].slice(0, 50);
      });

      if (recordDate === date) loadDashboardData();
    }

    function onDeviceStatus(data) {
      setDeviceInfo({
        status: data.status,
        lastSyncAt: data.lastSyncAt,
        lastSyncCount: data.lastSyncCount || 0,
        deviceName: data.deviceName,
      });

      if (data.status === 'offline' || data.status === 'disconnected') {
        window.setTimeout(() => loadDashboardData(), 1000);
      }
    }

    socket.on('attendance:new', onAttendanceNew);
    socket.on('device:status', onDeviceStatus);

    return () => {
      socket.off('attendance:new', onAttendanceNew);
      socket.off('device:status', onDeviceStatus);
    };
  }, [date, loadDashboardData]);

  useEffect(() => {
    if (feedRef.current) feedRef.current.scrollTop = 0;
  }, [liveFeed]);

  function formatTime(value) {
    if (!value) return '—';
    return new Date(value).toLocaleTimeString('en-US', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });
  }

  function formatDateTime(value) {
    if (!value) return '—';
    return new Date(value).toLocaleTimeString('en-US', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: true,
    });
  }

  function getDeviceStatus() {
    const status = deviceInfo.status;
    if (status === 'realtime' || status === 'connected') {
      return { variant: 'green', label: 'Connected' };
    }
    if (status === 'syncing' || status === 'polling') {
      return { variant: 'blue', label: status === 'syncing' ? 'Syncing' : 'Watching' };
    }
    if (status === 'connecting') return { variant: 'yellow', label: 'Connecting' };
    if (status === 'error') return { variant: 'red', label: 'Error' };
    return { variant: 'gray', label: 'Offline' };
  }

  if (loading) return <LoadingScreen message="Loading dashboard..." />;

  const deviceStatus = getDeviceStatus();
  const isNonWorking = dayInfo.is_weekend || dayInfo.is_holiday;
  const presentList = summary.filter((row) => PRESENT_STATUSES.has(row.status));
  const absentList = summary.filter((row) => row.status === 'absent' || row.status === 'leave');
  const lateList = summary.filter((row) => row.is_late);
  const presentCount = stats?.presentCount ?? presentList.length;
  const totalEmployees = stats?.totalEmployees ?? summary.length;
  const absentCount = stats?.absentCount ?? absentList.length;
  const lateCount = stats?.lateCount ?? lateList.length;
  const attendanceRate = totalEmployees > 0
    ? Math.round((presentCount / totalEmployees) * 100)
    : 0;
  const checkedInNow = presentList.filter(
    (row) => row.first_check_in && !row.last_check_out
  ).length;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow={settings?.company_name || undefined}
        title="Dashboard"
        subtitle={fmtDate(date)}
        actions={
          <>
            {isBs ? (
              <BsDatePicker
                value={date ? adToBs(date) : ''}
                onChange={(bs) => setDate(bsToAd(bs))}
                className="!w-auto"
              />
            ) : (
              <input
                type="date"
                value={date}
                onChange={(event) => setDate(event.target.value)}
                className="input !w-auto"
                aria-label="Dashboard date"
              />
            )}
            <Button variant="secondary" onClick={loadDashboardData} loading={refreshing}>
              Refresh
            </Button>
          </>
        }
      />

      {loadWarning && (
        <Alert
          variant="warning"
          title="Some dashboard data is unavailable"
          actions={<Button variant="ghost" size="sm" onClick={loadDashboardData}>Retry</Button>}
        >
          {loadWarning}
        </Alert>
      )}

      {isNonWorking && (
        <Alert variant="info" title={dayInfo.is_holiday ? 'Holiday' : 'Weekend'}>
          No attendance is expected for this date. Punches are still shown if records exist.
        </Alert>
      )}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard
          label="Present"
          value={presentCount}
          sub={totalEmployees > 0 ? `${attendanceRate}% of ${totalEmployees} staff` : 'No staff configured'}
          accent="green"
        />
        <StatCard
          label="Absent"
          value={isNonWorking ? '—' : absentCount}
          sub={isNonWorking ? 'Non-working day' : 'Needs review today'}
          accent="red"
        />
        <StatCard
          label="Late"
          value={lateCount}
          sub="Past configured threshold"
          accent="amber"
        />
        <StatCard
          label="Checked in now"
          value={checkedInNow}
          sub="Checked in without check-out"
          accent="blue"
        />
      </div>

      <Card>
        <div className="grid gap-5 lg:grid-cols-[1fr_auto] lg:items-center">
          <div className="grid gap-4 sm:grid-cols-3">
            <div>
              <p className="text-xs font-medium text-slate-500">Standard shift</p>
              <p className="mt-1 text-sm font-semibold text-slate-900">
                {settings?.shift_start || '09:00'} – {settings?.shift_end || '17:00'}
              </p>
            </div>
            <div>
              <p className="text-xs font-medium text-slate-500">Late threshold</p>
              <p className="mt-1 text-sm font-semibold text-slate-900">
                {settings?.late_threshold_minutes ?? 15} minutes
              </p>
            </div>
            <div>
              <p className="text-xs font-medium text-slate-500">Full day</p>
              <p className="mt-1 text-sm font-semibold text-slate-900">
                {settings?.working_hours_full_day || 8} hours
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 lg:justify-end">
            <span className="text-xs text-slate-500">Device</span>
            <Badge variant={deviceStatus.variant}>{deviceStatus.label}</Badge>
            {deviceInfo.deviceName && (
              <span className="text-xs font-medium text-slate-700">{deviceInfo.deviceName}</span>
            )}
            {deviceInfo.lastSyncAt && (
              <span className="text-xs text-slate-400">
                Last sync {formatDateTime(deviceInfo.lastSyncAt)}
              </span>
            )}
          </div>
        </div>
      </Card>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(320px,1fr)]">
        <Card
          title="7-day attendance trend"
          subtitle="Present and absent counts. Weekends and holidays are excluded from absence."
          bodyClassName="p-4"
        >
          <div className="h-72">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={trend} margin={{ top: 10, right: 10, bottom: 0, left: -20 }}>
                <defs>
                  <linearGradient id="dashboardPresent" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#10b981" stopOpacity={0.22} />
                    <stop offset="95%" stopColor="#10b981" stopOpacity={0} />
                  </linearGradient>
                  <linearGradient id="dashboardAbsent" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#f87171" stopOpacity={0.18} />
                    <stop offset="95%" stopColor="#f87171" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                <XAxis dataKey="day" tick={{ fontSize: 12, fill: '#64748b' }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fontSize: 12, fill: '#64748b' }} axisLine={false} tickLine={false} allowDecimals={false} />
                <Tooltip
                  contentStyle={{ borderRadius: 10, border: '1px solid #e2e8f0', fontSize: 12 }}
                  labelFormatter={(_, points) => {
                    const pointDate = points?.[0]?.payload?.date;
                    return pointDate ? fmtDateShort(pointDate) : '';
                  }}
                />
                <Area type="monotone" dataKey="Present" stroke="#059669" strokeWidth={2} fill="url(#dashboardPresent)" />
                <Area type="monotone" dataKey="Absent" stroke="#ef4444" strokeWidth={2} fill="url(#dashboardAbsent)" />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </Card>

        <Card title="Needs attention" subtitle="Exceptions worth reviewing for the selected day">
          <div className="space-y-4">
            <div className="flex items-center justify-between rounded-xl border border-slate-200 px-4 py-3">
              <div>
                <p className="text-sm font-medium text-slate-900">Late arrivals</p>
                <p className="mt-0.5 text-xs text-slate-500">Past configured threshold</p>
              </div>
              <Badge variant={lateCount > 0 ? 'yellow' : 'green'}>{lateCount}</Badge>
            </div>

            <div className="flex items-center justify-between rounded-xl border border-slate-200 px-4 py-3">
              <div>
                <p className="text-sm font-medium text-slate-900">Absent employees</p>
                <p className="mt-0.5 text-xs text-slate-500">
                  {isNonWorking ? 'Not applicable today' : 'No qualifying attendance'}
                </p>
              </div>
              <Badge variant={!isNonWorking && absentCount > 0 ? 'red' : 'gray'}>
                {isNonWorking ? '—' : absentCount}
              </Badge>
            </div>

            <div className="flex items-center justify-between rounded-xl border border-slate-200 px-4 py-3">
              <div>
                <p className="text-sm font-medium text-slate-900">Device connection</p>
                <p className="mt-0.5 text-xs text-slate-500">
                  {deviceInfo.deviceName || 'No device selected'}
                </p>
              </div>
              <Badge variant={deviceStatus.variant}>{deviceStatus.label}</Badge>
            </div>
          </div>
        </Card>
      </div>

      <div className="grid gap-6 xl:grid-cols-2">
        <Card
          title="Live activity"
          subtitle="New scans received while this dashboard is open"
          actions={liveFeed.length > 0 ? <Badge variant="purple">Live</Badge> : null}
          bodyClassName="p-0"
        >
          <div ref={feedRef} className="max-h-80 overflow-y-auto">
            {liveFeed.length === 0 ? (
              <div className="empty">Waiting for live scans…</div>
            ) : (
              <div className="divide-y divide-slate-100">
                {liveFeed.map((item) => (
                  <div key={item.id} className="flex items-center gap-3 px-5 py-3">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-slate-100 text-xs font-semibold text-slate-700">
                      {(item.emp_name || '?')[0]}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-slate-900">{item.emp_name}</p>
                      <p className="mt-0.5 text-xs text-slate-500">
                        {item.emp_code}{item.device_name ? ` · ${item.device_name}` : ''}
                      </p>
                    </div>
                    <div className="text-right">
                      <Badge variant={item.check_type === 'check_in' ? 'green' : 'blue'}>
                        {item.check_type === 'check_in' ? 'In' : 'Out'}
                      </Badge>
                      <p className="mt-1 text-xs text-slate-500">{formatTime(item.check_time)}</p>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </Card>

        <Card
          title="Recent records"
          subtitle={recentRecords.length > 0
            ? `Latest ${Math.min(recentRecords.length, 10)} of ${recentRecords.length} records`
            : 'No attendance records for this date'}
          bodyClassName="p-0"
        >
          {recentRecords.length === 0 ? (
            <div className="empty">No punch records for the selected date.</div>
          ) : (
            <div className="table-wrap max-h-80">
              <table className="table">
                <thead>
                  <tr>
                    <th className="th">Employee</th>
                    <th className="th">Type</th>
                    <th className="th">Time</th>
                  </tr>
                </thead>
                <tbody>
                  {recentRecords.slice(0, 10).map((record) => (
                    <tr key={record.id} className="tr-hover">
                      <td className="td">
                        <p className="text-sm font-medium text-slate-900">{record.emp_name}</p>
                        <p className="text-xs text-slate-500">{record.emp_code}</p>
                      </td>
                      <td className="td">
                        <Badge variant={record.check_type === 'check_in' ? 'green' : 'blue'}>
                          {record.check_type === 'check_in'
                            ? (record.is_overtime ? 'Overtime in' : 'Check in')
                            : (record.is_overtime ? 'Overtime out' : 'Check out')}
                        </Badge>
                      </td>
                      <td className="td font-mono text-xs text-slate-600">
                        {formatTime(record.check_time)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>

      <Section
        title="People today"
        description="Operational detail for the selected day. These tables use the same attendance calculation as Records."
      >
        <div className="grid gap-6 xl:grid-cols-2">
          <Card
            title={`Present (${presentList.length})`}
            subtitle="Employees with present-like attendance or approved working status"
            bodyClassName="p-0"
          >
            {presentList.length === 0 ? (
              <div className="empty">No one is present yet.</div>
            ) : (
              <div className="table-wrap max-h-96">
                <table className="table">
                  <thead>
                    <tr>
                      <th className="th">Employee</th>
                      <th className="th">In</th>
                      <th className="th">Out</th>
                      <th className="th">Hours</th>
                      <th className="th">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {presentList.map((row) => (
                      <tr key={row.employee_id} className="tr-hover">
                        <td className="td">
                          <p className="text-sm font-medium text-slate-900">{row.emp_name}</p>
                          <p className="text-xs text-slate-500">
                            {row.emp_code}{row.department_name ? ` · ${row.department_name}` : ''}
                          </p>
                        </td>
                        <td className="td font-mono text-xs text-slate-700">{formatTime(row.first_check_in)}</td>
                        <td className="td font-mono text-xs text-slate-700">{formatTime(row.last_check_out)}</td>
                        <td className="td text-xs font-medium text-slate-700">
                          {row.working_hours ? `${row.working_hours}h` : '—'}
                        </td>
                        <td className="td">
                          <Badge variant={row.is_late ? 'yellow' : row.status === 'half_day' ? 'orange' : 'green'}>
                            {row.is_late ? 'Late' : row.status === 'half_day' ? 'Half day' : 'On time'}
                          </Badge>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <Card
            title={`Absent (${isNonWorking ? 0 : absentList.length})`}
            subtitle={isNonWorking ? 'No attendance expected on this date' : 'Employees with no qualifying attendance'}
            bodyClassName="p-0"
          >
            {isNonWorking ? (
              <div className="empty">No absence review required on a non-working day.</div>
            ) : absentList.length === 0 ? (
              <div className="empty">
                {totalEmployees === 0 ? 'No employee data available.' : 'Everyone is accounted for.'}
              </div>
            ) : (
              <div className="table-wrap max-h-96">
                <table className="table">
                  <thead>
                    <tr>
                      <th className="th">Employee</th>
                      <th className="th">Department</th>
                      <th className="th">Designation</th>
                    </tr>
                  </thead>
                  <tbody>
                    {absentList.map((row) => (
                      <tr key={row.employee_id} className="tr-hover">
                        <td className="td">
                          <p className="text-sm font-medium text-slate-900">{row.emp_name}</p>
                          <p className="text-xs text-slate-500">{row.emp_code}</p>
                        </td>
                        <td className="td text-xs text-slate-600">{row.department_name || '—'}</td>
                        <td className="td text-xs text-slate-600">{row.designation || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>
      </Section>
    </div>
  );
}
