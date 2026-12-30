import { useEffect, useState } from 'react';
import api from '../../services/api';
import Alert from '../../components/ui/Alert';
import Button from '../../components/ui/Button';
import Card from '../../components/ui/Card';
import { Input, Select } from '../../components/ui/Input';

const EMPTY = {
  enabled: false,
  host: '',
  port: '465',
  secure: true,
  username: '',
  from: '',
  recipients: '',
  passwordConfigured: false,
  notifyInvalid: true,
  encryptionReady: false,
};

export default function SMTPNotificationSettings() {
  const [settings, setSettings] = useState(EMPTY);
  const [password, setPassword] = useState('');
  const [testRecipient, setTestRecipient] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  async function loadSettings() {
    setLoading(true);
    setError('');
    try {
      const response = await api.get('/settings/smtp');
      setSettings({ ...EMPTY, ...(response.data.settings || {}) });
    } catch (requestError) {
      setError(requestError.response?.data?.error || 'Unable to load SMTP settings.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadSettings();
  }, []);

  function update(key, value) {
    setSettings((current) => ({ ...current, [key]: value }));
  }

  async function save(event) {
    event.preventDefault();
    setSaving(true);
    setError('');
    setSuccess('');
    try {
      const payload = {
        ...settings,
        port: Number(settings.port),
        password,
      };
      const response = await api.put('/settings/smtp', payload);
      setSettings({ ...EMPTY, ...(response.data.settings || {}) });
      setPassword('');
      setSuccess(response.data.message || 'SMTP settings saved.');
    } catch (requestError) {
      setError(requestError.response?.data?.error || 'Unable to save SMTP settings.');
    } finally {
      setSaving(false);
    }
  }

  async function testConnection() {
    setTesting(true);
    setError('');
    setSuccess('');
    try {
      const response = await api.post('/settings/smtp/test', {
        recipient: testRecipient.trim() || undefined,
      });
      setSuccess(response.data.message || 'SMTP test email sent.');
    } catch (requestError) {
      setError(requestError.response?.data?.error || 'SMTP test failed.');
    } finally {
      setTesting(false);
    }
  }

  if (loading) {
    return (
      <Card title="SMTP email delivery" subtitle="Loading saved mail-server settings...">
        <div className="h-20 animate-pulse rounded-xl bg-slate-100" />
      </Card>
    );
  }

  return (
    <Card
      title="SMTP email delivery"
      subtitle="Use your organisation's SMTP account to send attendance correction alerts to administrators."
    >
      <form onSubmit={save} className="space-y-5">
        {error && <Alert variant="danger" title="SMTP settings action failed">{error}</Alert>}
        {success && <Alert variant="success" title="SMTP settings updated">{success}</Alert>}

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 p-4">
          <div>
            <p className="text-sm font-semibold text-slate-900">Enable SMTP notifications</p>
            <p className="mt-1 text-xs leading-5 text-slate-500">When enabled, invalid or out-of-order device punch sequences can email the configured administrators.</p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={settings.enabled}
            aria-label="Enable SMTP notifications"
            onClick={() => update('enabled', !settings.enabled)}
            className={'relative h-6 w-11 shrink-0 rounded-full transition-colors ' + (settings.enabled ? 'bg-blue-600' : 'bg-slate-300')}
          >
            <span className={'absolute top-0.5 h-5 w-5 rounded-full bg-white shadow-sm transition-transform ' + (settings.enabled ? 'translate-x-5' : 'translate-x-0.5')} />
          </button>
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          <Input
            label="SMTP host *"
            placeholder="mail.example.com"
            value={settings.host}
            onChange={(event) => update('host', event.target.value)}
            required={settings.enabled}
          />
          <Input
            label="SMTP port *"
            type="number"
            min={1}
            max={65535}
            value={settings.port}
            onChange={(event) => update('port', event.target.value)}
            required
          />
          <Select
            label="Connection security"
            value={settings.secure ? 'implicit' : 'starttls'}
            onChange={(event) => update('secure', event.target.value === 'implicit')}
          >
            <option value="implicit">Implicit TLS (usually port 465)</option>
            <option value="starttls">STARTTLS (usually port 587)</option>
          </Select>
          <Input
            label="SMTP username"
            placeholder="support@example.com"
            value={settings.username}
            onChange={(event) => update('username', event.target.value)}
          />
          <Input
            label="SMTP password"
            type="password"
            autoComplete="new-password"
            placeholder={settings.passwordConfigured ? 'Saved password — leave blank to keep it' : 'Enter SMTP password'}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
          <Input
            label="Sender email address *"
            type="email"
            placeholder="attendance@example.com"
            value={settings.from}
            onChange={(event) => update('from', event.target.value)}
            required={settings.enabled}
          />
          <div className="md:col-span-2">
            <Input
              label="Administrator recipient email(s) *"
              placeholder="admin@example.com, hr@example.com"
              value={settings.recipients}
              onChange={(event) => update('recipients', event.target.value)}
              required={settings.enabled}
            />
            <p className="mt-1 text-xs text-slate-500">Separate multiple addresses with commas or semicolons.</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3">
          <div className="text-xs text-slate-600">
            <p className="font-semibold text-slate-800">{settings.passwordConfigured ? 'SMTP password is saved' : 'No SMTP password saved yet'}</p>
            <p className="mt-0.5">The secret is encrypted at rest and never sent back to the browser.</p>
          </div>
          <span className={'rounded-full px-2.5 py-1 text-[11px] font-bold ' + (settings.encryptionReady ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-800')}>
            {settings.encryptionReady ? 'Encryption key ready' : 'Server key required'}
          </span>
        </div>

        {!settings.encryptionReady && (
          <Alert variant="warning" title="One server environment variable is required">
            Set <code>AMS_SMTP_ENCRYPTION_KEY</code> to a random value of at least 24 characters on the backend host, then restart the service before saving an SMTP password.
          </Alert>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
          <div className="min-w-0 flex-1">
            <Input
              label="Test recipient (optional)"
              type="email"
              placeholder="Defaults to the first administrator recipient"
              value={testRecipient}
              onChange={(event) => setTestRecipient(event.target.value)}
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="secondary" onClick={testConnection} loading={testing} disabled={!settings.host || !settings.from || (!settings.passwordConfigured && !password && !!settings.username)}>
              Send test email
            </Button>
            <Button type="submit" loading={saving}>Save SMTP settings</Button>
          </div>
        </div>
      </form>
    </Card>
  );
}
