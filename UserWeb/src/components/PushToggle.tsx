import { useEffect, useState } from 'react';
import { describeError, type FriendlyError } from '../errors/messages';
import { disablePush, enablePush, pushState, type PushState } from '../pwa/pushSubscription';
import { ErrorNotice } from './ErrorNotice';
import { Button } from './ui/button';

const TEXT: Record<PushState, string> = {
  unsupported: 'This browser cannot show push notifications. Install the app or use a recent browser.',
  unavailable: 'Push notifications are not available right now.',
  denied: 'Notifications are blocked for this site. Allow them in your browser settings to turn push on.',
  off: 'Get alerts on this device even when the app is closed.',
  on: 'Push notifications are on for this device.',
};

/** Turns Web Push on or off for this browser. The permission prompt only ever follows a click. */
export function PushToggle({ token }: { token: string }) {
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<FriendlyError | null>(null);

  useEffect(() => {
    let active = true;
    pushState(token).then(
      (value) => {
        if (active) setState(value);
      },
      () => {
        if (active) setState('unavailable');
      },
    );
    return () => {
      active = false;
    };
  }, [token]);

  async function toggle() {
    if (busy || (state !== 'on' && state !== 'off')) return;
    setBusy(true);
    setError(null);
    try {
      setState(state === 'on' ? await disablePush(token) : await enablePush(token));
    } catch (err) {
      setError(describeError(err, 'generic'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2 rounded-xl border border-brand-border p-3" data-testid="push-toggle">
      <p className="text-sm font-semibold">Push notifications</p>
      <p className="text-xs text-brand-muted" data-testid="push-state" data-state={state ?? 'loading'}>
        {state ? TEXT[state] : 'Checking this device...'}
      </p>
      <div aria-live="polite">
        <ErrorNotice error={error} testId="push-error" />
      </div>
      {state === 'on' || state === 'off' ? (
        <Button variant="outline" size="sm" data-testid="push-button" disabled={busy} onClick={() => void toggle()}>
          {state === 'on' ? 'Turn off on this device' : 'Turn on for this device'}
        </Button>
      ) : null}
    </div>
  );
}
