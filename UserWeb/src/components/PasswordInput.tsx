import { useEffect, useState, type Ref } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { FieldError } from './ErrorNotice';
import { Button } from './ui/button';

interface PasswordInputProps {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** Blocks typing without removing the field from the tab order (never disable a focused control). */
  readOnly?: boolean;
  error?: string | null;
  inputRef?: Ref<HTMLInputElement>;
}

/** New-password field with its own show or hide toggle. */
export function PasswordInput({
  id,
  label,
  value,
  onChange,
  readOnly = false,
  error = null,
  inputRef,
}: PasswordInputProps) {
  const [visible, setVisible] = useState(false);

  // An emptied field (after an attempt) goes back to hidden.
  useEffect(() => {
    if (value === '') setVisible(false);
  }, [value]);

  return (
    <div>
      <label
        htmlFor={id}
        className="block text-xs font-semibold uppercase tracking-wider text-brand-muted"
      >
        {label}
      </label>
      <div className="mt-1 flex items-center gap-2">
        <input
          ref={inputRef}
          id={id}
          data-testid={id}
          type={visible ? 'text' : 'password'}
          autoComplete="new-password"
          value={value}
          readOnly={readOnly}
          aria-invalid={error ? true : undefined}
          onChange={(event) => onChange(event.target.value)}
          className="min-w-0 flex-1 rounded-xl border border-brand-border bg-brand-canvas px-4 py-3 text-sm text-brand-charcoal focus:border-brand-primary focus:outline-none"
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label={`${visible ? 'Hide' : 'Show'} ${label.toLowerCase()}`}
          data-testid={`${id}-toggle`}
          onClick={() => setVisible((current) => !current)}
        >
          {visible ? (
            <EyeOff className="h-4 w-4" aria-hidden="true" />
          ) : (
            <Eye className="h-4 w-4" aria-hidden="true" />
          )}
        </Button>
      </div>
      <FieldError name={id} text={error} />
    </div>
  );
}
