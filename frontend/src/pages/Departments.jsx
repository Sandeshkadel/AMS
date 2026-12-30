import { useEffect, useState } from 'react';
import api from '../services/api';
import ConfirmDialog from '../components/ui/ConfirmDialog';
import Modal from '../components/ui/Modal';
import Button from '../components/ui/Button';
import PageHeader from '../components/ui/PageHeader';
import StatCard from '../components/ui/StatCard';
import Alert from '../components/ui/Alert';
import Card from '../components/ui/Card';
import { Input, Textarea } from '../components/ui/Input';
import Badge from '../components/ui/Badge';
import EmptyState from '../components/ui/EmptyState';
import { LoadingScreen } from '../components/ui/Spinner';
import { useToast } from '../context/ToastContext';

export default function Departments() {
  const [departments, setDepartments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [form, setForm] = useState({ name: '', code: '', description: '' });
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [deleteDialog, setDeleteDialog] = useState({ open: false, id: null, name: '' });
  const toast = useToast();

  async function loadDepartments() {
    try {
      const res = await api.get('/departments');
      setDepartments(Array.isArray(res.data?.departments) ? res.data.departments : []);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { loadDepartments(); }, []);

  function openCreate() {
    setEditingId(null);
    setForm({ name: '', code: '', description: '' });
    setShowForm(true);
    setError('');
  }

  function openEdit(dept) {
    setEditingId(dept.id);
    setForm({ name: dept.name, code: dept.code, description: dept.description || '' });
    setShowForm(true);
    setError('');
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    setSaving(true);
    try {
      if (editingId) {
        await api.put(`/departments/${editingId}`, form);
        toast.success('Department updated.');
      } else {
        await api.post('/departments', form);
        toast.success('Department created.');
      }
      setShowForm(false);
      loadDepartments();
    } catch (err) {
      setError(err.response?.data?.error || 'Operation failed');
    } finally {
      setSaving(false);
    }
  }

  function handleDelete(id, name) {
    setDeleteDialog({ open: true, id, name });
  }

  async function confirmDelete() {
    try {
      await api.delete(`/departments/${deleteDialog.id}`);
      setDeleteDialog({ open: false, id: null, name: '' });
      toast.success('Department deleted.');
      loadDepartments();
    } catch (err) {
      setDeleteDialog({ open: false, id: null, name: '' });
      setError(err.response?.data?.error || 'Delete failed');
    }
  }

  const activeCount = departments.filter((department) => department.is_active).length;
  const totalEmployees = departments.reduce((sum, department) => sum + (department.employee_count || 0), 0);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Departments"
        subtitle="Organize employees into clear teams for filtering, ownership, and attendance reporting."
        actions={
          <Button onClick={openCreate}>
            <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
            </svg>
            Add department
          </Button>
        }
      />

      <div className="grid gap-3 sm:grid-cols-2">
        <StatCard
          label="Departments"
          value={departments.length}
          sub={departments.length > 0 ? `${activeCount} active` : 'No departments yet'}
          accent="blue"
        />
        <StatCard
          label="Assigned employees"
          value={totalEmployees}
          sub="Across all departments"
          accent="indigo"
        />
      </div>

      {error && !showForm && (
        <Alert
          variant="danger"
          title="Department action failed"
          actions={<Button variant="ghost" size="sm" onClick={() => setError('')}>Dismiss</Button>}
        >
          {error}
        </Alert>
      )}

      <Card
        title="Department directory"
        subtitle={loading
          ? 'Loading departments…'
          : `${departments.length} department${departments.length === 1 ? '' : 's'} · ${totalEmployees} assigned employee${totalEmployees === 1 ? '' : 's'}`}
        bodyClassName="p-0"
      >
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th className="th">Department</th>
                <th className="th">Code</th>
                <th className="th">Description</th>
                <th className="th">Employees</th>
                <th className="th">Status</th>
                <th className="th text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan="6"><LoadingScreen message="Loading departments..." /></td>
                </tr>
              ) : departments.length === 0 ? (
                <tr>
                  <td colSpan="6">
                    <EmptyState
                      title="No departments yet"
                      message="Create a department to organize employees and simplify attendance filtering."
                      action={<Button size="sm" onClick={openCreate}>Add department</Button>}
                    />
                  </td>
                </tr>
              ) : (
                departments.map((department) => (
                  <tr key={department.id} className="tr-hover">
                    <td className="td">
                      <div className="flex items-center gap-3">
                        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-blue-50 text-xs font-semibold text-blue-700">
                          {(department.name || '?')[0]}
                        </div>
                        <span className="font-medium text-slate-900">{department.name}</span>
                      </div>
                    </td>
                    <td className="td">
                      <span className="font-mono text-xs font-semibold text-slate-600">{department.code}</span>
                    </td>
                    <td className="td max-w-[320px] truncate text-xs text-slate-500">
                      {department.description || '—'}
                    </td>
                    <td className="td">
                      <Badge variant="blue">{department.employee_count || 0}</Badge>
                    </td>
                    <td className="td">
                      {department.is_active
                        ? <Badge variant="green">Active</Badge>
                        : <Badge variant="gray">Inactive</Badge>}
                    </td>
                    <td className="td">
                      <div className="flex items-center justify-end gap-1 whitespace-nowrap">
                        <Button variant="ghost" size="xs" onClick={() => openEdit(department)}>Edit</Button>
                        <Button
                          variant="ghost"
                          size="xs"
                          className="text-red-600 hover:bg-red-50 hover:text-red-700"
                          onClick={() => handleDelete(department.id, department.name)}
                        >
                          Delete
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Card>

      <Modal
        open={showForm}
        title={editingId ? 'Edit department' : 'Add department'}
        subtitle={editingId
          ? 'Update the department name, code, or description.'
          : 'Create a department for employee organization and reporting.'}
        onClose={() => setShowForm(false)}
        width="max-w-lg"
        footer={
          <>
            <Button variant="secondary" onClick={() => setShowForm(false)}>Cancel</Button>
            <Button type="submit" form="deptForm" loading={saving}>
              {editingId ? 'Save changes' : 'Create department'}
            </Button>
          </>
        }
      >
        <form id="deptForm" onSubmit={handleSubmit} className="space-y-4">
          {error && (
            <Alert variant="danger" title="Unable to save department">
              {error}
            </Alert>
          )}
          <Input
            label="Department name"
            required
            value={form.name}
            onChange={(event) => setForm({ ...form, name: event.target.value })}
            placeholder="e.g. Engineering"
          />
          <Input
            label="Department code"
            required
            value={form.code}
            onChange={(event) => setForm({ ...form, code: event.target.value })}
            placeholder="e.g. ENG"
            className="font-mono uppercase"
          />
          <Textarea
            label="Description"
            rows={3}
            value={form.description}
            onChange={(event) => setForm({ ...form, description: event.target.value })}
            placeholder="Optional description"
          />
        </form>
      </Modal>

      <ConfirmDialog
        open={deleteDialog.open}
        title={`Delete department "${deleteDialog.name}"`}
        message="Employees assigned to this department will remain in the system and their department will be cleared."
        confirmLabel="Delete department"
        confirmColor="red"
        onConfirm={confirmDelete}
        onCancel={() => setDeleteDialog({ open: false, id: null, name: '' })}
      />
    </div>
  );
}
