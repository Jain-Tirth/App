import {
  DELIVERY_POLICY,
  nextRetryAt,
  quietHoursEnd,
  renderTemplate,
} from './notification-delivery';

const IST = { start: '22:00', end: '08:00', timeZone: 'Asia/Kolkata' };

describe('quietHoursEnd', () => {
  it('is null outside the window', () => {
    // 13:30 IST
    expect(quietHoursEnd(new Date('2026-12-06T08:00:00Z'), IST)).toBeNull();
    // exactly 08:00 IST: the window has ended
    expect(quietHoursEnd(new Date('2026-12-06T02:30:00Z'), IST)).toBeNull();
  });

  it('ends at 08:00 local the next day when it is before midnight', () => {
    // 23:30 IST on the 6th
    expect(quietHoursEnd(new Date('2026-12-06T18:00:00Z'), IST)).toEqual(
      new Date('2026-12-07T02:30:00Z'),
    );
    // 22:00 IST exactly: inside
    expect(quietHoursEnd(new Date('2026-12-06T16:30:00Z'), IST)).toEqual(
      new Date('2026-12-07T02:30:00Z'),
    );
  });

  it('ends at 08:00 local the same day after midnight', () => {
    // 01:00 IST on the 7th (19:30Z on the 6th)
    expect(quietHoursEnd(new Date('2026-12-06T19:30:00Z'), IST)).toEqual(
      new Date('2026-12-07T02:30:00Z'),
    );
  });

  it('uses the member time zone, daylight saving included', () => {
    // 23:00 in New York on 2026-03-07 (EST, UTC-5); 08:00 on the 8th is EDT (UTC-4).
    expect(
      quietHoursEnd(new Date('2026-03-08T04:00:00Z'), {
        ...IST,
        timeZone: 'America/New_York',
      }),
    ).toEqual(new Date('2026-03-08T12:00:00Z'));
  });

  it('handles a window that does not cross midnight', () => {
    const afternoon = { start: '13:00', end: '15:00', timeZone: 'UTC' };

    expect(quietHoursEnd(new Date('2026-12-06T14:00:00Z'), afternoon)).toEqual(
      new Date('2026-12-06T15:00:00Z'),
    );
    expect(quietHoursEnd(new Date('2026-12-06T16:00:00Z'), afternoon)).toBeNull();
  });
});

describe('nextRetryAt', () => {
  it('doubles from one minute', () => {
    const now = new Date('2026-12-06T08:00:00Z');

    expect([1, 2, 3, 4].map((n) => nextRetryAt(now, n).getTime() - now.getTime())).toEqual([
      60_000, 120_000, 240_000, 480_000,
    ]);
    expect(DELIVERY_POLICY.maxAttempts).toBe(5);
  });
});

describe('renderTemplate', () => {
  it('fills placeholders and refuses a missing value', () => {
    expect(renderTemplate('Deleted on {purgeDate}.', { purgeDate: '2027-01-05' })).toBe(
      'Deleted on 2027-01-05.',
    );
    expect(() => renderTemplate('Hi {name}', {})).toThrow('{name}');
  });
});
