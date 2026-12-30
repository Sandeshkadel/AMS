import { useEffect, useState } from 'react';
import api from '../../services/api';
import Modal from '../../components/ui/Modal';
import Button from '../../components/ui/Button';

const ACTIONS = {
  create: 'Attendance created', update: 'Correction saved', delete: 'Attendance deleted',
  set: 'Status or mapping set', clear: 'Correction cleared', reset: 'Mapping reset automatically',
};
const FIELDS = [
  ['check_time', 'Punch time'], ['check_type', 'Punch type'],
  ['is_overtime', 'Overtime'], ['source', 'Record source'],
  ['notes', 'Notes'], ['status', 'Day status'], ['note', 'Status note'],
  ['check_in_record_id', 'Check-in selection'], ['out1_record_id', 'Out 1 selection'],
  ['in2_record_id', 'In 2 selection'], ['out2_record_id', 'Out 2 selection'],
];
function details(snapshot) {
  if (!snapshot) return 'No value (created or removed)';
  return FIELDS.filter(([name]) => Object.prototype.hasOwnProperty.call(snapshot, name))
    .map(([name, label]) => ({ name, label, value: snapshot[name] == null ? '—' : String(snapshot[name]) }));
}

function Snapshot({ value, title }) {
  const fields = details(value);
  return (
    <div className="min-w-0 rounded-lg border border-slate-200 bg-slate-50 p-3">
      <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">{title}</p>
      {typeof fields === 'string' ? (
        <p className="text-sm text-slate-500">{fields}</p>
      ) : (
        <dl className="space-y-1.5 text-xs">
          {fields.map(({ name, label, value: text }) => (
            <div key={name} className="flex justify-between gap-4">
              <dt className="text-slate-500">{label}</dt>
              <dd className="min-w-0 break-words text-right font-medium text-slate-800">{text}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

export default function AttendanceHistoryPanel({ target, onClose }) {
  const [page, setPage] = useState(1);
  const [events, setEvents] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, total: 0, total_pages: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    const path = target.mode === 'record'
      ? `/attendance/history/record/${target.recordId}`
      : `/attendance/history/employee/${target.employeeId}/${target.date}`;
    api.get(path, { params: { page, limit: 30 } })
      .then(({ data }) => {
        if (!active) return;
        setEvents(data.events || []);
        setPagination(data.pagination || { page: 1, total: 0, total_pages: 0 });
      })
      .catch((err) => {
        if (active) setError(err.response?.data?.error || 'Could not load attendance history.');
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [target.mode, target.recordId, target.employeeId, target.date, page, reload]);

  return (
    <Modal
      title="Attendance change history"
      subtitle={target.mode === 'record' ? `Punch #${target.recordId}` : `Employee ${target.employeeName || target.employeeId} · ${target.date}`}
      onClose={onClose}
      width="max-w-3xl"
      footer={<Button variant="secondary" onClick={onClose}>Close</Button>}
    >
      <div className="max-h-[65vh] space-y-4 overflow-y-auto pr-1" aria-live="polite">
        <p className="text-xs leading-5 text-slate-600">
          Historical events are append-only. Earlier corrections and deleted punches remain visible here.
          Original device readings are not changed by the history view.
        </p>
        {error && (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
            <span>{error}{events.length ? ' Showing the last successful results.' : ''}</span>
            <Button size="sm" variant="secondary" onClick={() => setReload((v) => v + 1)}>Retry</Button>
          </div>
        )}
        {loading && <p className="text-sm text-slate-500" role="status">Loading change history…</p>}
        {!loading && !error && events.length === 0 && (
          <p className="rounded-lg bg-slate-50 p-4 text-sm text-slate-600">No recorded changes for this selection.</p>
        )}
        {events.map((event) => (
          <article key={event.event_uid} className="rounded-xl border border-slate-200 p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h4 className="text-sm font-semibold text-slate-900">{ACTIONS[event.action] || event.action.replaceAll('_', ' ')}</h4>
                <p className="mt-1 text-xs text-slate-500">
                  {event.entity_type.replaceAll('_', ' ')}
                  {event.attendance_record_id ? ` · Punch #${event.attendance_record_id}` : ''}
                  {' · '}{event.actor?.username || 'Unattributed legacy/system event'}
                </p>
              </div>
              <time className="text-xs text-slate-500" dateTime={event.created_at}>
                {new Date(event.created_at.replace(' ', 'T') + (event.created_at.includes('Z') ? '' : 'Z')).toLocaleString()}
              </time>
            </div>
            <p className="mt-3 text-sm text-slate-700"><strong>Reason:</strong> {event.reason}</p>
            <p className="mt-1 text-xs text-slate-500">
              Provenance: {event.source?.instance_id ? `Imported source ${event.source.instance_id}` : (event.metadata?.source || 'Legacy audit / AMS')}
            </p>
            <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
              <Snapshot title="Before" value={event.before}/>
              <Snapshot title="After" value={event.after}/>
            </div>
          </article>
        ))}
        <div className="flex items-center justify-between gap-3 border-t border-slate-100 pt-3">
          <span className="text-xs text-slate-500">
            {pagination.total} event{pagination.total === 1 ? '' : 's'} · Page {pagination.page} of {Math.max(1, pagination.total_pages)}
          </span>
          <div className="flex gap-2">
            <Button size="sm" variant="secondary" disabled={page <= 1 || loading} onClick={() => setPage((p) => Math.max(1, p - 1))}>Previous</Button>
            <Button size="sm" variant="secondary" disabled={loading || page >= pagination.total_pages} onClick={() => setPage((p) => p + 1)}>Next</Button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
