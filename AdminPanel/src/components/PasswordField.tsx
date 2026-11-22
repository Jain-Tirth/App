import { useEffect, useState, type Ref } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { Button } from './ui/button';
import { Input } from './ui/input';

interface PasswordFieldProps {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** Blocks typing without leaving the tab order (a focused control is never disabled). */
  readOnly?: boolean;
  error?: string | null;
  inputRef?: Ref<HTMLInputElement>;
}

/** New-password field with its own show or hide toggle. */
export function PasswordField({
  id,
  label,
  value,
  onChange,
  readOnly = false,
  error = null,
  inputRef,
}: PasswordFieldProps) {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (value === '') setVisible(false);
  }, [value]);

  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="text-xs font-medium uppercase tracking-wider text-neutral-400">
        {label}
      </label>
      <div className="flex items-center gap-2">
        <Input
          ref={inputRef}
          className="min-w-0"
          id={id}
          data-testid={id}
          type={visible ? 'text' : 'password'}
          autoComplete="new-password"
          value={value}
          readOnly={readOnly}
          aria-invalid={error ? true : undefined}
          onChange={(event) => onChange(event.target.value)}
        />
        <Button
          type="button"
          variant="outline"
          size="icon"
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
      {error ? (
        <p data-testid={`field-error-${id}`} role="alert" className="text-xs font-medium text-neutral-200">
          {error}
        </p>
      ) : null}
    </div>
  );
}
