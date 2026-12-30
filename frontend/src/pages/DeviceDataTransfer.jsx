import RecordsTransferPanel from '../features/recordsTransfer/RecordsTransferPanel';
import { downloadDeviceData } from '../utils/downloadDeviceData';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../services/api';
import Alert from '../components/ui/Alert';
import Badge from '../components/ui/Badge';
import Button from '../components/ui/Button';
import Card from '../components/ui/Card';
import EmptyState from '../components/ui/EmptyState';
import PageHeader from '../components/ui/PageHeader';
import { Select } from '../components/ui/Input';
import { useToast } from '../context/ToastContext';

const DEVICE_DATA_TYPE = 'application/vnd.mih.ams-device-data+json';
const MAX_FILE_BYTES = 25 * 1024 * 1024;
const USER_STATUS = {
  already_linked: { label: 'Already in AMS', variant: 'green' },
  link_existing: { label: 'Link existing employee', variant: 'blue' },
  create_from_hint: { label: 'Create employee', variant: 'blue' },
  needs_review: { label: 'Create employee', variant: 'yellow' },
  conflict: { label: 'Needs attention', variant: 'red' },
};

function number(value) {
  return Number(value || 0).toLocaleString();
}

function packageFilename(deviceName) {
  const safe = String(deviceName || 'device')
    .replace(/[^a-z0-9_-]+/gi, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50) || 'device';
  return `${safe}-${new Date().toISOString().slice(0, 10)}.ams-device-data.json`;
}

function responseErrorMessage(error, fallback) {
  const data = error?.response?.data;
  if (data?.error) return data.error;
  if (data instanceof ArrayBuffer || data instanceof Uint8Array) {
    try {
      const parsed = JSON.parse(new TextDecoder().decode(new Uint8Array(data)));
      if (parsed?.error) return parsed.error;
    } catch {
      // Fall through to the user-facing operation message.
    }
  }
  return fallback;
}

async function sendPackage(path, packageData, params = {}) {
  return api.post(path, JSON.stringify(packageData), {
    params,
    headers: { 'Content-Type': DEVICE_DATA_TYPE },
    timeout: 360000,
  });
}

function DeviceDataTransferPanel() {
  const [devices, setDevices] = useState([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState('');
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [readingFile, setReadingFile] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState('');
  const [packageData, setPackageData] = useState(null);
  const [preview, setPreview] = useState(null);
  const [importResult, setImportResult] = useState(null);
  const [selectedUserIds, setSelectedUserIds] = useState(new Set());
  const [approvedExistingLinks, setApprovedExistingLinks] = useState(new Set());
  const [acknowledgeSource, setAcknowledgeSource] = useState(false);
  const [confirmationText, setConfirmationText] = useState('');
  const [userSearch, setUserSearch] = useState('');
  const fileInputRef = useRef(null);
  const toast = useToast();
  const navigate = useNavigate();

  async function loadPage() {
    setLoading(true);
    try {
      const [deviceResponse, historyResponse] = await Promise.all([
        api.get('/devices'),
        api.get('/device-data-transfer/imports'),
      ]);
      const nextDevices = Array.isArray(deviceResponse.data?.devices) ? deviceResponse.data.devices : [];
      setDevices(nextDevices);
      setSelectedDeviceId((current) => current || String(nextDevices[0]?.id || ''));
      setHistory(Array.isArray(historyResponse.data?.imports) ? historyResponse.data.imports : []);
    } catch (loadError) {
      setError(loadError.response?.data?.error || 'Unable to load device transfer tools.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadPage();
  }, []);

  async function exportDeviceData() {
    if (!selectedDeviceId) return;
    setExporting(true);
    setError('');
    try {
      const device = devices.find((item) => String(item.id) === String(selectedDeviceId));
      const response = await api.post(`/devices/${selectedDeviceId}/data-transfer/export`, {}, {
        responseType: 'arraybuffer',
        timeout: 360000,
      });
      downloadDeviceData(response.data, packageFilename(device?.name));
      toast.success('Device data exported. Move the downloaded file to the other PC.');
    } catch (exportError) {
      setError(responseErrorMessage(exportError, 'Unable to export device data. Confirm the device is reachable from this PC.'));
    } finally {
      setExporting(false);
    }
  }

  async function chooseFile(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setReadingFile(true);
    setError('');
    setPreview(null);
    setPackageData(null);
    setImportResult(null);
    setSelectedUserIds(new Set());
    setApprovedExistingLinks(new Set());
    setAcknowledgeSource(false);
    setConfirmationText('');
    setUserSearch('');
    try {
      if (file.size > MAX_FILE_BYTES) throw new Error('The selected file is larger than the supported 25 MB limit.');
      const parsed = JSON.parse(await file.text());
      const response = await sendPackage('/device-data-transfer/preview', parsed);
      setPackageData(parsed);
      const nextPreview = response.data?.preview || null;
      setPreview(nextPreview);
      // No employees are selected automatically from an unverified device file.
      setSelectedUserIds(new Set());
    } catch (fileError) {
      setError(responseErrorMessage(fileError, fileError.message || 'Unable to read this device-data file.'));
    } finally {
      setReadingFile(false);
    }
  }

  async function importData() {
    if (!packageData || selectedUserIds.size === 0 || !acknowledgeSource ||
        confirmationText !== 'IMPORT DEVICE DATA' || missingExistingApprovals) return;
    setImporting(true);
    setError('');
    try {
      const response = await sendPackage('/device-data-transfer/import', {
        package: packageData,
        options: {
          create_unmapped_employees: true,
          selected_device_user_ids: Array.from(selectedUserIds),
          preview_token: preview.preview_token,
          confirmation_text: confirmationText,
          acknowledge_unverified_source: acknowledgeSource,
          approved_existing_links: previewUsers
            .filter((user) => selectedUserIds.has(String(user.device_user_id)) && user.import_status === 'link_existing')
            .map((user) => ({ device_user_id: String(user.device_user_id), employee_code: user.employee_code })),
        },
      });
      setImportResult(response.data?.result || null);
      setPreview(null);
      setPackageData(null);
      setSelectedUserIds(new Set());
      setApprovedExistingLinks(new Set());
      setAcknowledgeSource(false);
      setConfirmationText('');
      const attendance = response.data?.result?.attendance || {};
      if (Number(attendance.errors || 0) > 0 || Number(attendance.unmatched || 0) > 0 ||
          Number(attendance.unknown_state || 0) > 0) {
        toast.warning('Import saved some records, but other punches need review. Check the import summary.');
      } else {
        toast.success('Selected device users and attendance data imported.');
      }
      await loadPage();
    } catch (importError) {
      const responseData = importError?.response?.data;
      const message = responseErrorMessage(importError, 'Unable to import this device-data file.');
      if (responseData?.partial_import === true) {
        const batches = Number(responseData.committed_batches || 0);
        setError(`Partial import: ${batches} batch${batches === 1 ? '' : 'es'} of attendance data were already saved in AMS. ${message} The earlier data remains. Check the stored records and review mappings before retrying this file.`);
        toast.warning('Import stopped after partial changes. Previously saved attendance was not rolled back.');
        await loadPage();
      } else {
        setError(message);
      }
    } finally {
      setImporting(false);
    }
  }

  const previewUsers = preview?.users?.items || [];
  const importableUsers = previewUsers.filter((user) => user.importable !== false);
  const selectedExistingLinks = previewUsers.filter((user) =>
    user.import_status === 'link_existing' && selectedUserIds.has(String(user.device_user_id)));
  const missingExistingApprovals = selectedExistingLinks.some((user) =>
    !approvedExistingLinks.has(String(user.device_user_id)));
  const filteredUsers = useMemo(() => {
    const query = userSearch.trim().toLowerCase();
    if (!query) return previewUsers;
    return previewUsers.filter((user) => [
      user.device_user_id,
      user.name,
      user.employee_code,
      user.employee_name,
    ].some((value) => String(value || '').toLowerCase().includes(query)));
  }, [previewUsers, userSearch]);

  function toggleUser(deviceUserId) {
    const key = String(deviceUserId);
    if (selectedUserIds.has(key)) {
      setApprovedExistingLinks((current) => {
        const next = new Set(current);
        next.delete(key);
        return next;
      });
    }
    setSelectedUserIds((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function toggleExistingApproval(deviceUserId) {
    setApprovedExistingLinks((current) => {
      const next = new Set(current);
      const key = String(deviceUserId);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function viewImportedRecords() {
    const range = importResult?.date_range;
    if (!range?.from || !range?.to) return;
    navigate(`/attendance?from=${encodeURIComponent(range.from)}&to=${encodeURIComponent(range.to)}&view=records`);
  }

  return (
    <div>
      <PageHeader
        title="Device Data Transfer"
        subtitle="Move biometric users and attendance logs between computers without a live remote connection."
      />

      {error && <Alert variant="danger" title="Device data transfer could not continue" className="mb-5">{error}</Alert>}

      <Alert variant="info" title="What this file contains" className="mb-5">
        Device user names, IDs, card numbers, mapping hints, and attendance punches. It never contains fingerprints, terminal PINs, AMS passwords, settings, or the receiving computer&apos;s database. Treat the exported file as confidential attendance data.
      </Alert>

      <div className="grid gap-5 xl:grid-cols-2">
        <Card
          title="1. Export on the office PC"
          subtitle="Read the selected biometric device and download one transfer file."
        >
          {loading ? (
            <p className="text-sm text-slate-500">Loading devices…</p>
          ) : devices.length === 0 ? (
            <EmptyState
              title="No local biometric device is configured"
              message="Create the export on the office PC where the K40 is configured and reachable."
            />
          ) : (
            <div className="space-y-4">
              <Select
                label="Biometric device"
                value={selectedDeviceId}
                onChange={(event) => setSelectedDeviceId(event.target.value)}
              >
                {devices.map((device) => (
                  <option key={device.id} value={device.id}>{device.name} · {device.ip_address}</option>
                ))}
              </Select>
              <p className="text-sm leading-6 text-slate-500">
                Export first performs a fresh Pull Logs, so it can take a few minutes on a device with a large history.
              </p>
              <Button onClick={exportDeviceData} loading={exporting} disabled={!selectedDeviceId}>
                {exporting ? 'Reading and exporting…' : 'Export device data'}
              </Button>
            </div>
          )}
        </Card>

        <Card
          title="2. Import on the other PC"
          subtitle="Choose the transferred file, review it, then import it safely."
        >
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,.ams-device-data.json,application/json,application/vnd.mih.ams-device-data+json"
            hidden
            onChange={chooseFile}
          />
          <Button variant="secondary" onClick={() => fileInputRef.current?.click()} loading={readingFile}>
            {readingFile ? 'Checking file…' : 'Choose device-data file'}
          </Button>

          {preview && (
            <div className="mt-5 rounded-xl border border-emerald-200 bg-emerald-50 p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="font-semibold text-slate-900">{preview.source.name}</p>
                  <p className="mt-1 text-sm text-slate-600">
                    {number(preview.counts.users)} users · {number(preview.counts.attendance)} punches
                  </p>
                </div>
                <Badge variant="yellow">Checksum valid — sender unverified</Badge>
              </div>
            </div>
          )}
        </Card>
      </div>

      {preview && (
        <Card
          title="3. Choose users to import"
          subtitle="Selected users become AMS employees when needed. Only their attendance punches are imported."
          className="mt-5"
          bodyClassName="p-0"
        >
          <div className="border-b border-slate-200 p-5">
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
              {[
                ['Users in file', preview.counts.users],
                ['Punches in file', preview.counts.attendance],
                ['Already in AMS', Number(preview.users.already_linked || 0) + Number(preview.users.link_existing || 0)],
                ['Employees to create', Number(preview.users.create_from_hint || 0) + Number(preview.users.needs_review || 0)],
                ['Need attention', preview.users.conflicts],
                ['Selected', selectedUserIds.size],
              ].map(([label, value]) => (
                <div key={label} className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2">
                  <dt className="text-xs text-slate-500">{label}</dt>
                  <dd className="mt-1 text-lg font-semibold text-slate-900">{number(value)}</dd>
                </div>
              ))}
            </dl>
            {preview.date_range && (
              <p className="mt-3 text-sm text-slate-600">
                Attendance dates: <span className="font-medium text-slate-900">{preview.date_range.from}</span>
                {preview.date_range.to !== preview.date_range.from && <> to <span className="font-medium text-slate-900">{preview.date_range.to}</span></>}
              </p>
            )}
          </div>

          <div className="flex flex-col gap-3 border-b border-slate-200 p-4 sm:flex-row sm:items-center sm:justify-between">
            <input
              className="input w-full sm:max-w-md"
              value={userSearch}
              onChange={(event) => setUserSearch(event.target.value)}
              placeholder="Search name, device ID or employee ID..."
              aria-label="Search users in transfer file"
            />
            <div className="flex flex-wrap gap-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setSelectedUserIds((current) => new Set([
                  ...current,
                  ...importableUsers.filter((user) => user.import_status !== 'link_existing')
                    .map((user) => String(user.device_user_id)),
                ]))}
                disabled={importableUsers.filter((user) =>
                  user.import_status !== 'link_existing' &&
                  !selectedUserIds.has(String(user.device_user_id))).length === 0}
              >
                Select new/unlinked
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setSelectedUserIds(new Set());
                  setApprovedExistingLinks(new Set());
                }}
                disabled={selectedUserIds.size === 0}
              >
                Clear
              </Button>
            </div>
          </div>

          <div className="max-h-[32rem] divide-y divide-slate-100 overflow-y-auto">
            {filteredUsers.length === 0 ? (
              <EmptyState title="No users match your search" message="Clear the search to see all users in this transfer file." />
            ) : filteredUsers.map((user) => {
              const status = USER_STATUS[user.import_status] || USER_STATUS.needs_review;
              const checked = selectedUserIds.has(String(user.device_user_id));
              return (
                <div
                  key={user.device_user_id}
                  className={`flex gap-3 px-5 py-4 ${user.importable === false ? 'bg-red-50/60' : 'hover:bg-slate-50'}`}
                >
                  <input
                    type="checkbox"
                    className="mt-1 h-4 w-4 shrink-0 rounded border-slate-300"
                    checked={checked}
                    disabled={user.importable === false}
                    onChange={() => toggleUser(user.device_user_id)}
                    aria-label={`Select ${user.name}`}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-slate-900">{user.name}</span>
                      <Badge variant={status.variant}>{status.label}</Badge>
                    </span>
                    <span className="mt-1 block text-sm text-slate-500">
                      Device ID {user.device_user_id}
                      {user.employee_code ? ` · AMS ID ${user.employee_code}` : ''}
                      {` · ${number(user.attendance_count)} punch${Number(user.attendance_count) === 1 ? '' : 'es'}`}
                    </span>
                    {user.import_status === 'link_existing' && (
                      <span className="mt-2 flex items-start gap-2 text-sm text-amber-900">
                        <input
                          type="checkbox"
                          className="mt-1 h-4 w-4 shrink-0"
                          checked={approvedExistingLinks.has(String(user.device_user_id))}
                          disabled={!checked}
                          onChange={() => toggleExistingApproval(user.device_user_id)}
                          aria-label={`Approve existing AMS identity ${user.employee_code} for device user ${user.device_user_id}`}
                        />
                        <span>I've verified the destination employee: <strong>{user.employee_name}</strong> ({user.employee_code}). This is the same person on the K40.</span>
                      </span>
                    )}
                    {user.importable === false && (
                      <span className="mt-1 block text-sm text-red-700">This user conflicts with an existing AMS mapping and was not selected.</span>
                    )}
                  </span>
                </div>
              );
            })}
          </div>

          <div className="space-y-3 border-t border-slate-200 p-5">
            <label className="flex items-start gap-2 text-sm text-slate-700">
              <input type="checkbox" checked={acknowledgeSource}
                onChange={(event) => setAcknowledgeSource(event.target.checked)} />
              I independently checked this file came from the correct office. Its checksum is not a signature.
            </label>
            <label className="block text-sm text-slate-700">
              Type <strong>IMPORT DEVICE DATA</strong> to confirm
              <input className="input mt-1 block w-full sm:max-w-sm"
                value={confirmationText}
                onChange={(event) => setConfirmationText(event.target.value)}
                placeholder="IMPORT DEVICE DATA"
                autoComplete="off"
                aria-label="Device data import confirmation" />
            </label>
            {missingExistingApprovals && (
              <p className="text-sm text-amber-800">Review and approve each proposed existing employee link.</p>
            )}
            <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
              Import safety: AMS creates a verified recovery snapshot first, but saves attendance
              in small batches. If the transfer stops partway through, earlier batches remain in
              AMS. Do not assume a failed transfer means zero records were saved. Review the
              results before retrying the same file.
            </p>
            <p className="text-sm text-slate-600">
              {selectedUserIds.size === 0
                ? 'Select at least one user to continue.'
                : `${number(selectedUserIds.size)} user${selectedUserIds.size === 1 ? '' : 's'} selected. Their employees and attendance will be available on this PC.`}
            </p>
            <Button onClick={importData} loading={importing}
              disabled={selectedUserIds.size === 0 || missingExistingApprovals ||
                !acknowledgeSource || confirmationText !== 'IMPORT DEVICE DATA'}>
              {importing ? 'Importing selected users…' : `Import ${number(selectedUserIds.size)} selected`}
            </Button>
          </div>
        </Card>
      )}

      {importResult && (
        <Alert
          variant={Number(importResult.attendance.errors) > 0 || Number(importResult.attendance.unmatched) > 0 || Number(importResult.attendance.unknown_state) > 0 ? 'warning' : 'success'}
          title={Number(importResult.attendance.errors) > 0 || Number(importResult.attendance.unmatched) > 0 || Number(importResult.attendance.unknown_state) > 0
            ? 'Import finished — some punches need review'
            : 'Import complete — records ready'}
          className="mt-5"
          actions={importResult.date_range?.from ? (
            <Button variant="secondary" size="sm" onClick={viewImportedRecords}>View imported records</Button>
          ) : null}
        >
          {number(importResult.users.created)} employee{Number(importResult.users.created) === 1 ? '' : 's'} created, {number(importResult.attendance.imported)} new attendance record{Number(importResult.attendance.imported) === 1 ? '' : 's'} saved, and {number(importResult.attendance.duplicate)} already present.
          {Number(importResult.attendance.unmatched) > 0 && ` ${number(importResult.attendance.unmatched)} punch${Number(importResult.attendance.unmatched) === 1 ? '' : 'es'} still need an employee mapping.`}
          {importResult.date_range && ` Imported attendance covers ${importResult.date_range.from}${importResult.date_range.to === importResult.date_range.from ? '' : ` to ${importResult.date_range.to}`}.`}
        </Alert>
      )}

      <Card
        title="Recent imports"
        subtitle="A local audit trail of device-data files imported on this computer."
        className="mt-5"
        bodyClassName="p-0"
      >
        {history.length === 0 ? (
          <EmptyState title="No device-data files imported yet" message="Completed imports will appear here." />
        ) : (
          <div className="divide-y divide-slate-100">
            {history.map((item) => (
              <div key={item.id} className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <p className="font-medium text-slate-900">{item.source_name}</p>
                  <p className="mt-1 text-sm text-slate-500">Imported {new Date(`${String(item.imported_at).replace(' ', 'T')}Z`).toLocaleString()}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Badge variant="green">{number(item.attendance_imported)} new</Badge>
                  <Badge variant="gray">{number(item.attendance_duplicate)} already present</Badge>
                  {Number(item.attendance_unmatched) > 0 && <Badge variant="yellow">{number(item.attendance_unmatched)} need mapping</Badge>}
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}

export default function DataTransfer() {
  const [tab, setTab] = useState('device');
  return (
    <div>
      <div className="mb-5 flex flex-wrap gap-2 rounded-xl border border-slate-200 bg-white p-2"
        role="group" aria-label="Data Transfer type">
        <button type="button" aria-pressed={tab === 'device'}
          onClick={() => setTab('device')}
          className={`rounded-lg px-4 py-2 text-sm font-semibold ${tab === 'device'
            ? 'bg-blue-50 text-blue-800' : 'text-slate-600 hover:bg-slate-50'}`}>
          Device data
        </button>
        <button type="button" aria-pressed={tab === 'records'}
          onClick={() => setTab('records')}
          className={`rounded-lg px-4 py-2 text-sm font-semibold ${tab === 'records'
            ? 'bg-blue-50 text-blue-800' : 'text-slate-600 hover:bg-slate-50'}`}>
          AMS records
        </button>
      </div>
      {tab === 'device' ? <DeviceDataTransferPanel /> : <RecordsTransferPanel />}
    </div>
  );
}
