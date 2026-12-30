import { useState } from 'react';
import Button from '../components/ui/Button';
import { Input } from '../components/ui/Input';
import { useAuth } from '../context/AuthContext';

export default function Login() {
  const { login, setupAdmin, setupRequired } = useAuth();
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [importing, setImporting] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  async function handleSubmit(event) {
    event.preventDefault();
    setSubmitting(true);
    setError('');

    try {
      if (setupRequired) {
        if (password !== confirmPassword) {
          setError('Passwords do not match.');
          return;
        }
        await setupAdmin(username, password);
      } else {
        await login(username, password);
      }
    } catch (err) {
      if (err.response?.status === 429) {
        const seconds = err.response?.data?.retry_after_seconds;
        setError(seconds
          ? `Too many failed attempts. Try again in about ${seconds} seconds.`
          : 'Too many failed attempts. Try again later.');
      } else {
        setError(err.response?.data?.error || 'Unable to sign in. Check the server connection and try again.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function importExistingDatabase() {
    if (!window.amsDesktop?.importExistingDatabase) return;
    setImporting(true);
    setError('');
    try {
      const result = await window.amsDesktop.importExistingDatabase();
      if (result?.canceled) return;
      if (!result?.ok) {
        setError(result?.error || 'Database import failed.');
      }
    } catch (err) {
      setError(err.message || 'Database import failed.');
    } finally {
      setImporting(false);
    }
  }

  return (
    <main className="flex min-h-dvh items-center justify-center bg-slate-50 px-4 py-10">
      <div className="w-full max-w-md">
        <div className="mb-6 text-center">
          <img
            src="/attendance-logo.svg"
            alt="MIH Group AMS"
            className="mx-auto h-20 w-20 object-contain drop-shadow-sm"
          />
          <h1 className="mt-4 text-2xl font-semibold tracking-tight text-slate-950">MIH Group AMS</h1>
          <p className="mt-2 text-sm text-slate-500">
            {setupRequired
              ? 'Create the administrator for this Desktop installation.'
              : 'Sign in to the attendance management workspace.'}
          </p>
        </div>

        <div className="card p-6 sm:p-7">
          <form onSubmit={handleSubmit} className="space-y-5">
            {error && (
              <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
                {error}
              </div>
            )}

            <Input
              label="Username"
              name="username"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              required
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              autoFocus
            />

            <Input
              label="Password"
              name="password"
              type="password"
              revealable
              autoComplete={setupRequired ? 'new-password' : 'current-password'}
              required
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />

            {setupRequired && (
              <Input
                label="Confirm password"
                name="confirm_password"
                type="password"
              revealable
                autoComplete="new-password"
                required
                value={confirmPassword}
                onChange={(event) => setConfirmPassword(event.target.value)}
              />
            )}

            <Button type="submit" loading={submitting} className="w-full justify-center">
              {setupRequired ? 'Create administrator' : 'Sign in'}
            </Button>

            {setupRequired && window.amsDesktop?.importExistingDatabase && (
              <>
                <div className="flex items-center gap-3 text-xs text-slate-400">
                  <span className="h-px flex-1 bg-slate-200" />
                  <span>or</span>
                  <span className="h-px flex-1 bg-slate-200" />
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  loading={importing}
                  onClick={importExistingDatabase}
                  className="w-full justify-center"
                >
                  Import existing AMS database
                </Button>
                <p className="text-xs leading-5 text-slate-500">
                  Importing keeps the users, employees, attendance, settings, and device configuration already stored in that AMS database.
                </p>
              </>
            )}
          </form>
        </div>

        <p className="mt-5 text-center text-xs leading-5 text-slate-400">
          {setupRequired
            ? 'The administrator password is hashed locally and stored only in this AMS database.'
            : 'Authentication uses a secure session. Your password is never stored in the browser.'}
        </p>
      </div>
    </main>
  );
}
