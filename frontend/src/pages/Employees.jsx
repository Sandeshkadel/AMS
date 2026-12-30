import { useEffect, useState } from 'react';
import api from '../services/api';
import { getSocket } from '../services/socket';
import { useDateSystem } from '../context/DateSystemContext';
import { adToBs, bsToAd } from '../utils/bikramSambat';
import BsDatePicker from '../components/ui/BsDatePicker';
import Modal from '../components/ui/Modal';
import Button from '../components/ui/Button';
import ConfirmDialog from '../components/ui/ConfirmDialog';
import PageHeader from '../components/ui/PageHeader';
import StatCard from '../components/ui/StatCard';
import Alert from '../components/ui/Alert';
import Toolbar from '../components/ui/Toolbar';
import Card from '../components/ui/Card';
import { Input, Select } from '../components/ui/Input';
import Badge from '../components/ui/Badge';
import EmptyState from '../components/ui/EmptyState';
import { LoadingScreen } from '../components/ui/Spinner';
import { useToast } from '../context/ToastContext';

export default function Employees() {
  const [employees, setEmployees] = useState([]);
  const [departments, setDepartments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [search, setSearch] = useState('');
  const [filterDept, setFilterDept] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({
    employee_id: '', first_name: '', last_name: '', email: '',
    phone: '', department_id: '', designation: '',
    device_enroll_id: '', device_display_name: '', hire_date: '',
    shift_start: '', shift_end: '',
    grace_period_minutes: '', late_threshold_minutes: '',
    working_hours_full_day: '', working_hours_half_day: '',
  });
  const [notice, setNotice] = useState(null);
  const [statusConfirm, setStatusConfirm] = useState(null);
  const [employeePage, setEmployeePage] = useState(1);
  const [pagination, setPagination] = useState({
    page: 1,
    page_size: 50,
    total: 0,
    total_pages: 1,
    has_previous: false,
    has_next: false,
  });
  const [directorySummary, setDirectorySummary] = useState({
    total: 0,
    active: 0,
    inactive: 0,
    device_enrolled: 0,
  });
  const { isBs } = useDateSystem();
  const toast = useToast();

  async function loadEmployees() {
    try {
      setLoading(true);
      const params = { page: employeePage, page_size: 50 };
      if (filterDept) params.department_id = filterDept;
      if (search) params.search = search;
      const res = await api.get('/employees', { params });
      setEmployees(res.data.employees || []);
      setPagination(res.data.pagination || {
        page: employeePage,
        page_size: 50,
        total: (res.data.employees || []).length,
        total_pages: 1,
        has_previous: false,
        has_next: false,
      });
      if (res.data.summary) setDirectorySummary(res.data.summary);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  }

  async function loadDepartments() {
    try {
      const res = await api.get('/departments');
      setDepartments(Array.isArray(res.data?.departments) ? res.data.departments : []);
    } catch (err) {
      console.error(err);
    }
  }

  useEffect(() => { loadDepartments(); }, []);
  useEffect(() => { setEmployeePage(1); }, [filterDept, search]);
  useEffect(() => { loadEmployees(); }, [filterDept, search, employeePage]);
  useEffect(() => {
    const socket = getSocket();
    if (!socket) return undefined;
    let timer = null;
    const refresh = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => loadEmployees(), 200);
    };
    for (const event of ['device:users-bulk-imported', 'device:user-imported', 'device:user-unmapped']) {
      socket.on(event, refresh);
    }
    return () => {
      if (timer) clearTimeout(timer);
      for (const event of ['device:users-bulk-imported', 'device:user-imported', 'device:user-unmapped']) {
        socket.off(event, refresh);
      }
    };
    // Refresh the active employee-directory filters when a device import ends.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterDept, search, employeePage]);

  function openCreate() {
    setEditingId(null);
    setForm({
      employee_id: '', first_name: '', last_name: '', email: '',
      phone: '', department_id: '', designation: '',
      device_enroll_id: '', device_display_name: '', hire_date: '',
      shift_start: '', shift_end: '',
      grace_period_minutes: '', late_threshold_minutes: '',
      working_hours_full_day: '', working_hours_half_day: '',
    });
    setShowForm(true);
    setError('');
  }

  function openEdit(emp) {
    setEditingId(emp.id);
    setForm({
      employee_id: emp.employee_id,
      first_name: emp.first_name,
      last_name: emp.last_name,
      email: emp.email || '',
      phone: emp.phone || '',
      department_id: emp.department_id || '',
      designation: emp.designation || '',
      device_enroll_id: emp.device_enroll_id || '',
      device_display_name: emp.device_display_name || '',
      hire_date: emp.hire_date ? emp.hire_date.split('T')[0] : '',
      shift_start: emp.shift_start || '',
      shift_end: emp.shift_end || '',
      grace_period_minutes: emp.grace_period_minutes ?? '',
      late_threshold_minutes: emp.late_threshold_minutes ?? '',
      working_hours_full_day: emp.working_hours_full_day ?? '',
      working_hours_half_day: emp.working_hours_half_day ?? '',
    });
    setShowForm(true);
    setError('');
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    setSaving(true);
    try {
      const payload = { ...form };
      if (payload.department_id === '') payload.department_id = null;
      if (payload.hire_date === '') payload.hire_date = null;

      if (editingId) {
        const res = await api.put(`/employees/${editingId}`, payload);
        const results = res.data?.device_push;
        if (Array.isArray(results) && results.length > 0) {
          const ok = results.filter(r => r.success).length;
          const failed = results.filter(r => !r.success);
          if (failed.length === 0) {
            setNotice(null);
            toast.success(`Employee updated and synced to ${ok} device(s).`);
          } else {
            setNotice({ type: 'warning', text: `Employee updated. ${ok} device(s) synced, ${failed.length} failed: ${failed.map(f => `${f.device_name || 'device'} (${f.error})`).join('; ')}.` });
          }
        } else {
          setNotice(null);
          toast.success('Employee updated.');
        }
      } else {
        await api.post('/employees', payload);
        setNotice(null);
        toast.success('Employee created.');
      }
      setShowForm(false);
      loadEmployees();
    } catch (err) {
      setError(err.response?.data?.error || 'Operation failed');
    } finally {
      setSaving(false);
    }
  }

  async function toggleActive(emp) {
    if (!emp) return;
    setStatusConfirm(null);
    try {
      await api.put(`/employees/${emp.id}`, { is_active: !emp.is_active });
      toast.success(`${emp.first_name} ${emp.last_name} ${emp.is_active ? 'deactivated' : 'activated'}.`);
      loadEmployees();
    } catch (err) {
      setNotice({ type: 'error', text: err.response?.data?.error || 'Unable to update employee status.' });
    }
  }



  const activeCount = directorySummary.active;
  const inactiveCount = directorySummary.inactive;
  const enrolledCount = directorySummary.device_enrolled;
  const employeeTotal = directorySummary.total;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Employees"
        subtitle="Manage employee identity, department assignment, attendance rules, and biometric enrollment."
        actions={
          <Button onClick={openCreate}>
            <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
            </svg>
            Add employee
          </Button>
        }
      />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Total employees" value={employeeTotal} accent="blue" />
        <StatCard label="Active" value={activeCount} accent="green" />
        <StatCard label="Inactive" value={inactiveCount} accent="red" />
        <StatCard
          label="Device enrolled"
          value={enrolledCount}
          sub={employeeTotal > 0 ? `${Math.round((enrolledCount / employeeTotal) * 100)}% coverage` : 'No employees'}
          accent="indigo"
        />
      </div>

      {notice && (
        <Alert
          variant={notice.type === 'error' ? 'danger' : notice.type}
          actions={<Button variant="ghost" size="sm" onClick={() => setNotice(null)}>Dismiss</Button>}
        >
          {notice.text}
        </Alert>
      )}

      {error && !showForm && (
        <Alert
          variant="danger"
          title="Employee action failed"
          actions={<Button variant="ghost" size="sm" onClick={() => setError('')}>Dismiss</Button>}
        >
          {error}
        </Alert>
      )}

      <Toolbar
        trailing={
          (search || filterDept) ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setSearch('');
                setFilterDept('');
              }}
            >
              Clear filters
            </Button>
          ) : null
        }
      >
        <div className="relative min-w-0 flex-1">
          <svg
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
            aria-hidden="true"
          >
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
          </svg>
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search employee name or ID"
            className="input !pl-10"
            aria-label="Search employees"
          />
        </div>
        <select
          value={filterDept}
          onChange={(event) => setFilterDept(event.target.value)}
          className="select sm:!w-56"
          aria-label="Filter by department"
        >
          <option value="">All departments</option>
          {departments.map((department) => (
            <option key={department.id} value={department.id}>{department.name}</option>
          ))}
        </select>
      </Toolbar>

      <Card
        title="Employee directory"
        subtitle={loading
          ? 'Loading employees…'
          : `${employees.length} shown · ${pagination.total} match${pagination.total === 1 ? '' : 'es'}`}
        bodyClassName="p-0"
      >
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th className="th">ID</th>
                <th className="th">Employee</th>
                <th className="th">Department</th>
                <th className="th">Designation</th>
                <th className="th">Device enroll</th>
                <th className="th">Contact</th>
                <th className="th">Shift</th>
                <th className="th">Status</th>
                <th className="th text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan="9"><LoadingScreen message="Loading employees..." /></td>
                </tr>
              ) : employees.length === 0 ? (
                <tr>
                  <td colSpan="9">
                    <EmptyState
                      title="No employees found"
                      message={search || filterDept
                        ? 'No employees match the current filters.'
                        : 'Add your first employee to start attendance tracking.'}
                      action={!search && !filterDept ? <Button size="sm" onClick={openCreate}>Add employee</Button> : null}
                    />
                  </td>
                </tr>
              ) : (
                employees.map((emp) => (
                  <tr key={emp.id} className="tr-hover">
                    <td className="td font-mono text-xs font-semibold text-slate-700">{emp.employee_id}</td>
                    <td className="td">
                      <div className="flex items-center gap-3">
                        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-slate-100 text-xs font-semibold text-slate-700">
                          {(emp.first_name || '?')[0]}
                        </div>
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium text-slate-900">
                            {emp.first_name} {emp.last_name}
                          </p>
                          {emp.email && <p className="truncate text-xs text-slate-500">{emp.email}</p>}
                        </div>
                      </div>
                    </td>
                    <td className="td text-xs text-slate-600">{emp.department_name || '—'}</td>
                    <td className="td text-xs text-slate-600">{emp.designation || '—'}</td>
                    <td className="td">
                      {emp.device_enroll_id
                        ? <Badge variant="indigo">{emp.device_enroll_id}</Badge>
                        : <span className="text-xs text-slate-400">Not enrolled</span>}
                    </td>
                    <td className="td text-xs text-slate-500">{emp.phone || '—'}</td>
                    <td className="td text-xs">
                      {emp.shift_start && emp.shift_end ? (
                        <span className="font-mono text-slate-700">{emp.shift_start}–{emp.shift_end}</span>
                      ) : (
                        <span className="text-slate-400">Default</span>
                      )}
                    </td>
                    <td className="td">
                      <button
                        type="button"
                        onClick={() => setStatusConfirm(emp)}
                        className="rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2"
                        aria-label={`${emp.is_active ? 'Deactivate' : 'Activate'} ${emp.first_name} ${emp.last_name}`}
                        title={emp.is_active ? 'Click to deactivate' : 'Click to activate'}
                      >
                        {emp.is_active ? <Badge variant="green">Active</Badge> : <Badge variant="red">Inactive</Badge>}
                      </button>
                    </td>
                    <td className="td">
                      <div className="flex items-center justify-end gap-1 whitespace-nowrap">
                        <Button variant="ghost" size="xs" onClick={() => openEdit(emp)}>Edit</Button>

                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        {pagination.total_pages > 1 && (
          <div className="flex items-center justify-between gap-3 border-t border-slate-100 px-4 py-3">
            <p className="text-xs text-slate-500">
              Page {pagination.page} of {pagination.total_pages} · {pagination.total} matching employees
            </p>
            <div className="flex items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                disabled={!pagination.has_previous || loading}
                onClick={() => setEmployeePage((page) => Math.max(1, page - 1))}
              >
                Previous
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={!pagination.has_next || loading}
                onClick={() => setEmployeePage((page) => page + 1)}
              >
                Next
              </Button>
            </div>
          </div>
        )}
      </Card>

      <Modal
        open={showForm}
        title={editingId ? 'Edit employee' : 'Add employee'}
        subtitle={editingId
          ? 'Update employee details, device enrollment, and optional shift overrides.'
          : 'Create an employee record. Device and shift details can be added now or later.'}
        onClose={() => setShowForm(false)}
        width="max-w-3xl"
        footer={
          <>
            <Button variant="secondary" onClick={() => setShowForm(false)}>Cancel</Button>
            <Button type="submit" form="empForm" loading={saving}>
              {editingId ? 'Save changes' : 'Create employee'}
            </Button>
          </>
        }
      >
        <form id="empForm" onSubmit={handleSubmit} className="space-y-7">
          {error && (
            <Alert variant="danger" title="Unable to save employee">
              {error}
            </Alert>
          )}

          <section>
            <div className="mb-4">
              <h4 className="text-sm font-semibold text-slate-900">Personal and work details</h4>
              <p className="mt-1 text-xs leading-5 text-slate-500">
                Core employee identity and organization assignment.
              </p>
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <Input
                label="Employee ID"
                required
                disabled={!!editingId}
                hint={editingId ? 'Employee ID is fixed after creation.' : undefined}
                value={form.employee_id}
                onChange={(event) => setForm({ ...form, employee_id: event.target.value })}
                className="font-mono"
              />
              <Input label="First name" required value={form.first_name} onChange={(event) => setForm({ ...form, first_name: event.target.value })} />
              <Input label="Last name" required value={form.last_name} onChange={(event) => setForm({ ...form, last_name: event.target.value })} />
              <Input label="Email" type="email" value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} />
              <Input label="Phone" value={form.phone} onChange={(event) => setForm({ ...form, phone: event.target.value })} />
              <Select label="Department" value={form.department_id} onChange={(event) => setForm({ ...form, department_id: event.target.value })}>
                <option value="">No department</option>
                {departments.map((department) => (
                  <option key={department.id} value={department.id}>{department.name}</option>
                ))}
              </Select>
              <Input label="Designation" value={form.designation} onChange={(event) => setForm({ ...form, designation: event.target.value })} />
              {isBs ? (
                <div>
                  <label className="label">Hire date</label>
                  <BsDatePicker
                    value={form.hire_date ? adToBs(form.hire_date) : ''}
                    onChange={(bs) => setForm({ ...form, hire_date: bsToAd(bs) })}
                    className="w-full"
                  />
                </div>
              ) : (
                <Input label="Hire date" type="date" value={form.hire_date} onChange={(event) => setForm({ ...form, hire_date: event.target.value })} />
              )}
            </div>
          </section>

          <section className="border-t border-slate-100 pt-6">
            <div className="mb-4">
              <h4 className="text-sm font-semibold text-slate-900">Biometric device identity</h4>
              <p className="mt-1 text-xs leading-5 text-slate-500">
                These values control how this employee is represented on connected attendance devices.
              </p>
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Input
                label="Device enroll ID"
                value={form.device_enroll_id}
                onChange={(event) => setForm({ ...form, device_enroll_id: event.target.value })}
                className="font-mono"
                hint="Leave blank until this employee is ready to be mapped to a device."
              />
              <Input
                label="Name on device"
                value={form.device_display_name}
                onChange={(event) => setForm({ ...form, device_display_name: event.target.value })}
                maxLength={24}
                hint="Maximum 24 characters. Blank uses the employee full name."
              />
            </div>
          </section>

          <section className="border-t border-slate-100 pt-6">
            <div className="mb-4">
              <h4 className="text-sm font-semibold text-slate-900">Shift overrides</h4>
              <p className="mt-1 text-xs leading-5 text-slate-500">
                Leave these fields blank to inherit the organization defaults from Settings.
              </p>
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <Input label="Shift start" type="time" value={form.shift_start} onChange={(event) => setForm({ ...form, shift_start: event.target.value })} />
              <Input label="Shift end" type="time" value={form.shift_end} onChange={(event) => setForm({ ...form, shift_end: event.target.value })} />
              <Input label="Grace period (minutes)" type="number" min="0" value={form.grace_period_minutes} onChange={(event) => setForm({ ...form, grace_period_minutes: event.target.value })} />
              <Input label="Late threshold (minutes)" type="number" min="0" value={form.late_threshold_minutes} onChange={(event) => setForm({ ...form, late_threshold_minutes: event.target.value })} />
              <Input label="Full day hours" type="number" min="1" max="16" step="0.5" value={form.working_hours_full_day} onChange={(event) => setForm({ ...form, working_hours_full_day: event.target.value })} />
              <Input label="Half day hours" type="number" min="1" max="16" step="0.5" value={form.working_hours_half_day} onChange={(event) => setForm({ ...form, working_hours_half_day: event.target.value })} />
            </div>
          </section>
        </form>
      </Modal>

      <ConfirmDialog
        open={!!statusConfirm}
        title={statusConfirm?.is_active ? 'Deactivate AMS employee?' : 'Reactivate AMS employee?'}
        message={statusConfirm?.is_active
          ? 'This is an AMS-only change. K40 enrollment remains untouched, but new biometric punches for an inactive employee may be unmatched until they are reactivated.'
          : 'This restores the AMS employee to active status. It does not recreate or modify any physical K40 enrollment.'}
        confirmLabel={statusConfirm?.is_active ? 'Deactivate in AMS' : 'Activate in AMS'}
        confirmColor={statusConfirm?.is_active ? 'red' : undefined}
        onConfirm={() => toggleActive(statusConfirm)}
        onCancel={() => setStatusConfirm(null)}
      />
    </div>
  );
}
