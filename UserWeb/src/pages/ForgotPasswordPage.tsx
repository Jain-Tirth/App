import { useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { api } from '../api';
import { Card } from '../components/Card';
import { ErrorNotice, FieldError } from '../components/ErrorNotice';
import { Logo } from '../components/Logo';
import { describeError, FIELD_MESSAGES, type FriendlyError } from '../errors/messages';
import { isValidEmail } from '../lib/passwordReset';
import { resetHandoff } from '../lib/resetHandoff';

export function ForgotPasswordPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const carried = (location.state as { email?: unknown } | null)?.email;
  const [email, setEmail] = useState(typeof carried === 'string' ? carried : '');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [error, setError] = useState<FriendlyError | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const emailRef = useRef<HTMLInputElement>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (inFlight.current) return;
    const trimmed = email.trim();
    setError(null);
    if (!isValidEmail(trimmed)) {
      setFieldError(FIELD_MESSAGES.email);
      emailRef.current?.focus();
      return;
    }
    setFieldError(null);
    inFlight.current = true;
    setBusy(true);
    try {
      const response = await api.forgotPassword(trimmed);
      resetHandoff.set(typeof response?.resetCode === 'string' ? response.resetCode : null);
      navigate('/reset-password', { state: { email: trimmed, sent: true } });
    } catch (err) {
      setError(describeError(err, 'forgotPassword'));
      emailRef.current?.focus();
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto flex min-h-screen max-w-lg items-center px-4 py-10">
      <Card className="w-full p-8 sm:p-10">
        <Link to="/" className="mb-6 block text-left" aria-label="Dhobi Matrimony home">
          <Logo variant="navbar" showTagline={false} />
        </Link>

        <h1 className="text-3xl font-serif font-bold text-brand-charcoal">Forgot password?</h1>
        <p className="mt-1 text-sm text-brand-muted">
          Enter your email address and we will send you a 6 digit code.
        </p>

        <form onSubmit={(event) => void submit(event)} noValidate className="mt-6 space-y-4">
          <div>
            <label
              htmlFor="forgot-email"
              className="block text-xs font-semibold uppercase tracking-wider text-brand-muted"
            >
              Email Address
            </label>
            <input
              ref={emailRef}
              id="forgot-email"
              data-testid="forgot-email"
              className="mt-1 w-full rounded-xl border border-brand-border bg-brand-canvas px-4 py-3 text-sm text-brand-charcoal focus:border-brand-primary focus:outline-none"
              placeholder="name@example.com"
              type="email"
              autoComplete="email"
              value={email}
              readOnly={busy}
              aria-invalid={fieldError ? true : undefined}
              onChange={(event) => setEmail(event.target.value)}
            />
            <FieldError name="forgot-email" text={fieldError} />
          </div>

          <ErrorNotice error={error} testId="forgot-error" />

          <button
            type="submit"
            data-testid="forgot-submit"
            aria-disabled={busy}
            className="w-full rounded-xl bg-brand-primary px-5 py-3 text-sm font-semibold text-white shadow-button transition-all hover:bg-brand-primary-hover aria-disabled:opacity-50"
          >
            {busy ? 'Sending...' : 'Send code'}
          </button>

          <p className="mt-4 text-center text-sm text-brand-muted">
            <Link
              to="/login"
              data-testid="forgot-to-login"
              className="font-semibold text-brand-primary hover:underline"
            >
              Back to sign in
            </Link>
          </p>
        </form>
      </Card>
    </div>
  );
}
