import { useCallback, useRef, useState } from 'react';
import { describeOpsError } from '../errors/messages';

export type ActionResult<T> = { ok: true; value: T } | { ok: false };

/**
 * Runs one admin call at a time: a second click while one is in flight is ignored, a failure becomes a
 * mapped sentence (never raw server text), and a success may leave a short confirmation.
 */
export function useAdminAction() {
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const run = useCallback(async <T,>(action: () => Promise<T>, success?: string): Promise<ActionResult<T>> => {
    if (inFlight.current) return { ok: false };
    inFlight.current = true;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await action();
      if (success) setNotice(success);
      return { ok: true, value: result };
    } catch (caught) {
      setError(describeOpsError(caught));
      return { ok: false };
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }, []);

  return { busy, error, notice, run, setError, setNotice };
}
