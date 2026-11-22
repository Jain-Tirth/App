import { useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { api, AdminApiError } from '../api';
import { AuthShell } from '../components/AuthShell';
import { FormAlert } from '../components/FormAlert';
import { PasswordField } from '../components/PasswordField';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import {
  describeResetPasswordError,
  EMAIL_INVALID_MESSAGE,
  NEW_PASSWORD_LENGTH_MESSAGE,
  PASSWORD_MISMATCH_MESSAGE,
  RESET_CODE_FORMAT_MESSAGE,
  SENT_CODE_COPY,
} from '../errors/messages';
import {
  isCompleteResetCode,
  isValidEmail,
  isValidNewPassword,
  normaliseResetCode,
} from '../lib/passwordReset';
import { resetHandoff } from '../lib/resetHandoff';

interface ResetPasswordPageProps {
  /** Ends any admin session stored on this device and shows the login page with the notice. */
  onReset: () => void;
}

interface FieldErrors {
  email?: string;
  code?: string;
  newPassword?: string;
  confirm?: string;
}

const labelClass = 'text-xs font-medium uppercase tracking-wider text-neutral-400';

function FieldProblem({ id, text }: { id: string; text?: string }) {
  if (!text) return null;
  return (
    <p data-testid={`field-error-${id}`} role="alert" className="text-xs font-medium text-neutral-200">
      {text}
    </p>
  );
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
  const [errorText, setErrorText] = useState<string | null>(null);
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
    setErrorText(null);
    setCodeRejected(false);

    const problems: FieldErrors = {};
    if (!isValidEmail(trimmed)) problems.email = EMAIL_INVALID_MESSAGE;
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
      const view = describeResetPasswordError(err);
      const rejected = err instanceof AdminApiError && err.code === 'INVALID_RESET_CODE';
      setErrorText(view.message);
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

  return (
    <AuthShell
      title="Reset your password"
      description={
        sent ? (
          <span data-testid="reset-sent-copy">{SENT_CODE_COPY}</span>
        ) : (
          'Enter the 6 digit code we sent you and choose a new password.'
        )
      }
    >
      <form onSubmit={(event) => void submit(event)} noValidate className="space-y-4">
        <div className="space-y-1.5">
          <label htmlFor="reset-email" className={labelClass}>
            Email
          </label>
          <Input
            ref={emailRef}
            id="reset-email"
            data-testid="reset-email"
            type="email"
            autoComplete="email"
            value={email}
            readOnly={busy}
            aria-invalid={fieldErrors.email ? true : undefined}
            onChange={(event) => setEmail(event.target.value)}
          />
          <FieldProblem id="reset-email" text={fieldErrors.email} />
        </div>

        <div className="space-y-1.5">
          <label htmlFor="reset-code" className={labelClass}>
            6 digit code
          </label>
          {devCode ? (
            <p
              data-testid="reset-dev-hint"
              className="rounded-md border border-dashed border-neutral-700 px-3 py-2 text-xs text-neutral-300"
            >
              Development only: your code is {devCode}
            </p>
          ) : null}
          <Input
            ref={codeRef}
            id="reset-code"
            data-testid="reset-code"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            value={code}
            readOnly={busy}
            aria-invalid={fieldErrors.code ? true : undefined}
            onChange={(event) => setCode(normaliseResetCode(event.target.value))}
          />
          <FieldProblem id="reset-code" text={fieldErrors.code} />
        </div>

        <PasswordField
          id="reset-new-password"
          label="New password"
          value={newPassword}
          onChange={setNewPassword}
          readOnly={busy}
          error={fieldErrors.newPassword}
          inputRef={passwordRef}
        />
        <PasswordField
          id="reset-confirm-password"
          label="Confirm password"
          value={confirm}
          onChange={setConfirm}
          readOnly={busy}
          error={fieldErrors.confirm}
          inputRef={confirmRef}
        />

        <FormAlert text={errorText} testId="reset-error" />
        {codeRejected ? (
          <p className="text-sm">
            <Link
              to="/forgot-password"
              state={{ email: email.trim() }}
              data-testid="reset-request-new"
              className="font-medium text-white underline underline-offset-4"
            >
              Request a new code
            </Link>
          </p>
        ) : null}

        <Button
          type="submit"
          data-testid="reset-submit"
          aria-disabled={busy}
          className="w-full justify-center aria-disabled:opacity-50"
        >
          {busy ? 'Saving...' : 'Change password'}
        </Button>

        <p className="text-center text-sm">
          <Link
            to="/login"
            data-testid="reset-to-login"
            className="font-medium text-white underline underline-offset-4"
          >
            Back to sign in
          </Link>
        </p>
      </form>
    </AuthShell>
  );
}
