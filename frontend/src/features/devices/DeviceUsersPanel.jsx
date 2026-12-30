import { useEffect, useMemo, useRef, useState } from 'react';
import api from '../../services/api';
import { getSocket } from '../../services/socket';
import Badge from '../../components/ui/Badge';
import Button from '../../components/ui/Button';
import EmptyState from '../../components/ui/EmptyState';
import Modal from '../../components/ui/Modal';
import ConfirmDialog from '../../components/ui/ConfirmDialog';
import { Input, Select } from '../../components/ui/Input';
import { LoadingScreen } from '../../components/ui/Spinner';
import DeviceUserDetailsModal from './DeviceUserDetailsModal';
import DeviceBulkImportModal from './DeviceBulkImportModal';

const STATUS_META = {
  mapped: { label: 'Mapped', variant: 'green' },
  device_only: { label: 'Device only', variant: 'yellow' },
  ams_only: { label: 'AMS only', variant: 'blue' },
  name_mismatch: { label: 'Name mismatch', variant: 'orange' },
};

function statusMeta(status) {
  return STATUS_META[status] || { label: status || 'Unknown', variant: 'gray' };
}

export default function DeviceUsersPanel({ device, onError, embedded = false }) {
  const admsPush = device?.connection_transport === 'adms-push';
  const [result, setResult] = useState({ users: [], summary: null });
  const realtimeRefreshTimer = useRef(null);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [selectedId, setSelectedId] = useState(null);
  const [showBulkImport, setShowBulkImport] = useState(false);
  const [showLink, setShowLink] = useState(false);
  const [linking, setLinking] = useState(false);
  const [linkEmployeeId, setLinkEmployeeId] = useState('');
  const [unmappedEmployees, setUnmappedEmployees] = useState([]);
  const [showImport, setShowImport] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importForm, setImportForm] = useState({ employee_id: '', first_name: '', last_name: '' });
  const [reconcileError, setReconcileError] = useState('');
  const [unlinkDialog, setUnlinkDialog] = useState({ open: false, user: null });
  const [reconciling, setReconciling] = useState(false);
  const [rosterEditor, setRosterEditor] = useState({ open: false, mode: 'create', user: null, syncSource: null });
  const [rosterForm, setRosterForm] = useState({ device_user_id: '', name: '' });
  const [rosterConfirmOpen, setRosterConfirmOpen] = useState(false);
  const [rosterSaving, setRosterSaving] = useState(false);
  const [rosterError, setRosterError] = useState('');
  const loadSequence = useRef(0);

  async function loadUsers() {
    const sequence = ++loadSequence.current;
    if (!device?.id || !device?.is_online) {
      setResult({ users: [], summary: null });
      setLoading(false);
      return;
    }

    setLoading(true);
    try {
      const res = await api.get(`/devices/${device.id}/reconciliation`);
      if (sequence !== loadSequence.current) return;
      setResult({ users: Array.isArray(res.data?.users) ? res.data.users : [], summary: res.data?.summary || null });
    } catch (err) {
      if (sequence !== loadSequence.current) return;
      onError?.(err.response?.data?.error || 'Failed to read users from device');
    } finally {
      if (sequence === loadSequence.current) setLoading(false);
    }
  }





  function openCreateDeviceUser() {
    setRosterEditor({ open: true, mode: 'create', user: null, syncSource: null });
    setRosterForm({ device_user_id: '', name: '' });
    setRosterConfirmOpen(false);
    setRosterError('');
  }

  function openEditDeviceUser(user) {
    if (!user || user.mapping_status === 'ams_only') return;
    setRosterEditor({ open: true, mode: 'edit', user, syncSource: null });
    setRosterForm({ device_user_id: String(user.device_user_id), name: user.name || '' });
    setRosterConfirmOpen(false);
    setRosterError('');
  }

  // Sync One (name update): push the AMS employee name to the already-mapped K40 user.
  // Only available for mapped/name_mismatch users that exist on K40.
  function openSyncEmployeeName(user) {
    const employeeName = user?.mapping?.employee_name;
    if (!employeeName || user.mapping_status === 'ams_only' || user.mapping_status === 'device_only') return;
    setRosterEditor({ open: true, mode: 'edit', user, syncSource: employeeName });
    setRosterForm({ device_user_id: String(user.device_user_id), name: employeeName });
    setRosterConfirmOpen(false);
    setRosterError('');
  }

  // Sync One (create): recreate the K40 user for an AMS employee whose physical
  // slot is absent on the device (ams_only status). Uses the mapping's device_user_id
  // and the employee's AMS name. Fingerprint templates are NOT restored — the operator
  // must re-enroll biometrics separately after the K40 user slot is recreated.
  function openSyncEmployeeCreate(user) {
    const employeeName = user?.mapping?.employee_name;
    if (!employeeName || user.mapping_status !== 'ams_only') return;
    setRosterEditor({ open: true, mode: 'create', user, syncSource: employeeName });
    setRosterForm({ device_user_id: String(user.device_user_id), name: employeeName });
    setRosterConfirmOpen(false);
    setRosterError('');
  }

  function requestPhysicalDeviceUserSave(event) {
    event.preventDefault();
    if (!device?.is_online || rosterSaving || !rosterForm.device_user_id || !rosterForm.name.trim()) return;
    setRosterError('');
    // A separate warning is mandatory even though the buttons are available by default.
    setRosterConfirmOpen(true);
  }

  async function savePhysicalDeviceUser() {
    if (!device?.is_online || !rosterConfirmOpen || rosterSaving) return;
    setRosterConfirmOpen(false);
    setRosterSaving(true);
    setRosterError('');
    try {
      const payload = {
        ...rosterForm,
        confirm_device_write: true,
      };
      if (rosterEditor.mode === 'edit') {
        payload.expected_uid = rosterEditor.user?.uid;
        payload.expected_name = rosterEditor.user?.name;
        await api.put(
          `/devices/${device.id}/users/${encodeURIComponent(rosterEditor.user.device_user_id)}`,
          payload
        );
      } else {
        await api.post(`/devices/${device.id}/users`, payload);
      }
      setRosterEditor({ open: false, mode: 'create', user: null });
      setSelectedId(null);
      await loadUsers();
    } catch (error) {
      setRosterError(error.response?.data?.error || 'K40 write failed or could not be verified. Refresh the physical roster before retrying.');
    } finally {
      setRosterSaving(false);
    }
  }

  async function openLinkUser(user) {
    setSelectedId(user.device_user_id);
    setReconcileError('');
    setLinkEmployeeId('');
    setShowLink(true);
    try {
      const res = await api.get(`/devices/${device.id}/unmapped-employees`);
      setUnmappedEmployees(Array.isArray(res.data?.employees) ? res.data.employees : []);
    } catch (err) {
      setReconcileError(err.response?.data?.error || 'Failed to load available AMS employees');
    }
  }

  async function linkUser(e) {
    e.preventDefault();
    if (!selected || !linkEmployeeId) return;
    setLinking(true);
    setReconcileError('');
    try {
      await api.post(
        `/devices/${device.id}/users/${encodeURIComponent(selected.device_user_id)}/link`,
        { employee_id: Number(linkEmployeeId) }
      );
      setShowLink(false);
      await loadUsers();
    } catch (err) {
      setReconcileError(err.response?.data?.error || 'Failed to link device user');
    } finally {
      setLinking(false);
    }
  }

  function openImportUser(user) {
    const parts = String(user?.name || '').trim().split(/\s+/).filter(Boolean);
    const first = parts.shift() || 'Device';
    setSelectedId(user.device_user_id);
    setImportForm({ employee_id: '', first_name: first, last_name: parts.join(' ') || 'User' });
    setReconcileError('');
    setShowImport(true);
  }

  async function importUser(e) {
    e.preventDefault();
    if (!selected) return;
    setImporting(true);
    setReconcileError('');
    try {
      await api.post(
        `/devices/${device.id}/users/${encodeURIComponent(selected.device_user_id)}/import`,
        importForm
      );
      setShowImport(false);
      await loadUsers();
    } catch (err) {
      setReconcileError(err.response?.data?.error || 'Failed to import device user');
    } finally {
      setImporting(false);
    }
  }

  async function confirmUnlinkUser() {
    const user = unlinkDialog.user;
    if (!user) return;
    setReconciling(true);
    try {
      await api.delete(`/devices/${device.id}/users/${encodeURIComponent(user.device_user_id)}/link`);
      setUnlinkDialog({ open: false, user: null });
      await loadUsers();
    } catch (err) {
      onError?.(err.response?.data?.error || 'Failed to unlink user');
    } finally {
      setReconciling(false);
    }
  }


  useEffect(() => {
    const socket = getSocket();
    if (!socket || !device?.id) return undefined;

    const events = [
      'device:user-created',
      'device:user-updated',
      'device:user-deleted',
      'device:user-mapped',
      'device:user-unmapped',
      'device:user-imported',
      'device:users-bulk-imported',
    ];

    const handleDeviceUserChange = (data) => {
      if (Number(data?.deviceId) !== Number(device.id)) return;
      if (realtimeRefreshTimer.current) window.clearTimeout(realtimeRefreshTimer.current);
      realtimeRefreshTimer.current = window.setTimeout(() => {
        realtimeRefreshTimer.current = null;
        loadUsers();
      }, 180);
    };

    events.forEach((event) => socket.on(event, handleDeviceUserChange));
    return () => {
      events.forEach((event) => socket.off(event, handleDeviceUserChange));
      if (realtimeRefreshTimer.current) {
        window.clearTimeout(realtimeRefreshTimer.current);
        realtimeRefreshTimer.current = null;
      }
    };
    // The handler intentionally tracks the selected device, not filter state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [device?.id]);

  useEffect(() => {
    setSelectedId(null);
    loadUsers();
    // device id/status are the only automatic refresh triggers.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [device?.id, device?.is_online]);

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    return (result.users || []).filter((user) => {
      if (status && user.mapping_status !== status) return false;
      if (!query) return true;
      return [
        user.device_user_id,
        user.uid,
        user.name,
        user.mapping?.employee_code,
        user.mapping?.employee_name,
      ].some((value) => String(value ?? '').toLowerCase().includes(query));
    });
  }, [result.users, search, status]);

  const selected = (result.users || []).find((user) => String(user.device_user_id) === String(selectedId)) || null;
  const detailsBlockedByAction = showLink || showImport || unlinkDialog.open || rosterEditor.open;

  if (!device) return null;

  return (
    <section className={embedded ? 'overflow-hidden' : 'card overflow-hidden'}>
      <div className="card-header">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="card-title">Device Users</h3>
            {device.is_online
              ? <Badge variant="green" dot>{admsPush ? 'ADMS reporting' : 'Live device data'}</Badge>
              : <Badge variant="gray">{admsPush ? 'Waiting for K40 upload' : 'Offline'}</Badge>}
          </div>
          <p className="card-subtitle">
            {admsPush
              ? `${device.name} · attendance PINs discovered from K40 uploads and linked to AMS employees`
              : `${device.name} · physical users compared with AMS mappings`}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="secondary" size="sm" onClick={loadUsers} loading={loading} disabled={!device.is_online}>
            {admsPush ? 'Refresh uploaded PINs' : 'Refresh from device'}
          </Button>
          {!admsPush && (
            <>
              <Button variant="secondary" size="sm" onClick={openCreateDeviceUser} disabled={!device.is_online}>
                Add K40 User
              </Button>
              <Button variant="secondary" size="sm" onClick={() => setShowBulkImport(true)} disabled={!device.is_online}>
                Bulk import to AMS
              </Button>
            </>
          )}
        </div>
      </div>

      {!device.is_online ? (
        <EmptyState
          title={admsPush ? "Waiting for the first K40 ADMS upload" : "Connect the device to read users"}
          message={admsPush
            ? "The hosted AMS is ready. Configure the terminal's ADMS server settings; no desktop Bridge is required. PINs appear here after the K40 uploads attendance."
            : "User data is read directly from the biometric terminal and is not inferred from attendance logs."}
        />
      ) : loading && !result.users.length ? (
        <LoadingScreen message={admsPush ? "Loading PINs discovered from attendance uploads..." : "Reading users from biometric device..."} />
      ) : (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 p-4 border-b border-gray-100 bg-gray-50/60">
            {[
              ['Total', result.summary?.total || 0],
              ['Mapped', result.summary?.mapped || 0],
              ['Device only', result.summary?.device_only || 0],
              ['AMS only', result.summary?.ams_only || 0],
              ['Mismatch', result.summary?.name_mismatch || 0],
            ].map(([label, value]) => (
              <div key={label} className="rounded-xl border border-gray-200 bg-white px-3 py-2">
                <p className="text-[11px] uppercase tracking-wide text-gray-400 font-semibold">{label}</p>
                <p className="text-lg font-bold text-gray-900">{value}</p>
              </div>
            ))}
          </div>

          <div className="p-4 border-b border-gray-100 flex flex-col sm:flex-row gap-3">
            <input
              className="input flex-1"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search user ID, UID, device name or AMS employee..."
            />
            <select className="select sm:!w-48" value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">All mapping states</option>
              <option value="mapped">Mapped</option>
              <option value="device_only">Device only</option>
              <option value="ams_only">AMS only</option>
              <option value="name_mismatch">Name mismatch</option>
            </select>
          </div>

          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th className="th">User ID</th>
                  <th className="th">UID</th>
                  <th className="th">Name on Device</th>
                  <th className="th">AMS Employee</th>
                  <th className="th">Privilege</th>
                  <th className="th">Card No.</th>
                  <th className="th">Mapping</th>
                  <th className="th">Sync</th>
                  <th className="th text-right">Details</th>
                </tr>
              </thead>
              <tbody>
                {filtered.length === 0 ? (
                  <tr><td colSpan={9}><EmptyState title="No device users match the filters" /></td></tr>
                ) : filtered.map((user) => {
                  const meta = statusMeta(user.mapping_status);
                  return (
                    <tr key={`${user.mapping_status}-${user.device_user_id}`} className="tr-hover">
                      <td className="td font-mono font-semibold text-gray-800">{user.device_user_id || '—'}</td>
                      <td className="td font-mono text-gray-500">{user.uid ?? '—'}</td>
                      <td className="td">
                        <p className="font-medium text-gray-800">{user.name || 'Unnamed user'}</p>
                        {user.expected_device_name && <p className="text-[11px] text-amber-600">Expected: {user.expected_device_name}</p>}
                      </td>
                      <td className="td">
                        {user.mapping ? (
                          <div>
                            <p className="font-medium text-gray-700">{user.mapping.employee_name}</p>
                            <p className="text-[11px] font-mono text-gray-400">{user.mapping.employee_code}</p>
                          </div>
                        ) : <span className="text-gray-400">Not linked</span>}
                      </td>
                      <td className="td text-xs text-gray-600">{user.privilege_label || '—'}</td>
                      <td className="td font-mono text-xs text-gray-500">{user.card_no || '—'}</td>
                      <td className="td"><Badge variant={meta.variant}>{meta.label}</Badge></td>
                      <td className="td">
                        {user.mapping?.sync_status ? (
                          <Badge variant={user.mapping.sync_status === 'synced' ? 'green' : user.mapping.sync_status === 'failed' ? 'red' : 'yellow'}>
                            {user.mapping.sync_status}
                          </Badge>
                        ) : <span className="text-gray-400">—</span>}
                      </td>
                      <td className="td text-right">
                        {!admsPush && user.mapping_status === 'ams_only' && user.mapping?.employee_name && (
                          <Button variant="warning" size="xs" className="mr-1" onClick={() => openSyncEmployeeCreate(user)}>
                            Sync to K40
                          </Button>
                        )}
                        {!admsPush && user.mapping_status === 'name_mismatch' && (
                          <Button variant="warning" size="xs" className="mr-1" onClick={() => openSyncEmployeeName(user)}>
                            Sync Name
                          </Button>
                        )}
                        <Button variant="ghost" size="xs" onClick={() => setSelectedId(user.device_user_id)}>View</Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

        </>
      )}


      <Modal
        open={rosterEditor.open}
        title={
          rosterEditor.syncSource
            ? 'Sync AMS employee name to K40'
            : rosterEditor.mode === 'edit'
            ? 'Edit user on physical K40'
            : 'Add user to physical K40'
        }
        subtitle={
          rosterEditor.syncSource
            ? `Sync "${rosterEditor.syncSource}" to ${device.name} (${device.ip_address}). Not an AMS employee edit.`
            : `Hardware action on ${device.name} (${device.ip_address}). Not an AMS employee edit.`
        }
        onClose={() => !rosterSaving && !rosterConfirmOpen && setRosterEditor({ open: false, mode: 'create', user: null })}
        width="max-w-lg"
        footer={
          <>
            <Button variant="secondary" onClick={() => setRosterEditor({ open: false, mode: 'create', user: null })} disabled={rosterSaving || rosterConfirmOpen}>Cancel</Button>
            <Button type="submit" form="physicalK40UserForm"
              loading={rosterSaving}
              disabled={!device.is_online || rosterSaving || rosterConfirmOpen || !rosterForm.device_user_id || !rosterForm.name.trim()}>
              {rosterEditor.mode === 'edit' ? 'Save K40 User' : 'Add K40 User'}
            </Button>
          </>
        }
      >
        <form id="physicalK40UserForm" onSubmit={requestPhysicalDeviceUserSave} className="space-y-4">
          <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950" role="alert">
            <strong>Warning: this writes to the physical K40 terminal.</strong>
            <p className="mt-1">This does not edit or create an AMS employee or mapping. K40 user profiles can include a PIN, card and biometric enrollment. Device-side effects depend on the terminal firmware, so a verified backup and authorized operator are required. No physical delete is available.</p>
            <p className="mt-1">When you save, a separate confirmation will appear before any K40 write is attempted.</p>
          </div>
          {rosterError && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{rosterError}</p>}
          <Input label="K40 enrollment / User ID *" required
            value={rosterForm.device_user_id}
            disabled={rosterSaving || rosterConfirmOpen || rosterEditor.mode === 'edit' || Boolean(rosterEditor.syncSource)}
            onChange={(event) => setRosterForm({ ...rosterForm, device_user_id: event.target.value })}
            hint={
              rosterEditor.mode === 'edit' || rosterEditor.syncSource
                ? 'The physical user ID cannot be changed here.'
                : 'New physical user ID (1–3000), not an AMS employee code.'
            }
          />
          <Input label="Name on K40 *" required
            value={rosterForm.name} disabled={rosterSaving || rosterConfirmOpen}
            onChange={(event) => setRosterForm({ ...rosterForm, name: event.target.value })}
            hint={
              rosterEditor.syncSource
                ? `Pre-filled from AMS employee "${rosterEditor.syncSource}". You may adjust before confirming. Max 24 characters.`
                : 'Maximum 24 characters. Only this name is editable for existing users.'
            }
          />
        </form>
      </Modal>

      <ConfirmDialog
        open={rosterConfirmOpen}
        title={
          rosterEditor.syncSource && rosterEditor.mode === 'create'
            ? 'Confirm recreate K40 user slot for AMS employee'
            : rosterEditor.syncSource
            ? 'Confirm Sync AMS name to K40'
            : rosterEditor.mode === 'edit'
            ? 'Confirm physical K40 user edit'
            : 'Confirm physical K40 user creation'
        }
        message={
          rosterEditor.syncSource && rosterEditor.mode === 'create'
            ? `WARNING: This writes directly to K40 ${device.name} (${device.ip_address}). Recreate K40 user slot ID ${rosterForm.device_user_id} for AMS employee "${rosterEditor.syncSource}" with name "${rosterForm.name.trim()}". IMPORTANT: this recreates the roster entry only — biometric fingerprint templates are NOT restored and must be re-enrolled separately. This does NOT create an AMS employee or mapping. Continue?`
            : rosterEditor.syncSource
            ? `WARNING: This writes directly to K40 ${device.name} (${device.ip_address}). Sync AMS employee name "${rosterEditor.syncSource}" to K40 user ID ${rosterForm.device_user_id}. The device name will become "${rosterForm.name.trim()}". This does NOT edit AMS employees or mappings. A K40 firmware write might affect fingerprint enrollment, PIN or card data. Continue?`
            : `WARNING: This writes directly to K40 ${device.name} (${device.ip_address}). ${rosterEditor.mode === 'edit' ? 'Change the existing device user name' : 'Create a new user on the device'} for ID ${rosterForm.device_user_id} (${rosterForm.name.trim()}). This does NOT edit AMS employees or mappings. A K40 firmware write might affect fingerprint enrollment, PIN or card data, so back up the device and verify the exact user first. Continue?`
        }
        confirmLabel={
          rosterEditor.syncSource
            ? 'Confirm Sync to K40'
            : rosterEditor.mode === 'edit'
            ? 'Confirm K40 Edit'
            : 'Confirm K40 Add'
        }
        confirmColor="red"
        onConfirm={savePhysicalDeviceUser}
        onCancel={() => !rosterSaving && setRosterConfirmOpen(false)}
      />

      <DeviceBulkImportModal open={showBulkImport} device={device}
        onClose={() => setShowBulkImport(false)}
        onImported={() => loadUsers()} />

      <DeviceUserDetailsModal
        open={Boolean(selected) && !detailsBlockedByAction}
        user={selected}
        status={statusMeta(selected?.mapping_status)}
        onClose={() => setSelectedId(null)}
        onLink={() => openLinkUser(selected)}
        onImport={() => openImportUser(selected)}
        onUnlink={() => setUnlinkDialog({ open: true, user: selected })}
        onEditDeviceUser={!admsPush ? () => openEditDeviceUser(selected) : null}
        onSyncEmployeeName={!admsPush ? () => openSyncEmployeeName(selected) : null}
        onSyncEmployeeCreate={!admsPush ? () => openSyncEmployeeCreate(selected) : null}
      />

      <ConfirmDialog
        open={unlinkDialog.open}
        title="Unlink device user from AMS employee?"
        message="This unlinks the K40 user from the AMS employee. The physical fingerprint enrollment, employee and past attendance remain intact. IMPORTANT: future punches for this device user may become unmatched until you link them again."
        confirmLabel={reconciling ? 'Unlinking...' : 'Unlink Mapping'}
        confirmColor="red"
        onConfirm={confirmUnlinkUser}
        onCancel={() => !reconciling && setUnlinkDialog({ open: false, user: null })}
      />

      <Modal
        open={showLink}
        title="Link to Existing AMS Employee"
        subtitle={admsPush ? "Link the attendance PIN from the K40 to an active AMS employee." : "Connect this physical device user to an existing active employee."}
        onClose={() => !linking && setShowLink(false)}
        width="max-w-lg"
        footer={
          <>
            <Button variant="secondary" onClick={() => setShowLink(false)} disabled={linking}>Cancel</Button>
            <Button type="submit" form="linkDeviceUserForm" loading={linking} disabled={!linkEmployeeId}>Link Employee</Button>
          </>
        }
      >
        <form id="linkDeviceUserForm" onSubmit={linkUser} className="space-y-4">
          {reconcileError && <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{reconcileError}</div>}
          <Select label="AMS Employee *" value={linkEmployeeId} onChange={(e) => setLinkEmployeeId(e.target.value)}>
            <option value="">Select an employee</option>
            {unmappedEmployees.map((employee) => (
              <option key={employee.id} value={employee.id}>
                {employee.employee_id} · {employee.first_name} {employee.last_name}
              </option>
            ))}
          </Select>
        </form>
      </Modal>

      <Modal
        open={showImport}
        title="Import Device User to AMS"
        subtitle={admsPush ? "Create an AMS employee for this K40 attendance PIN. Any previously unmatched punches for this PIN will be imported." : "Create a new AMS employee from this physical device user. Attendance history is not modified."}
        onClose={() => !importing && setShowImport(false)}
        width="max-w-lg"
        footer={
          <>
            <Button variant="secondary" onClick={() => setShowImport(false)} disabled={importing}>Cancel</Button>
            <Button type="submit" form="importDeviceUserForm" loading={importing}>Create AMS Employee</Button>
          </>
        }
      >
        <form id="importDeviceUserForm" onSubmit={importUser} className="space-y-4">
          {reconcileError && <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{reconcileError}</div>}
          <Input label="Employee ID" value={importForm.employee_id} onChange={(e) => setImportForm({ ...importForm, employee_id: e.target.value })} hint="Optional. Leave blank to generate the next EMP code." />
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Input label="First Name *" required value={importForm.first_name} onChange={(e) => setImportForm({ ...importForm, first_name: e.target.value })} />
            <Input label="Last Name *" required value={importForm.last_name} onChange={(e) => setImportForm({ ...importForm, last_name: e.target.value })} />
          </div>
        </form>
      </Modal>




    </section>
  );
}
