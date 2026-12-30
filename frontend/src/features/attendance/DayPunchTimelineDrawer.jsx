import Modal from '../../components/ui/Modal';
import Badge from '../../components/ui/Badge';
import Button from '../../components/ui/Button';

const K40_STATE_LABELS = {
  0: 'Check In',
  1: 'Check Out',
  2: 'Break Out',
  3: 'Break In',
  4: 'OT In',
  5: 'OT Out',
};

function formatTime(value) {
  if (!value) return '—';
  const match = String(value).match(/[ T](\d{2}:\d{2}:\d{2})/);
  return match ? match[1] : String(value);
}

function formatDuration(seconds) {
  if (seconds == null || !Number.isFinite(seconds)) return '—';
  const total = Math.max(0, Math.round(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  return `${h}h ${String(m).padStart(2, '0')}m`;
}

export default function DayPunchTimelineDrawer({
  record,
  onClose,
  onAddPunch,
  onEditPunch,
}) {
  const punches = record?.all_punches || [];
  const sessions = record?.session_pairs || [];
  const anomalies = record?.anomalies || [];
  const modeLabel = record?.hours_mode === 'first_in_last_out'
    ? 'First In / Last Out'
    : 'Every Valid Pair (excl. breaks)';

  return (
    <Modal
      open={!!record}
      title={record ? `Punch Timeline — ${record.employee_name}` : 'Punch Timeline'}
      subtitle={record ? `${record.date} · ${record.date_bs || ''} · ${punches.length} punch${punches.length === 1 ? '' : 'es'}` : ''}
      size="lg"
      onClose={onClose}
      footer={(
        <>
          <Button variant="secondary" onClick={onClose}>Close</Button>
          {record && onAddPunch && (
            <Button onClick={() => onAddPunch(record)}>Add Missing Punch</Button>
          )}
        </>
      )}
    >
      {record && (
        <div className="space-y-4">
          <div className="grid gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3 sm:grid-cols-3">
            <div>
              <p className="text-[11px] font-medium uppercase tracking-wide text-slate-500">Calculated Work</p>
              <p className="mt-0.5 font-mono text-sm font-bold text-slate-900">
                {formatDuration(record.calculated_work_seconds)}
              </p>
            </div>
            <div>
              <p className="text-[11px] font-medium uppercase tracking-wide text-slate-500">Calculation Mode</p>
              <p className="mt-0.5 text-xs font-semibold text-slate-700">{modeLabel}</p>
            </div>
            <div>
              <p className="text-[11px] font-medium uppercase tracking-wide text-slate-500">Sessions Paired</p>
              <p className="mt-0.5 text-xs font-semibold text-slate-700">
                {sessions.length} session{sessions.length === 1 ? '' : 's'}
                {punches.length > 4 ? ` (${punches.length - 4} beyond 4-slot table)` : ''}
              </p>
            </div>
          </div>

          {anomalies.length > 0 && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-3">
              <p className="text-xs font-semibold text-amber-900">Attention needed</p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {anomalies.map((item) => (
                  <Badge key={item.code} variant="yellow">{item.label}</Badge>
                ))}
              </div>
            </div>
          )}

          {sessions.length > 0 && (
            <div>
              <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Paired Sessions</p>
              <div className="grid gap-2 sm:grid-cols-2">
                {sessions.map((s) => (
                  <div key={s.session} className="flex items-center justify-between rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs">
                    <span className="font-semibold text-slate-700">Session {s.session}</span>
                    <span className="font-mono text-slate-600">
                      {formatTime(s.in_time)} → {s.out_time ? formatTime(s.out_time) : 'open'}
                    </span>
                    <span className="font-mono font-semibold text-slate-900">
                      {s.status === 'complete' ? formatDuration(s.duration_seconds) : 'Missing OUT'}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div>
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">All Raw Punches (Chronological)</p>
            {punches.length === 0 ? (
              <p className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-center text-xs text-slate-500">
                No punches recorded for this day.
              </p>
            ) : (
              <div className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
                {punches.map((punch, index) => {
                  const isOut = punch.check_type === 'check_out';
                  const rawLabel = punch.device_raw_state !== null && punch.device_raw_state !== undefined
                    ? `${punch.device_raw_state} · ${K40_STATE_LABELS[Number(punch.device_raw_state)] || 'Unknown'}`
                    : 'Manual / imported';
                  return (
                    <div key={punch.id || index} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-xs">
                      <div className="flex items-center gap-2.5">
                        <span className="w-5 text-center font-mono text-[11px] text-slate-400">#{index + 1}</span>
                        <span className="font-mono font-semibold text-slate-900">{formatTime(punch.check_time)}</span>
                        <Badge variant={isOut ? 'gray' : 'green'}>
                          {isOut ? 'OUT' : 'IN'}{punch.is_overtime ? ' · OT' : ''}
                        </Badge>
                        {index >= 4 && (
                          <Badge variant="yellow">Overflow</Badge>
                        )}
                      </div>
                      <div className="flex items-center gap-3 text-[11px] text-slate-500">
                        <span>{rawLabel}</span>
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 font-medium text-slate-600">{punch.source || 'device'}</span>
                        {onEditPunch && punch.id && (
                          <Button size="xs" variant="secondary" onClick={() => onEditPunch(punch, record)}>
                            Edit
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}
