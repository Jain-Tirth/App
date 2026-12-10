import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../api';
import { ErrorNotice } from './ErrorNotice';
import { Button } from './ui/button';
import { Card } from './ui/card';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { describeError, type FriendlyError } from '../errors/messages';

/** Shown only while the member's email is not verified: send a code to it and enter it here. */
export function EmailVerificationSection({ token }: { token: string }) {
  const [status, setStatus] = useState<{ email: string | null; verified: boolean } | null>(null);
  const [sent, setSent] = useState<{ sentTo: string; code?: string } | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<FriendlyError | null>(null);
  const [done, setDone] = useState(false);

  useEffect(() => {
    api.emailVerificationStatus(token).then(setStatus, () => setStatus(null));
  }, [token]);

  if (!status || (status.verified && !done)) return null;

  async function send() {
    setError(null);
    setBusy(true);
    try {
      setSent(await api.requestEmailVerification(token));
    } catch (err) {
      setError(describeError(err, 'generic'));
    } finally {
      setBusy(false);
    }
  }

  async function verify(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await api.verifyEmail(token, code.trim());
      setDone(true);
    } catch (err) {
      setError(describeError(err, 'generic'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="space-y-3 border-brand-border bg-white p-6" data-testid="email-verify">
      <h2 className="font-serif text-lg font-bold">Verify your email</h2>
      {done ? (
        <p role="status" className="text-sm font-medium" data-testid="email-verify-done">
          Your email is verified.
        </p>
      ) : (
        <>
          <p className="text-sm text-brand-muted">
            We use <strong>{status.email}</strong> for sign-in help and important account messages. Please confirm it is yours.
          </p>
          <ErrorNotice error={error} testId="email-verify-error" />
          {!sent ? (
            <Button type="button" disabled={busy} data-testid="email-verify-send" onClick={() => void send()}>
              {busy ? 'Sending...' : 'Send code'}
            </Button>
          ) : (
            <form className="space-y-3" onSubmit={(e) => void verify(e)}>
              <p role="status" className="text-sm text-brand-muted">
                We sent a code to {sent.sentTo}.
              </p>
              {sent.code ? (
                <p className="text-sm" data-testid="email-verify-dev-code">
                  Test mode code: <strong>{sent.code}</strong>
                </p>
              ) : null}
              <div className="space-y-1.5">
                <Label htmlFor="email-verify-code">6-digit code</Label>
                <Input
                  id="email-verify-code"
                  inputMode="numeric"
                  maxLength={6}
                  data-testid="email-verify-code"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                />
              </div>
              <Button type="submit" disabled={busy || !code.trim()} data-testid="email-verify-submit">
                Verify
              </Button>
            </form>
          )}
        </>
      )}
    </Card>
  );
}
