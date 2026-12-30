import Badge from '../../components/ui/Badge';
import Button from '../../components/ui/Button';
import Modal from '../../components/ui/Modal';

export default function DeviceUserDetailsModal({
  open,
  user,
  status,
  onClose,
  onLink,
  onImport,
  onUnlink,
  onEditDeviceUser,
  onSyncEmployeeName,
  onSyncEmployeeCreate,
}) {
  if (!user) return null;

  const hasDeviceRecord = user.mapping_status !== 'ams_only';
  const canSyncName = hasDeviceRecord && user.mapping?.employee_name &&
    (user.mapping_status === 'name_mismatch' || user.mapping_status === 'mapped');
  const canSyncCreate = user.mapping_status === 'ams_only' && user.mapping?.employee_name;

  return (
    <Modal
      open={open}
      title={user.name || `User ${user.device_user_id}`}
      subtitle={`Device user ${user.device_user_id}`}
      onClose={onClose}
      width="max-w-3xl"
      footer={
        <div className="flex w-full flex-wrap items-center justify-end gap-2">
          {user.mapping_status === 'device_only' && (
            <>
              <Button variant="success" size="sm" onClick={onLink}>Link AMS employee</Button>
              <Button variant="secondary" size="sm" onClick={onImport}>Import to AMS</Button>
            </>
          )}
          {canSyncCreate && onSyncEmployeeCreate && (
            <Button variant="warning" size="sm" onClick={onSyncEmployeeCreate}>Sync to K40 (recreate slot)</Button>
          )}
          {canSyncName && onSyncEmployeeName && (
            <Button variant="warning" size="sm" onClick={onSyncEmployeeName}>Sync AMS name to K40</Button>
          )}
          {hasDeviceRecord && onEditDeviceUser && (
            <Button variant="secondary" size="sm" onClick={onEditDeviceUser}>Edit K40 user name</Button>
          )}
          {user.mapping && hasDeviceRecord && (
            <Button variant="ghost" size="sm" onClick={onUnlink}>Unlink mapping</Button>
          )}
          <Button variant="ghost" size="sm" onClick={onClose}>Close</Button>
        </div>
      }
    >
      <dl className="grid grid-cols-1 gap-x-6 gap-y-5 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-xs font-medium text-slate-500">Device User ID</dt>
          <dd className="mt-1 font-mono font-semibold text-slate-950">{user.device_user_id}</dd>
        </div>
        <div>
          <dt className="text-xs font-medium text-slate-500">Internal UID</dt>
          <dd className="mt-1 font-mono font-semibold text-slate-950">{user.uid ?? '—'}</dd>
        </div>
        <div>
          <dt className="text-xs font-medium text-slate-500">Privilege</dt>
          <dd className="mt-1 font-medium text-slate-950">{user.privilege_label || '—'}</dd>
        </div>
        <div>
          <dt className="text-xs font-medium text-slate-500">Card number</dt>
          <dd className="mt-1 font-mono font-medium text-slate-950">{user.card_no ?? '—'}</dd>
        </div>
        <div>
          <dt className="text-xs font-medium text-slate-500">AMS employee</dt>
          <dd className="mt-1 font-medium text-slate-950">
            {user.mapping ? `${user.mapping.employee_name} (${user.mapping.employee_code})` : 'Not linked to AMS'}
          </dd>
        </div>
        <div>
          <dt className="text-xs font-medium text-slate-500">Mapping state</dt>
          <dd className="mt-1"><Badge variant={status.variant}>{status.label}</Badge></dd>
        </div>
        <div>
          <dt className="text-xs font-medium text-slate-500">Sync state</dt>
          <dd className="mt-1 font-medium capitalize text-slate-950">{user.mapping?.sync_status || '—'}</dd>
        </div>
      </dl>
    </Modal>
  );
}
