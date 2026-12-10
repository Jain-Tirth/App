import { useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { ErrorNotice } from '../components/ErrorNotice';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Label } from '../components/ui/label';
import { describeError, type FriendlyError } from '../errors/messages';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The member opens the emailed link, enters the code and a new password, and the profile becomes theirs. */
export function AcceptHandoverPage() {
  const [params] = useSearchParams();
  const transferId = params.get('t') ?? '';
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [error, setError] = useState<FriendlyError | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    if (password.length < 8 || password.length > 20) return setProblem('Choose a password of 8 to 20 characters.');
    if (password !== confirm) return setProblem('The two passwords do not match.');
    setProblem(null);
    setBusy(true);
    try {
      const result = await api.acceptOwnershipTransfer({ transferId, code: code.trim(), newPassword: password });
      setDone(result.email);
    } catch (err) {
      setError(describeError(err, 'generic'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen bg-brand-canvas text-brand-charcoal">
      <main className="mx-auto max-w-md space-y-5 px-4 py-10">
        <h1 className="font-serif text-3xl font-bold">Accept your profile</h1>
        {!UUID.test(transferId) ? (
          <p className="text-sm" data-testid="handover-bad-link">
            This link is incomplete. Please open the link from the handover email again.
          </p>
        ) : done ? (
          <div className="space-y-3 rounded-2xl border border-brand-border bg-white p-5" data-testid="handover-done">
            <p className="text-sm">
              The profile is now yours. Sign in with <strong>{done}</strong> and your new password.
            </p>
            <Button asChild>
              <Link to="/login">Sign in</Link>
            </Button>
          </div>
        ) : (
          <form className="space-y-4 rounded-2xl border border-brand-border bg-white p-5" onSubmit={(e) => void submit(e)} noValidate>
            <p className="text-sm text-brand-muted">Enter the 6-digit code from the email and choose your own password.</p>
            <ErrorNotice error={error} testId="handover-error" />
            <div className="space-y-1.5">
              <Label htmlFor="handover-code">Code</Label>
              <Input
                id="handover-code"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                data-testid="handover-code"
                value={code}
                onChange={(e) => setCode(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="handover-password">New password</Label>
              <Input
                id="handover-password"
                type="password"
                autoComplete="new-password"
                data-testid="handover-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="handover-confirm">Confirm new password</Label>
              <Input
                id="handover-confirm"
                type="password"
                autoComplete="new-password"
                data-testid="handover-confirm"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
              />
            </div>
            {problem ? (
              <p role="alert" className="text-sm font-medium text-red-700" data-testid="handover-problem">
                {problem}
              </p>
            ) : null}
            <Button type="submit" disabled={busy || code.trim().length === 0} data-testid="handover-submit">
              {busy ? 'Checking...' : 'Accept profile'}
            </Button>
          </form>
        )}
      </main>
    </div>
  );
}
