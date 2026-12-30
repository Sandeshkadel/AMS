import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import api from '../services/api';
import { useDateSystem } from '../context/DateSystemContext';
import { todayLocal, toDateStrLocal } from '../utils/date';
import { adToBs, bsToAd } from '../utils/bikramSambat';
import BsDatePicker from '../components/ui/BsDatePicker';
import ConfirmDialog from '../components/ui/ConfirmDialog';
import Modal from '../components/ui/Modal';
import Button from '../components/ui/Button';
import PageHeader from '../components/ui/PageHeader';
import { Input, Select } from '../components/ui/Input';
import EmptyState from '../components/ui/EmptyState';
import Alert from '../components/ui/Alert';
import { LoadingScreen } from '../components/ui/Spinner';
import { useToast } from '../context/ToastContext';
import FormattedAttendanceTable from '../features/attendance/FormattedAttendanceTable';
import AttendanceHistoryPanel from '../features/attendance/AttendanceHistoryPanel';
import { getSocket, POLLING_MODE } from '../services/socket';
import { useAutoRefresh } from '../hooks/useAutoRefresh';
import { attendanceSourceLabel, attendanceRangeError } from '../utils/recordsPresentation';
import { downloadExcelResponse, excelExportError } from '../utils/downloadExcel';
import { punchSnapshot } from '../utils/editSnapshots';
import { safeFullMonth } from '../utils/calendarPreference';

const ICONS = {
  add: <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" /></svg>,
  bulk: <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" /></svg>,
  trash: <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>,
  refresh: <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" /></svg>,
};

function validDateParam(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(value || '')) ? String(value) : '';
}

export default function Attendance() {
  const [searchParams] = useSearchParams();
  const requestedFrom = validDateParam(searchParams.get('from'));
  const requestedTo = validDateParam(searchParams.get('to'));
  const requestedRange = requestedFrom && requestedTo && requestedFrom <= requestedTo;
  const requestedView = searchParams.get('view');
  const [records, setRecords] = useState([]);
  const [employees, setEmployees] = useState([]);
  const [departments, setDepartments] = useState([]);
  const [settings, setSettings] = useState(null);
  const [loading, setLoading] = useState(true);
  const [date, setDate] = useState(requestedRange ? requestedTo : todayLocal());
  // A single explicit From/To range drives Punch Details and Attendance Table.
  // There are no hidden preset-period filters or separate Apply buttons.
  const [customFrom, setCustomFrom] = useState(requestedRange ? requestedFrom : todayLocal());
  const [customTo, setCustomTo] = useState(requestedRange ? requestedTo : todayLocal());
  const [filterDept, setFilterDept] = useState('');
  const [filterEmp, setFilterEmp] = useState('');
  const [recordSort, setRecordSort] = useState({ field: 'check_time', direction: 'desc' });
  const [employeeSort, setEmployeeSort] = useState({ field: 'name', direction: 'asc' });
  const [matrixSort, setMatrixSort] = useState({ field: 'name', direction: 'asc' });
  const [selected, setSelected] = useState(new Set());
  const [editingId, setEditingId] = useState(null);
  const [editForm, setEditForm] = useState({ check_time: '', check_type: '', notes: '', override_reason: '' });
  const [showAdd, setShowAdd] = useState(false);
  const [showBulkMark, setShowBulkMark] = useState(false);
  const [historyTarget, setHistoryTarget] = useState(null);
  const [error, setError] = useState('');
  const [deleteDialog, setDeleteDialog] = useState({ open: false, id: null });
  const [bulkDeleteDialog, setBulkDeleteDialog] = useState({ open: false });
  const [deleteReason, setDeleteReason] = useState('');
  const [exporting, setExporting] = useState(false);
  const [recordView, setRecordView] = useState(
    ['formatted', 'records', 'day'].includes(requestedView) ? requestedView : 'records'
  );
  const [formattedRefreshToken, setFormattedRefreshToken] = useState(0);
  const [recordsRefreshToken, setRecordsRefreshToken] = useState(0);
  const [metaRefreshToken, setMetaRefreshToken] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [liveConnected, setLiveConnected] = useState(false);
  const [dailySummary, setDailySummary] = useState([]);
  const [loadingSummary, setLoadingSummary] = useState(false);
  const [recordsLoadError, setRecordsLoadError] = useState('');
  const [summaryLoadError, setSummaryLoadError] = useState('');
  const [recordsLoadedScope, setRecordsLoadedScope] = useState('');
  const [summaryLoadedScope, setSummaryLoadedScope] = useState('');
  const [lastRecordsLoadedAt, setLastRecordsLoadedAt] = useState(null);
  const [lastSummaryLoadedAt, setLastSummaryLoadedAt] = useState(null);
  const recordsRequestRef = useRef(0);
  const summaryRequestRef = useRef(0);
  const [expandedEmp, setExpandedEmp] = useState(null);
  const [exportData, setExportData] = useState('both');
  const [recordPage, setRecordPage] = useState(1);
  const [recordPagination, setRecordPagination] = useState({
    page: 1,
    page_size: 250,
    total: 0,
    total_pages: 1,
    has_previous: false,
    has_next: false,
  });
  const [recordCounts, setRecordCounts] = useState({
    total: 0,
    employees: 0,
    check_ins: 0,
    check_outs: 0,
  });

  const [addForm, setAddForm] = useState({
    employee_id: '', check_time: '', check_type: 'check_in', notes: '', override_reason: '', is_overtime: false,
  });
  const [bulkForm, setBulkForm] = useState({
    employee_ids: [], date: todayLocal(),
    check_in_time: '09:00', check_out_time: '17:00', notes: '', override_reason: '', is_overtime: false,
  });
  const [bulkSearch, setBulkSearch] = useState('');
  const [correctionTarget, setCorrectionTarget] = useState(null);
  const [correctionForm, setCorrectionForm] = useState({ status: '', note: '' });
  const [savingCorrection, setSavingCorrection] = useState(false);
  const { isBs, dateSystem, fmtDate, bsMonthName } = useDateSystem();
  const toast = useToast();
  const canCorrect = true;

  // Day-status corrections HR can apply to an employee-day. Present-like
  // statuses count the day as present; away-like ones count it as unpaid leave.
  const CORRECTION_OPTIONS = [
    { value: 'present', label: 'Present' },
    { value: 'half_day', label: 'Half Day' },
    { value: 'official_duty', label: 'Official Duty' },
    { value: 'work_from_home', label: 'Work From Home' },
    { value: 'training', label: 'Training' },
    { value: 'business_trip', label: 'Business Trip' },
    { value: 'absent', label: 'Unpaid Leave (Absence)' },
    { value: 'leave', label: 'Leave' },
  ];
  const STATUS_META = {
    present: { label: 'Present', bg: 'bg-emerald-50 border-emerald-200', badge: 'badge-green' },
    late: { label: 'Late', bg: 'bg-amber-50 border-amber-200', badge: 'badge-yellow' },
    partial: { label: 'Partial', bg: 'bg-orange-50 border-orange-200', badge: 'badge-orange' },
    absent: { label: 'Unpaid Leave (Absence)', bg: 'bg-red-50 border-red-200', badge: 'badge-red' },
    leave: { label: 'Leave', bg: 'bg-purple-50 border-purple-200', badge: 'badge-purple' },
    half_day: { label: 'Half Day', bg: 'bg-emerald-50 border-emerald-200', badge: 'badge-green' },
    official_duty: { label: 'Official Duty', bg: 'bg-indigo-50 border-indigo-200', badge: 'badge-purple' },
    work_from_home: { label: 'WFH', bg: 'bg-indigo-50 border-indigo-200', badge: 'badge-purple' },
    training: { label: 'Training', bg: 'bg-indigo-50 border-indigo-200', badge: 'badge-purple' },
    business_trip: { label: 'Business Trip', bg: 'bg-indigo-50 border-indigo-200', badge: 'badge-purple' },
    weekend: { label: 'Weekend', bg: 'bg-slate-50 border-slate-200', badge: 'badge-gray' },
    holiday: { label: 'Holiday (Paid)', bg: 'bg-indigo-50 border-indigo-200', badge: 'badge-purple' },
    not_joined: { label: 'Not Joined', bg: 'bg-gray-50 border-gray-200', badge: 'badge-gray' },
  };

  // Signed minutes → readable suffix ("12m early", "5m late", "on time").
  function addDays(adDate, delta) {
    if (!adDate) return null;
    const [y, m, d] = adDate.split('-').map(Number);
    const dt = new Date(y, m - 1, d + delta);
    return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
  }

  function formatEnglishDate(dateStr) {
    if (!dateStr) return '—';
    const day = String(dateStr).slice(0, 10);
    return new Date(`${day}T00:00:00`).toLocaleDateString('en-US', {
      month: 'short', day: 'numeric', year: 'numeric',
    });
  }

  function formatBsDate(dateStr, includeYear = false) {
    if (!dateStr) return '—';
    const [year, month, day] = adToBs(String(dateStr).slice(0, 10)).split('-').map(Number);
    return `${bsMonthName(month)} ${day}${includeYear ? `, ${year}` : ''}`;
  }

  function formatClock(dt) {
    if (!dt) return '—';
    const parsed = new Date(String(dt).replace(' ', 'T'));
    if (Number.isNaN(parsed.getTime())) return '—';
    return parsed.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true });
  }

  function getSelectedRange() {
    return { from: customFrom, to: customTo };
  }

  // Changing either date immediately updates the visible range. If the new
  // boundary crosses the other, move the other boundary to the same day.
  function changeRangeBoundary(field, next) {
    if (field === 'from') {
      setCustomFrom(next);
      if (next && customTo && next > customTo) setCustomTo(next);
    } else {
      setCustomTo(next);
      if (next && customFrom && next < customFrom) setCustomFrom(next);
    }
  }


  async function loadRecords() {
    const requestId = ++recordsRequestRef.current;
    if (recordView !== 'records') {
      setLoading(false);
      return true;
    }
    const range = getSelectedRange();
    const invalidRange = attendanceRangeError(range.from, range.to);
    if (invalidRange) {
      setRecordsLoadError(invalidRange);
      setRecords([]);
      setLoading(false);
      return false;
    }
    const requestScope = JSON.stringify([recordView, range.from, range.to, filterDept, filterEmp, recordPage]);
    try {
      setLoading(true);
      const params = {
        page: recordPage,
        page_size: 250,
        from: range.from,
        to: range.to,
      };
      if (filterEmp) params.employee_id = filterEmp;
      if (filterDept) params.department_id = filterDept;
      const res = await api.get('/attendance', { params });
      if (requestId !== recordsRequestRef.current) return false;
      const responseData = res.data && typeof res.data === 'object' ? res.data : {};
      const nextRecords = Array.isArray(responseData.records) ? responseData.records : [];
      setRecords(nextRecords);
      setRecordPagination(responseData.pagination && typeof responseData.pagination === 'object'
        ? responseData.pagination
        : {
          page: params.page,
          page_size: params.page_size,
          total: nextRecords.length,
          total_pages: 1,
          has_previous: false,
          has_next: false,
        });
      setRecordCounts(responseData.counts && typeof responseData.counts === 'object'
        ? responseData.counts
        : {
          total: nextRecords.length,
          employees: new Set(nextRecords.map((record) => record.employee_id)).size,
          check_ins: nextRecords.filter((record) => record.check_type === 'check_in').length,
          check_outs: nextRecords.filter((record) => record.check_type === 'check_out').length,
        });
      setRecordsLoadedScope(requestScope);
      setLastRecordsLoadedAt(Date.now());
      setRecordsLoadError('');
      return true;
    } catch (err) {
      if (requestId !== recordsRequestRef.current) return false;
      console.error(err);
      setRecordsLoadError(err.response?.data?.error || 'Could not load Punch Details.');
      return false;
    } finally {
      if (requestId === recordsRequestRef.current) setLoading(false);
    }
  }

  async function loadDailySummary() {
    const requestId = ++summaryRequestRef.current;
    const requestScope = JSON.stringify([date, filterDept]);
    try {
      setLoadingSummary(true);
      const params = { date };
      if (filterDept) params.department_id = filterDept;
      const res = await api.get('/attendance/summary', { params });
      if (requestId !== summaryRequestRef.current) return false;
      setDailySummary(Array.isArray(res.data?.summary) ? res.data.summary : []);
      setSummaryLoadedScope(requestScope);
      setLastSummaryLoadedAt(Date.now());
      setSummaryLoadError('');
      return true;
    } catch (err) {
      if (requestId !== summaryRequestRef.current) return false;
      console.error(err);
      setSummaryLoadError(err.response?.data?.error || 'Could not load Daily Summary.');
      return false;
    } finally {
      if (requestId === summaryRequestRef.current) setLoadingSummary(false);
    }
  }

  async function loadMeta() {
    try {
      const [empRes, deptRes, settingsRes] = await Promise.all([
        api.get('/employees', { params: { page: 1, page_size: 5000 } }),
        api.get('/departments'),
        api.get('/settings').catch(() => ({ data: { settings: {} } })),
      ]);
      setEmployees(Array.isArray(empRes.data?.employees) ? empRes.data.employees : []);
      setDepartments(Array.isArray(deptRes.data?.departments) ? deptRes.data.departments : []);
      setSettings(settingsRes.data?.settings && typeof settingsRes.data.settings === 'object'
        ? settingsRes.data.settings
        : {});
      return true;
    } catch (err) {
      console.error(err);
      return false;
    }
  }

  useEffect(() => { loadMeta(); }, [metaRefreshToken]);
  useEffect(() => { setRecordPage(1); }, [customFrom, customTo, filterDept, filterEmp, recordView]);
  useEffect(() => { loadRecords(); }, [customFrom, customTo, filterDept, filterEmp, recordView, recordPage, recordsRefreshToken]);
  useEffect(() => {
    if (recordView === 'day') loadDailySummary();
  }, [date, filterDept, recordView, recordsRefreshToken]);
  useEffect(() => {
    const socket = getSocket();
    if (!socket) return undefined;
    const updateLiveStatus = () => setLiveConnected(Boolean(socket.connected));
    updateLiveStatus();
    socket.on('connect', updateLiveStatus);
    socket.on('disconnect', updateLiveStatus);

    let timer = null;
    let refreshMeta = false;
    const scheduleRefresh = (includeMeta = false) => {
      refreshMeta = refreshMeta || includeMeta;
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (refreshMeta) setMetaRefreshToken((token) => token + 1);
        refreshMeta = false;
        setRecordsRefreshToken((token) => token + 1);
        setFormattedRefreshToken((token) => token + 1);
      }, 180);
    };
    const handleAttendance = () => scheduleRefresh(false);
    const handleEmployeeMapping = () => scheduleRefresh(true);

    socket.on('attendance:new', handleAttendance);
    socket.on('device:user-imported', handleEmployeeMapping);
    socket.on('device:users-bulk-imported', handleEmployeeMapping);
    socket.on('device:user-mapped', handleEmployeeMapping);
    socket.on('device:user-unmapped', handleEmployeeMapping);

    return () => {
      if (timer) window.clearTimeout(timer);
      socket.off('connect', updateLiveStatus);
      socket.off('disconnect', updateLiveStatus);
      socket.off('attendance:new', handleAttendance);
      socket.off('device:user-imported', handleEmployeeMapping);
      socket.off('device:users-bulk-imported', handleEmployeeMapping);
      socket.off('device:user-mapped', handleEmployeeMapping);
      socket.off('device:user-unmapped', handleEmployeeMapping);
    };
  }, []);
  useAutoRefresh(() => {
    if (recordView === 'day') return loadDailySummary();
    if (recordView === 'formatted') {
      setFormattedRefreshToken((token) => token + 1);
      return Promise.resolve(true);
    }
    return loadRecords();
  }, 60000);

  useEffect(() => { setSelected(new Set()); }, [customFrom, customTo, filterDept, filterEmp, recordPage]);
  useEffect(() => {
    if (settings) {
      setBulkForm(prev => ({
        ...prev,
        check_in_time: settings.shift_start || '09:00',
        check_out_time: settings.shift_end || '17:00',
      }));
    }
  }, [settings]);

  function formatDateTimeLocal(dt) {
    if (!dt) return '';
    const d = new Date(dt);
    const offset = d.getTimezoneOffset();
    const local = new Date(d.getTime() - offset * 60000);
    return local.toISOString().slice(0, 16);
  }

  function toggleSelectAll() {
    if (selected.size === records.length) setSelected(new Set());
    else setSelected(new Set(records.map(r => r.id)));
  }

  function toggleSelect(id) {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id); else next.add(id);
    setSelected(next);
  }

  function toggleBulkEmp(id) {
    const next = new Set(bulkForm.employee_ids);
    if (next.has(id)) next.delete(id); else next.add(id);
    setBulkForm({ ...bulkForm, employee_ids: [...next] });
  }

  const filteredBulkEmployees = employees.filter((emp) => {
    const q = bulkSearch.trim().toLowerCase();
    if (!q) return true;
    return `${emp.employee_id} ${emp.first_name} ${emp.last_name}`.toLowerCase().includes(q);
  });

  function selectAllBulk() {
    const ids = new Set(bulkForm.employee_ids);
    filteredBulkEmployees.forEach(emp => ids.add(emp.id));
    setBulkForm({ ...bulkForm, employee_ids: [...ids] });
  }

  function clearBulk() {
    const ids = new Set(bulkForm.employee_ids);
    filteredBulkEmployees.forEach(emp => ids.delete(emp.id));
    setBulkForm({ ...bulkForm, employee_ids: [...ids] });
  }

  function startEdit(rec) {
    setEditingId(rec.id);
    setEditForm({ expected_record: punchSnapshot(rec), check_time: formatDateTimeLocal(rec.check_time), check_type: rec.check_type, notes: rec.notes || '', override_reason: '', is_overtime: !!rec.is_overtime });
  }

  function cancelEdit() {
    setEditingId(null);
    setEditForm({ check_time: '', check_type: '', notes: '', override_reason: '' });
  }

  async function saveEdit(id) {
    if (recordsUnsafeToEdit) { setError('Refresh Punch Details before changing records.'); return; }
    if (!editForm.override_reason.trim()) { setError('Override reason is required for audit trail'); return; }
    setError('');
    try {
      await api.put(`/attendance/${id}`, { expected_record: editForm.expected_record, check_time: editForm.check_time, check_type: editForm.check_type, notes: editForm.notes, override_reason: editForm.override_reason, is_overtime: !!editForm.is_overtime });
      cancelEdit();
      toast.success('Attendance record updated.');
      reloadData();
    } catch (err) { setError(err.response?.data?.error || 'Update failed'); if (err.response?.status === 409 && err.response?.data?.code?.endsWith('_CONFLICT')) { cancelEdit(); await reloadData(); } }
  }

  function handleDelete(record) {
    setDeleteDialog({ open: true, id: record.id, expected_record: punchSnapshot(record) });
    setDeleteReason('');
  }

  async function confirmDelete() {
    if (recordsUnsafeToEdit) { setError('Refresh Punch Details before deleting records.'); return; }
    if (!deleteReason.trim()) { setError('Reason is required'); return; }
    try {
      await api.delete(`/attendance/${deleteDialog.id}`, { data: { expected_record: deleteDialog.expected_record, override_reason: deleteReason } });
      setDeleteDialog({ open: false, id: null });
      setDeleteReason('');
      toast.success('Attendance record deleted.');
      reloadData();
    } catch (err) { setError(err.response?.data?.error || 'Delete failed'); if (err.response?.status === 409 && err.response?.data?.code?.endsWith('_CONFLICT')) { setDeleteDialog({ open: false, id: null }); await reloadData(); } }
  }

  function handleBulkDelete() {
    if (recordsUnsafeToEdit || selected.size === 0) return;
    const snapshots = records.filter(row => selected.has(row.id)).map(punchSnapshot);
    if (snapshots.length !== selected.size) { setError('Refresh and select the records again.'); return; }
    setBulkDeleteDialog({ open: true, snapshots });
    setDeleteReason('');
  }

  async function confirmBulkDelete() {
    if (recordsUnsafeToEdit) { setError('Refresh Punch Details before deleting records.'); return; }
    if (!deleteReason.trim()) { setError('Reason is required'); return; }
    try {
      await api.post('/attendance/bulk-delete', { ids: bulkDeleteDialog.snapshots.map(row => row.id), expected_records: bulkDeleteDialog.snapshots, override_reason: deleteReason });
      setSelected(new Set());
      setBulkDeleteDialog({ open: false });
      setDeleteReason('');
      toast.success('Selected attendance records deleted.');
      reloadData();
    } catch (err) { setError(err.response?.data?.error || 'Bulk delete failed'); if (err.response?.status === 409 && err.response?.data?.code?.endsWith('_CONFLICT')) { setBulkDeleteDialog({ open: false }); setSelected(new Set()); await reloadData(); } }
  }

  async function reloadData() {
    setFormattedRefreshToken((token) => token + 1);
    await loadRecords();
    if (recordView === 'day') await loadDailySummary();
  }

  async function handleManualRefresh() {
    setRefreshing(true);
    try {
      const results = await Promise.all([
        loadMeta(),
        loadRecords(),
        recordView === 'day' ? loadDailySummary() : Promise.resolve(true),
      ]);
      if (results.every(Boolean)) toast.success('Attendance refreshed.');
      else toast.error('Some attendance data could not be refreshed.');
    } finally {
      setRefreshing(false);
    }
  }

  async function handleAdd(e) {
    e.preventDefault(); setError('');
    try {
      await api.post('/attendance', { employee_id: parseInt(addForm.employee_id, 10), check_time: addForm.check_time, check_type: addForm.check_type, notes: addForm.notes || undefined, override_reason: addForm.override_reason, is_overtime: addForm.is_overtime });
      setShowAdd(false);
      setAddForm({ employee_id: '', check_time: '', check_type: 'check_in', notes: '', override_reason: '', is_overtime: false });
      toast.success('Attendance record added.');
      reloadData();
    } catch (err) { setError(err.response?.data?.error || 'Add failed'); }
  }

  async function handleBulkMark(e) {
    e.preventDefault(); setError('');
    if (bulkForm.employee_ids.length === 0) { setError('Select at least one employee'); return; }
    try {
      await api.post('/attendance/bulk-mark', { employee_ids: bulkForm.employee_ids, date: bulkForm.date, check_in_time: bulkForm.check_in_time || undefined, check_out_time: bulkForm.check_out_time || undefined, notes: bulkForm.notes || undefined, override_reason: bulkForm.override_reason, is_overtime: bulkForm.is_overtime });
      setShowBulkMark(false);
      setBulkForm({ employee_ids: [], date: todayLocal(), check_in_time: '09:00', check_out_time: '17:00', notes: '', override_reason: '', is_overtime: false });
      toast.success('Bulk attendance records created.');
      reloadData();
    } catch (err) { setError(err.response?.data?.error || 'Bulk mark failed'); }
  }

  function openCorrection(emp) {
    if (summaryUnsafeToEdit) return;
    setCorrectionTarget({ ...emp, correctionDate: date });
    setCorrectionForm({ status: emp.day_status_correction || '', note: emp.day_status_note || '' });
  }

  async function saveCorrection(e) {
    e.preventDefault();
    if (summaryUnsafeToEdit) { setError('Refresh Daily Summary before saving a correction.'); return; }
    setError('');
    setSavingCorrection(true);
    try {
      await api.put('/attendance/day-status', {
        employee_id: correctionTarget.employee_id,
        date: correctionTarget.correctionDate,
        expected_day_status: { status: correctionTarget.day_status_correction || null, note: correctionTarget.day_status_note || null },
        status: correctionForm.status || undefined,
        note: correctionForm.note || undefined,
      });
      setCorrectionTarget(null);
      toast.success('Day status correction saved.');
      reloadData();
    } catch (err) { setError(err.response?.data?.error || 'Failed to save day status'); if (err.response?.status === 409 && err.response?.data?.code?.endsWith('_CONFLICT')) { setCorrectionTarget(null); await reloadData(); } }
    finally { setSavingCorrection(false); }
  }

  async function handleExportAttendance() {
    if (rangeValidationError) {
      setError(rangeValidationError);
      return;
    }
    setExporting(true);
    setError('');
    try {
      const params = { format: 'xlsx', data: exportData };
      params.startDate = selectedRange.from;
      params.endDate = selectedRange.to;
      if (filterDept) params.department_id = filterDept;
      if (filterEmp) params.employee_id = filterEmp;
      const response = await api.get('/reports/export-attendance', { params, responseType: 'blob' });
      const filename = `attendance_${selectedRange.from}_to_${selectedRange.to}.xlsx`;
      await downloadExcelResponse(response, filename);
      toast.success('Excel attendance export downloaded.');
    } catch (error) {
      const message = await excelExportError(error, 'Attendance Excel export failed.');
      setError(message);
      toast.error(message);
    } finally { setExporting(false); }
  }

  const selectedRange = getSelectedRange();
  const recordsScopeStale = Boolean(recordsLoadedScope && recordsLoadedScope !== JSON.stringify([recordView, selectedRange.from, selectedRange.to, filterDept, filterEmp, recordPage]));
  const summaryScopeStale = Boolean(summaryLoadedScope && summaryLoadedScope !== JSON.stringify([date, filterDept]));
  const recordsUnsafeToEdit = Boolean(recordsLoadError || recordsScopeStale || loading);
  const summaryUnsafeToEdit = Boolean(summaryLoadError || summaryScopeStale || loadingSummary);
  const rangeLabel = !selectedRange.from || !selectedRange.to
    ? 'Select date range'
    : selectedRange.from === selectedRange.to
      ? fmtDate(selectedRange.from)
      : `${fmtDate(selectedRange.from)} – ${fmtDate(selectedRange.to)}`;
  const rangeValidationError = attendanceRangeError(selectedRange.from, selectedRange.to);
  const selectedMonth = safeFullMonth(selectedRange.from, dateSystem);
  const filteredDailySummary = dailySummary.filter(emp => !filterEmp || String(emp.employee_id) === filterEmp);
  const employeeSummary = Array.from(records.reduce((groups, record) => {
    const current = groups.get(record.employee_id) || {
      employee_id: record.employee_id,
      emp_code: record.emp_code,
      emp_name: record.emp_name,
      department_name: record.department_name,
      records: 0,
      check_ins: 0,
      check_outs: 0,
      dates: new Set(),
      first_record: record.check_time,
      last_record: record.check_time,
    };
    current.records++;
    if (record.check_type === 'check_in') current.check_ins++;
    else current.check_outs++;
    current.dates.add(String(record.check_time).slice(0, 10));
    if (record.check_time < current.first_record) current.first_record = record.check_time;
    if (record.check_time > current.last_record) current.last_record = record.check_time;
    groups.set(record.employee_id, current);
    return groups;
  }, new Map()).values()).map(employee => ({ ...employee, days: employee.dates.size }));
  const matrixDates = [];
  if (selectedRange.from && selectedRange.to && selectedRange.from <= selectedRange.to) {
    const first = new Date(`${selectedRange.from}T00:00:00`);
    const last = new Date(`${selectedRange.to}T00:00:00`);
    const span = Math.round((last - first) / 86400000) + 1;
    if (span <= 31) {
      for (let offset = 0; offset < span; offset++) matrixDates.push(addDays(selectedRange.from, offset));
    }
  }
  const matrixByEmployee = new Map();
  const endDate = selectedRange.to || todayLocal();
  const employeesWithRecords = new Set(employeeSummary.map((row) => row.employee_id));
  for (const employee of employees) {
    const joinDate = String(employee.hire_date || employee.created_at || '').slice(0, 10);
    if ((!filterEmp || String(employee.id) === filterEmp) &&
      (!filterDept || String(employee.department_id) === filterDept) &&
      (employee.is_active || employeesWithRecords.has(employee.id)) &&
      (!joinDate || joinDate <= endDate)) {
      matrixByEmployee.set(employee.id, {
        employee_id: employee.id,
        emp_code: employee.employee_id,
        emp_name: `${employee.first_name} ${employee.last_name}`.trim(),
        department_name: employee.department_name,
        records: 0,
        check_ins: 0,
        check_outs: 0,
        dayRecords: new Map(),
      });
    }
  }
  for (const record of records) {
    let employee = matrixByEmployee.get(record.employee_id);
    if (!employee) {
      employee = {
        employee_id: record.employee_id,
        emp_code: record.emp_code,
        emp_name: record.emp_name,
        department_name: record.department_name,
        records: 0,
        check_ins: 0,
        check_outs: 0,
        dayRecords: new Map(),
      };
      matrixByEmployee.set(record.employee_id, employee);
    }
    const day = String(record.check_time).slice(0, 10);
    const dayRecords = employee.dayRecords.get(day) || [];
    dayRecords.push(record);
    employee.dayRecords.set(day, dayRecords);
    employee.records++;
    if (record.check_type === 'check_in') employee.check_ins++;
    else employee.check_outs++;
  }
  const sortedMatrixEmployees = Array.from(matrixByEmployee.values()).sort((left, right) => {
    let result;
    if (matrixSort.field === 'name') {
      result = String(left.emp_name || '').localeCompare(String(right.emp_name || ''), undefined, { sensitivity: 'base', numeric: true });
    } else {
      const leftPunch = (left.dayRecords.get(matrixSort.field) || []).map((record) => record.check_time).sort()[0] || '';
      const rightPunch = (right.dayRecords.get(matrixSort.field) || []).map((record) => record.check_time).sort()[0] || '';
      result = leftPunch.localeCompare(rightPunch);
      if (result === 0) result = String(left.emp_name || '').localeCompare(String(right.emp_name || ''), undefined, { sensitivity: 'base', numeric: true });
    }
    return matrixSort.direction === 'asc' ? result : -result;
  });

  function toggleSort(sort, setSort, field) {
    setSort(current => ({
      field,
      direction: current.field === field && current.direction === 'asc' ? 'desc' : 'asc',
    }));
  }

  function sortIndicator(sort, field) {
    if (sort.field !== field) return '\u2195';
    return sort.direction === 'asc' ? '\u2191' : '\u2193';
  }

  const sortedRecords = records.slice().sort((a, b) => {
    const left = recordSort.field === 'employee'
      ? String(a.emp_name || '').toLocaleLowerCase()
      : String(a.check_time || '');
    const right = recordSort.field === 'employee'
      ? String(b.emp_name || '').toLocaleLowerCase()
      : String(b.check_time || '');
    const result = left.localeCompare(right, undefined, { numeric: true });
    return recordSort.direction === 'asc' ? result : -result;
  });

  const sortedEmployeeSummary = employeeSummary.slice().sort((a, b) => {
    let result;
    if (employeeSort.field === 'name') result = String(a.emp_name || '').localeCompare(String(b.emp_name || ''));
    else if (employeeSort.field === 'days' || employeeSort.field === 'records') result = a[employeeSort.field] - b[employeeSort.field];
    else result = String(a.last_record || '').localeCompare(String(b.last_record || ''));
    return employeeSort.direction === 'asc' ? result : -result;
  });

  const repairLookup = {};
  let totalRepairs = 0;
  for (const emp of dailySummary) {
    for (const r of (emp.repairs || [])) {
      repairLookup[`${emp.employee_id}|${new Date(r.time).getTime()}`] = r;
      totalRepairs++;
    }
  }

  const tabBtn = (active) => `${active ? 'tab tab-active' : 'tab'} whitespace-nowrap`;

  const pageDateLabel = recordView === 'day' && date
    ? new Date(`${date}T00:00:00`).toLocaleDateString('en-US', {
        weekday: 'long',
        month: 'long',
        day: 'numeric',
        year: 'numeric',
      })
    : rangeLabel;

  const selectedRangeFrom = selectedRange.from || '';
  const selectedRangeTo = selectedRange.to || '';

  return (
    <div className="space-y-6">
      <PageHeader
        title="Attendance Records"
        subtitle={pageDateLabel}
        actions={
          <>
            <Button
              variant="secondary"
              onClick={() => {
                setError('');
                setBulkSearch('');
                setShowBulkMark(true);
              }}
            >
              {ICONS.bulk}
              Bulk Mark
            </Button>
            <Button onClick={() => { setError(''); setShowAdd(true); }}>
              {ICONS.add}
              Add Record
            </Button>
          </>
        }
      />

      {error && (
        <Alert
          variant="danger"
          title="Attendance action failed"
          actions={<Button variant="ghost" size="sm" onClick={() => setError('')}>Dismiss</Button>}
        >
          {error}
        </Alert>
      )}

      {rangeValidationError && (
        <Alert variant="warning" title="Date range needs attention">
          {rangeValidationError}
        </Alert>
      )}
      {recordView === 'records' && (recordsLoadError || recordsScopeStale) && (
        <Alert variant="warning" title={recordsLoadError ? 'Punch Details could not refresh' : 'Punch Details updating'}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span>{recordsLoadError || 'Loading the selected filters.'} {lastRecordsLoadedAt && 'Last successful load: ' + new Date(lastRecordsLoadedAt).toLocaleTimeString() + '.'} {recordsScopeStale && 'Showing data from previous filters.'}</span>
            <Button variant="secondary" size="sm" loading={refreshing} onClick={handleManualRefresh}>Retry</Button>
          </div>
        </Alert>
      )}
      {recordView === 'day' && (summaryLoadError || summaryScopeStale) && (
        <Alert variant="warning" title={summaryLoadError ? 'Daily Summary could not refresh' : 'Daily Summary updating'}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span>{summaryLoadError || 'Loading the selected date.'} {lastSummaryLoadedAt && 'Last successful load: ' + new Date(lastSummaryLoadedAt).toLocaleTimeString() + '.'} {summaryScopeStale && 'Showing data from the previous date or department.'}</span>
            <Button variant="secondary" size="sm" loading={refreshing} onClick={handleManualRefresh}>Retry</Button>
          </div>
        </Alert>
      )}

      <div className="card !p-4">
        <div className="flex flex-col gap-4">
          <div className="flex min-w-0 flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex max-w-full flex-wrap rounded-xl bg-slate-100 p-1" role="group" aria-label="Attendance record view">
              <button
                type="button"
                aria-pressed={recordView === 'formatted'}
                onClick={() => setRecordView('formatted')}
                className={tabBtn(recordView === 'formatted')}
              >
                Attendance Table
              </button>
              <button
                type="button"
                aria-pressed={recordView === 'records'}
                onClick={() => setRecordView('records')}
                className={tabBtn(recordView === 'records')}
              >
                Punch Details
              </button>
              <button
                type="button"
                aria-pressed={recordView === 'day'}
                onClick={() => {
                  setDate(selectedRangeTo || todayLocal());
                  setRecordView('day');
                }}
                className={tabBtn(recordView === 'day')}
              >
                Daily Summary
              </button>
            </div>
            <span role="status" aria-live="polite" className="shrink-0 text-xs font-medium text-slate-500">
              {POLLING_MODE ? '● Auto-refresh enabled · every 60 seconds' : liveConnected ? '● Live updates connected' : '○ Live updates unavailable · use Refresh'}
            </span>
            </div>
            <p className="w-full max-w-3xl text-xs leading-5 text-slate-500">
              {recordView === 'formatted'
                ? 'Editable four-slot attendance table. Auto chooses punch mappings, the crossed-circle excludes a slot, and restore returns to automatic mapping.'
                : recordView === 'day'
                  ? 'Organized view — device mistakes like a second check-in where a check-out was intended are auto-fixed, and overtime counts only after office hours.'
                  : 'Punch Details include device, manual, imported and corrected entries. They are not immutable original device evidence.'}
            </p>
          </div>

          {recordView === 'day' && (
          <div className="flex flex-wrap items-end gap-2">
            {recordView === 'day' && (
              <div>
                <label className="mb-1 block text-[10px] font-bold uppercase tracking-[0.08em] text-slate-500">Date</label>
                <div className="flex items-center overflow-hidden rounded-lg border border-slate-200 bg-white">
                  <button type="button" onClick={() => setDate(addDays(date, -1))} className="px-2.5 py-2 text-slate-500 hover:bg-slate-50" aria-label="Previous day">‹</button>
                  {isBs ? (
                    <BsDatePicker value={date ? adToBs(date) : ''} onChange={(bs) => setDate(bsToAd(bs))} className="min-w-36" />
                  ) : (
                    <input
                      type="date"
                      aria-label="Daily summary date"
                      value={date}
                      onChange={(event) => setDate(event.target.value)}
                      className="min-w-36 border-x border-slate-200 px-3 py-2 text-sm outline-none"
                    />
                  )}
                  <button type="button" onClick={() => setDate(addDays(date, 1))} className="px-2.5 py-2 text-slate-500 hover:bg-slate-50" aria-label="Next day">›</button>
                </div>
              </div>
            )}

            <div className="min-w-48">
              <label className="mb-1 block text-[10px] font-bold uppercase tracking-[0.08em] text-slate-500">Department</label>
              <select value={filterDept} onChange={(event) => setFilterDept(event.target.value)} className="select !py-2">
                <option value="">All departments</option>
                {departments.map((department) => (
                  <option key={department.id} value={department.id}>{department.name}</option>
                ))}
              </select>
            </div>

            {recordView === 'records' && (
              <div className="min-w-48">
                <label className="mb-1 block text-[10px] font-bold uppercase tracking-[0.08em] text-slate-500">Employee</label>
                <select value={filterEmp} onChange={(event) => setFilterEmp(event.target.value)} className="select !py-2">
                  <option value="">All employees</option>
                  {employees.map((employee) => (
                    <option key={employee.id} value={employee.id}>
                      {employee.employee_id} · {employee.first_name} {employee.last_name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <Button
              variant="secondary"
              size="sm"
              onClick={handleManualRefresh}
              loading={refreshing}
            >
              {!refreshing && ICONS.refresh}
              {refreshing ? 'Refreshing...' : 'Refresh'}
            </Button>
          </div>
          )}
      {recordView !== 'formatted' && (
      <div className="space-y-4 border-t border-slate-100 pt-4">
        {recordView === 'records' && (
          <div className="grid min-w-0 gap-3 sm:grid-cols-2 xl:max-w-2xl">
            <div className="min-w-0">
              <label className="mb-1 block text-xs font-semibold text-slate-600">From ({isBs ? 'BS' : 'AD'})</label>
              {isBs ? (
                <BsDatePicker
                  value={selectedRangeFrom ? adToBs(selectedRangeFrom) : ''}
                  onChange={(bs) => changeRangeBoundary('from', bsToAd(bs))}
                  className="w-full"
                />
              ) : (
                <input
                  type="date"
                  aria-label="From date"
                  value={selectedRangeFrom}
                  onChange={(event) => changeRangeBoundary('from', event.target.value)}
                  className="w-full min-w-0 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800 outline-none focus:border-blue-400"
                />
              )}
            </div>
            <div className="min-w-0">
              <label className="mb-1 block text-xs font-semibold text-slate-600">To ({isBs ? 'BS' : 'AD'})</label>
              {isBs ? (
                <BsDatePicker
                  value={selectedRangeTo ? adToBs(selectedRangeTo) : ''}
                  onChange={(bs) => changeRangeBoundary('to', bsToAd(bs))}
                  className="w-full"
                />
              ) : (
                <input
                  type="date"
                  aria-label="To date"
                  value={selectedRangeTo}
                  onChange={(event) => changeRangeBoundary('to', event.target.value)}
                  className="w-full min-w-0 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800 outline-none focus:border-blue-400"
                />
              )}
            </div>
          </div>
        )}

        {recordView === 'records' && selectedMonth && (
          <Button variant="secondary" size="sm" onClick={() => { setCustomFrom(selectedMonth.from); setCustomTo(selectedMonth.to); }}>
            Full month of From date ({dateSystem})
          </Button>
        )}
        <div className={recordView === 'records'
          ? 'grid min-w-0 gap-3 sm:grid-cols-2 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.35fr)_auto] xl:items-end'
          : 'flex min-w-0 flex-wrap items-end gap-3'}>
          {recordView === 'records' && (
            <>
              <div className="min-w-0">
                <label className="mb-1 block text-xs font-semibold text-slate-600">Department</label>
                <select value={filterDept} onChange={(event) => setFilterDept(event.target.value)} className="select w-full !py-2">
                  <option value="">All departments</option>
                  {departments.map((department) => <option key={department.id} value={department.id}>{department.name}</option>)}
                </select>
              </div>
              <div className="min-w-0">
                <label className="mb-1 block text-xs font-semibold text-slate-600">Employee</label>
                <select value={filterEmp} onChange={(event) => setFilterEmp(event.target.value)} className="select w-full !py-2">
                  <option value="">All employees</option>
                  {employees.map((employee) => <option key={employee.id} value={employee.id}>{employee.employee_id} · {employee.first_name} {employee.last_name}</option>)}
                </select>
              </div>
            </>
          )}
          <div className="min-w-0">
            <label className="mb-1 block text-xs font-semibold text-slate-600">Export contents</label>
          <select
            aria-label="Export contents"
            value={exportData}
            onChange={(event) => setExportData(event.target.value)}
            className="w-full min-w-0 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 outline-none"
          >
            <option value="both">Daily Summary + Punch Details</option>
            <option value="organized">Daily Summary Only</option>
            <option value="raw">Punch Details Only</option>
          </select>
          </div>

          <div className="flex min-w-0 flex-wrap items-center gap-2">
          {recordView === 'records' && (
            <Button variant="secondary" size="sm" onClick={handleManualRefresh} loading={refreshing}>
              {!refreshing && ICONS.refresh}
              {refreshing ? 'Refreshing...' : 'Refresh'}
            </Button>
          )}
          <Button size="sm" variant="secondary"
            onClick={handleExportAttendance}
            loading={exporting}
            disabled={!!rangeValidationError}>
            {exporting ? 'Exporting Excel…' : 'Export Excel (.xlsx)'}
          </Button>
          </div>
        </div>
      </div>
      )}


        </div>
      </div>

      {recordView === 'records' && (
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {[
          {
            label: 'Total Records',
            value: !recordsScopeStale && recordsLoadedScope ? recordCounts.total : '—',
            tone: 'blue',
            icon: <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5h6m-6 4h6m-6 4h4M7 3h10a2 2 0 012 2v14a2 2 0 01-2 2H7a2 2 0 01-2-2V5a2 2 0 012-2z" /></svg>,
          },
          {
            label: 'Employees',
            value: !recordsScopeStale && recordsLoadedScope ? recordCounts.employees : '—',
            tone: 'indigo',
            icon: <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 21v-2a4 4 0 00-4-4H6a4 4 0 00-4 4v2m7-10a4 4 0 100-8 4 4 0 000 8zm13 10v-2a4 4 0 00-3-3.87M16 3.13a4 4 0 010 7.75" /></svg>,
          },
          {
            label: 'Check Ins',
            value: !recordsScopeStale && recordsLoadedScope ? recordCounts.check_ins : '—',
            tone: 'emerald',
            icon: <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>,
          },
          {
            label: 'Check Outs',
            value: !recordsScopeStale && recordsLoadedScope ? recordCounts.check_outs : '—',
            tone: 'blue',
            icon: <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12H9m0 0 3-3m-3 3 3 3m9-3a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>,
          },
        ].map((stat) => {
          const toneClasses = {
            blue: 'bg-blue-50 text-blue-600',
            indigo: 'bg-indigo-50 text-indigo-600',
            emerald: 'bg-emerald-50 text-emerald-600',
          };
          return (
            <div key={stat.label} className="card flex min-h-28 items-center gap-4 px-5 py-4">
              <div className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-xl ${toneClasses[stat.tone]}`}>
                {stat.icon}
              </div>
              <div>
                <p className="text-xs font-bold uppercase tracking-[0.04em] text-slate-500">{stat.label}</p>
                <p className="mt-1 text-3xl font-semibold tracking-tight text-slate-950">{stat.value}</p>
              </div>
            </div>
          );
        })}
      </div>
      )}

      {recordView === 'records' && selected.size > 0 && !recordsUnsafeToEdit && (
        <div className="sticky top-20 z-10 rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 shadow-sm">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="text-sm font-semibold text-blue-900">
                {selected.size} record{selected.size === 1 ? '' : 's'} selected
              </p>
              <p className="mt-0.5 text-xs text-blue-700">
                Bulk delete requires an audit reason and is logged by the backend.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="ghost" size="sm" onClick={() => setSelected(new Set())}>Clear selection</Button>
              <Button variant="danger" size="sm" onClick={handleBulkDelete}>
                {ICONS.trash}
                Delete selected
              </Button>
            </div>
          </div>
        </div>
      )}

      <Modal open={showAdd} title="Add Attendance Record" subtitle="Manually create a single attendance entry" onClose={() => { setShowAdd(false); setError(''); }} footer={
        <>
          <Button variant="secondary" onClick={() => setShowAdd(false)}>Cancel</Button>
          <Button type="submit" form="addForm">Add Record</Button>
        </>
      }>
        <form id="addForm" onSubmit={handleAdd} className="space-y-4">
          {error && <Alert variant="danger">{error}</Alert>}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Select label="Employee *" required value={addForm.employee_id} onChange={(e) => setAddForm({ ...addForm, employee_id: e.target.value })}>
              <option value="">Select employee</option>
              {employees.map(e => <option key={e.id} value={e.id}>{e.employee_id} – {e.first_name} {e.last_name}</option>)}
            </Select>
            {isBs ? (
              <div className="flex items-end gap-2">
                <div className="flex-1">
                  <label className="label">Date *</label>
                  <BsDatePicker value={addForm.check_time ? adToBs(addForm.check_time.split('T')[0]) : ''} onChange={(bs) => setAddForm({ ...addForm, check_time: bsToAd(bs) + (addForm.check_time?.split('T')[1] ? 'T' + addForm.check_time.split('T')[1] : '') })} className="w-full" />
                </div>
                <div className="w-32">
                  <Input label="Time *" type="time" required value={addForm.check_time?.split('T')[1] || ''} onChange={(e) => setAddForm({ ...addForm, check_time: (addForm.check_time?.split('T')[0] || todayLocal()) + 'T' + e.target.value })} />
                </div>
              </div>
            ) : (
              <Input label="Date & Time *" type="datetime-local" required value={addForm.check_time} onChange={(e) => setAddForm({ ...addForm, check_time: e.target.value })} />
            )}
            <Select label="Type *" value={addForm.check_type === 'check_out' ? (addForm.is_overtime ? 'ot_out' : 'check_out') : (addForm.is_overtime ? 'ot_in' : 'check_in')} onChange={(e) => { const v = e.target.value; if (v === 'ot_in') setAddForm({ ...addForm, check_type: 'check_in', is_overtime: true }); else if (v === 'ot_out') setAddForm({ ...addForm, check_type: 'check_out', is_overtime: true }); else setAddForm({ ...addForm, check_type: v, is_overtime: false }); }}>
              <option value="check_in">Check In</option>
              <option value="check_out">Check Out</option>
              <option value="ot_in">Overtime In</option>
              <option value="ot_out">Overtime Out</option>
            </Select>
          </div>
          <Input label="Notes" value={addForm.notes} onChange={(e) => setAddForm({ ...addForm, notes: e.target.value })} placeholder="Optional" />
          <Input label="Audit reason *" required value={addForm.override_reason} onChange={(e) => setAddForm({ ...addForm, override_reason: e.target.value })} placeholder="Why is this punch being added?" />
        </form>
      </Modal>

      <Modal open={showBulkMark} title="Bulk Mark Attendance" subtitle="Mark check-in/out for multiple employees at once" onClose={() => { setShowBulkMark(false); setError(''); }} footer={
        <>
          <Button variant="secondary" onClick={() => setShowBulkMark(false)}>Cancel</Button>
          <Button variant="success" type="submit" form="bulkForm">Mark Attendance</Button>
        </>
      }>
        <form id="bulkForm" onSubmit={handleBulkMark} className="space-y-4">
          {error && <Alert variant="danger">{error}</Alert>}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            {isBs ? (
              <div>
                <label className="label">Date *</label>
                <BsDatePicker value={bulkForm.date ? adToBs(bulkForm.date) : ''} onChange={(bs) => setBulkForm({ ...bulkForm, date: bsToAd(bs) })} className="w-full" />
              </div>
            ) : (
              <Input label="Date *" type="date" required value={bulkForm.date} onChange={(e) => setBulkForm({ ...bulkForm, date: e.target.value })} />
            )}
            <Input label="Check In Time" type="time" value={bulkForm.check_in_time} onChange={(e) => setBulkForm({ ...bulkForm, check_in_time: e.target.value })} />
            <Input label="Check Out Time" type="time" value={bulkForm.check_out_time} onChange={(e) => setBulkForm({ ...bulkForm, check_out_time: e.target.value })} />
          </div>
          <div>
            <label className="label">Mode</label>
            <div className="flex bg-gray-100 rounded-lg p-0.5">
              <button type="button" onClick={() => setBulkForm({ ...bulkForm, is_overtime: false })} className={`flex-1 px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${!bulkForm.is_overtime ? 'bg-white text-gray-800 shadow-sm' : 'text-gray-500'}`}>Standard</button>
              <button type="button" onClick={() => setBulkForm({ ...bulkForm, is_overtime: true })} className={`flex-1 px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${bulkForm.is_overtime ? 'bg-orange-500 text-white shadow-sm' : 'text-gray-500'}`}>Overtime</button>
            </div>
          </div>
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="label !mb-0">Select Employees *</label>
              <div className="flex items-center gap-2">
                <button type="button" onClick={selectAllBulk} className="text-[11px] font-medium text-blue-600 hover:underline">Select All</button>
                <span className="text-gray-300">|</span>
                <button type="button" onClick={clearBulk} className="text-[11px] font-medium text-gray-500 hover:underline">Clear</button>
              </div>
            </div>
            <input
              type="search"
              value={bulkSearch}
              onChange={(e) => setBulkSearch(e.target.value)}
              placeholder="Search by name or employee ID..."
              className="w-full mb-2 px-3 py-1.5 border border-gray-200 rounded-lg text-xs focus:outline-none focus:ring-1 focus:ring-blue-500"
            />
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-56 overflow-y-auto border border-gray-200 rounded-lg p-3">
              {filteredBulkEmployees.map(emp => (
                <label key={emp.id} className="flex items-center gap-2 text-sm hover:bg-gray-50 p-1.5 rounded cursor-pointer min-w-0">
                  <input type="checkbox" checked={bulkForm.employee_ids.includes(emp.id)} onChange={() => toggleBulkEmp(emp.id)} className="shrink-0 rounded border-gray-300 text-blue-600 focus:ring-blue-500" />
                  <span className="shrink-0 font-mono text-xs text-gray-500">{emp.employee_id}</span>
                  <span className="flex-1 text-gray-700 truncate min-w-0">{emp.first_name} {emp.last_name}</span>
                </label>
              ))}
              {filteredBulkEmployees.length === 0 && (
                <p className="col-span-full text-xs text-gray-400 py-4 text-center">No employees match your search</p>
              )}
            </div>
            <p className="text-xs text-gray-400 mt-1.5">{bulkForm.employee_ids.length} of {employees.length} employees selected</p>
            <Input label="Audit reason *" required value={bulkForm.override_reason} onChange={(e) => setBulkForm({ ...bulkForm, override_reason: e.target.value })} placeholder="Why are these punches being added?" />
          </div>
        </form>
      </Modal>

      <Modal open={!!correctionTarget} title={`Correct Day Status`}
        subtitle={correctionTarget ? `${correctionTarget.emp_name} · ${fmtDate(correctionTarget.correctionDate)}` : ''}
        onClose={() => setCorrectionTarget(null)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setCorrectionTarget(null)}>Cancel</Button>
            <Button type="submit" form="correctionForm" loading={savingCorrection} disabled={summaryUnsafeToEdit}>Save Correction</Button>
          </>
        }>
        <form id="correctionForm" onSubmit={saveCorrection} className="space-y-4">
          {error && <Alert variant="danger">{error}</Alert>}
          <Select label="Day Status *" value={correctionForm.status} onChange={(e) => setCorrectionForm({ ...correctionForm, status: e.target.value })}>
            <option value="">Clear correction (auto-detect)</option>
            {CORRECTION_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
          </Select>
          <Input label="Note" value={correctionForm.note} onChange={(e) => setCorrectionForm({ ...correctionForm, note: e.target.value })} placeholder="Optional note for the audit trail" />
          <p className="text-xs text-gray-400">
            Present-like statuses (Present, Half Day, Official Duty, WFH, Training, Business Trip) count the day as present;
            Absent and Leave count it as unpaid leave. Correcting a day re-runs the sandwich policy for this employee.
          </p>
        </form>
      </Modal>

      {recordView === 'day' && totalRepairs > 0 && (
        <div className="card !p-3 flex items-center gap-3 border-amber-200 bg-amber-50">
          <svg className="w-5 h-5 text-amber-500 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
          <p className="text-amber-700 text-sm flex-1">
            {totalRepairs} mis-typed device punch{totalRepairs === 1 ? '' : 'es'} auto-fixed in this summary. View <button onClick={() => setRecordView('records')} className="underline font-semibold">Punch Details</button> to see each original entry and why it was fixed.
          </p>
        </div>
      )}

      {recordView === 'formatted' ? (
        <FormattedAttendanceTable
          initialFrom={selectedRange.from || toDateStrLocal(new Date(new Date(`${todayLocal()}T00:00:00`).getTime() - 29 * 86400000))}
          initialTo={selectedRange.to || todayLocal()}
          onDateRangeChange={(from, to) => { setCustomFrom(from); setCustomTo(to); }}
          initialEmployeeId={filterEmp}
          initialDepartmentId={filterDept}
          employees={employees}
          departments={departments}
          onAttendanceChanged={async () => {
            if (recordView !== 'formatted') await loadRecords();
          }}
          onRefresh={loadMeta}
          refreshToken={formattedRefreshToken}
        />
      ) : recordView === 'day' ? (
        <div className="card overflow-hidden">
          {loadingSummary && !summaryLoadedScope ? (
            <LoadingScreen message="Loading summary..." />
          ) : summaryLoadError && !summaryLoadedScope ? (
            <p className="p-6 text-center text-sm text-slate-600">Daily Summary unavailable. Use Retry above.</p>
          ) : filteredDailySummary.length === 0 ? (
            <EmptyState
              icon={<svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" /></svg>}
              title="No summary data"
              message="No summary data for this date" />
          ) : (
            <div className="p-4">
              {filteredDailySummary.map((emp) => {
                const fmt = (dt) => dt ? new Date(dt).toLocaleString('en-US', { hour: '2-digit', minute: '2-digit' }) : '---';
                const fmtFull = (dt) => dt ? new Date(dt).toLocaleString('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '---';

                function parseEvents(csvStr, isOT) {
                  if (!csvStr || typeof csvStr !== 'string') return [];
                  return csvStr.split(',').map(s => s.trim()).filter(Boolean).map(t => ({
                    time: new Date(t),
                    label: isOT ? 'OT Out' : 'Check Out',
                    isOT,
                  }));
                }

                const events = [
                  ...parseEvents(emp.check_ins, false).map(e => ({ ...e, label: 'Check In' })),
                  ...parseEvents(emp.check_outs, false).map(e => ({ ...e, label: 'Check Out' })),
                  ...parseEvents(emp.ot_check_ins, true).map(e => ({ ...e, label: 'OT In' })),
                  ...parseEvents(emp.ot_check_outs, true).map(e => ({ ...e, label: 'OT Out' })),
                ].sort((a, b) => a.time - b.time);

                const isExpanded = expandedEmp === emp.employee_id;
                const meta = STATUS_META[emp.status] || STATUS_META.not_joined;
                const statusColor = { bg: meta.bg, badge: meta.badge };

                const eventBadge = (ev) => ({
                  'Check In': 'bg-emerald-50 text-emerald-600 border-emerald-200',
                  'Check Out': 'bg-blue-50 text-blue-600 border-blue-200',
                  'OT In': 'bg-orange-50 text-orange-600 border-orange-200',
                  'OT Out': 'bg-rose-50 text-rose-600 border-rose-200',
                }[ev.label] || 'bg-gray-50 text-gray-600 border-gray-200');

                const eventIcons = { 'Check In': '\u25B6', 'Check Out': '\u25C0', 'OT In': '\u2B06', 'OT Out': '\u2B07' };

                return (
                  <div key={emp.employee_id} className={`mb-3 rounded-xl border ${statusColor.bg} overflow-hidden transition-shadow hover:shadow-sm`}>
                    <div
                      className="flex flex-wrap items-center gap-3 px-4 py-3 cursor-pointer select-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500"
                      role="button"
                      tabIndex={0}
                      aria-expanded={isExpanded}
                      aria-label={'Toggle attendance details for ' + emp.emp_name}
                      onClick={() => setExpandedEmp(isExpanded ? null : emp.employee_id)}
                      onKeyDown={(event) => {
                        if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) {
                          event.preventDefault();
                          setExpandedEmp(isExpanded ? null : emp.employee_id);
                        }
                      }}
                    >
                      <div className="w-9 h-9 rounded-full bg-white border border-gray-200 flex items-center justify-center text-gray-600 text-sm font-bold shrink-0 shadow-sm">
                        {(emp.emp_name || '?')[0]}
                      </div>
                      <div className="min-w-0">
                        <p className="font-semibold text-gray-800 text-sm leading-tight">{emp.emp_name}</p>
                        <p className="text-gray-400 text-[11px] font-mono">{emp.emp_code} &middot; {emp.department_name || '---'}</p>
                      </div>

                      <div className="flex-1 min-w-0 px-2">
                        {events.length === 0 ? (
                          <span className="text-gray-300 text-xs italic">No operations recorded</span>
                        ) : (
                          <div className="flex items-center gap-1.5 overflow-x-auto py-0.5">
                            {events.map((ev, i) => (
                              <div key={i} className="flex items-center gap-1 shrink-0">
                                {i > 0 && <div className="w-4 h-px bg-gray-200" />}
                                <span className={`px-2 py-0.5 rounded-md text-[11px] font-mono font-semibold whitespace-nowrap border ${eventBadge(ev)}`}>
                                  {eventIcons[ev.label]} {fmt(ev.time)}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="flex items-center gap-3 shrink-0">
                        <div className="text-right">
                          <div className="text-[10px] text-gray-400">Reg</div>
                          <div className="text-xs font-mono text-gray-700">{emp.regular_hours != null ? emp.regular_hours.toFixed(2) + 'h' : '---'}</div>
                        </div>
                        <div className="text-right">
                          <div className="text-[10px] text-orange-400">OT</div>
                          <div className="text-xs font-mono text-orange-600">{emp.ot_hours != null ? emp.ot_hours.toFixed(2) + 'h' : '0.00h'}</div>
                        </div>
                        <div className="text-right">
                          <div className="text-[10px] text-gray-400">Total</div>
                          <div className="text-xs font-mono text-gray-800 font-semibold">{emp.working_hours != null ? emp.working_hours.toFixed(2) + 'h' : '---'}</div>
                        </div>
                        <div className="w-14 text-right">
                          <span className={`badge !text-[10px] ${statusColor.badge}`}>
                            {meta.label}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={(ev) => { ev.stopPropagation(); setHistoryTarget({ mode: 'employee', employeeId: emp.employee_id, employeeName: emp.emp_name, date }); }}
                          className="shrink-0 rounded-md border border-indigo-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-50"
                        >History</button>
                        {canCorrect && emp.status !== 'not_joined' && (
                          <button
                            type="button"
                            onClick={(ev) => { ev.stopPropagation(); openCorrection(emp); }}
                            disabled={summaryUnsafeToEdit}
                            className="shrink-0 px-2.5 py-1 rounded-md text-[11px] font-semibold border border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100 transition-colors disabled:cursor-not-allowed disabled:opacity-40"
                          >
                            {emp.day_status_correction ? 'Edit' : 'Correct'}
                          </button>
                        )}
                        {events.length > 0 && (
                          <svg className={`w-4 h-4 text-gray-400 transition-transform ${isExpanded ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                          </svg>
                        )}
                      </div>
                    </div>
                    {isExpanded && events.length > 0 && (
                      <div className="bg-gray-50 px-4 py-3 border-t border-gray-100">
                        <table className="w-full text-xs">
                          <thead>
                            <tr className="text-gray-400 uppercase tracking-wider text-[10px]">
                              <th className="text-left py-1 pr-4">#</th>
                              <th className="text-left py-1 pr-4">Operation</th>
                              <th className="text-left py-1 pr-4">Mode</th>
                              <th className="text-left py-1 pr-4">Time</th>
                              <th className="text-left py-1 pr-4">Duration</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-gray-200">
                            {(() => {
                              const rows = [];
                              const regSessions = emp.sessions || [];
                              const otSessions = emp.ot_sessions || [];
                              let sessionIdx = 0;
                              let otIdx = 0;
                              for (let i = 0; i < events.length; i++) {
                                const ev = events[i];
                                let dur = '---';
                                if (!ev.isOT && ev.label === 'Check In' && regSessions[sessionIdx]) {
                                  const s = regSessions[sessionIdx];
                                  if (s.out) dur = ((new Date(s.out) - new Date(s.in)) / 3600000).toFixed(2) + 'h';
                                  sessionIdx++;
                                }
                                if (ev.isOT && ev.label === 'OT In' && otSessions[otIdx]) {
                                  const s = otSessions[otIdx];
                                  if (s.out) dur = ((new Date(s.out) - new Date(s.in)) / 3600000).toFixed(2) + 'h';
                                  otIdx++;
                                }
                                rows.push(
                                  <tr key={i} className="hover:bg-white">
                                    <td className="py-1.5 pr-4 text-gray-400">{i + 1}</td>
                                    <td className="py-1.5 pr-4">
                                      <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                                        ev.label === 'Check In' ? 'bg-emerald-100 text-emerald-700' :
                                        ev.label === 'Check Out' ? 'bg-blue-100 text-blue-700' :
                                        ev.label === 'OT In' ? 'bg-orange-100 text-orange-700' :
                                        'bg-red-100 text-red-700'
                                      }`}>{ev.label}</span>
                                    </td>
                                    <td className="py-1.5 pr-4 text-gray-500">{ev.isOT ? 'Overtime' : 'Standard'}</td>
                                    <td className="py-1.5 pr-4 font-mono text-gray-600">{fmtFull(events[i].time)}</td>
                                    <td className="py-1.5 pr-4 font-mono text-gray-600">{dur}</td>
                                  </tr>
                                );
                              }
                              return rows;
                            })()}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : recordView === 'employees' && matrixDates.length > 0 ? (
        <div className="card overflow-hidden">
          <div className="border-b border-gray-100 px-4 py-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-gray-800">Attendance by day</h3>
              <p className="text-xs text-gray-500">Select a date heading to sort by its first recorded punch. Dates show English and Bikram Sambat.</p>
            </div>
            <span className="text-xs text-gray-500">{sortedMatrixEmployees.length} employees · {matrixDates.length} days</span>
          </div>
          <div className="table-wrap max-h-[70vh]">
            <table className="table min-w-max">
              <thead className="sticky top-0 z-20">
                <tr>
                  <th className="th sticky left-0 z-30 min-w-56 bg-slate-50">
                    <button type="button" onClick={() => toggleSort(matrixSort, setMatrixSort, 'name')} aria-label={`Sort by employee name ${sortIndicator(matrixSort, 'name')}`} className="font-semibold hover:text-blue-700">
                      Employee {sortIndicator(matrixSort, 'name')}
                    </button>
                  </th>
                  {matrixDates.map((day, index) => {
                    const [bsYear, bsMonth, bsDay] = adToBs(day).split('-').map(Number);
                    const englishDate = formatEnglishDate(day);
                    const nepaliDate = `${bsMonthName(bsMonth)} ${bsDay}${bsYear ? `, ${bsYear}` : ''}`;
                    return (
                      <th key={day} className="th min-w-28 px-2 text-center">
                        <button type="button" onClick={() => toggleSort(matrixSort, setMatrixSort, day)}
                          aria-label={`Sort by ${englishDate}, ${nepaliDate} ${sortIndicator(matrixSort, day)}`}
                          className="flex w-full flex-col items-center gap-0.5 hover:text-blue-700">
                          <span className="font-bold text-slate-700">D{index + 1} {sortIndicator(matrixSort, day)}</span>
                          <span className="text-[10px] font-medium text-slate-600">{isBs ? nepaliDate : englishDate}</span>
                          <span className="text-[10px] text-indigo-600">{isBs ? englishDate : nepaliDate}</span>
                        </button>
                      </th>
                    );
                  })}
                  <th className="th min-w-20 text-center">Days</th>
                  <th className="th min-w-20 text-center">Punches</th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr><td colSpan={matrixDates.length + 3}><LoadingScreen message="Loading attendance matrix..." /></td></tr>
                ) : sortedMatrixEmployees.length === 0 ? (
                  <tr><td colSpan={matrixDates.length + 3}><EmptyState title="No employees found" message="No employees match the current filters." /></td></tr>
                ) : sortedMatrixEmployees.map((employee) => {
                  const daysWithRecords = matrixDates.filter((day) => employee.dayRecords.has(day)).length;
                  return (
                    <tr key={employee.employee_id} className="tr-hover">
                      <td className="td sticky left-0 z-10 min-w-56 bg-white">
                        <div className="font-medium text-gray-800">{employee.emp_name}</div>
                        <div className="text-[10px] font-mono text-gray-400">{employee.emp_code} · {employee.department_name || 'No department'}</div>
                      </td>
                      {matrixDates.map((day) => {
                        const dayRecords = employee.dayRecords.get(day) || [];
                        const checkIns = dayRecords.filter((record) => record.check_type === 'check_in');
                        const checkOuts = dayRecords.filter((record) => record.check_type === 'check_out');
                        const firstIn = checkIns.map((record) => record.check_time).sort()[0];
                        const lastOut = checkOuts.map((record) => record.check_time).sort().at(-1);
                        return (
                          <td key={day} className={`td min-w-28 px-2 text-center ${dayRecords.length ? 'bg-emerald-50/50' : ''}`}>
                            <button type="button" disabled={!dayRecords.length}
                              onClick={() => { setDate(day); setRecordView('day'); }}
                              aria-label={dayRecords.length ? `${formatEnglishDate(day)} ${formatBsDate(day)}, ${checkIns.length} check-ins, ${checkOuts.length} check-outs. Open day summary.` : `${formatEnglishDate(day)} ${formatBsDate(day)}, no punches recorded`}
                              className={`flex w-full flex-col items-center gap-0.5 rounded px-1 py-1 text-[10px] ${dayRecords.length ? 'hover:bg-emerald-100' : 'cursor-default text-gray-300'}`}>
                              {firstIn && <span className="text-emerald-700">IN {formatClock(firstIn)}</span>}
                              {lastOut && <span className="text-blue-700">OUT {formatClock(lastOut)}</span>}
                              {dayRecords.length > (checkIns.length ? 1 : 0) + (checkOuts.length ? 1 : 0) && (
                                <span className="text-gray-500">+{dayRecords.length - (checkIns.length ? 1 : 0) - (checkOuts.length ? 1 : 0)} punches</span>
                              )}
                              {!dayRecords.length && <span>—</span>}
                            </button>
                          </td>
                        );
                      })}
                      <td className="td text-center font-medium text-gray-700">{daysWithRecords}</td>
                      <td className="td text-center font-medium text-gray-700">{employee.records}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ) : recordView === 'employees' ? (
        <div className="card overflow-hidden">
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th className="th">
                    <button type="button" onClick={() => toggleSort(employeeSort, setEmployeeSort, 'name')} aria-label={`Sort employees ${sortIndicator(employeeSort, 'name')}`} className="font-semibold hover:text-blue-700">
                      Employee {sortIndicator(employeeSort, 'name')}
                    </button>
                  </th>
                  <th className="th">Department</th>
                  <th className="th">
                    <button type="button" onClick={() => toggleSort(employeeSort, setEmployeeSort, 'days')} className="font-semibold hover:text-blue-700">
                      Active Days {sortIndicator(employeeSort, 'days')}
                    </button>
                  </th>
                  <th className="th">
                    <button type="button" onClick={() => toggleSort(employeeSort, setEmployeeSort, 'records')} className="font-semibold hover:text-blue-700">
                      Punches {sortIndicator(employeeSort, 'records')}
                    </button>
                  </th>
                  <th className="th">Check Ins</th>
                  <th className="th">Check Outs</th>
                  <th className="th">First Record</th>
                  <th className="th">
                    <button type="button" onClick={() => toggleSort(employeeSort, setEmployeeSort, 'last_record')} className="font-semibold hover:text-blue-700">
                      Latest Record {sortIndicator(employeeSort, 'last_record')}
                    </button>
                  </th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr><td colSpan="8"><LoadingScreen message="Loading employee summary..." /></td></tr>
                ) : sortedEmployeeSummary.length === 0 ? (
                  <tr><td colSpan="8"><EmptyState title="No employee attendance" message={`No attendance records found for ${rangeLabel.toLowerCase()}.`} /></td></tr>
                ) : sortedEmployeeSummary.map((employee) => (
                  <tr key={employee.employee_id} className="tr-hover">
                    <td className="td">
                      <button type="button" onClick={() => { setFilterEmp(String(employee.employee_id)); setRecordView('records'); }} className="text-left">
                        <span className="block font-medium text-gray-800 hover:text-blue-700">{employee.emp_name}</span>
                        <span className="text-gray-400 text-[10px] font-mono">{employee.emp_code}</span>
                      </button>
                    </td>
                    <td className="td text-gray-500 text-xs">{employee.department_name || '—'}</td>
                    <td className="td text-gray-700">{employee.days}</td>
                    <td className="td text-gray-700">{employee.records}</td>
                    <td className="td text-emerald-700">{employee.check_ins}</td>
                    <td className="td text-blue-700">{employee.check_outs}</td>
                    {[employee.first_record, employee.last_record].map((dateTime, index) => (
                      <td key={index} className="td text-xs">
                        <span className="block text-gray-700">{isBs ? formatBsDate(dateTime, true) : formatEnglishDate(dateTime)}</span>
                        <span className="block text-gray-500">{isBs ? formatEnglishDate(dateTime) : formatBsDate(dateTime)} · {formatClock(dateTime)}</span>
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="attendance-records-card">
          <div className="table-wrap">
            <table className="attendance-records-table">
              <thead>
                <tr>
                  <th className="th w-10"><input type="checkbox" aria-label="Select all attendance records" checked={selected.size === records.length && records.length > 0} onChange={toggleSelectAll} disabled={recordsUnsafeToEdit} className="rounded border-gray-300 text-blue-600 focus:ring-blue-500" /></th>
                  <th className="th">
                    <button type="button" onClick={() => toggleSort(recordSort, setRecordSort, 'employee')} aria-label={`Sort records by employee ${sortIndicator(recordSort, 'employee')}`} className="font-semibold hover:text-blue-700">
                      Employee {sortIndicator(recordSort, 'employee')}
                    </button>
                  </th>
                  <th className="th">Department</th>
                  <th className="th">Mode</th>
                  <th className="th">Type</th>
                  <th className="th">
                    <button type="button" onClick={() => toggleSort(recordSort, setRecordSort, 'check_time')} aria-label={`Sort records by date and time ${sortIndicator(recordSort, 'check_time')}`} className="font-semibold hover:text-blue-700">
                      {selectedRange.from === selectedRange.to ? 'Time' : 'Date & Time'} {sortIndicator(recordSort, 'check_time')}
                    </button>
                  </th>
                  <th className="th">Source</th>
                  <th className="th">Notes</th>
                  <th className="th text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {loading && !recordsLoadedScope ? (
                  <tr><td colSpan="9"><LoadingScreen message="Loading punch details..." /></td></tr>
                ) : recordsLoadError && !recordsLoadedScope ? (
                  <tr><td colSpan="9" className="px-6 py-8 text-center text-sm text-slate-600">Punch Details unavailable. Use Retry above.</td></tr>
                ) : records.length === 0 ? (
                  <tr><td colSpan="9">
                    <EmptyState
                      icon={<svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" /></svg>}
                      title="No punches match these dates and filters"
                      message={`No punches found for ${rangeLabel.toLowerCase()}. Check the dates and device mapping; importing employees alone does not create attendance punches.`} />
                    <div className="flex flex-wrap justify-center gap-2 pb-5">
                      {(filterEmp || filterDept) && (
                        <Button size="sm" variant="secondary" onClick={() => { setFilterEmp(''); setFilterDept(''); setRecordPage(1); }}>Clear employee and department filters</Button>
                      )}
                      <Link to="/device-data-transfer" className="inline-flex items-center rounded-lg border border-blue-200 px-3 py-2 text-xs font-medium text-blue-700 hover:bg-blue-50">
                        Check imported punches and mappings
                      </Link>
                    </div>
                  </td></tr>
                ) : (
                  sortedRecords.map(rec => {
                    return (
                      <tr key={rec.id} className={`tr-hover ${selected.has(rec.id) ? '!bg-blue-50' : ''}`}>
                        {editingId === rec.id ? (
                          <>
                            <td className="td"><input type="checkbox" aria-label={`Selected attendance record for ${rec.emp_name}`} checked className="rounded" disabled /></td>
                            <td className="td font-medium"><span className="text-gray-400 text-xs mr-1 font-mono">{rec.emp_code}</span>{rec.emp_name}</td>
                            <td className="td text-gray-500 text-xs">{rec.department_name || '—'}</td>
                            <td className="td">
                              <span className={`badge !text-[10px] ${editForm.is_overtime ? 'badge-orange' : 'badge-gray'}`}>
                                {editForm.is_overtime ? 'OT' : 'Std'}
                              </span>
                            </td>
                            <td className="td">
                              <select
                                value={editForm.check_type === 'check_out' ? (editForm.is_overtime ? 'ot_out' : 'check_out') : (editForm.is_overtime ? 'ot_in' : 'check_in')}
                                onChange={(e) => { const v = e.target.value; if (v === 'ot_in') setEditForm({ ...editForm, check_type: 'check_in', is_overtime: true }); else if (v === 'ot_out') setEditForm({ ...editForm, check_type: 'check_out', is_overtime: true }); else setEditForm({ ...editForm, check_type: v, is_overtime: false }); }}
                                className="select !w-32 !py-1.5 !text-xs"
                              >
                                <option value="check_in">Check In</option>
                                <option value="check_out">Check Out</option>
                                <option value="ot_in">Overtime In</option>
                                <option value="ot_out">Overtime Out</option>
                              </select>
                            </td>
                            <td className="td">
                              {isBs ? (
                                <div className="flex items-center gap-1">
                                  <BsDatePicker value={editForm.check_time ? adToBs(editForm.check_time.split('T')[0]) : ''} onChange={(bs) => setEditForm({ ...editForm, check_time: bsToAd(bs) + (editForm.check_time?.split('T')[1] ? 'T' + editForm.check_time.split('T')[1] : '') })} className="!w-28" />
                                  <input type="time" value={editForm.check_time?.split('T')[1] || ''} onChange={(e) => setEditForm({ ...editForm, check_time: (editForm.check_time?.split('T')[0] || todayLocal()) + 'T' + e.target.value })} className="input !w-24 !py-1.5 !text-xs" />
                                </div>
                              ) : (
                                <input type="datetime-local" value={editForm.check_time} onChange={(e) => setEditForm({ ...editForm, check_time: e.target.value })} className="input !w-44 !py-1.5 !text-xs" />
                              )}
                            </td>
                            <td className="td text-xs text-gray-500">{attendanceSourceLabel(rec.source)}</td>
                            <td className="td">
                              <div className="flex min-w-44 flex-col gap-1">
                                <input value={editForm.notes} onChange={(e) => setEditForm({ ...editForm, notes: e.target.value })} className="input !py-1.5 !text-xs" placeholder="Notes" />
                                <input value={editForm.override_reason} onChange={(e) => setEditForm({ ...editForm, override_reason: e.target.value })} className="input !border-red-300 !py-1.5 !text-xs" placeholder="Audit reason *" required />
                              </div>
                            </td>
                            <td className="td text-right whitespace-nowrap">
                              <button onClick={() => saveEdit(rec.id)} className="mr-3 text-sm font-medium text-emerald-600 hover:underline">Save</button>
                              <button onClick={cancelEdit} className="text-sm text-gray-400 hover:underline">Cancel</button>
                            </td>
                          </>
                        ) : (
                          <>
                            <td className="td">
                              <input type="checkbox" aria-label={`Select attendance record for ${rec.emp_name} at ${rec.check_time}`} checked={selected.has(rec.id)} onChange={() => toggleSelect(rec.id)} disabled={recordsUnsafeToEdit} className="rounded border-gray-300 text-blue-600 focus:ring-blue-500" />
                            </td>
                            <td className="td">
                              <div className="flex items-center gap-2">
                                <div className="w-7 h-7 rounded-full bg-slate-100 flex items-center justify-center text-slate-600 text-xs font-bold">{(rec.emp_name || '?')[0]}</div>
                                <div>
                                  <p className="font-medium text-gray-800 text-sm">{rec.emp_name}</p>
                                  <p className="text-gray-400 text-[10px] font-mono">{rec.emp_code}</p>
                                </div>
                              </div>
                            </td>
                            <td className="td text-gray-500 text-xs">{rec.department_name || '—'}</td>
                            <td className="td">
                              <span className={`badge !text-[10px] ${rec.is_overtime ? 'badge-orange' : 'badge-gray'}`}>{rec.is_overtime ? 'OT' : 'Std'}</span>
                            </td>
                            <td className="td">
                              <div className="flex items-center gap-1.5">
                                <span className={`badge !text-[10px] ${rec.check_type === 'check_in' ? (rec.is_overtime ? 'badge-orange' : 'badge-green') : (rec.is_overtime ? 'badge-orange' : 'badge-blue')}`}>
                                  {rec.check_type === 'check_in' ? (rec.is_overtime ? 'Overtime In' : 'Check In') : (rec.is_overtime ? 'Overtime Out' : 'Check Out')}
                                </span>
                                {repairLookup[`${rec.employee_id}|${new Date(rec.check_time).getTime()}`] && (
                                  <span
                                    title={repairLookup[`${rec.employee_id}|${new Date(rec.check_time).getTime()}`].reason}
                                    className={repairLookup[`${rec.employee_id}|${new Date(rec.check_time).getTime()}`].treated === 'excluded' ? 'badge-red !text-[10px] cursor-help' : 'badge-yellow !text-[10px] cursor-help'}
                                  >
                                    {repairLookup[`${rec.employee_id}|${new Date(rec.check_time).getTime()}`].treated === 'excluded' ? 'Not OT' : 'Auto-fixed'}
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="td text-xs">
                              {selectedRange.from === selectedRange.to ? (
                                <>
                                  <span className="block font-mono font-medium text-gray-700">{formatClock(rec.check_time)}</span>
                                  {isBs && <span className="block text-[10px] text-indigo-500">{formatBsDate(rec.check_time)}</span>}
                                </>
                              ) : (
                                <>
                                  <span className="block text-gray-700">{isBs ? formatBsDate(rec.check_time, true) : formatEnglishDate(rec.check_time)}</span>
                                  <span className="block font-mono text-gray-500">{isBs ? `${formatEnglishDate(rec.check_time)} · ` : ''}{formatClock(rec.check_time)}</span>
                                </>
                              )}
                            </td>
                            <td className="td">
                              <span className={`text-xs font-medium ${rec.source === 'device' ? 'text-purple-600' : rec.source === 'override' ? 'text-orange-600' : 'text-gray-500'}`}>{attendanceSourceLabel(rec.source)}</span>
                            </td>
                            <td className="td text-gray-400 text-xs">{rec.notes || '—'}</td>
                            <td className="td text-right whitespace-nowrap">
                              <button type="button" onClick={() => setHistoryTarget({ mode: 'record', recordId: rec.id })} className="text-indigo-600 hover:underline text-sm font-medium mr-3">History</button>
                              <button onClick={() => startEdit(rec)} disabled={recordsUnsafeToEdit} className="text-blue-600 hover:underline text-sm font-medium mr-3">Edit</button>
                              <button onClick={() => handleDelete(rec)} disabled={recordsUnsafeToEdit} className="text-red-500 hover:underline text-sm font-medium">Delete</button>
                            </td>
                          </>
                        )}
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
          {recordView === 'records' && recordPagination.total_pages > 1 && (
            <div className="flex items-center justify-between gap-3 border-t border-slate-100 px-4 py-3">
              <p className="text-xs text-slate-500">
                Page {recordPagination.page} of {recordPagination.total_pages} · {recordPagination.total} records
              </p>
              <div className="flex items-center gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!recordPagination.has_previous || loading}
                  onClick={() => setRecordPage((page) => Math.max(1, page - 1))}
                >
                  Previous
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!recordPagination.has_next || loading}
                  onClick={() => setRecordPage((page) => page + 1)}
                >
                  Next
                </Button>
              </div>
            </div>
          )}
        </div>
      )}

      {recordView !== 'records' && recordCounts.total > 5000 && (
        <Alert variant="warning" title="Interactive summary capped">
          This browser summary is limited to the first 5,000 punches in the selected range. Use Monthly Summary or an export for the complete dataset.
        </Alert>
      )}

      {historyTarget && (
        <AttendanceHistoryPanel
          key={historyTarget.mode === 'record' ? `r-${historyTarget.recordId}` : `d-${historyTarget.employeeId}-${historyTarget.date}`}
          target={historyTarget}
          onClose={() => setHistoryTarget(null)}
        />
      )}

      <ConfirmDialog open={deleteDialog.open} title="Delete Attendance Record" message="This action will be logged in the audit trail." confirmLabel="Delete" confirmColor="red"
        onConfirm={confirmDelete} onCancel={() => setDeleteDialog({ open: false, id: null })}
        showInput inputLabel="Reason for deletion" inputValue={deleteReason} onInputChange={setDeleteReason} inputPlaceholder="Required: why is this being deleted?" inputRequired />

      <ConfirmDialog open={bulkDeleteDialog.open} title={`Delete ${bulkDeleteDialog.snapshots?.length || 0} Records`} message="All selected records will be deleted and logged in the audit trail." confirmLabel={`Delete ${bulkDeleteDialog.snapshots?.length || 0} Records`} confirmColor="red"
        onConfirm={confirmBulkDelete} onCancel={() => setBulkDeleteDialog({ open: false })}
        showInput inputLabel="Reason for bulk deletion" inputValue={deleteReason} onInputChange={setDeleteReason} inputPlaceholder="Required: reason for bulk delete" inputRequired />
    </div>
  );
}
