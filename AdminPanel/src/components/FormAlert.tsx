import { AlertCircle } from 'lucide-react';

interface FormAlertProps {
  text: string | null;
  testId: string;
}

/** An announced error sentence (already mapped) above a form's action. */
export function FormAlert({ text, testId }: FormAlertProps) {
  if (!text) return null;
  return (
    <div
      role="alert"
      data-testid={testId}
      className="flex items-center gap-2 rounded-md border border-neutral-700 bg-neutral-900/90 p-3 text-xs text-neutral-200"
    >
      <AlertCircle className="h-4 w-4 shrink-0 text-white" aria-hidden="true" />
      <span>{text}</span>
    </div>
  );
}
