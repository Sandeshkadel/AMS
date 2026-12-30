import { useState } from 'react';
import api from '../../services/api';
import Card from '../ui/Card';
import { Input } from '../ui/Input';
import Button from '../ui/Button';
import Alert from '../ui/Alert';

export default function ChangePasswordCard() {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  async function handleSubmit(event) {
    event.preventDefault();
    setError('');
    setSuccess('');

    if (newPassword.length < 8) {
      setError('New password must be at least 8 characters.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('New password and confirmation do not match.');
      return;
    }

    setSaving(true);
    try {
      await api.post('/auth/change-password', { currentPassword, newPassword });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setSuccess('Password updated successfully. Other active sessions were signed out.');
    } catch (err) {
      setError(err?.response?.data?.error || 'Unable to update password.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card
      title="Change Password"
      subtitle="Update your AMS sign-in password. Other active sessions are revoked automatically."
    >
      <form onSubmit={handleSubmit} className="max-w-md space-y-4">
        {error && <Alert variant="error" onDismiss={() => setError('')}>{error}</Alert>}
        {success && <Alert variant="success" onDismiss={() => setSuccess('')}>{success}</Alert>}

        <Input
          label="Current password"
          type="password"
          autoComplete="current-password"
          value={currentPassword}
          onChange={(e) => setCurrentPassword(e.target.value)}
          required
        />
        <Input
          label="New password (min 8 characters)"
          type="password"
          autoComplete="new-password"
          value={newPassword}
          onChange={(e) => setNewPassword(e.target.value)}
          required
        />
        <Input
          label="Confirm new password"
          type="password"
          autoComplete="new-password"
          value={confirmPassword}
          onChange={(e) => setConfirmPassword(e.target.value)}
          required
        />
        <Button type="submit" loading={saving}>Update password</Button>
      </form>
    </Card>
  );
}
