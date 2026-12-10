import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../api';
import { ErrorNotice } from './ErrorNotice';
import { describeError, type FriendlyError } from '../errors/messages';
import type { LoginResponse } from '../types';

const inputClass =
  'mt-1 w-full rounded-xl border border-brand-border bg-brand-canvas px-4 py-3 text-sm text-brand-charcoal focus:border-brand-primary focus:outline-none';
const labelClass = 'block text-xs font-semibold uppercase tracking-wider text-brand-muted';

/** "Sign in with a mobile code": offered only when the server says the switch is on and an SMS sender exists. */
export function MobileCodeLogin({ onLoggedIn }: { onLoggedIn: (data: LoginResponse) => void }) {
  const [enabled, setEnabled] = useState(false);
  const [open, setOpen] = useState(false);
  const [mobile, setMobile] = useState('');
  const [code, setCode] = useState('');
  const [sent, setSent] = useState<{ code?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<FriendlyError | null>(null);

  useEffect(() => {
    api.mobileLoginStatus().then(
      (status) => setEnabled(status.enabled),
      () => setEnabled(false),
    );
  }, []);

  if (!enabled) return null;
  if (!open) {
    return (
      <button
        type="button"
        data-testid="login-mobile-open"
        onClick={() => setOpen(true)}
        className="w-full text-center text-sm font-semibold text-brand-primary hover:underline"
      >
        Sign in with a mobile code instead
      </button>
    );
  }

  async function request(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      setSent(await api.requestMobileLogin(mobile.replace(/\D/g, '')));
    } catch (err) {
      setError(describeError(err, 'login'));
    } finally {
      setBusy(false);
    }
  }

  async function verify(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      onLoggedIn(await api.verifyMobileLogin(mobile.replace(/\D/g, ''), code.trim()));
    } catch (err) {
      setError(describeError(err, 'login'));
      setBusy(false);
    }
  }

  return (
    <section className="space-y-3 rounded-xl border border-brand-border p-4" aria-labelledby="mobile-login-heading" data-testid="login-mobile">
      <h2 id="mobile-login-heading" className="text-sm font-semibold text-brand-charcoal">
        Sign in with a mobile code
      </h2>
      {!sent ? (
        <form onSubmit={(e) => void request(e)} className="space-y-3">
          <div>
            <label htmlFor="login-mobile-number" className={labelClass}>
              Mobile number (+91)
            </label>
            <input
              id="login-mobile-number"
              data-testid="login-mobile-number"
              className={inputClass}
              inputMode="numeric"
              autoComplete="tel-national"
              maxLength={10}
              required
              value={mobile}
              onChange={(e) => setMobile(e.target.value)}
            />
          </div>
          <ErrorNotice error={error} testId="login-mobile-error" />
          <button
            type="submit"
            disabled={busy}
            data-testid="login-mobile-send"
            className="w-full rounded-xl border border-brand-primary px-5 py-3 text-sm font-semibold text-brand-primary disabled:opacity-50"
          >
            {busy ? 'Sending...' : 'Send code by SMS'}
          </button>
        </form>
      ) : (
        <form onSubmit={(e) => void verify(e)} className="space-y-3">
          <p role="status" className="text-sm text-brand-muted" data-testid="login-mobile-sent">
            If this number has an account, we have sent a sign-in code by SMS.
          </p>
          {sent.code ? (
            <p className="text-sm" data-testid="login-mobile-dev-code">
              Test mode code: <strong>{sent.code}</strong>
            </p>
          ) : null}
          <div>
            <label htmlFor="login-mobile-code" className={labelClass}>
              6-digit code
            </label>
            <input
              id="login-mobile-code"
              data-testid="login-mobile-code"
              className={inputClass}
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              required
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          </div>
          <ErrorNotice error={error} testId="login-mobile-error" />
          <button
            type="submit"
            disabled={busy}
            data-testid="login-mobile-verify"
            className="w-full rounded-xl bg-brand-primary px-5 py-3 text-sm font-semibold text-white disabled:opacity-50"
          >
            {busy ? 'Signing in...' : 'Sign in'}
          </button>
        </form>
      )}
    </section>
  );
}
