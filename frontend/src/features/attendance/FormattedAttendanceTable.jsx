import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import api from '../../services/api';
import { downloadExcelResponse, excelExportError } from '../../utils/downloadExcel';
import { useDateSystem } from '../../context/DateSystemContext';
import { adToBs, bsToAd } from '../../utils/bikramSambat';
import BsDatePicker from '../../components/ui/BsDatePicker';
import Button from '../../components/ui/Button';
import Modal from '../../components/ui/Modal';
import ConfirmDialog from '../../components/ui/ConfirmDialog';
import { employeesWithoutFormattedPunches, attendanceRangeError } from '../../utils/recordsPresentation';
import { Input, Select, Textarea } from '../../components/ui/Input';
import EmptyState from '../../components/ui/EmptyState';
import { LoadingScreen } from '../../components/ui/Spinner';
import { useToast } from '../../context/ToastContext';
import { punchSnapshot } from '../../utils/editSnapshots';
import { safeFullMonth } from '../../utils/calendarPreference';

function isoToDisplay(date) {
  if (!date) return '—';
  const parts = String(date).split('-');
  return parts.length === 3 ? parts[2] + '/' + parts[1] + '/' + parts[0] : date;
}

function timeInput(value) {
  const match = String(value || '').match(/[ T](\d{2}:\d{2})/);
  return match ? match[1] : '';
}

function dateTimeLocalInput(value) {
  const text = String(value || '').replace(' ', 'T');
  const match = text.match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})/);
  return match ? match[1] : '';
}

function RecordDateField({ label, value, onChange, disabled = false, required = false }) {
  const { isBs } = useDateSystem();
  return (
    <div>
      <label className="mb-1.5 block text-[11px] font-bold uppercase tracking-[0.08em] text-slate-500">
        {label} ({isBs ? 'BS' : 'AD'}){required ? ' *' : ''}
      </label>
      {isBs ? (
        <BsDatePicker
          value={value ? adToBs(value) : ''}
          onChange={(bs) => onChange(bsToAd(bs))}
          className="w-full"
          disabled={disabled}
        />
      ) : (
        <input
          aria-label={label + ' (AD)'}
          type="date"
          value={value || ''}
          onChange={(event) => onChange(event.target.value)}
          disabled={disabled}
          required={required}
          className="w-full rounded-lg border border-slate-200 px-3 py-2.5 text-sm outline-none focus:border-blue-400"
        />
      )}
    </div>
  );
}

function minutesLabel(value) {
  if (value == null || !Number.isFinite(Number(value))) return '—';
  const total = Math.trunc(Math.abs(Number(value)));
  const prefix = Number(value) < 0 ? '-' : '';
  return prefix + Math.floor(total / 60) + 'h ' + String(total % 60).padStart(2, '0') + 'm';
}

function statusStyle(record) {
  if (record.needs_review) return 'border-amber-200 bg-amber-50 text-amber-800';
  if (record.in_progress) return 'border-sky-200 bg-sky-50 text-sky-800';
  if (record.upcoming) return 'border-slate-200 bg-slate-50 text-slate-600';
  if (record.attendance_mode === 'half_day') return 'border-orange-200 bg-orange-50 text-orange-800';
  return 'border-emerald-200 bg-emerald-50 text-emerald-800';
}

function punchTone(punch) {
  if (punch.ignored) return 'border-slate-200 bg-slate-100 text-slate-500';
  return punch.check_type === 'check_in'
    ? 'border-red-200 bg-red-50 text-red-700'
    : 'border-blue-200 bg-blue-50 text-blue-700';
}

export default function FormattedAttendanceTable({
  initialFrom,
  initialTo,
  initialEmployeeId = '',
  initialDepartmentId = '',
  employees = [],
  departments = [],
  onAttendanceChanged,
  onDateRangeChange,
  onRefresh,
  refreshToken = 0,
}) {
  const toast = useToast();
  const [filters, setFilters] = useState({
    from: initialFrom || '',
    to: initialTo || '',
    employeeId: initialEmployeeId || '',
    departmentId: initialDepartmentId || '',
  });
  const [payload, setPayload] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [needsFixOnly, setNeedsFixOnly] = useState(false);
  const [showNoPunchEmployees, setShowNoPunchEmployees] = useState(false);
  const [manageRow, setManageRow] = useState(null);
  const [addOpen, setAddOpen] = useState(false);
  const [savingPunch, setSavingPunch] = useState(false);
  const [editingPunch, setEditingPunch] = useState(null);
  const [editReason, setEditReason] = useState('');
  const [batchEditing, setBatchEditing] = useState(false);
  const [batchDrafts, setBatchDrafts] = useState([]);
  const [batchReason, setBatchReason] = useState('');
  const [batchSaving, setBatchSaving] = useState(false);
  const [deleteReason, setDeleteReason] = useState('');
  const [confirmPunchDeletion, setConfirmPunchDeletion] = useState(false);
  const [savingDayType, setSavingDayType] = useState(false);
  const [dayType, setDayType] = useState('');
  const [dayTypeNote, setDayTypeNote] = useState('');
  const [addForm, setAddForm] = useState({
    employee_id: '',
    date: '',
    time: '',
    check_type: 'check_in',
    notes: '',
    override_reason: '',
  });
  const [editForm, setEditForm] = useState({
    date: '',
    time: '',
    check_type: 'check_in',
    notes: '',
  });
  const requestSequence = useRef(0);
  const lastRefreshToken = useRef(refreshToken);

  useEffect(() => {
    setFilters((current) => current.from === (initialFrom || '') && current.to === (initialTo || '')
      ? current
      : { ...current, from: initialFrom || '', to: initialTo || '' });
  }, [initialFrom, initialTo]);

  useEffect(() => {
    setFilters((current) => current.employeeId === (initialEmployeeId || '') &&
      current.departmentId === (initialDepartmentId || '')
      ? current
      : { ...current, employeeId: initialEmployeeId || '', departmentId: initialDepartmentId || '' });
  }, [initialEmployeeId, initialDepartmentId]);

  const rangeError = attendanceRangeError(filters.from, filters.to, 93);
  const selectedMonth = safeFullMonth(filters.from, preference || organizationDefault);
  const sortedEmployees = useMemo(() => [...employees].sort((left, right) => {
    const leftName = (left.first_name || '') + ' ' + (left.last_name || '');
    const rightName = (right.first_name || '') + ' ' + (right.last_name || '');
    return leftName.localeCompare(rightName, undefined, { numeric: true, sensitivity: 'base' });
  }), [employees]);

  const loadData = useCallback(async ({ silent = false } = {}) => {
    const requestId = ++requestSequence.current;
    if (attendanceRangeError(filters.from, filters.to, 93)) {
      setPayload(null);
      setLoading(false);
      return false;
    }
    try {
      if (!silent) {
        setLoading(true);
        setPayload(null);
      }
      const params = { from: filters.from, to: filters.to };
      if (filters.employeeId) params.employee_id = filters.employeeId;
      if (filters.departmentId) params.department_id = filters.departmentId;
      const response = await api.get('/attendance/formatted', { params });
      if (requestId !== requestSequence.current) return false;
      const data = response.data && typeof response.data === 'object' ? response.data : {};
      setPayload({
        ...data,
        records: Array.isArray(data.records) ? data.records : [],
        exceptions: Array.isArray(data.exceptions) ? data.exceptions : [],
        summary: data.summary && typeof data.summary === 'object' ? data.summary : {},
        total_row: data.total_row && typeof data.total_row === 'object' ? data.total_row : {},
      });
      return true;
    } catch (error) {
      if (requestId !== requestSequence.current) return false;
      toast.error(error.response?.data?.error || 'Could not load attendance records.');
      if (!silent) setPayload(null);
      return false;
    } finally {
      if (requestId === requestSequence.current) setLoading(false);
    }
  }, [filters, toast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEffect(() => {
    if (lastRefreshToken.current === refreshToken) return;
    lastRefreshToken.current = refreshToken;
    loadData({ silent: true });
  }, [refreshToken, loadData]);

  function updateRange(boundary, value) {
    const next = { ...filters, [boundary]: value };
    if (boundary === 'from' && value && next.to && value > next.to) next.to = value;
    if (boundary === 'to' && value && next.from && value < next.from) next.from = value;
    setFilters(next);
    onDateRangeChange?.(next.from, next.to);
  }

  async function refreshData() {
    setRefreshing(true);
    try {
      const values = await Promise.all([loadData({ silent: true }), onRefresh ? onRefresh() : true]);
      if (values.every((value) => value !== false)) toast.success('Attendance refreshed.');
      else toast.error('Some attendance data could not be refreshed.');
    } catch (error) {
      toast.error(error.response?.data?.error || 'Could not refresh attendance.');
    } finally {
      setRefreshing(false);
    }
  }

  function openAddPunch(row = null) {
    setAddForm({
      employee_id: row ? String(row.employee_id) : (filters.employeeId || ''),
      date: row?.date || filters.to || filters.from,
      time: '10:00',
      check_type: 'check_in',
      notes: '',
      override_reason: '',
    });
    setAddOpen(true);
  }

  async function addPunch(event) {
    event.preventDefault();
    if (!addForm.employee_id || !addForm.date || !addForm.time || !addForm.override_reason.trim()) {
      toast.error('Employee, date, time and audit reason are required.');
      return;
    }
    setSavingPunch(true);
    try {
      await api.post('/attendance', {
        employee_id: Number(addForm.employee_id),
        check_time: addForm.date + ' ' + addForm.time + ':00',
        check_type: addForm.check_type,
        is_overtime: false,
        notes: addForm.notes.trim() || 'Manual attendance punch',
        override_reason: addForm.override_reason.trim(),
      });
      setAddOpen(false);
      toast.success('Attendance punch added.');
      await Promise.all([loadData({ silent: true }), onAttendanceChanged?.()]);
      if (manageRow) await refreshManagedRow();
    } catch (error) {
      toast.error(error.response?.data?.error || 'Could not add attendance punch.');
    } finally {
      setSavingPunch(false);
    }
  }

  function startPunchEdit(punch, row = manageRow) {
    if (row) setManageRow(row);
    setEditingPunch(punch);
    setEditReason('');
    setEditForm({
      date: String(punch.check_time || '').slice(0, 10) || row?.date || '',
      time: timeInput(punch.check_time),
      check_type: punch.check_type,
      notes: punch.notes || '',
    });
  }

  async function refreshManagedRow() {
    if (!manageRow) return;
    const response = await api.get('/attendance/formatted', {
      params: { from: manageRow.date, to: manageRow.date, employee_id: manageRow.employee_id },
    });
    setManageRow(response.data.records?.[0] || null);
  }

  async function savePunchEdit(event) {
    event.preventDefault();
    if (!editingPunch || !manageRow || !editForm.date || !editForm.time || !editReason.trim()) {
      toast.error('Date, time and correction reason are required.');
      return;
    }
    setSavingPunch(true);
    try {
      await api.put('/attendance/' + editingPunch.id, {
        expected_record: punchSnapshot(editingPunch),
        check_time: editForm.date + ' ' + editForm.time + ':00',
        check_type: editForm.check_type,
        notes: editForm.notes,
        is_overtime: false,
        override_reason: editReason.trim(),
      });
      setEditingPunch(null);
      setEditReason('');
      toast.success('Punch corrected and audit-logged.');
      await Promise.all([loadData({ silent: true }), onAttendanceChanged?.()]);
      await refreshManagedRow();
    } catch (error) {
      toast.error(error.response?.data?.error || 'Could not update attendance punch.');
      if (error.response?.data?.code === 'ATTENDANCE_RECORD_CONFLICT') {
        setEditingPunch(null);
        setManageRow(null);
        await loadData({ silent: true });
      }
    } finally {
      setSavingPunch(false);
    }
  }

  async function deletePunch() {
    if (!editingPunch || !confirmPunchDeletion || !deleteReason.trim() || savingPunch) return;
    setSavingPunch(true);
    try {
      await api.delete('/attendance/' + editingPunch.id, {
        data: { expected_record: punchSnapshot(editingPunch), override_reason: deleteReason.trim() },
      });
      setEditingPunch(null);
      setConfirmPunchDeletion(false);
      setDeleteReason('');
      toast.success('Punch deleted and audit-logged.');
      await Promise.all([loadData({ silent: true }), onAttendanceChanged?.()]);
      await refreshManagedRow();
    } catch (error) {
      toast.error(error.response?.data?.error || 'Could not delete attendance punch.');
    } finally {
      setSavingPunch(false);
    }
  }

  function startBatchCorrection() {
    if (!manageRow) return;
    setEditingPunch(null);
    setBatchDrafts((manageRow.punches || []).map((punch) => ({
      id: Number(punch.id),
      check_time: dateTimeLocalInput(punch.check_time),
      check_type: punch.check_type,
      notes: punch.notes || '',
    })));
    setBatchReason('');
    setBatchEditing(true);
  }

  function addBatchDraft() {
    setBatchDrafts((current) => [...current, {
      id: null,
      check_time: (manageRow?.date || filters.to) + 'T10:00',
      check_type: current.length % 2 === 0 ? 'check_in' : 'check_out',
      notes: '',
    }]);
  }

  async function saveBatchCorrection(event) {
    event.preventDefault();
    if (!manageRow || !batchReason.trim()) {
      toast.error('A correction reason is required.');
      return;
    }
    if (batchDrafts.some((item) => !item.check_time || !item.check_type)) {
      toast.error('Every punch needs a date, time and IN/OUT type.');
      return;
    }
    setBatchSaving(true);
    try {
      const expectedPunches = (manageRow.punches || []).map((punch) => ({
        id: Number(punch.id),
        check_time: punch.check_time,
        check_type: punch.check_type,
        is_overtime: 0,
        notes: punch.notes || '',
      }));
      const punches = batchDrafts.map((item) => ({
        id: item.id,
        check_time: item.check_time.replace('T', ' ') + ':00',
        check_type: item.check_type,
        notes: item.notes || null,
      }));
      await api.put('/attendance/day-correction', {
        employee_id: Number(manageRow.employee_id),
        date: manageRow.date,
        punches,
        expected_punches: expectedPunches,
        override_reason: batchReason.trim(),
      });
      setBatchEditing(false);
      setBatchDrafts([]);
      setBatchReason('');
      toast.success('Whole-day punch sequence corrected and audit-logged.');
      await Promise.all([loadData({ silent: true }), onAttendanceChanged?.()]);
      await refreshManagedRow();
    } catch (error) {
      toast.error(error.response?.data?.error || 'Could not correct this attendance day.');
      if (error.response?.data?.code === 'ATTENDANCE_DAY_CONFLICT' ||
          error.response?.data?.code === 'ATTENDANCE_RECORD_CONFLICT') {
        setBatchEditing(false);
        await loadData({ silent: true });
        await refreshManagedRow();
      }
    } finally {
      setBatchSaving(false);
    }
  }

  async function saveDayType(event) {
    event.preventDefault();
    if (!manageRow || !dayTypeNote.trim()) {
      toast.error('An audit reason is required for a day correction.');
      return;
    }
    setSavingDayType(true);
    try {
      await api.put('/attendance/day-status', {
        employee_id: manageRow.employee_id,
        date: manageRow.date,
        status: dayType || null,
        note: dayTypeNote.trim(),
        expected_day_status: {
          status: manageRow.day_status_correction || null,
          note: manageRow.day_status_note || null,
        },
      });
      toast.success(dayType ? 'Day status corrected.' : 'Day status override cleared.');
      await Promise.all([loadData({ silent: true }), onAttendanceChanged?.()]);
      await refreshManagedRow();
    } catch (error) {
      toast.error(error.response?.data?.error || 'Could not update day status.');
    } finally {
      setSavingDayType(false);
    }
  }

  async function exportRecords() {
    setExporting(true);
    try {
      const params = { startDate: filters.from, endDate: filters.to, format: 'xlsx' };
      if (filters.employeeId) params.employee_id = filters.employeeId;
      if (filters.departmentId) params.department_id = filters.departmentId;
      const response = await api.get('/reports/export-formatted-attendance', { params, responseType: 'blob' });
      await downloadExcelResponse(response, 'mih_attendance_' + filters.from + '_to_' + filters.to + '.xlsx');
      toast.success('Attendance export downloaded.');
    } catch (error) {
      toast.error(await excelExportError(error, 'Attendance export failed.'));
    } finally {
      setExporting(false);
    }
  }

  const allRows = payload?.records || [];
  const visibleRows = needsFixOnly ? allRows.filter((record) => record.needs_review) : allRows;
  const summary = payload?.summary || {};
  const total = payload?.total_row || {};
  const exceptions = payload?.exceptions || [];
  const employeesWithoutPunches = employeesWithoutFormattedPunches(allRows, sortedEmployees, filters);
  const requiredMinutes = allRows.reduce((sum, record) => (
    !record.incomplete && record.workday?.counted ? sum + Number(record.workday.requiredMinutes || 0) : sum
  ), 0);

  return (
    <div className="space-y-4">
      <section className="rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="grid gap-3 p-4 md:grid-cols-2 xl:grid-cols-4">
          <RecordDateField label="From" value={filters.from} onChange={(value) => updateRange('from', value)} />
          <RecordDateField label="To" value={filters.to} onChange={(value) => updateRange('to', value)} />
          <div>
            <label className="mb-1.5 block text-[11px] font-bold uppercase tracking-[0.08em] text-slate-500">Employee</label>
            <select
              value={filters.employeeId}
              onChange={(event) => setFilters((current) => ({ ...current, employeeId: event.target.value }))}
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-700 outline-none focus:border-blue-400"
            >
              <option value="">All employees</option>
              {sortedEmployees.map((employee) => (
                <option key={employee.id} value={employee.id}>
                  {employee.first_name} {employee.last_name} ({employee.employee_id})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1.5 block text-[11px] font-bold uppercase tracking-[0.08em] text-slate-500">Department</label>
            <select
              value={filters.departmentId}
              onChange={(event) => setFilters((current) => ({ ...current, departmentId: event.target.value }))}
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-700 outline-none focus:border-blue-400"
            >
              <option value="">All departments</option>
              {departments.map((department) => (
                <option key={department.id} value={department.id}>{department.name}</option>
              ))}
            </select>
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 px-4 py-3">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
            <span>Office <strong className="text-slate-800">10:00–18:00</strong></span>
            <span>·</span>
            <span>Required <strong className="text-slate-800">7h 30m</strong></span>
            <span>·</span>
            <span>Lunch allowance <strong className="text-slate-800">30m</strong></span>
            {selectedMonth && (
              <button
                type="button"
                onClick={() => {
                  setFilters((current) => ({ ...current, ...selectedMonth }));
                  onDateRangeChange?.(selectedMonth.from, selectedMonth.to);
                }}
                className="ml-1 rounded-lg border border-slate-200 px-2.5 py-1.5 font-semibold text-slate-600 hover:bg-slate-50"
              >
                Full month
              </button>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" onClick={refreshData} loading={refreshing}>Refresh</Button>
            <Button size="sm" variant="secondary" onClick={exportRecords} loading={exporting} disabled={loading || !!rangeError || allRows.length === 0}>Export Excel</Button>
            <Button size="sm" onClick={() => openAddPunch()}>+ Add punch</Button>
          </div>
        </div>
        {rangeError && <p role="alert" className="border-t border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">{rangeError}</p>}
      </section>

      {!loading && (
        <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Required hours</p>
            <p className="mt-1 font-mono text-xl font-bold text-slate-900">{minutesLabel(requiredMinutes)}</p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Worked hours</p>
            <p className="mt-1 font-mono text-xl font-bold text-slate-900">{total.working_hour_excl || '0h 00m'}</p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Total difference</p>
            <p className={'mt-1 font-mono text-xl font-bold ' + (String(total.total_diff || '').startsWith('-') ? 'text-red-600' : 'text-emerald-700')}>
              {total.total_diff || '0h 00m'}
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Needs fix</p>
            <p className="mt-1 font-mono text-xl font-bold text-amber-700">{summary.needs_review_records || 0}</p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">In progress</p>
            <p className="mt-1 font-mono text-xl font-bold text-sky-700">{summary.in_progress_records || 0}</p>
          </div>
        </section>
      )}

      <section className="rounded-xl border border-slate-200 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-4 py-3">
          <div>
            <h3 className="text-sm font-bold text-slate-900">Attendance timeline</h3>
            <p className="mt-0.5 text-xs text-slate-500">Every saved IN and OUT is shown in time order. Red means IN; blue means OUT.</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1 text-xs text-slate-600"><span className="h-2.5 w-2.5 rounded-full bg-red-500" /> IN</span>
            <span className="inline-flex items-center gap-1 text-xs text-slate-600"><span className="h-2.5 w-2.5 rounded-full bg-blue-500" /> OUT</span>
            <button
              type="button"
              aria-pressed={needsFixOnly}
              onClick={() => setNeedsFixOnly((value) => !value)}
              className={'rounded-lg border px-3 py-1.5 text-xs font-semibold ' + (needsFixOnly ? 'border-amber-300 bg-amber-50 text-amber-800' : 'border-slate-200 text-slate-600 hover:bg-slate-50')}
            >
              {needsFixOnly ? 'Show all days' : 'Needs fix only (' + (summary.needs_review_records || 0) + ')'}
            </button>
          </div>
        </div>

        {loading ? (
          <div className="p-6"><LoadingScreen message="Loading attendance records..." /></div>
        ) : rangeError ? (
          <div className="p-6 text-sm text-slate-600">Choose a valid date range to display attendance.</div>
        ) : visibleRows.length === 0 ? (
          <div className="p-6">
            <EmptyState
              title={needsFixOnly ? 'No days need fixing' : 'No attendance punches in this range'}
              message={needsFixOnly ? 'All visible attendance days are currently valid.' : 'No saved punches match these dates and filters.'}
            />
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {visibleRows.map((record) => (
              <article key={String(record.employee_id) + '|' + record.date} className="p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-3">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-slate-100 text-sm font-bold text-slate-600">
                      {(record.employee_name || '?').slice(0, 1).toUpperCase()}
                    </div>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-bold text-slate-900">{record.employee_name}</p>
                      <p className="mt-0.5 text-xs text-slate-500">
                        ID {record.emp_code} · {isoToDisplay(record.date)} · {record.day}
                        {record.department_name ? ' · ' + record.department_name : ''}
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={'rounded-full border px-2.5 py-1 text-[11px] font-bold ' + statusStyle(record)}>
                      {record.selection_note || 'OK'}
                    </span>
                    <Button size="xs" variant="secondary" onClick={() => {
                      setManageRow(record);
                      setDayType(record.day_status_correction || '');
                      setDayTypeNote(record.day_status_note || '');
                      setEditingPunch(null);
                    }}>Manage day</Button>
                  </div>
                </div>

                <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                  <div className="rounded-lg bg-slate-50 px-3 py-2">
                    <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">Worked</p>
                    <p className="mt-1 font-mono text-sm font-bold text-slate-900">{record.workday?.workedLabel || '—'}</p>
                  </div>
                  <div className="rounded-lg bg-slate-50 px-3 py-2">
                    <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">Required</p>
                    <p className="mt-1 font-mono text-sm font-bold text-slate-900">{record.workday?.requiredLabel || '—'}</p>
                  </div>
                  <div className="rounded-lg bg-slate-50 px-3 py-2">
                    <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">Difference</p>
                    <p className={'mt-1 font-mono text-sm font-bold ' + (String(record.workday?.differenceLabel || '').startsWith('-') ? 'text-red-600' : 'text-emerald-700')}>
                      {record.workday?.differenceLabel || '—'}
                    </p>
                  </div>
                  <div className="rounded-lg bg-slate-50 px-3 py-2">
                    <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">Punches</p>
                    <p className="mt-1 font-mono text-sm font-bold text-slate-900">{record.punch_count || record.punches?.length || 0}</p>
                  </div>
                </div>

                <div className="relative mt-5 overflow-x-auto pb-1">
                  <div className="absolute left-5 right-5 top-5 h-px bg-slate-200" />
                  <div className="relative flex w-full min-w-0 flex-wrap items-start gap-x-3 gap-y-3">
                    {(record.punches || []).map((punch) => (
                      <button
                        key={punch.id}
                        type="button"
                        onClick={() => {
                          setManageRow(record);
                          setDayType(record.day_status_correction || '');
                          setDayTypeNote(record.day_status_note || '');
                          startPunchEdit(punch, record);
                        }}
                        title={punch.ignored
                          ? (punch.ignored_reason || 'Ignored consecutive double press')
                          : (punch.display_time_capped
                            ? 'Actual device checkout: ' + punch.time + '; displayed and credited only up to ' + punch.display_time
                            : ((punch.source || 'Attendance punch') + (punch.notes ? ' · ' + punch.notes : '')))}

                        className={'relative z-10 flex min-w-[76px] flex-col items-center rounded-lg border px-2 py-2 text-center transition hover:shadow-sm ' + (punch.ignored ? 'border-slate-200 bg-slate-50 text-slate-500 opacity-75' : 'border-slate-100 bg-white text-slate-700')}
                      >
                        <span className={'flex h-7 w-7 items-center justify-center rounded-full border-2 text-[10px] font-black ' + punchTone(punch)}>
                          {punch.ignored ? '×' : '●'}
                        </span>
                        <span className={'mt-1 text-[10px] font-extrabold ' + (punch.ignored ? 'text-slate-500' : punch.check_type === 'check_in' ? 'text-red-700' : 'text-blue-700')}>
                          {punch.check_type === 'check_in' ? 'IN' : 'OUT'}
                        </span>
                        <span className="mt-0.5 font-mono text-xs font-semibold">{punch.display_time || punch.time || timeInput(punch.check_time)}</span>
                        {punch.ignored && <span className="mt-0.5 text-[9px] font-semibold">Ignored</span>}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500">
                  <span>Late: <strong className="font-mono text-slate-800">{record.workday?.lateMinutes == null ? '—' : minutesLabel(-record.workday.lateMinutes)}</strong></span>
                  <span>Break beyond lunch: <strong className="font-mono text-slate-800">{record.workday?.excessAwayMinutes == null ? '—' : minutesLabel(-record.workday.excessAwayMinutes)}</strong></span>
                  <span>Early leaving: <strong className="font-mono text-slate-800">{record.workday?.earlyMinutes == null ? '—' : minutesLabel(-record.workday.earlyMinutes)}</strong></span>
                  <span>Free lunch used: <strong className="font-mono text-slate-800">{record.workday?.freeLunchMinutes == null ? '—' : minutesLabel(record.workday.freeLunchMinutes)}</strong></span>
                </div>

                {record.needs_review && record.workday?.errors?.length > 0 && (
                  <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5">
                    <p className="text-xs font-bold text-amber-900">This day is excluded from working-hour totals until corrected.</p>
                    <ul className="mt-1 space-y-1 text-xs text-amber-800">
                      {record.workday.errors.map((error, index) => <li key={index}>• {error}</li>)}
                    </ul>
                  </div>
                )}
              </article>
            ))}
          </div>
        )}
        {!loading && employeesWithoutPunches.length > 0 && (
          <div className="border-t border-slate-100 bg-slate-50 px-4 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-slate-600">
                {employeesWithoutPunches.length} employee(s) have no saved punches in this range. These are shown separately and are not silently added to the hour-difference total.
              </p>
              <button
                type="button"
                aria-expanded={showNoPunchEmployees}
                onClick={() => setShowNoPunchEmployees((value) => !value)}
                className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                {showNoPunchEmployees ? 'Hide' : 'Show'} {employeesWithoutPunches.length} employee{employeesWithoutPunches.length === 1 ? '' : 's'} without punches
              </button>
            </div>
            {showNoPunchEmployees && (
              <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {employeesWithoutPunches.map((employee) => (
                  <div key={employee.id} className="flex items-center justify-between rounded-lg border border-slate-200 bg-white px-3 py-2">
                    <span className="truncate text-xs font-semibold text-slate-800">
                      {employee.first_name} {employee.last_name}
                    </span>
                    <span className="ml-2 shrink-0 font-mono text-[10px] text-slate-500">
                      {employee.employee_id || employee.emp_code || '—'}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      {exceptions.length > 0 && (
        <section className="rounded-xl border border-amber-200 bg-white">
          <div className="border-b border-amber-100 px-4 py-3">
            <h3 className="text-sm font-bold text-slate-900">Attendance issues ({exceptions.length})</h3>
            <p className="mt-0.5 text-xs text-slate-500">Review the original punch sequence and correct it with an audit reason.</p>
          </div>
          <div className="divide-y divide-slate-100">
            {exceptions.map((item, index) => (
              <div key={String(item.employee_id) + '|' + item.date + '|' + index} className="flex flex-wrap items-start justify-between gap-3 px-4 py-3">
                <div>
                  <p className="text-sm font-semibold text-slate-800">{item.employee_name} <span className="font-mono text-xs text-slate-500">({item.emp_code})</span></p>
                  <p className="mt-0.5 text-xs text-slate-500">{isoToDisplay(item.date)}{item.timestamp ? ' · ' + timeInput(item.timestamp) : ''}</p>
                  <p className="mt-1 text-sm text-amber-800">{item.reason}</p>
                  {item.device_raw_state != null && <p className="mt-1 text-[11px] text-slate-500">K40 Raw State: <strong className="font-mono">{String(item.device_raw_state)}</strong> · Original punch type: {item.type}</p>}
                </div>
                <span className="rounded-full bg-amber-50 px-2 py-1 text-[10px] font-bold uppercase text-amber-800">Needs fix</span>
              </div>
            ))}
          </div>
        </section>
      )}

      <Modal
        open={!!manageRow && !addOpen}
        title="Manage attendance day"
        subtitle={manageRow ? manageRow.employee_name + ' · ' + manageRow.emp_code + ' · ' + isoToDisplay(manageRow.date) : ''}
        onClose={() => {
          if (!savingPunch && !savingDayType) {
            setManageRow(null);
            setEditingPunch(null);
          }
        }}
        width="max-w-4xl"
      >
        {manageRow && (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-sm font-semibold text-slate-900">Original punch events</p>
                <p className="mt-0.5 text-xs text-slate-500">Add a missed punch or edit the original time/type. Every change requires an audit reason.</p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="secondary" onClick={startBatchCorrection} disabled={batchSaving}>Fix whole day</Button>
                <Button size="sm" onClick={() => openAddPunch(manageRow)}>+ Add missed punch</Button>
              </div>
            </div>
            <div className="space-y-2">
              {(manageRow.punches || []).map((punch) => (
                <div key={punch.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 px-3 py-2.5">
                  <div className="flex items-center gap-3">
                    <span className={'flex h-8 w-8 items-center justify-center rounded-full text-[10px] font-black ' + (punch.ignored ? 'bg-slate-100 text-slate-500' : punch.check_type === 'check_in' ? 'bg-red-100 text-red-700' : 'bg-blue-100 text-blue-700')}>
                      {punch.ignored ? '×' : punch.check_type === 'check_in' ? 'IN' : 'OUT'}
                    </span>
                    <div>
                      <p className="font-mono text-sm font-semibold text-slate-900">{punch.time || timeInput(punch.check_time)}</p>
                      <p className="text-[11px] text-slate-500">{punch.source || 'device'} · {punch.verification_type || 'Unverified'}{punch.device_raw_state != null ? ' · K40 Raw State: ' + punch.device_raw_state : ''}{punch.ignored ? ' · ignored double press' : ''}</p>
                    </div>
                  </div>
                  <Button size="xs" variant="secondary" onClick={() => startPunchEdit(punch, manageRow)}>Edit punch</Button>
                </div>
              ))}
              {(manageRow.punches || []).length === 0 && <p className="rounded-lg bg-slate-50 p-3 text-sm text-slate-500">No punches exist for this day.</p>}
            </div>

            {batchEditing && (
              <form onSubmit={saveBatchCorrection} className="space-y-3 rounded-xl border border-amber-200 bg-amber-50/40 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h4 className="text-sm font-bold text-slate-900">Fix entire punch sequence</h4>
                    <p className="mt-0.5 text-xs text-slate-500">Edit all punch times and IN/OUT types, add missing events or remove mistaken events, then validate the whole day together.</p>
                  </div>
                  <Button type="button" size="xs" variant="secondary" onClick={addBatchDraft} disabled={batchSaving}>+ Add event</Button>
                </div>
                <div className="space-y-2">
                  {batchDrafts.map((item, index) => (
                    <div key={item.id || 'new-' + index} className="grid gap-2 rounded-lg border border-slate-200 bg-white p-3 sm:grid-cols-[minmax(0,1fr)_140px_minmax(0,1fr)_auto] sm:items-end">
                      <div>
                        <label className="mb-1 block text-[10px] font-bold uppercase text-slate-500">Date and time</label>
                        <input
                          type="datetime-local"
                          value={item.check_time}
                          onChange={(event) => setBatchDrafts((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, check_time: event.target.value } : row))}
                          className="w-full rounded-lg border border-slate-200 px-2 py-2 text-xs"
                          required
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[10px] font-bold uppercase text-slate-500">Type</label>
                        <select
                          value={item.check_type}
                          onChange={(event) => setBatchDrafts((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, check_type: event.target.value } : row))}
                          className="w-full rounded-lg border border-slate-200 px-2 py-2 text-xs"
                        >
                          <option value="check_in">IN · Check in</option>
                          <option value="check_out">OUT · Check out</option>
                        </select>
                      </div>
                      <div>
                        <label className="mb-1 block text-[10px] font-bold uppercase text-slate-500">Notes</label>
                        <input
                          value={item.notes}
                          onChange={(event) => setBatchDrafts((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, notes: event.target.value } : row))}
                          className="w-full rounded-lg border border-slate-200 px-2 py-2 text-xs"
                          placeholder="Optional"
                        />
                      </div>
                      <Button type="button" size="xs" variant="danger" onClick={() => setBatchDrafts((current) => current.filter((_, rowIndex) => rowIndex !== index))} disabled={batchSaving}>Remove</Button>
                    </div>
                  ))}
                  {batchDrafts.length === 0 && <p className="rounded-lg bg-white p-3 text-sm text-slate-500">No punch events. Add the corrected IN/OUT events before saving.</p>}
                </div>
                <Input label="Reason for this complete-day correction *" value={batchReason} onChange={(event) => setBatchReason(event.target.value)} placeholder="Explain why this whole day is being corrected" required />
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-amber-100 pt-3">
                  <p className="max-w-xl text-[11px] text-slate-500">All edits are validated and saved in one transaction. Original biometric events and the audit history remain available.</p>
                  <div className="flex gap-2">
                    <Button type="button" size="sm" variant="secondary" onClick={() => setBatchEditing(false)} disabled={batchSaving}>Cancel</Button>
                    <Button type="submit" size="sm" loading={batchSaving}>Validate and save day</Button>
                  </div>
                </div>
              </form>
            )}

            <form onSubmit={saveDayType} className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-4">
              <div>
                <h4 className="text-sm font-bold text-slate-900">HR day-status override</h4>
                <p className="mt-0.5 text-xs text-slate-500">Use this for an approved half day, leave, absent day or credited official duty. A reason is saved in the audit history.</p>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <Select label="Day type" value={dayType} onChange={(event) => setDayType(event.target.value)}>
                  <option value="">Automatic from punches</option>
                  <option value="present">Full day</option>
                  <option value="half_day">Half day</option>
                  <option value="absent">Absent</option>
                  <option value="leave">Leave</option>
                  <option value="official_duty">Official duty</option>
                  <option value="work_from_home">Work from home</option>
                  <option value="training">Training</option>
                  <option value="business_trip">Business trip</option>
                </Select>
                <Input
                  label="Correction reason *"
                  value={dayTypeNote}
                  onChange={(event) => setDayTypeNote(event.target.value)}
                  placeholder="Approved half day / HR correction reason"
                  required
                />
              </div>
              <div className="flex justify-end">
                <Button size="sm" type="submit" loading={savingDayType}>Save day status</Button>
              </div>
            </form>

            {editingPunch && (
              <form onSubmit={savePunchEdit} className="space-y-3 rounded-xl border border-blue-200 bg-blue-50/40 p-4">
                <div className="flex items-center justify-between">
                  <h4 className="text-sm font-bold text-slate-900">Correct punch #{editingPunch.id}</h4>
                  <button type="button" onClick={() => setEditingPunch(null)} className="text-xs font-semibold text-slate-500 hover:text-slate-800">Close</button>
                </div>
                <div className="grid gap-3 sm:grid-cols-3">
                  <RecordDateField label="Date" value={editForm.date} onChange={(value) => setEditForm((current) => ({ ...current, date: value }))} required />
                  <Input label="Time *" type="time" value={editForm.time} onChange={(event) => setEditForm((current) => ({ ...current, time: event.target.value }))} required />
                  <Select label="Punch type *" value={editForm.check_type} onChange={(event) => setEditForm((current) => ({ ...current, check_type: event.target.value }))}>
                    <option value="check_in">IN · Check in</option>
                    <option value="check_out">OUT · Check out</option>
                  </Select>
                </div>
                <Textarea label="Notes" rows={2} value={editForm.notes} onChange={(event) => setEditForm((current) => ({ ...current, notes: event.target.value }))} />
                <Input label="Reason for correction *" value={editReason} onChange={(event) => setEditReason(event.target.value)} placeholder="Explain why this original punch is being corrected" required />
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-blue-100 pt-3">
                  <p className="text-[11px] text-slate-500">The original K40 event remains preserved in the raw device-event log.</p>
                  <div className="flex gap-2">
                    <Button type="button" size="sm" variant="danger" onClick={() => { setDeleteReason(''); setConfirmPunchDeletion(true); }} disabled={savingPunch}>Delete</Button>
                    <Button type="submit" size="sm" loading={savingPunch}>Save correction</Button>
                  </div>
                </div>
              </form>
            )}
          </div>
        )}
      </Modal>

      <ConfirmDialog
        open={confirmPunchDeletion}
        title={'Delete attendance punch #' + (editingPunch?.id || '') + '?'}
        message="This removes the stored attendance record and recalculates the day. The raw device event remains available. Enter the exact reason for this change."
        confirmLabel="Delete punch"
        confirmColor="red"
        inputRequired
        showInput
        inputLabel="Reason for deletion (required)"
        inputValue={deleteReason}
        onInputChange={setDeleteReason}
        onConfirm={deletePunch}
        onCancel={() => { if (!savingPunch) { setConfirmPunchDeletion(false); setDeleteReason(''); } }}
      />

      <Modal
        open={addOpen}
        title="Add missed attendance punch"
        subtitle={addForm.date ? isoToDisplay(addForm.date) : 'Manual attendance entry'}
        onClose={() => !savingPunch && setAddOpen(false)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setAddOpen(false)} disabled={savingPunch}>Cancel</Button>
            <Button type="submit" form="attendanceAddPunch" loading={savingPunch}>Add punch</Button>
          </>
        }
      >
        <form id="attendanceAddPunch" onSubmit={addPunch} className="space-y-3">
          <Select label="Employee *" value={addForm.employee_id} onChange={(event) => setAddForm((current) => ({ ...current, employee_id: event.target.value }))} disabled={!!manageRow} required>
            <option value="">Select employee</option>
            {sortedEmployees.map((employee) => <option key={employee.id} value={employee.id}>{employee.first_name} {employee.last_name} ({employee.employee_id})</option>)}
          </Select>
          <div className="grid gap-3 sm:grid-cols-2">
            <RecordDateField label="Date" value={addForm.date} onChange={(value) => setAddForm((current) => ({ ...current, date: value }))} disabled={!!manageRow} required />
            <Input label="Time *" type="time" value={addForm.time} onChange={(event) => setAddForm((current) => ({ ...current, time: event.target.value }))} required />
          </div>
          <Select label="Punch type *" value={addForm.check_type} onChange={(event) => setAddForm((current) => ({ ...current, check_type: event.target.value }))}>
            <option value="check_in">IN · Check in</option>
            <option value="check_out">OUT · Check out</option>
          </Select>
          <Textarea label="Notes (optional)" rows={2} value={addForm.notes} onChange={(event) => setAddForm((current) => ({ ...current, notes: event.target.value }))} />
          <Input label="Audit reason *" value={addForm.override_reason} onChange={(event) => setAddForm((current) => ({ ...current, override_reason: event.target.value }))} placeholder="Why was this punch missed?" required />
        </form>
      </Modal>
    </div>
  );
}
