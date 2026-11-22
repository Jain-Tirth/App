import { useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { api } from '../api';
import { AuthShell } from '../components/AuthShell';
import { FormAlert } from '../components/FormAlert';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { describeForgotPasswordError, EMAIL_INVALID_MESSAGE } from '../errors/messages';
import { isValidEmail } from '../lib/passwordReset';
import { resetHandoff } from '../lib/resetHandoff';

export function ForgotPasswordPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const carried = (location.state as { email?: unknown } | null)?.email;
  const [email, setEmail] = useState(typeof carried === 'string' ? carried : '');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const emailRef = useRef<HTMLInputElement>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (inFlight.current) return;
    const trimmed = email.trim();
    setErrorText(null);
    if (!isValidEmail(trimmed)) {
      setFieldError(EMAIL_INVALID_MESSAGE);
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
      setErrorText(describeForgotPasswordError(err).message);
      emailRef.current?.focus();
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <AuthShell
      title="Forgot password?"
      description="Enter your administrative email address and we will send you a 6 digit code."
    >
      <form onSubmit={(event) => void submit(event)} noValidate className="space-y-4">
        <div className="space-y-1.5">
          <label
            htmlFor="forgot-email"
            className="text-xs font-medium uppercase tracking-wider text-neutral-400"
          >
            Email
          </label>
          <Input
            ref={emailRef}
            id="forgot-email"
            data-testid="forgot-email"
            type="email"
            autoComplete="email"
            placeholder="admin@dhobimatrimony.com"
            value={email}
            readOnly={busy}
            aria-invalid={fieldError ? true : undefined}
            onChange={(event) => setEmail(event.target.value)}
          />
          {fieldError ? (
            <p data-testid="field-error-forgot-email" role="alert" className="text-xs font-medium text-neutral-200">
              {fieldError}
            </p>
          ) : null}
        </div>

        <FormAlert text={errorText} testId="forgot-error" />

        <Button
          type="submit"
          data-testid="forgot-submit"
          aria-disabled={busy}
          className="w-full justify-center aria-disabled:opacity-50"
        >
          {busy ? 'Sending...' : 'Send code'}
        </Button>

        <p className="text-center text-sm">
          <Link
            to="/login"
            data-testid="forgot-to-login"
            className="font-medium text-white underline underline-offset-4"
          >
            Back to sign in
          </Link>
        </p>
      </form>
    </AuthShell>
  );
}
