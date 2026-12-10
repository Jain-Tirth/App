import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api } from '../api';
import { ErrorNotice } from './ErrorNotice';
import { Button } from './ui/button';
import { Card } from './ui/card';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { describeError, type FriendlyError } from '../errors/messages';
import type { OwnershipStarted, OwnershipStatus } from '../types';

const EMPTY = { newEmail: '', mobileNumber: '', currentPassword: '' };

/**
 * Shown to a parent or relative who manages the profile: hand the account over to the member it describes. The member
 * gets a code by email and sets their own password; this login then stops working.
 */
export function OwnershipSection({ token }: { token: string }) {
  const [status, setStatus] = useState<OwnershipStatus | null>(null);
  const [form, setForm] = useState(EMPTY);
  const [started, setStarted] = useState<OwnershipStarted | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<FriendlyError | null>(null);

  const load = useCallback(() => {
    api.ownershipStatus(token).then(setStatus, () => setStatus(null));
  }, [token]);
  useEffect(load, [load]);

  if (!status || status.profileCreatedBy === 'myself') return null;

  async function start(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const result = await api.startOwnershipTransfer(token, {
        newEmail: form.newEmail.trim(),
        countryCode: '+91',
        mobileNumber: form.mobileNumber.replace(/\D/g, ''),
        currentPassword: form.currentPassword,
      });
      setStarted(result);
      setForm(EMPTY);
      load();
    } catch (err) {
      setError(describeError(err, 'generic'));
    } finally {
      setBusy(false);
    }
  }

  async function cancel() {
    setError(null);
    try {
      await api.cancelOwnershipTransfer(token);
      setStarted(null);
      load();
    } catch (err) {
      setError(describeError(err, 'generic'));
    }
  }

  const set = (key: keyof typeof EMPTY) => (event: { target: { value: string } }) => setForm((f) => ({ ...f, [key]: event.target.value }));

  return (
    <Card className="space-y-3 border-brand-border bg-white p-6" data-testid="ownership-section">
      <h2 className="font-serif text-lg font-bold">Hand this profile over</h2>
      <p className="text-sm text-brand-muted">
        You created this profile for a family member. When they are ready, give them their own login. They will get a code by email and choose their own
        password. After that, your login for this profile stops working.
      </p>
      <ErrorNotice error={error} testId="ownership-error" />
      {status.pending ? (
        <div className="space-y-2" data-testid="ownership-pending">
          <p className="text-sm">
            Waiting for <strong>{status.pending.newEmail}</strong> to accept. The code expires{' '}
            {new Date(status.pending.expiresAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}.
          </p>
          {started?.code ? (
            <p className="rounded-lg bg-brand-canvas px-3 py-2 text-sm" data-testid="ownership-dev-code">
              Test mode code: <strong>{started.code}</strong>
            </p>
          ) : null}
          <Button type="button" variant="outline" size="sm" data-testid="ownership-cancel" onClick={() => void cancel()}>
            Cancel handover
          </Button>
        </div>
      ) : (
        <form className="space-y-3" onSubmit={(e) => void start(e)}>
          <div className="space-y-1.5">
            <Label htmlFor="ownership-email">Their email</Label>
            <Input id="ownership-email" type="email" required data-testid="ownership-email" value={form.newEmail} onChange={set('newEmail')} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ownership-mobile">Their mobile number (+91)</Label>
            <Input
              id="ownership-mobile"
              inputMode="numeric"
              required
              pattern="\d{10}"
              maxLength={10}
              data-testid="ownership-mobile"
              value={form.mobileNumber}
              onChange={set('mobileNumber')}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ownership-password">Your current password</Label>
            <Input
              id="ownership-password"
              type="password"
              autoComplete="current-password"
              required
              data-testid="ownership-password"
              value={form.currentPassword}
              onChange={set('currentPassword')}
            />
          </div>
          <Button type="submit" disabled={busy} data-testid="ownership-start">
            {busy ? 'Sending...' : 'Send handover code'}
          </Button>
        </form>
      )}
    </Card>
  );
}
