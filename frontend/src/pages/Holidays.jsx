import { useEffect, useState } from 'react';
import api from '../services/api';
import { useDateSystem } from '../context/DateSystemContext';
import { adToBs, bsToAd } from '../utils/bikramSambat';
import BsDatePicker from '../components/ui/BsDatePicker';
import ConfirmDialog from '../components/ui/ConfirmDialog';
import Modal from '../components/ui/Modal';
import Button from '../components/ui/Button';
import PageHeader from '../components/ui/PageHeader';
import StatCard from '../components/ui/StatCard';
import { Input } from '../components/ui/Input';
import Badge from '../components/ui/Badge';
import EmptyState from '../components/ui/EmptyState';
import { LoadingScreen } from '../components/ui/Spinner';
import { useToast } from '../context/ToastContext';

export default function Holidays() {
  const [holidays, setHolidays] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({ name: '', date: '', description: '', is_recurring: false });
  const [deleteDialog, setDeleteDialog] = useState({ open: false, id: null, name: '' });
  const { isBs, fmtDateShortDisp } = useDateSystem();
  const toast = useToast();

  async function load() {
    try { const res = await api.get('/holidays'); setHolidays(Array.isArray(res.data?.holidays) ? res.data.holidays : []); }
    catch (err) { console.error(err); }
    finally { setLoading(false); }
  }

  useEffect(() => { load(); }, []);

  function openCreate() {
    setEditingId(null);
    setForm({ name: '', date: '', description: '', is_recurring: false });
    setShowForm(true); setError('');
  }

  function openEdit(h) {
    setEditingId(h.id);
    setForm({ name: h.name, date: h.date ? h.date.split('T')[0] : '', description: h.description || '', is_recurring: !!h.is_recurring });
    setShowForm(true); setError('');
  }

  async function handleSubmit(e) {
    e.preventDefault(); setError(''); setSaving(true);
    try {
      if (editingId) {
        await api.put(`/holidays/${editingId}`, form);
        toast.success('Holiday updated.');
      } else {
        await api.post('/holidays', form);
        toast.success('Holiday added.');
      }
      setShowForm(false); load();
    } catch (err) { setError(err.response?.data?.error || 'Operation failed'); }
    finally { setSaving(false); }
  }

  function handleDelete(id, name) {
    setDeleteDialog({ open: true, id, name });
  }

  async function confirmDelete() {
    try {
      await api.delete(`/holidays/${deleteDialog.id}`);
      setDeleteDialog({ open: false, id: null, name: '' });
      toast.success('Holiday deleted.');
      load();
    } catch (err) { setError(err.response?.data?.error || 'Delete failed'); }
  }

  function formatDate(d) {
    if (!d) return '---';
    return fmtDateShortDisp(d);
  }

  const upcoming = holidays.filter(h => new Date(h.date) >= new Date(new Date().setHours(0, 0, 0, 0)));
  const recurringCount = holidays.filter(h => h.is_recurring).length;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Holidays"
        subtitle="Manage company holidays and events"
        actions={
          <Button onClick={openCreate}>
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" /></svg>
            Add Holiday
          </Button>
        }
      />

      <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
        <StatCard label="Total Holidays" value={holidays.length} accent="purple"
          icon={<svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" /></svg>} />
        <StatCard label="Upcoming" value={upcoming.length} accent="blue"
          icon={<svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 7h8m0 0v8m0-8l-8 8-4-4-6 6" /></svg>} />
        <StatCard label="Recurring Annually" value={recurringCount} accent="green"
          icon={<svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" /></svg>} />
      </div>

      {error && (
        <div className="card !p-4 flex items-center gap-3 border-red-200 bg-red-50">
          <svg className="w-5 h-5 text-red-500 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4.5c-.77-.833-2.694-.833-3.464 0L3.34 16.5c-.77.833.192 2.5 1.732 2.5z" /></svg>
          <p className="text-red-600 text-sm flex-1">{error}</p>
          <Button variant="ghost" size="sm" onClick={() => setError('')}>Dismiss</Button>
        </div>
      )}

      <Modal open={showForm} title={editingId ? 'Edit Holiday' : 'New Holiday'}
        subtitle={editingId ? 'Update holiday details' : 'Add a company holiday'}
        onClose={() => setShowForm(false)} width="max-w-md"
        footer={
          <>
            <Button variant="secondary" onClick={() => setShowForm(false)}>Cancel</Button>
            <Button type="submit" form="holidayForm" loading={saving}>{editingId ? 'Update' : 'Create'}</Button>
          </>
        }>
        <form id="holidayForm" onSubmit={handleSubmit} className="space-y-4">
          <Input label="Name *" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Independence Day" />
          {isBs ? (
            <div>
              <label className="label">Date *</label>
              <BsDatePicker value={form.date ? adToBs(form.date) : ''} onChange={(bs) => setForm({ ...form, date: bsToAd(bs) })} className="w-full" />
            </div>
          ) : (
            <Input label="Date *" type="date" required value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} />
          )}
          <div>
            <label className="label">Recurrence</label>
            <label className="flex items-center gap-2.5 p-3 border border-gray-200 rounded-lg cursor-pointer hover:bg-gray-50 transition-colors">
              <input type="checkbox" checked={form.is_recurring} onChange={(e) => setForm({ ...form, is_recurring: e.target.checked })}
                className="w-4 h-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500" />
              <span className="text-sm text-gray-700 font-medium">Recurring annually</span>
            </label>
          </div>
          <Input label="Description" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="Optional" />
        </form>
      </Modal>

      <div className="card overflow-hidden">
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th className="th">Name</th>
                <th className="th">Date</th>
                <th className="th">Day</th>
                <th className="th">Description</th>
                <th className="th">Recurring</th>
                <th className="th text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan="6"><LoadingScreen message="Loading holidays..." /></td></tr>
              ) : holidays.length === 0 ? (
                <tr><td colSpan="6">
                  <EmptyState
                    icon={<svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" /></svg>}
                    title="No holidays configured"
                    message="Add holidays so they are excluded from attendance tracking" />
                </td></tr>
              ) : (
                holidays.map((h) => {
                  const past = new Date(h.date) < new Date(new Date().setHours(0, 0, 0, 0));
                  return (
                    <tr key={h.id} className="tr-hover">
                      <td className="td">
                        <div className="flex items-center gap-2">
                          <div className="w-8 h-8 rounded-lg bg-purple-50 flex items-center justify-center text-purple-600 text-xs font-bold">{(h.name || '?')[0]}</div>
                          <span className="font-medium text-gray-800">{h.name}</span>
                        </div>
                      </td>
                      <td className="td font-mono text-xs text-gray-600">{formatDate(h.date)}</td>
                      <td className="td text-gray-500 text-xs">{new Date(h.date).toLocaleDateString('en-US', { weekday: 'short' })}</td>
                      <td className="td text-gray-500 text-xs max-w-[260px] truncate">{h.description || '—'}</td>
                      <td className="td">{h.is_recurring ? <Badge variant="green">Annual</Badge> : <span className="text-gray-400 text-xs">One-off</span>}</td>
                      <td className="td text-right whitespace-nowrap">
                        {past && <Badge variant="gray" className="mr-3">Past</Badge>}
                        <button onClick={() => openEdit(h)} className="text-blue-600 hover:underline text-sm font-medium mr-3">Edit</button>
                        <button onClick={() => handleDelete(h.id, h.name)} className="text-red-500 hover:underline text-sm font-medium">Delete</button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      <ConfirmDialog open={deleteDialog.open} title={`Delete Holiday "${deleteDialog.name}"`} message="This holiday will be permanently removed." confirmLabel="Delete Holiday" confirmColor="red"
        onConfirm={confirmDelete} onCancel={() => setDeleteDialog({ open: false, id: null, name: '' })} />
    </div>
  );
}
