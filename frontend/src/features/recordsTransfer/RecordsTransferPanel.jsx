import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../../services/api';
import Alert from '../../components/ui/Alert';
import Badge from '../../components/ui/Badge';
import Button from '../../components/ui/Button';
import Card from '../../components/ui/Card';
import PageHeader from '../../components/ui/PageHeader';
import { useToast } from '../../context/ToastContext';
import { useDateSystem } from '../../context/DateSystemContext';
import BsDatePicker from '../../components/ui/BsDatePicker';
import { adToBs, bsToAd } from '../../utils/bikramSambat';
import { evaluateRecordsImportReadiness } from './transferReadiness';

const MIME = 'application/vnd.mih.ams-records+json';
const MAX_BYTES = 16 * 1024 * 1024;
function localDateString(date) {
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
const today = () => localDateString(new Date());
const recentStart = () => {
  const date = new Date();
  date.setDate(date.getDate() - 29);
  return localDateString(date);
};
function errorMessage(error, fallback) {
  return error?.response?.data?.error || error?.message || fallback;
}
function downloadPackage(pkg) {
  const bytes = new Blob([JSON.stringify(pkg)], { type: MIME });
  const url = URL.createObjectURL(bytes);
  const link = document.createElement('a');
  link.href = url;
  link.download = `ams-records-${pkg.scope.from}-to-${pkg.scope.to}.ams-records`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function DateField({ label, value, onChange }) {
  const { isBs } = useDateSystem();
  return (
    <label className="block min-w-0">
      <span className="mb-1 block text-xs font-semibold text-slate-600">{label} ({isBs ? 'BS' : 'AD'})</span>
      {isBs ? <BsDatePicker value={value ? adToBs(value) : ''} onChange={(bs) => onChange(bsToAd(bs))} className="w-full" /> :
        <input type="date" className="w-full min-w-0 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm"
          value={value} onChange={(e) => onChange(e.target.value)} />}
    </label>
  );
}
const kinds = {
  add_if_approved: ['New punch', 'blue'],
  semantic_duplicate: ['Already saved', 'gray'],
  already_imported: ['Already imported', 'green'],
  origin_payload_conflict: ['Changed origin — blocked', 'red'],
  employee_conflict: ['Employee conflict — blocked', 'red'],
};
function n(value) { return Number(value || 0).toLocaleString(); }

export default function RecordsTransferPanel() {
  const toast = useToast();
  const navigate = useNavigate();
  const fileRef = useRef(null);
  const [from, setFrom] = useState(recentStart);
  const [to, setTo] = useState(today);
  const [employees, setEmployees] = useState([]);
  const [selectedCodes, setSelectedCodes] = useState([]);
  const [pkg, setPkg] = useState(null);
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [importHistory, setImportHistory] = useState([]);
  const [result, setResult] = useState(null);
  const [reason, setReason] = useState('');
  const [fingerprint, setFingerprint] = useState('');
  const [trustText, setTrustText] = useState('');
  const [importText, setImportText] = useState('');
  const [password, setPassword] = useState('');
  const [approveCodes, setApproveCodes] = useState([]);
  const [acceptWarnings, setAcceptWarnings] = useState(false);

  async function refreshHistory() {
    const response = await api.get('/records-transfer/imports');
    setImportHistory(response.data?.imports || []);
  }
  useEffect(() => {
    Promise.all([api.get('/employees', { params: { page_size: 5000 } }), api.get('/records-transfer/imports')])
      .then(([people, records]) => {
        setEmployees(people.data?.employees || []);
        setImportHistory(records.data?.imports || []);
      }).catch(() => setError('Unable to load employee selection or Records transfer history.'));
  }, []);

  async function exportRecords() {
    setBusy('export'); setError('');
    try {
      const response = await api.post('/records-transfer/export', {
        from, to, employeeCodes: selectedCodes,
      }, { timeout: 120000 });
      if (!response.data?.package) throw new Error('Export response did not contain a Records package.');
      downloadPackage(response.data.package);
      toast.success('Signed AMS Records package downloaded.');
    } catch (err) { setError(errorMessage(err, 'Unable to export Records.')); }
    finally { setBusy(''); }
  }

  async function requestPreview(candidate) {
    const response = await api.post('/records-transfer/preview', JSON.stringify(candidate), {
      headers: { 'Content-Type': MIME }, timeout: 120000,
    });
    setPreview(response.data?.preview || null);
    return response.data?.preview;
  }

  async function chooseFile(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setError(''); setBusy('preview'); setPkg(null); setPreview(null); setResult(null);
    setFingerprint(''); setTrustText(''); setImportText(''); setApproveCodes([]);
    setAcceptWarnings(false); setPassword(''); setReason('');
    try {
      if (file.size > MAX_BYTES) throw new Error('Records package exceeds the 16 MiB limit.');
      const candidate = JSON.parse(await file.text());
      const checked = await requestPreview(candidate);
      if (!checked?.verified?.valid) throw new Error('Package signature was not verified.');
      setPkg(candidate);
    } catch (err) { setError(errorMessage(err, 'Unable to verify Records package.')); }
    finally { setBusy(''); }
  }

  async function approveTrust() {
    if (!pkg) return;
    setBusy('trust'); setError('');
    try {
      await api.post('/records-transfer/trust', JSON.stringify({
        package: pkg, confirmedFingerprint: fingerprint, confirmationText: trustText,
        password,
      }), { headers: { 'Content-Type': MIME }, timeout: 120000 });
      setPassword(''); setTrustText('');
      setApproveCodes([]); setAcceptWarnings(false); setImportText('');
      await requestPreview(pkg);
      toast.success('Source identity approved for this AMS installation.');
    } catch (err) { setError(errorMessage(err, 'Unable to approve source identity.')); }
    finally { setBusy(''); setPassword(''); }
  }

  async function importRecords() {
    if (!pkg || !preview) return;
    setBusy('import'); setError('');
    try {
      const response = await api.post('/records-transfer/import', JSON.stringify({
        package: pkg,
        options: {
          reason, previewToken: preview.preview_token,
          confirmedFingerprint: fingerprint,
          approvedNewEmployeeCodes: approveCodes,
          acceptWarnings, confirmationText: importText, password,
        },
      }), { headers: { 'Content-Type': MIME }, timeout: 360000 });
      setResult(response.data?.result || null);
      setPassword(''); setImportText(''); setPreview(null); setPkg(null);
      await refreshHistory();
      toast.success('Records transfer completed.');
    } catch (err) {
      setError(errorMessage(err,
        'Import status could not be confirmed. Check Recent AMS Records imports before retrying; a connection error may occur after the database commits.'));
      // Import may have committed before a response reaches the browser.
      // Refresh history rather than encouraging a blind repeat.
      try { await refreshHistory(); } catch { /* Preserve the original error */ }
    } finally { setBusy(''); setPassword(''); }
  }

  const pendingEmployees = (preview?.employees || []).filter((p) => p.status === 'create_if_approved');
  const employeeProblems = (preview?.employees || []).filter((p) => !['matched', 'create_if_approved'].includes(p.status));
  const recordProblems = (preview?.records || []).filter((r) => ['origin_payload_conflict', 'employee_conflict'].includes(r.disposition));
  const isTrusted = preview?.source_status === 'trusted';
  const { allowed: canImport } = evaluateRecordsImportReadiness({
    preview,
    sourceFingerprint: pkg?.source?.fingerprint,
    confirmedFingerprint: fingerprint,
    approvedNewEmployeeCodes: approveCodes,
    acceptWarnings,
    confirmationText: importText,
    reason,
    password,
  });

  return (
    <div className="space-y-5">
      <PageHeader title="AMS Records Transfer"
        subtitle="Move selected attendance and corrections between AMS installations, without overwriting existing data." />
      {error && <Alert variant="danger" title="Records transfer needs attention">{error}</Alert>}
      <Alert variant="info" title="Two distinct file types">
        AMS Records packages contain attendance, relevant employee identity and correction history. Device-data files contain biometric terminal exports.
        These formats cannot be used interchangeably. Verify who supplied the file before approving its identity.
      </Alert>

      <Card title="1. Export saved AMS records"
        subtitle="Choose a date range of up to 93 days. The file is signed and does not contain passwords, fingerprints or terminal secrets.">
        <div className="grid gap-3 sm:grid-cols-2">
          <DateField label="From" value={from} onChange={setFrom} />
          <DateField label="To" value={to} onChange={setTo} />
        </div>
        <div className="mt-4">
          <p className="mb-2 text-xs font-semibold text-slate-600">Employees (none selected = all)</p>
          <div className="max-h-40 space-y-1 overflow-y-auto rounded-lg border border-slate-200 p-3">
            {employees.length === 0 && <p className="text-sm text-slate-500">No employees available.</p>}
            {employees.map((person) => (
              <label key={person.id} className="flex items-center gap-2 py-1 text-sm">
                <input type="checkbox" checked={selectedCodes.includes(person.employee_id)}
                  onChange={(e) => setSelectedCodes((old) => e.target.checked
                    ? [...old, person.employee_id] : old.filter((code) => code !== person.employee_id))} />
                <span>{person.employee_id} · {person.first_name} {person.last_name}</span>
              </label>
            ))}
          </div>
        </div>
        <div className="mt-4">
          <Button onClick={exportRecords} disabled={!!busy || !from || !to} loading={busy === 'export'}>
            {busy === 'export' ? 'Signing export…' : 'Export AMS Records'}
          </Button>
        </div>
      </Card>

      <Card title="2. Choose and verify Records package"
        subtitle="Integrity, signing identity and destination trust are checked before any import.">
        <input type="file" hidden ref={fileRef}
          accept=".ams-records,.json,application/json" onChange={chooseFile} />
        <Button variant="secondary" onClick={() => fileRef.current?.click()} disabled={!!busy}
          loading={busy === 'preview'}>{busy === 'preview' ? 'Verifying file…' : 'Choose AMS Records file'}</Button>

        {preview && pkg && (
          <div className="mt-5 space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="green">Signature and checksum valid</Badge>
              <Badge variant={isTrusted ? 'green' : 'yellow'}>
                {isTrusted ? 'Trusted source' : preview.source_status.replaceAll('_', ' ')}
              </Badge>
              <Badge variant={preview.package_status === 'new' ? 'blue' : 'yellow'}>
                {preview.package_status.replaceAll('_', ' ')}
              </Badge>
            </div>
            <p className="break-words text-sm text-slate-700">
              <strong>{pkg.source.name}</strong> · {pkg.scope.from} to {pkg.scope.to} · {n(pkg.data.records.length)} punches · {n(pkg.data.employees.length)} employees
            </p>
            <p className="break-all rounded-lg bg-slate-50 p-3 font-mono text-xs text-slate-700">
              Fingerprint: {pkg.source.fingerprint}
            </p>
            <p className="text-xs text-amber-800">
              A valid file signature does not prove the sender is legitimate. Compare this full fingerprint through a separate trusted channel before approving the source.
            </p>

            {!isTrusted && ['new_untrusted_source', 'pending_trust'].includes(preview.source_status) && (
              <div className="space-y-3 rounded-xl border border-amber-200 p-4">
                <h3 className="font-semibold">Approve this source only after independent verification</h3>
                <label className="block text-sm">Enter the full verified fingerprint
                  <input className="input mt-1 w-full font-mono text-xs" value={fingerprint}
                    onChange={(e) => setFingerprint(e.target.value.trim())} autoComplete="off" />
                </label>
                <label className="block text-sm">Type TRUST SOURCE
                  <input className="input mt-1 w-full" value={trustText} onChange={(e) => setTrustText(e.target.value)} />
                </label>
                <label className="block text-sm">Re-enter your AMS password
                  <input className="input mt-1 w-full" type="password" value={password}
                    onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
                </label>
                <Button onClick={approveTrust} loading={busy === 'trust'}
                  disabled={!!busy || fingerprint !== pkg.source.fingerprint || trustText !== 'TRUST SOURCE' || !password}>
                  Approve source identity
                </Button>
              </div>
            )}

            <div className="grid gap-2 sm:grid-cols-3">
              {Object.entries(preview.summary || {}).map(([type, value]) => (
                <div className="rounded-lg border border-slate-200 p-3" key={type}>
                  <Badge variant={(kinds[type] || [null, 'gray'])[1]}>{(kinds[type] || [type])[0]}</Badge>
                  <p className="mt-2 text-xl font-semibold">{n(value)}</p>
                </div>
              ))}
            </div>

            {employeeProblems.length > 0 && (
              <Alert variant="danger" title="Employee conflicts block automatic import">
                {employeeProblems.map((e) => `${e.employee_code}: ${e.status}`).join('; ')}
                . Resolve employee identities in AMS before exporting/importing again.
              </Alert>
            )}
            {recordProblems.length > 0 && (
              <Alert variant="danger" title="Conflicting punches cannot be imported">
                {n(recordProblems.length)} record origin or employee conflicts require investigation. Existing data will not be overwritten.
              </Alert>
            )}
            {pendingEmployees.length > 0 && (
              <div className="rounded-lg border border-slate-200 p-4">
                <h3 className="mb-2 text-sm font-semibold">Approve newly created employee profiles individually</h3>
                <div className="max-h-52 space-y-2 overflow-y-auto">
                  {pendingEmployees.map((person) => (
                    <label key={person.employee_code} className="flex items-center gap-2 text-sm">
                      <input type="checkbox" checked={approveCodes.includes(person.employee_code)}
                        onChange={(e) => setApproveCodes((old) => e.target.checked ? [...old, person.employee_code] :
                          old.filter((code) => code !== person.employee_code))} />
                      <span>{person.employee_code}</span>
                    </label>
                  ))}
                </div>
              </div>
            )}

            {(preview.warnings || []).length > 0 && (
              <div className="rounded-lg border border-amber-200 p-4">
                <p className="mb-2 text-sm font-semibold">Review transfer warnings</p>
                <ul className="list-disc space-y-1 pl-5 text-sm text-slate-700">
                  {preview.warnings.map((warning) => <li key={warning}>{warning}</li>)}
                </ul>
                <label className="mt-3 flex items-start gap-2 text-sm">
                  <input type="checkbox" checked={acceptWarnings}
                    onChange={(e) => setAcceptWarnings(e.target.checked)} />
                  <span>I have reviewed these warnings and accept add-missing-only behavior.</span>
                </label>
              </div>
            )}

            {isTrusted && preview.package_status === 'new' && !employeeProblems.length && !recordProblems.length && (
              <div className="space-y-3 border-t border-slate-200 pt-4">
                <label className="block text-sm">Import reason (required)
                  <textarea className="input mt-1 w-full" rows={2} value={reason}
                    maxLength={500} onChange={(e) => setReason(e.target.value)}
                    placeholder="Why are these records being transferred?" />
                </label>
                <label className="block text-sm">Enter the exact trusted fingerprint
                  <input className="input mt-1 w-full font-mono text-xs" value={fingerprint}
                    onChange={(e) => setFingerprint(e.target.value.trim())} autoComplete="off" />
                </label>
                <label className="block text-sm">Type IMPORT RECORDS
                  <input className="input mt-1 w-full" value={importText}
                    onChange={(e) => setImportText(e.target.value)} autoComplete="off" />
                </label>
                <label className="block text-sm">Re-enter your AMS password
                  <input className="input mt-1 w-full" type="password" value={password}
                    onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
                </label>
                <p className="text-xs text-slate-600">
                  AMS creates a verified snapshot before importing. Existing punches, corrections and destination settings stay unchanged.
                </p>
                <Button onClick={importRecords} loading={busy === 'import'} disabled={!!busy || !canImport}>
                  {busy === 'import' ? 'Backing up and importing…' : 'Import missing AMS Records'}
                </Button>
              </div>
            )}
          </div>
        )}
      </Card>

      {result && (
        <Alert variant={result.summary_warning ? 'warning' : 'success'}
          title={result.already_imported ? 'Package was already imported' : 'AMS Records transfer committed'}>
          {n(result.inserted)} new punches · {n(result.employees_created)} employees · {n(result.semantic_duplicates)} duplicates
          · {n(result.day_status_created)} day statuses · {n(result.slot_selections_created)} formatted selections.
          {result.summary_warning && <p>{result.summary_warning}</p>}
          {result.date_range && <div className="mt-3"><Button variant="secondary" size="sm" onClick={() =>
            navigate(`/attendance?view=records&from=${result.date_range.from}&to=${result.date_range.to}`)}>
            View imported records
          </Button></div>}
        </Alert>
      )}

      <Card title="Recent AMS Records imports" subtitle="Local record of completed package imports.">
        {importHistory.length === 0 ? <p className="text-sm text-slate-500">No AMS Records imports yet.</p> :
          <div className="space-y-3">
            {importHistory.map((entry) => (
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3" key={entry.package_id}>
                <div className="min-w-0">
                  <p className="break-all text-xs font-medium text-slate-800">{entry.package_id}</p>
                  <p className="text-xs text-slate-500">Imported by {entry.destination_actor_username} · {entry.created_at}</p>
                </div>
                <div className="flex gap-2">
                  <Badge variant="green">{n(entry.imported_records)} new</Badge>
                  <Badge variant="gray">{n(entry.skipped_records)} skipped</Badge>
                </div>
              </div>
            ))}
          </div>}
      </Card>
    </div>
  );
}
