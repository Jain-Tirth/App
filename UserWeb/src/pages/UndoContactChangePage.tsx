import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { ErrorNotice } from '../components/ErrorNotice';
import { Button } from '../components/ui/button';
import { describeError, type FriendlyError } from '../errors/messages';

/**
 * The link from the "your login details were changed" email (SEC-36). One click puts the old email and mobile back,
 * signs everyone out, and asks the owner to set a new password through "Forgot password".
 */
export function UndoContactChangePage() {
  const [params] = useSearchParams();
  const token = params.get('t') ?? '';
  const [error, setError] = useState<FriendlyError | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const valid = /^[0-9a-f-]{36}\.[A-Za-z0-9_-]{20,}$/i.test(token);

  async function undo() {
    setBusy(true);
    setError(null);
    try {
      await api.revertContactChange(token);
      setDone(true);
    } catch (err) {
      setError(describeError(err, 'generic'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen bg-brand-canvas text-brand-charcoal">
      <main className="mx-auto max-w-md space-y-5 px-4 py-10">
        <h1 className="font-serif text-3xl font-bold">Undo a change to your account</h1>
        {done ? (
          <section role="status" data-testid="undo-done" className="space-y-3 rounded-2xl border border-brand-border bg-white p-5">
            <p>Your old email and mobile number are back, and everyone has been signed out.</p>
            <p>To get back in, set a new password.</p>
            <Button asChild>
              <Link to="/forgot-password">Set a new password</Link>
            </Button>
          </section>
        ) : valid ? (
          <section className="space-y-4 rounded-2xl border border-brand-border bg-white p-5">
            <p>
              The email address or mobile number used to sign in to your account was changed. If you did not expect this, undo it now. This
              puts your old details back, signs everyone out, and asks you to choose a new password.
            </p>
            <ErrorNotice error={error} testId="undo-error" />
            <Button type="button" data-testid="undo-submit" disabled={busy} onClick={() => void undo()}>
              {busy ? 'Undoing…' : 'Undo this change'}
            </Button>
          </section>
        ) : (
          <p data-testid="undo-invalid" className="rounded-2xl border border-brand-border bg-white p-5">
            This link is incomplete. Open the link from the email again, or contact support.
          </p>
        )}
      </main>
    </div>
  );
}
