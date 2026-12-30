import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../services/api';
import Alert from '../components/ui/Alert';
import Button from '../components/ui/Button';
import Card from '../components/ui/Card';
import { Input, Select } from '../components/ui/Input';
import PageHeader from '../components/ui/PageHeader';
import { LoadingScreen } from '../components/ui/Spinner';
import { useDateSystem } from '../context/DateSystemContext';
import { useToast } from '../context/ToastContext';
import RemoteAccessSettings from '../features/devices/RemoteAccessSettings';
import ChangePasswordCard from '../components/settings/ChangePasswordCard';
import DateConverter from '../features/settings/DateConverter';
import SMTPNotificationSettings from '../features/settings/SMTPNotificationSettings';
import { settingsPatch } from '../utils/editSnapshots';

const WEEKDAYS = [
  { label: 'Sun', value: 0 },
  { label: 'Mon', value: 1 },
  { label: 'Tue', value: 2 },
  { label: 'Wed', value: 3 },
  { label: 'Thu', value: 4 },
  { label: 'Fri', value: 5 },
  { label: 'Sat', value: 6 },
];

const GROUP_FALLBACKS = {
  company: {
    id: 'company',
    label: 'Organization',
    icon: 'M3 21h18M6 21V5a2 2 0 012-2h8a2 2 0 012 2v16M9 7h1m-1 4h1m4-4h1m-1 4h1M9 15h1m4 0h1',
  },
  work_schedule: {
    id: 'work_schedule',
    label: 'Work Schedule',
    icon: 'M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z',
  },
  attendance_rules: {
    id: 'attendance_rules',
    label: 'Attendance Rules',
    icon: 'M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7',
  },
  formatted_attendance: {
    id: 'formatted_attendance',
    label: 'Attendance Calculation',
    icon: 'M3 3h18v18H3zM3 9h18M9 3v18M15 3v18',
  },
  leave: {
    id: 'leave',
    label: 'Leave & Sandwich',
    icon: 'M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5',
  },
  notification: {
    id: 'notification',
    label: 'Notifications',
    icon: 'M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6 6 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9',
  },
  device: {
    id: 'device',
    label: 'Device Integration',
    icon: 'M9.75 17L9 20l-1 1h8l-1-1-.75-3M3 13h18M5 17h14',
  },
  regional: {
    id: 'regional',
    label: 'Regional',
    icon: 'M3.055 11H5a2 2 0 012 2v1a2 2 0 002 2 2 2 0 012 2v2.945M21 12a9 9 0 11-18 0',
  },
  rating: {
    id: 'rating',
    label: 'Attendance Rating',
    icon: 'M11.049 2.927l1.519 4.674a1 1 0 00.95.69h4.915l-3.976 2.888a1 1 0 00-.363 1.118l1.518 4.674-3.976-2.888a1 1 0 00-1.176 0l-3.976 2.888 1.518-4.674a1 1 0 00-.363-1.118L3.665 8.29H8.58a1 1 0 00.95-.69l1.519-4.674z',
  },
};

const GROUP_ORDER = [
  'company',
  'work_schedule',
  'attendance_rules',
  'formatted_attendance',
  'leave',
  'device',
  'notification',
  'regional',
  'rating',
];

const GROUP_DESCRIPTIONS = {
  company: 'Organization identity used throughout the AMS interface and reports.',
  work_schedule: 'Default shift timing, grace rules, working hours, weekends, and punch-session behavior.',
  attendance_rules: 'How attendance corrections, duplicate punches, rounding, and cutoff rules are interpreted.',
  formatted_attendance: 'One shared attendance calculation powers the Records timeline, daily summary, monthly totals, punctuality and Excel export.',
  leave: 'Sandwich-leave behavior that affects attendance classification and deductions.',
  device: 'Connection, polling, retry, and synchronization defaults for biometric terminals.',
  notification: 'Configure SMTP delivery and alerts when device punches need administrator correction.',
  regional: 'Timezone and calendar/date presentation used throughout the application.',
  rating: 'Thresholds used when classifying attendance quality.',
};

function stableStringify(value) {
  return JSON.stringify(
    Object.keys(value || {})
      .sort()
      .reduce((accumulator, key) => {
        accumulator[key] = value[key];
        return accumulator;
      }, {})
  );
}

export default function Settings() {
  const [settings, setSettings] = useState({});
  const [savedSettings, setSavedSettings] = useState({});
  const [meta, setMeta] = useState({});
  const [groups, setGroups] = useState([]);
  const [activeGroup, setActiveGroup] = useState('company');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const { load: reloadDateSystem, organizationDefault, preference, setDisplayCalendar } = useDateSystem();
  const toast = useToast();

  useEffect(() => {
    let mounted = true;

    api.get('/settings')
      .then((res) => {
        if (!mounted) return;
        const responseData = res.data && typeof res.data === 'object' ? res.data : {};
        const nextSettings = responseData.settings && typeof responseData.settings === 'object' && !Array.isArray(responseData.settings)
          ? responseData.settings
          : {};
        setSettings(nextSettings);
        setSavedSettings(nextSettings);
        setMeta(responseData.meta && typeof responseData.meta === 'object' && !Array.isArray(responseData.meta) ? responseData.meta : {});
        setGroups(Array.isArray(responseData.groups) ? responseData.groups : []);
      })
      .catch((err) => {
        if (!mounted) return;
        setError(err.response?.data?.error || 'Unable to load settings.');
      })
      .finally(() => {
        if (mounted) setLoading(false);
      });

    return () => {
      mounted = false;
    };
  }, []);

  const effectiveGroups = useMemo(() => {
    const serverGroups = new Map((groups || []).map((group) => [group.id, group]));
    const groupsWithFields = new Set(Object.values(meta).map((field) => field.group).filter(Boolean));

    return GROUP_ORDER
      .filter((id) => groupsWithFields.has(id))
      .map((id) => ({
        ...(GROUP_FALLBACKS[id] || { id, label: id }),
        ...serverGroups.get(id),
      }));
  }, [groups, meta]);

  useEffect(() => {
    if (effectiveGroups.length === 0) return;
    if (!effectiveGroups.some((group) => group.id === activeGroup)) {
      setActiveGroup(effectiveGroups[0].id);
    }
  }, [activeGroup, effectiveGroups]);

  const dirty = useMemo(
    () => stableStringify(settings) !== stableStringify(savedSettings),
    [savedSettings, settings]
  );

  useEffect(() => {
    if (!dirty) return undefined;

    const handler = (event) => {
      event.preventDefault();
      event.returnValue = '';
    };

    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [dirty]);

  async function handleSave() {
    if (!dirty) return;

    setSaving(true);
    setError('');

    try {
      const res = await api.put('/settings', settingsPatch(settings, savedSettings));
      const nextSettings = res.data.settings || settings;
      setSettings(nextSettings);
      setSavedSettings(nextSettings);
      await Promise.resolve(reloadDateSystem());
      toast.success('Settings saved successfully.');
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to save settings.');
    } finally {
      setSaving(false);
    }
  }

  function discardChanges() {
    setSettings(savedSettings);
    setError('');
    toast.info('Unsaved settings changes were discarded.');
  }

  function update(key, value) {
    setSettings((previous) => ({ ...previous, [key]: value }));
  }

  function toggleWeekendDay(dayValue) {
    const current = (settings.weekend_days || '0,6')
      .split(',')
      .map(Number)
      .filter(Number.isFinite);

    const next = current.includes(dayValue)
      ? current.filter((value) => value !== dayValue)
      : [...current, dayValue];

    update('weekend_days', next.sort((a, b) => a - b).join(','));
  }

  function renderField(key, field) {
    if (!field) return null;

    const value = settings[key] ?? '';

    if (field.type === 'toggle') {
      const checked = value === 'true';
      return (
        <div className="flex items-center justify-between gap-5 rounded-xl border border-slate-200 px-4 py-3">
          <div className="min-w-0">
            <p className="text-sm font-medium text-slate-900">{field.label}</p>
            {field.help && <p className="mt-1 text-xs leading-5 text-slate-500">{field.help}</p>}
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={checked}
            aria-label={field.label}
            onClick={() => update(key, checked ? 'false' : 'true')}
            className={`relative h-6 w-11 shrink-0 rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 ${checked ? 'bg-blue-600' : 'bg-slate-300'}`}
          >
            <span
              className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow-sm transition-transform ${checked ? 'translate-x-5' : 'translate-x-0.5'}`}
            />
          </button>
        </div>
      );
    }

    if (field.type === 'weekdays') {
      const selectedDays = (settings.weekend_days || '0,6').split(',').map(Number);
      return (
        <div>
          <p className="label">{field.label}</p>
          <div className="flex flex-wrap gap-2">
            {WEEKDAYS.map((day) => {
              const selected = selectedDays.includes(day.value);
              return (
                <button
                  key={day.value}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => toggleWeekendDay(day.value)}
                  className={`h-10 min-w-10 rounded-lg border px-3 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${selected
                    ? 'border-blue-600 bg-blue-600 text-white'
                    : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'}`}
                >
                  {day.label}
                </button>
              );
            })}
          </div>
          {field.help && <p className="mt-1.5 text-xs leading-5 text-slate-500">{field.help}</p>}
        </div>
      );
    }

    if (field.type === 'select') {
      return (
        <Select
          label={field.label}
          hint={field.help}
          value={value}
          onChange={(event) => update(key, event.target.value)}
        >
          {(field.options || []).map((option) => (
            <option key={option.value} value={option.value}>{option.label}</option>
          ))}
        </Select>
      );
    }

    return (
      <Input
        label={field.label}
        hint={field.help}
        type={field.type === 'number' ? 'number' : field.type === 'time' ? 'time' : 'text'}
        value={value}
        min={field.min}
        max={field.max}
        step={field.step || (field.type === 'number' ? 1 : undefined)}
        placeholder={field.placeholder || ''}
        onChange={(event) => update(key, event.target.value)}
      />
    );
  }

  if (loading) return <LoadingScreen message="Loading settings..." />;

  const currentGroup = effectiveGroups.find((group) => group.id === activeGroup);
  const groupFields = Object.entries(meta).filter(([, field]) => field.group === activeGroup);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Settings"
        subtitle="Configure organization-wide attendance behavior, calendar rules, regional preferences, and device defaults."
        actions={
          <Button onClick={handleSave} loading={saving} disabled={!dirty}>
            Save changes
          </Button>
        }
      />

      {error && (
        <Alert
          variant="danger"
          title="Settings action failed"
          actions={<Button variant="ghost" size="sm" onClick={() => setError('')}>Dismiss</Button>}
        >
          {error}
        </Alert>
      )}

      <div className="grid gap-6 lg:grid-cols-[250px_minmax(0,1fr)]">
        <Card bodyClassName="p-2">
          <nav className="space-y-1" aria-label="Settings sections">
            {effectiveGroups.map((group) => {
              const count = Object.values(meta).filter((field) => field.group === group.id).length;
              const active = activeGroup === group.id;

              return (
                <button
                  key={group.id}
                  type="button"
                  onClick={() => setActiveGroup(group.id)}
                  className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left transition-colors ${active
                    ? 'bg-blue-50 text-blue-700'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-950'}`}
                >
                  <svg className="h-4 w-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.7} d={group.icon || GROUP_FALLBACKS[group.id]?.icon} />
                  </svg>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{group.label}</span>
                    <span className="block text-[11px] opacity-60">{count} setting{count === 1 ? '' : 's'}</span>
                  </span>
                </button>
              );
            })}
          </nav>
        </Card>

        <div className="min-w-0 space-y-6">
          <Card
            title={currentGroup?.label || 'Settings'}
            subtitle={GROUP_DESCRIPTIONS[activeGroup] || 'Organization-wide configuration.'}
          >
            {groupFields.length === 0 ? (
              <div className="empty">No implemented settings are available in this section.</div>
            ) : (
              <div className="grid gap-5 md:grid-cols-2">
                {groupFields.map(([key, field]) => (
                  <div
                    key={key}
                    className={field.type === 'toggle' || field.type === 'weekdays' ? 'md:col-span-2' : ''}
                  >
                    {renderField(key, field)}
                  </div>
                ))}
              </div>
            )}
          </Card>

          {activeGroup === 'regional' && (
            <>
              <Card title="Display calendar" subtitle="The header switch affects this browser only. Organization Date System remains the default and report export setting.">
                <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-slate-600">
                  <span>{preference ? `This browser: ${preference}` : `Using organization default: ${organizationDefault}`}</span>
                  <Button variant="secondary" size="sm" disabled={!preference} onClick={() => setDisplayCalendar(null)}>Use organization default</Button>
                </div>
              </Card>
              <DateConverter />
            </>
          )}

          {activeGroup === 'work_schedule' && (
            <Card
              title="Schedule summary"
              subtitle="A quick interpretation of the current organization defaults."
            >
              <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                <div className="rounded-xl border border-slate-200 p-4">
                  <p className="text-xs font-medium text-slate-500">Standard shift</p>
                  <p className="mt-1 text-sm font-semibold text-slate-900">
                    {settings.shift_start || '10:00'} – {settings.shift_end || '18:00'}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 p-4">
                  <p className="text-xs font-medium text-slate-500">Full / half day</p>
                  <p className="mt-1 text-sm font-semibold text-slate-900">
                    {settings.working_hours_full_day || 7.5}h / {settings.working_hours_half_day || 3.75}h
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 p-4">
                  <p className="text-xs font-medium text-slate-500">Late threshold</p>
                  <p className="mt-1 text-sm font-semibold text-slate-900">
                    {settings.late_threshold_minutes ?? 0} minutes
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 p-4">
                  <p className="text-xs font-medium text-slate-500">Punch sessions</p>
                  <p className="mt-1 text-sm font-semibold text-slate-900">
                    Unlimited IN/OUT events
                  </p>
                </div>
              </div>

              <div className="mt-5 flex flex-col gap-3 rounded-xl border border-blue-200 bg-blue-50 p-4 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <p className="text-sm font-semibold text-blue-950">Holiday calendar</p>
                  <p className="mt-1 text-xs leading-5 text-blue-800">
                    Company holidays affect working-day calculations, attendance summaries, and sandwich rules.
                  </p>
                </div>
                <Link to="/holidays" className="btn-secondary btn-sm shrink-0">Manage holidays</Link>
              </div>
            </Card>
          )}

          {activeGroup === 'formatted_attendance' && (
            <Card
              title="How these settings are used"
              subtitle="The Records timeline, daily summaries and exports share the same 10:00–18:00 calculator."
            >
              <p className="text-sm leading-6 text-slate-600">
                Office start/end define the credited working window. The first 30 minutes of the qualifying lunch break are free; time away beyond that is deducted. All device punches remain visible, and the calculator does not credit time outside the working window.
              </p>
              <Link to="/attendance?view=formatted" className="btn-secondary btn-sm mt-4 inline-flex">
                Open Attendance Records
              </Link>
            </Card>
          )}

          {activeGroup === 'attendance_rules' && (
            <Card
              title="Attendance analysis"
              subtitle="These tools inspect the results produced by the attendance rules above."
            >
              <div className="flex flex-wrap gap-2">
                <Link to="/punctuality" className="btn-secondary btn-sm">Punctuality analysis</Link>
                <Link to="/monthly-summary" className="btn-secondary btn-sm">Monthly summary</Link>
                <Link to="/leaves" className="btn-secondary btn-sm">Leave & sandwich review</Link>
              </div>
            </Card>
          )}

          {activeGroup === 'leave' && (
            <Card
              title="Leave review"
              subtitle="Sandwich rules are configured here; generated and approved leave records are reviewed separately."
            >
              <Link to="/leaves" className="btn-secondary btn-sm">Open leave & sandwich review</Link>
            </Card>
          )}

          {activeGroup === 'notification' && <SMTPNotificationSettings />}

          {activeGroup === 'device' && (
            <>
              <Card
                title="Physical device management"
                subtitle="Connection defaults live here. Device users, mappings, live state, and log pulls are managed in Devices."
              >
                <Link to="/devices" className="btn-secondary btn-sm">Open Devices</Link>
              </Card>
              <RemoteAccessSettings />
            </>
          )}
          <ChangePasswordCard />
        </div>
      </div>

      {dirty && (
        <div className="sticky bottom-4 z-20 rounded-xl border border-blue-200 bg-white p-3 shadow-lg">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="text-sm font-semibold text-slate-900">Unsaved settings changes</p>
              <p className="mt-0.5 text-xs text-slate-500">
                Save these organization-wide changes or discard them to restore the last saved configuration.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" onClick={discardChanges} disabled={saving}>Discard</Button>
              <Button onClick={handleSave} loading={saving}>Save changes</Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
