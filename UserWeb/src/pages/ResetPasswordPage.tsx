import { useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { api } from '../api';
import { hasErrorCode } from '../apiError';
import { Card } from '../components/Card';
import { ErrorNotice, FieldError } from '../components/ErrorNotice';
import { Logo } from '../components/Logo';
import { PasswordInput } from '../components/PasswordInput';
import {
  describeError,
  FIELD_MESSAGES,
  NEW_PASSWORD_LENGTH_MESSAGE,
  PASSWORD_MISMATCH_MESSAGE,
  RESET_CODE_FORMAT_MESSAGE,
  type FriendlyError,
} from '../errors/messages';
import {
  isCompleteResetCode,
  isValidEmail,
  isValidNewPassword,
  normaliseResetCode,
} from '../lib/passwordReset';
import { resetHandoff } from '../lib/resetHandoff';

export const SENT_CODE_COPY =
  'If an account exists for that email, we have sent a 6 digit code. It is valid for 15 minutes.';

interface ResetPasswordPageProps {
  /** Ends any session stored on this device and shows the login page with the notice. */
  onReset: () => void;
}

interface FieldErrors {
  email?: string;
  code?: string;
  newPassword?: string;
  confirm?: string;
}

export function ResetPasswordPage({ onReset }: ResetPasswordPageProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const carried = location.state as { email?: unknown; sent?: unknown } | null;
  const sent = carried?.sent === true;
  const [email, setEmail] = useState(typeof carried?.email === 'string' ? carried.email : '');
  const [code, setCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [devCode] = useState(() => (sent ? resetHandoff.peek() : null));
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [error, setError] = useState<FriendlyError | null>(null);
  const [codeRejected, setCodeRejected] = useState(false);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const emailRef = useRef<HTMLInputElement>(null);
  const codeRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLInputElement>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (inFlight.current) return;
    const trimmed = email.trim();
    setError(null);
    setCodeRejected(false);

    const problems: FieldErrors = {};
    if (!isValidEmail(trimmed)) problems.email = FIELD_MESSAGES.email;
    if (!isCompleteResetCode(code)) problems.code = RESET_CODE_FORMAT_MESSAGE;
    if (!isValidNewPassword(newPassword)) problems.newPassword = NEW_PASSWORD_LENGTH_MESSAGE;
    else if (confirm !== newPassword) problems.confirm = PASSWORD_MISMATCH_MESSAGE;
    setFieldErrors(problems);
    if (Object.keys(problems).length > 0) {
      const first = problems.email
        ? emailRef
        : problems.code
          ? codeRef
          : problems.newPassword
            ? passwordRef
            : confirmRef;
      first.current?.focus();
      return;
    }

    const attempt = { code, password: newPassword };
    inFlight.current = true;
    setNewPassword('');
    setConfirm('');
    setBusy(true);
    try {
      await api.resetPassword(trimmed, attempt.code, attempt.password);
      resetHandoff.clear();
      setCode('');
      onReset();
      navigate('/login', { replace: true });
    } catch (err) {
      const rejected = hasErrorCode(err, 'INVALID_RESET_CODE');
      setError(describeError(err, 'resetPassword'));
      setCodeRejected(rejected);
      if (rejected) {
        setCode('');
        codeRef.current?.focus();
      } else {
        passwordRef.current?.focus();
      }
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const inputClass =
    'mt-1 w-full rounded-xl border border-brand-border bg-brand-canvas px-4 py-3 text-sm text-brand-charcoal focus:border-brand-primary focus:outline-none';
  const labelClass = 'block text-xs font-semibold uppercase tracking-wider text-brand-muted';

  return (
    <div className="mx-auto flex min-h-screen max-w-lg items-center px-4 py-10">
      <Card className="w-full p-8 sm:p-10">
        <Link to="/" className="mb-6 block text-left" aria-label="Dhobi Matrimony home">
          <Logo variant="navbar" showTagline={false} />
        </Link>

        <h1 className="text-3xl font-serif font-bold text-brand-charcoal">Reset your password</h1>
        {sent ? (
          <p data-testid="reset-sent-copy" className="mt-1 text-sm text-brand-muted">
            {SENT_CODE_COPY}
          </p>
        ) : (
          <p className="mt-1 text-sm text-brand-muted">
            Enter the 6 digit code we sent you and choose a new password.
          </p>
        )}

        <form onSubmit={(event) => void submit(event)} noValidate className="mt-6 space-y-4">
          <div>
            <label htmlFor="reset-email" className={labelClass}>
              Email Address
            </label>
            <input
              ref={emailRef}
              id="reset-email"
              data-testid="reset-email"
              className={inputClass}
              type="email"
              autoComplete="email"
              value={email}
              readOnly={busy}
              aria-invalid={fieldErrors.email ? true : undefined}
              onChange={(event) => setEmail(event.target.value)}
            />
            <FieldError name="reset-email" text={fieldErrors.email} />
          </div>

          <div>
            <label htmlFor="reset-code" className={labelClass}>
              6 digit code
            </label>
            {devCode ? (
              <p
                data-testid="reset-dev-hint"
                className="mt-1 rounded-lg border border-dashed border-brand-border px-3 py-2 text-xs text-brand-muted"
              >
                Development only: your code is {devCode}
              </p>
            ) : null}
            <input
              ref={codeRef}
              id="reset-code"
              data-testid="reset-code"
              className={inputClass}
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              value={code}
              readOnly={busy}
              aria-invalid={fieldErrors.code ? true : undefined}
              onChange={(event) => setCode(normaliseResetCode(event.target.value))}
            />
            <FieldError name="reset-code" text={fieldErrors.code} />
          </div>

          <PasswordInput
            id="reset-new-password"
            label="New password"
            value={newPassword}
            onChange={setNewPassword}
            readOnly={busy}
            error={fieldErrors.newPassword}
            inputRef={passwordRef}
          />
          <PasswordInput
            id="reset-confirm-password"
            label="Confirm password"
            value={confirm}
            onChange={setConfirm}
            readOnly={busy}
            error={fieldErrors.confirm}
            inputRef={confirmRef}
          />

          <ErrorNotice error={error} testId="reset-error" />
          {codeRejected ? (
            <p className="text-sm">
              <Link
                to="/forgot-password"
                state={{ email: email.trim() }}
                data-testid="reset-request-new"
                className="font-semibold text-brand-primary hover:underline"
              >
                Request a new code
              </Link>
            </p>
          ) : null}

          <button
            type="submit"
            data-testid="reset-submit"
            aria-disabled={busy}
            className="w-full rounded-xl bg-brand-primary px-5 py-3 text-sm font-semibold text-white shadow-button transition-all hover:bg-brand-primary-hover aria-disabled:opacity-50"
          >
            {busy ? 'Saving...' : 'Change password'}
          </button>

          <p className="mt-4 text-center text-sm text-brand-muted">
            <Link
              to="/login"
              data-testid="reset-to-login"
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
