/** Pure delivery rules: quiet hours, retry backoff and template rendering. */

export interface QuietHours {
  /** Local wall-clock time, HH:MM. */
  start: string;
  end: string;
  /** IANA time zone, e.g. Asia/Kolkata. */
  timeZone: string;
}

/**
 * Retry policy for the email boundary (spec/06 section 6.4): exponential
 * backoff from one minute, at most five attempts, then the row is dead.
 */
export const DELIVERY_POLICY = {
  maxAttempts: 5,
  baseDelayMs: 60_000,
  /** A claimed row reappears after this long if its worker died mid-send. */
  claimLeaseMs: 5 * 60_000,
  batchSize: 50,
} as const;

/** When the next attempt is due after `attempts` failures (1-based). */
export function nextRetryAt(now: Date, attempts: number): Date {
  return new Date(now.getTime() + DELIVERY_POLICY.baseDelayMs * 2 ** (attempts - 1));
}

function minutesOf(hhmm: string): number {
  const [hours, minutes] = hhmm.split(':').map(Number);

  return hours * 60 + minutes;
}

/** The wall-clock time in `timeZone` at `instant`, encoded as if it were UTC. */
function wallClock(instant: number, timeZone: string): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
      .formatToParts(new Date(instant))
      .map((part) => [part.type, part.value]),
  );

  return Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
  );
}

/** The instant whose wall clock in `timeZone` reads `wall` (encoded as UTC). */
function instantOf(wall: number, timeZone: string): number {
  let guess = wall - (wallClock(wall, timeZone) - wall);

  // A second pass settles a guess that crossed a daylight-saving change.
  guess = wall - (wallClock(guess, timeZone) - guess);

  return guess;
}

/**
 * The end of the quiet-hours window `now` falls in, or null when `now` is
 * outside it. A window whose start is after its end runs across midnight.
 */
export function quietHoursEnd(now: Date, quiet: QuietHours): Date | null {
  const start = minutesOf(quiet.start);
  const end = minutesOf(quiet.end);
  const wall = wallClock(now.getTime(), quiet.timeZone);
  const dayStart = wall - (wall % 86_400_000);
  const minute = Math.floor((wall - dayStart) / 60_000);
  const acrossMidnight = start > end;
  const inside = acrossMidnight
    ? minute >= start || minute < end
    : minute >= start && minute < end;

  if (!inside) {
    return null;
  }

  const endsTomorrow = acrossMidnight && minute >= start;
  const endWall = dayStart + (endsTomorrow ? 86_400_000 : 0) + end * 60_000;

  return new Date(instantOf(endWall, quiet.timeZone));
}

/** Template text with {name} placeholders filled from `values`. */
export function renderTemplate(
  text: string,
  values: Readonly<Record<string, unknown>>,
): string {
  return text.replace(/\{(\w+)\}/g, (_, name: string) => {
    const value = values[name];

    if (typeof value !== 'string') {
      throw new Error(`Notification template placeholder {${name}} has no string value.`);
    }

    return value;
  });
}
