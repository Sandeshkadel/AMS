import { useEffect, useMemo, useState } from 'react';
import Badge from '../../components/ui/Badge';
import Button from '../../components/ui/Button';
import Card from '../../components/ui/Card';
import { getSocket } from '../../services/socket';

function shortId(value) {
  const text = String(value || '');
  if (text.length <= 24) return text || 'Unknown gateway';
  return `${text.slice(0, 12)}…${text.slice(-8)}`;
}

function statusLabel(device) {
  return device?.connection_status?.status
    || device?.sync_status?.status
    || (device?.connection_status?.online ? 'connected' : 'disconnected');
}

function statusVariant(status) {
  if (['connected', 'realtime', 'polling', 'syncing'].includes(status)) return 'green';
  if (['connecting', 'reconnecting'].includes(status)) return 'yellow';
  if (['offline', 'error'].includes(status)) return 'red';
  return 'gray';
}

function progressLabel(operation) {
  const progress = operation?.progress || {};
  const stage = progress.stage;
  if (stage === 'queued') return 'Waiting for the office device...';
  if (stage === 'preparing') return 'Preparing an exclusive K40 session...';
  if (stage === 'reading') {
    const fetched = Number(progress.fetched || 0);
    const total = Number(progress.total || 0);
    return total > 0 ? `Reading logs ${fetched}/${total}` : 'Reading attendance logs...';
  }
  if (stage === 'processing') {
    const processed = Number(progress.processed || 0);
    const total = Number(progress.total || 0);
    return total > 0 ? `Processing logs ${processed}/${total}` : 'Processing attendance logs...';
  }
  if (stage === 'restoring') return 'Restoring office realtime connection...';
  if (stage === 'complete') return progress.message || 'Remote operation complete.';
  if (stage === 'error') return progress.message || 'Remote operation failed.';
  return progress.message || 'Remote operation in progress...';
}

export default function RemoteGatewaysPanel() {
  const desktop = typeof window !== 'undefined' && !!window.amsDesktop?.isDesktop;
  const [gateways, setGateways] = useState([]);
  const [selectedGateway, setSelectedGateway] = useState('');
  const [devices, setDevices] = useState([]);
  const [loading, setLoading] = useState(desktop);
  const [loadingDevices, setLoadingDevices] = useState(false);
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState(null);
  const [operationProgress, setOperationProgress] = useState(null);
  const [stagedTransfer, setStagedTransfer] = useState(null);
  const [employeeReview, setEmployeeReview] = useState(null);
  const [officeKeys, setOfficeKeys] = useState({});
  const [officeFingerprint, setOfficeFingerprint] = useState('');
  const [trustBusy, setTrustBusy] = useState(false);
  const [usersDeviceId, setUsersDeviceId] = useState(null);
  const [remoteUsers, setRemoteUsers] = useState([]);
  const [loadingUsers, setLoadingUsers] = useState(false);

  async function loadGateways() {
    if (!desktop) return;
    try {
      const status = await window.amsDesktop.gatewayStatus();
      const next = status?.remote?.gateways || [];
      setOfficeKeys(status?.remote?.office_keys || {});
      setGateways(next);
      setSelectedGateway((current) => {
        if (current && next.some((item) => item.gatewayId === current)) return current;
        return next.find((item) => item.online)?.gatewayId || next[0]?.gatewayId || '';
      });
    } catch (error) {
      setMessage({ type: 'error', text: error.message || 'Unable to load paired Gateways.' });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!desktop) return undefined;
    loadGateways();

    const socket = getSocket();
    if (!socket) return undefined;
    const onGateways = (next) => {
      setGateways(next || []);
      setSelectedGateway((current) => {
        if (current && (next || []).some((item) => item.gatewayId === current)) return current;
        return (next || []).find((item) => item.online)?.gatewayId || next?.[0]?.gatewayId || '';
      });
    };
    const onStatus = (status) => {
      if (Array.isArray(status?.gateways)) onGateways(status.gateways);
      if (status?.office_keys) setOfficeKeys(status.office_keys);
    };
    const onCommandProgress = (progress) => setOperationProgress(progress || null);
    const onOfficeRevoked = ({ gatewayId }) => {
      if (!gatewayId) return;
      setStagedTransfer((current) => current?.gateway_id === gatewayId ? null : current);
      setEmployeeReview(null);
      setMessage({ type: 'error', text: 'Office access was revoked. Unconfirmed attendance staging for that office has been cleared.' });
    };

    socket.on('remote-gateway:list', onGateways);
    socket.on('remote-gateway:status', onStatus);
    socket.on('remote-command:progress', onCommandProgress);
    socket.on('remote-attendance:revoked', onOfficeRevoked);
    return () => {
      socket.off('remote-gateway:list', onGateways);
      socket.off('remote-gateway:status', onStatus);
      socket.off('remote-command:progress', onCommandProgress);
      socket.off('remote-attendance:revoked', onOfficeRevoked);
    };
  }, [desktop]);

  const selected = useMemo(
    () => gateways.find((item) => item.gatewayId === selectedGateway) || null,
    [gateways, selectedGateway]
  );
  const selectedOfficeKey = officeKeys[selectedGateway] || null;

  async function remoteCommand(action, deviceId = 0, payload = {}) {
    if (!selectedGateway) throw new Error('Select an office Gateway first.');
    const result = await window.amsDesktop.remoteCommand({
      gatewayId: selectedGateway,
      action,
      deviceId,
      payload,
    });
    if (!result?.ok) {
      const error = new Error(result?.error || 'Remote device command failed.');
      error.code = result?.code;
      throw error;
    }
    return result.result;
  }

  async function loadRemoteDevices({ quiet = false } = {}) {
    setLoadingDevices(true);
    if (!quiet) setMessage(null);
    try {
      const result = await remoteCommand('devices.list');
      setDevices(result?.devices || []);
      if (!quiet) setMessage({ type: 'success', text: 'Office device inventory refreshed.' });
    } catch (error) {
      setDevices([]);
      if (!quiet) setMessage({ type: 'error', text: error.message || 'Unable to load office devices.' });
    } finally {
      setLoadingDevices(false);
    }
  }

  useEffect(() => {
    setDevices([]);
    setUsersDeviceId(null);
    setRemoteUsers([]);
    setOperationProgress(null);
    setStagedTransfer(null);
    setMessage(null);
    if (selected?.online) {
      loadRemoteDevices();
      if (window.amsDesktop.listPendingAttendance) {
        window.amsDesktop.listPendingAttendance({ gatewayId: selectedGateway })
          .then((response) => {
            if (!response?.ok || !Array.isArray(response.transfers)) return;
            const recent = response.transfers[0];
            if (recent) {
              setStagedTransfer(recent);
              loadEmployeeReview(recent.transfer_id);
            }
          })
          .catch(() => {});
      }
    }
  }, [selectedGateway, selected?.online]);

  async function runAction(action, device) {
    const key = `${action}:${device.id}`;
    setBusy(key);
    if (action === 'attendance.pull') {
      setOperationProgress({
        gatewayId: selectedGateway,
        action,
        deviceId: Number(device.id),
        progress: { stage: 'queued', message: 'Sending Pull Logs request to the office Gateway...' },
      });
    }
    setMessage(null);
    try {
      const result = await remoteCommand(action, device.id);
      let successText;
      if (action === 'attendance.pull') {
        const summary = result?.result?.summary || {};
        const sync = result?.result?.sync || {};
        successText = `${device.name}: pulled ${summary.totalRecords ?? sync.fetched ?? 0} record(s), imported ${sync.imported ?? 0} into the office database. This remote PC's attendance was not changed.`;
      } else if (action === 'device.info') {
        const info = result?.info || {};
        successText = `${device.name}: ${info.device_name || info.name || info.model || 'device info received'}.`;
      } else {
        successText = `${device.name}: remote ${action.split('.')[1]} completed.`;
      }
      await loadRemoteDevices({ quiet: true });
      setMessage({ type: 'success', text: successText });
    } catch (error) {
      setMessage({ type: 'error', text: error.message || 'Remote device action failed.' });
    } finally {
      setBusy('');
      if (action === 'attendance.pull') setOperationProgress(null);
    }
  }

  async function trustOfficeKey() {
    if (!selectedGateway || !officeFingerprint.trim()) {
      setMessage({ type: 'error', text: 'Enter the fingerprint read directly from the office Desktop.' });
      return;
    }
    setTrustBusy(true);
    try {
      const result = await window.amsDesktop.trustOfficeKey({
        gatewayId: selectedGateway,
        independentlyVerifiedFingerprint: officeFingerprint,
      });
      if (!result?.ok) throw new Error(result?.error || 'Office fingerprint verification failed.');
      setOfficeFingerprint('');
      const status = await window.amsDesktop.gatewayStatus();
      setOfficeKeys(status?.remote?.office_keys || {});
      setMessage({ type: 'success', text: 'Office identity verified on this computer. Signed attendance exports are now permitted.' });
    } catch (error) {
      setMessage({ type: 'error', text: error.message || 'Office identity verification failed.' });
    } finally {
      setTrustBusy(false);
    }
  }

  async function loadEmployeeReview(transferId, offset = 0) {
    if (!window.amsDesktop?.reviewReceivedAttendance) return;
    const response = await window.amsDesktop.reviewReceivedAttendance({
      transferId, offset,
    });
    if (!response?.ok) {
      setMessage({ type: 'error', text: response?.error || 'Employee review failed.' });
      return;
    }
    setEmployeeReview(response.preview);
  }

  async function approveEmployeeIdentity(sourceEmployeeCode) {
    if (!stagedTransfer) return;
    setBusy('employee.approval');
    try {
      const result = await window.amsDesktop.approveReceivedEmployee({
        transferId: stagedTransfer.transfer_id,
        sourceEmployeeCode,
      });
      if (result?.canceled) return;
      if (!result?.ok) throw new Error(result?.error || 'Employee identity approval failed.');
      await loadEmployeeReview(stagedTransfer.transfer_id, employeeReview?.mapping_offset || 0);
      setMessage({ type: 'success', text: `Identity reviewed for office employee code ${sourceEmployeeCode}. Other employees must be reviewed separately.` });
    } catch (error) {
      setMessage({ type: 'error', text: error.message || 'Employee identity review failed.' });
    } finally {
      setBusy('');
    }
  }

  async function receiveOfficeAttendance(device) {
    setBusy(`attendance.receive:${device.id}`);
    setMessage(null);
    setStagedTransfer(null);
    setEmployeeReview(null);
    try {
      const response = await window.amsDesktop.receiveAttendance({
        gatewayId: selectedGateway,
        deviceId: device.id,
      });
      if (!response?.ok) throw new Error(response?.error || 'Unable to receive office attendance.');
      const result = response.result;
      setStagedTransfer({ ...result, gateway_id: selectedGateway });
      await loadEmployeeReview(result.transfer_id);
      setMessage({
        type: 'success',
        text: `${result.records_ready} records staged. Review each office-to-local employee mapping below before importing any attendance. Matching employee codes alone are not proof of identity.`,
      });
    } catch (error) {
      setMessage({ type: 'error', text: error.message || 'Unable to receive attendance.' });
    } finally {
      setBusy('');
    }
  }

  async function importStagedAttendance(device) {
    if (!stagedTransfer || stagedTransfer.device_id !== device.id || stagedTransfer.gateway_id !== selectedGateway) return;
    // Electron presents a second, native confirmation after checking the Desktop session.
    setBusy(`attendance.import:${device.id}`);
    setMessage(null);
    try {
      const response = await window.amsDesktop.importReceivedAttendance({
        transferId: stagedTransfer.transfer_id,
        confirmed: true,
      });
      if (response?.canceled) return;
      if (!response?.ok) throw new Error(response?.error || 'Attendance import failed.');
      const { imported, duplicate, unmatched } = response.result;
      setMessage({
        type: 'success',
        text: `Local attendance import: ${imported} new, ${duplicate} already present, ${unmatched} without reviewed employee mappings. No employee profiles were modified.${response.result.recalculation_warning ? ` Attendance recalculation needs review: ${response.result.recalculation_warning}` : ''}`,
      });
      if (unmatched === 0) {
        setStagedTransfer(null);
        setEmployeeReview(null);
      }
    } catch (error) {
      setMessage({ type: 'error', text: error.message || 'Attendance import failed.' });
    } finally {
      setBusy('');
    }
  }

  async function toggleRemoteUsers(device) {
    if (Number(usersDeviceId) === Number(device.id)) {
      setUsersDeviceId(null);
      setRemoteUsers([]);
      return;
    }

    setUsersDeviceId(Number(device.id));
    setRemoteUsers([]);
    setLoadingUsers(true);
    setMessage(null);
    try {
      const result = await remoteCommand('users.list', device.id);
      setRemoteUsers(result?.users || []);
    } catch (error) {
      setMessage({ type: 'error', text: error.message || 'Unable to read office device users.' });
    } finally {
      setLoadingUsers(false);
    }
  }

  if (!desktop) return null;

  return (
    <Card
      title="Office biometric devices"
      subtitle="These devices are reached securely through the office PC."
      actions={
        <Button
          size="sm"
          variant="secondary"
          onClick={loadRemoteDevices}
          loading={loadingDevices}
          disabled={!selected?.online}
        >
          Refresh
        </Button>
      }
    >
      {loading ? (
        <p className="text-sm text-slate-500">Loading paired Gateways…</p>
      ) : gateways.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-5">
          <p className="text-sm font-semibold text-slate-800">No office Gateway paired</p>
          <p className="mt-1 text-xs leading-5 text-slate-500">
            Open Settings → Device Integration → Remote Access and enter the pairing code generated by the office Desktop.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            {gateways.length > 1 ? (
              <label className="min-w-0 flex-1">
                <span className="label">Office PC</span>
                <select
                  className="select"
                  value={selectedGateway}
                  onChange={(event) => setSelectedGateway(event.target.value)}
                >
                  {gateways.map((item) => (
                    <option key={item.gatewayId} value={item.gatewayId}>
                      {shortId(item.gatewayId)} · {item.online ? 'Online' : 'Offline'}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <div>
                <p className="text-sm font-semibold text-slate-900">Office PC</p>
                <p className="mt-1 text-xs text-slate-500">Your paired biometric-device connection</p>
              </div>
            )}
            <Badge variant={selected?.online ? 'green' : 'gray'} dot={selected?.online}>
              {selected?.online ? 'Gateway online' : 'Gateway offline'}
            </Badge>
          </div>

          {message && (
            <div className={`rounded-xl border px-4 py-3 text-sm ${
              message.type === 'error'
                ? 'border-red-200 bg-red-50 text-red-700'
                : 'border-emerald-200 bg-emerald-50 text-emerald-700'
            }`}>
              {message.text}
            </div>
          )}

          {selected?.online && !selectedOfficeKey?.verified && (
            <div className="rounded-xl border border-amber-300 bg-amber-50 p-4">
              <p className="text-sm font-semibold text-amber-950">
                Verify the office identity before receiving attendance
              </p>
              <p className="mt-1 text-xs text-amber-900">
                On the office computer, open Settings → Device Integration → Remote Access.
                Obtain its 64-character office fingerprint directly, or through a trusted colleague.
                Do not use the candidate fingerprint displayed here as your verification source.
              </p>
              <p className="mt-2 break-all font-mono text-xs text-amber-950">
                Relay candidate: {selectedOfficeKey?.candidate_fingerprint || 'Unavailable'}
              </p>
              {selectedOfficeKey?.pinned_fingerprint ? (
                <p className="mt-2 text-xs font-semibold text-red-700">
                  Previously verified office key differs from relay candidate. Exports are blocked.
                </p>
              ) : (
                <div className="mt-3 flex flex-wrap items-end gap-2">
                  <label className="min-w-0 flex-1">
                    <span className="text-xs font-semibold text-amber-950">Fingerprint from office</span>
                    <input
                      className="input mt-1 w-full font-mono text-xs"
                      value={officeFingerprint}
                      onChange={(event) => setOfficeFingerprint(event.target.value)}
                      placeholder="64-character SHA-256 fingerprint"
                      spellCheck={false}
                      autoComplete="off"
                    />
                  </label>
                  <Button onClick={trustOfficeKey} loading={trustBusy} disabled={!selectedOfficeKey?.candidate_fingerprint}>
                    Verify office
                  </Button>
                </div>
              )}
            </div>
          )}

          {!selected?.online ? (
            <p className="text-sm text-slate-500">
              This office Desktop is offline. Its biometric devices cannot be reached until the Gateway reconnects.
            </p>
          ) : loadingDevices ? (
            <p className="text-sm text-slate-500">Reading office device inventory…</p>
          ) : devices.length === 0 ? (
            <p className="text-sm text-slate-500">No biometric devices are configured on this office Gateway.</p>
          ) : (
            <div className="space-y-3">
              {devices.map((device) => {
                const status = statusLabel(device);
                return (
                  <div key={device.id} className="rounded-xl border border-slate-200 p-4">
                    <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="font-semibold text-slate-900">{device.name}</p>
                          <Badge variant={statusVariant(status)} dot={statusVariant(status) === 'green'}>
                            {status}
                          </Badge>
                        </div>
                        <p className="mt-1 text-xs text-slate-500">
                          {device.ip_address}:{device.port || 4370}
                          {device.model ? ` · ${device.model}` : ''}
                          {device.location ? ` · ${device.location}` : ''}
                        </p>
                      </div>

                      <div className="flex flex-wrap gap-2">
                        <Button
                          size="xs"
                          variant="secondary"
                          loading={busy === `device.info:${device.id}`}
                          disabled={!!busy}
                          onClick={() => runAction('device.info', device)}
                        >
                          Info
                        </Button>
                        <Button
                          size="xs"
                          variant="secondary"
                          loading={busy === `attendance.pull:${device.id}`}
                          disabled={!!busy}
                          onClick={() => runAction('attendance.pull', device)}
                        >
                          Pull to Office
                        </Button>
                        <Button
                          size="xs"
                          variant="secondary"
                          loading={busy === `attendance.receive:${device.id}`}
                          disabled={!selectedOfficeKey?.verified || !!busy}
                          onClick={() => receiveOfficeAttendance(device)}
                        >
                          Receive records
                        </Button>
                        <Button
                          size="xs"
                          variant="secondary"
                          loading={loadingUsers && Number(usersDeviceId) === Number(device.id)}
                          disabled={!!busy || loadingUsers}
                          onClick={() => toggleRemoteUsers(device)}
                        >
                          {Number(usersDeviceId) === Number(device.id) ? 'Hide Users' : 'Users'}
                        </Button>
                      </div>
                    </div>

                    {stagedTransfer?.gateway_id === selectedGateway
                      && Number(stagedTransfer.device_id) === Number(device.id) && (
                      <div className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-3">
                        <p className="text-xs text-emerald-900">
                          {stagedTransfer.records_ready} signed records staged locally.
                          {employeeReview?.reviewed_employees || 0} of {employeeReview?.total_employees || 0}
                          office employee identities have been reviewed. Unreviewed records will not import.
                        </p>
                        {employeeReview?.transfer_id === stagedTransfer.transfer_id && (
                          <div className="my-3 space-y-2 rounded-lg border border-emerald-200 bg-white p-3">
                            <p className="text-xs font-semibold text-slate-900">
                              Review the real employee identity for each office code
                            </p>
                            <p className="text-xs text-slate-600">
                              Confirm each person independently against your office records. An identical
                              code on two computers does not prove that the person is the same.
                            </p>
                            {employeeReview.mappings.map((mapping) => (
                              <div key={mapping.source_employee_code}
                                className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2">
                                <div className="text-xs">
                                  <span className="font-mono text-slate-800">{mapping.source_employee_code}</span>
                                  <span className="ml-2 text-slate-600">
                                    {mapping.local_employee_name || 'No unique active local employee'}
                                  </span>
                                </div>
                                {mapping.reviewed ? (
                                  <span className="text-xs font-medium text-emerald-700">Reviewed</span>
                                ) : (
                                  <Button size="xs" variant="secondary"
                                    loading={busy === 'employee.approval'}
                                    disabled={!!busy || !mapping.local_employee_id}
                                    onClick={() => approveEmployeeIdentity(mapping.source_employee_code)}>
                                    Review match
                                  </Button>
                                )}
                              </div>
                            ))}
                            <div className="flex flex-wrap items-center gap-2">
                              <Button size="xs" variant="ghost"
                                disabled={employeeReview.mapping_offset === 0 || !!busy}
                                onClick={() => loadEmployeeReview(stagedTransfer.transfer_id,
                                  Math.max(0, employeeReview.mapping_offset - 20))}>
                                Previous
                              </Button>
                              <span className="text-xs text-slate-600">
                                {employeeReview.mapping_offset + 1}–{Math.min(employeeReview.mapping_offset + 20, employeeReview.total_employees)}
                                {' '}of {employeeReview.total_employees}
                              </span>
                              <Button size="xs" variant="ghost"
                                disabled={employeeReview.mapping_offset + 20 >= employeeReview.total_employees || !!busy}
                                onClick={() => loadEmployeeReview(stagedTransfer.transfer_id,
                                  employeeReview.mapping_offset + 20)}>
                                Next
                              </Button>
                            </div>
                          </div>
                        )}
                        <Button
                          size="xs"
                          variant="secondary"
                          loading={busy === `attendance.import:${device.id}`}
                          disabled={!!busy}
                          onClick={() => importStagedAttendance(device)}
                        >
                          Import reviewed employees
                        </Button>
                      </div>
                    )}

                    {operationProgress?.gatewayId === selectedGateway
                      && Number(operationProgress?.deviceId) === Number(device.id) && (
                      <div className="mt-3 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2" role="status" aria-live="polite">
                        <p className="text-xs font-semibold text-blue-900">{progressLabel(operationProgress)}</p>
                      </div>
                    )}

                    {Number(usersDeviceId) === Number(device.id) && (
                      <div className="mt-4 border-t border-slate-200 pt-4">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div>
                            <p className="text-sm font-semibold text-slate-900">Device users</p>
                            <p className="mt-1 text-xs text-slate-500">Read-only terminal inventory from the office K40.</p>
                          </div>
                        </div>

                        {loadingUsers ? (
                          <p className="mt-3 text-xs text-slate-500">Reading users from the office device...</p>
                        ) : remoteUsers.length === 0 ? (
                          <p className="mt-3 text-xs text-slate-500">No users were returned by this device.</p>
                        ) : (
                          <div className="mt-3 max-h-64 overflow-auto rounded-lg border border-slate-200">
                            <table className="w-full text-left text-xs">
                              <thead className="sticky top-0 bg-slate-50 text-slate-500">
                                <tr>
                                  <th className="px-3 py-2 font-medium">User ID</th>
                                  <th className="px-3 py-2 font-medium">Name</th>
                                  <th className="px-3 py-2 font-medium">Privilege</th>
                                  <th className="px-3 py-2 font-medium">Card</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-100">
                                {remoteUsers.map((user) => (
                                  <tr key={`${user.device_user_id}:${user.uid}`}>
                                    <td className="px-3 py-2 font-mono text-slate-700">{user.device_user_id || '—'}</td>
                                    <td className="px-3 py-2 text-slate-800">{user.name || 'Unnamed user'}</td>
                                    <td className="px-3 py-2 text-slate-600">{user.privilege_label || 'User'}</td>
                                    <td className="px-3 py-2 font-mono text-slate-500">{user.card_no || '—'}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          <p className="text-xs leading-5 text-slate-500">
            Pull to Office updates only the office database. Receive records transfers a verified snapshot into this PC's staging area; Confirm local import adds records only for exact local employee-code matches. Unmatched events stay staged.
          </p>
        </div>
      )}
    </Card>
  );
}
