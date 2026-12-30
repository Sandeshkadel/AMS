import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useDateSystem } from '../../context/DateSystemContext';
import { useAuth } from '../../context/AuthContext';
import { getSocket } from '../../services/socket';
import api from '../../services/api';
import StatusPulse from '../ui/StatusPulse';

const TITLES = {
  '/': 'Dashboard',
  '/employees': 'Employees',
  '/departments': 'Departments',
  '/attendance': 'Records',
  '/punctuality': 'Punctuality',
  '/monthly-summary': 'Monthly Summary',
  '/holidays': 'Holidays',
  '/leaves': 'Leave',
  '/devices': 'Devices',
  '/settings': 'Settings',
};

export default function Topbar({ onToggleSidebar }) {
  const { fmtDate, dateSystem, setDisplayCalendar } = useDateSystem();
  const { user, logout } = useAuth();
  const location = useLocation();
  const [devices, setDevices] = useState({});
  const [bridgeStatus, setBridgeStatus] = useState(null);

  useEffect(() => {
    let mounted = true;
    api.get('/devices/bridge/status').then(({ data }) => {
      if (mounted) setBridgeStatus(data || null);
    }).catch(() => {});
    return () => { mounted = false; };
  }, [location.pathname]);

  useEffect(() => {
    let mounted = true;
    const socket = getSocket();
    api.get('/devices').then(({ data }) => {
      if (!mounted) return;
      setDevices((previous) => {
        const deviceList = Array.isArray(data?.devices) ? data.devices : [];
        const initial = Object.fromEntries(deviceList.map((d) => [
          d.id, d.connection_status || (d.is_online ? 'connected' : 'disconnected'),
        ]));
        // Prefer newer live status events received while the GET was pending.
        return { ...initial, ...previous };
      });
    }).catch(() => { /* Status widget degrades to live events. */ });

    const handler = (payload) => {
      if (!payload?.deviceId) return;
      setDevices((previous) => ({
        ...previous,
        [payload.deviceId]: payload.status || 'disconnected',
      }));
    };

    socket?.on('device:status', handler);
    return () => {
      mounted = false;
      socket?.off('device:status', handler);
    };
  }, []);

  const statuses = Object.values(devices);
  const online = statuses.filter((status) =>
    ['realtime', 'connected', 'polling', 'syncing'].includes(status)
  ).length;
  const total = statuses.length;
  const title = TITLES[location.pathname] || 'AMS';

  return (
    <header className="sticky top-0 z-30 flex h-16 items-center justify-between border-b border-slate-200 bg-white px-4 sm:px-6">
      <div className="flex min-w-0 items-center gap-3">
        <button
          type="button"
          onClick={onToggleSidebar}
          className="rounded-lg p-2 text-slate-600 hover:bg-slate-100 hover:text-slate-950 lg:hidden"
          aria-label="Open navigation"
        >
          <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
          </svg>
        </button>

        <div className="flex min-w-0 items-center gap-2 text-sm">
          <span className="hidden text-slate-400 sm:inline">Workspace</span>
          <span className="hidden text-slate-300 sm:inline">/</span>
          <span className="truncate font-medium text-slate-700">{title}</span>
        </div>
      </div>

      <div className="flex items-center gap-2 sm:gap-3">
        {bridgeStatus?.required && (
          <Link
            to="/devices"
            className={`hidden items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold sm:inline-flex ${
              bridgeStatus.connected
                ? 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                : 'border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100'
            }`}
            title={bridgeStatus.connected ? 'Office Bridge is connected' : 'Office Bridge is offline — live K40 sync paused'}
          >
            <span className={`h-2 w-2 rounded-full ${bridgeStatus.connected ? 'bg-emerald-500' : 'bg-amber-500'}`} />
            {bridgeStatus.connected ? 'Bridge online' : 'Bridge offline'}
          </Link>
        )}
        {total > 0 && (
          <div className="hidden items-center rounded-lg border border-slate-200 bg-white px-3 py-2 sm:flex">
            <StatusPulse
              active={online > 0}
              label={`${online}/${total} device${total !== 1 ? 's' : ''} online`}
              className="text-xs font-medium text-slate-600"
            />
          </div>
        )}

        <div role="group" aria-label="Display calendar for this browser" className="flex shrink-0 items-center rounded-lg border border-slate-200 bg-slate-50 p-0.5">
          {['AD', 'BS'].map(system => (
            <button key={system} type="button" aria-pressed={dateSystem === system}
              title={system === 'AD' ? 'English calendar (AD)' : 'Nepali calendar (BS)'}
              onClick={() => setDisplayCalendar(system)}
              className={`rounded-md px-2 py-2 text-xs font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${dateSystem === system ? 'bg-white text-blue-700 shadow-sm' : 'text-slate-500 hover:text-slate-900'}`}>
              {system}
            </button>
          ))}
        </div>
        <div className="hidden items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-500 xl:flex">
          <svg className="h-4 w-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
          </svg>
          <span className="hidden sm:inline">{fmtDate(new Date())}</span>
        </div>

        <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-2 py-1.5">
          <span className="hidden max-w-32 truncate px-1 text-xs font-medium text-slate-600 lg:inline">
            {user?.username}
          </span>
          <button
            type="button"
            onClick={logout}
            className="rounded-md px-2 py-1 text-xs font-semibold text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
          >
            Sign out
          </button>
        </div>
      </div>
    </header>
  );
}
