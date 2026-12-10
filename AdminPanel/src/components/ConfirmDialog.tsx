import { useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { Button } from './ui/button';

interface ConfirmDialogProps {
  title: string;
  confirmLabel: string;
  busyLabel: string;
  busy: boolean;
  /** Keeps Confirm disabled (a required field is empty) while Cancel and Escape still work. */
  confirmDisabled?: boolean;
  onConfirm: () => void;
  onClose: () => void;
  testId: string;
  children?: ReactNode;
}

/**
 * Modal confirmation for actions that reach members or money. Focus starts on Cancel, Tab stays inside,
 * Escape cancels, and focus returns to the trigger on close.
 */
export function ConfirmDialog({ title, confirmLabel, busyLabel, busy, confirmDisabled = false, onConfirm, onClose, testId, children }: ConfirmDialogProps) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const trigger = document.activeElement;
    cancelRef.current?.focus();
    return () => {
      if (trigger instanceof HTMLElement) trigger.focus();
    };
  }, []);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape' && !busy) {
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key !== 'Tab') return;
    // Fields inside the dialog (a reason box) count too, and a disabled Confirm is skipped.
    const focusable = Array.from(
      dialogRef.current?.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled])') ?? [],
    );
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (!first || !last) return;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 px-4">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${testId}-title`}
        data-testid={testId}
        onKeyDown={onKeyDown}
        className="w-full max-w-md space-y-4 rounded-lg border border-neutral-800 bg-neutral-950 p-6 text-white"
      >
        <h2 id={`${testId}-title`} className="text-lg font-semibold">
          {title}
        </h2>
        {children ? <div className="space-y-2 text-sm text-neutral-300">{children}</div> : null}
        <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
          <Button ref={cancelRef} type="button" variant="outline" data-testid={`${testId}-cancel`} disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" data-testid={`${testId}-confirm`} disabled={busy || confirmDisabled} onClick={onConfirm}>
            {busy ? busyLabel : confirmLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}
