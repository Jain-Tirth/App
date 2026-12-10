import { describe, expect, it } from 'vitest';
import {
  diffPreferences,
  groupPreferences,
  isValidTime,
  labelForCode,
  routeForNotificationUrl,
  toTimeInput,
} from './notifications';

describe('routeForNotificationUrl', () => {
  it.each([
    ['/app', '/app'],
    ['/app/settings', '/settings'],
    ['/app/support', '/support'],
    ['/app/support/0f8fad5b-d9cb-469f-a165-70867728950e', '/support/0f8fad5b-d9cb-469f-a165-70867728950e'],
    ['/app/biodata', '/biodata'],
    ['/app/viewers', '/discover/more'],
    ['/app/notifications', '/notifications'],
    ['/app/interests?tab=received', '/interests?tab=received'],
    ['/app/interests?tab=sent', '/interests?tab=sent'],
    ['/app/interests?tab=accepted', '/interests?status=accepted'],
    ['/app/interests', '/interests'],
    ['/app/profile/DM-1234', '/profile/DM-1234'],
    ['/app/chat', '/chat'],
    ['/app/chat/7c9e6679-7425-40de-944b-e07fc1f90ae7', '/chat/7c9e6679-7425-40de-944b-e07fc1f90ae7'],
  ])('maps %s to %s', (url, route) => {
    expect(routeForNotificationUrl(url)).toBe(route);
  });

  it.each([
    [null],
    [undefined],
    [''],
    ['https://evil.example/app'],
    ['//evil.example/app'],
    ['/admin'],
    ['/app/unknown'],
    ['/app/profile/../../x'],
  ])('refuses %s', (url) => {
    expect(routeForNotificationUrl(url)).toBeNull();
  });
});

describe('labelForCode', () => {
  it('names known codes and humanises unknown ones', () => {
    expect(labelForCode('match.mutual')).toBe('Mutual match');
    expect(labelForCode('future.thing_new')).toBe('Future thing new');
  });
});

describe('groupPreferences and diffPreferences', () => {
  const flat = [
    { code: 'interest.received', channel: 'in_app' as const, enabled: true, mandatory: false },
    { code: 'interest.received', channel: 'email' as const, enabled: false, mandatory: false },
    { code: 'payment.failed', channel: 'email' as const, enabled: true, mandatory: true },
  ];

  it('groups by code in server order', () => {
    const rows = groupPreferences(flat);
    expect(rows.map((row) => row.code)).toEqual(['interest.received', 'payment.failed']);
    expect(rows[0].channels).toEqual({ in_app: true, email: false });
    expect(rows[1].mandatory).toBe(true);
  });

  it('sends only changed, non-mandatory choices', () => {
    const before = groupPreferences(flat);
    const after = before.map((row) => ({ ...row, channels: { ...row.channels } }));
    after[0].channels.email = true;
    after[1].channels.email = false;
    expect(diffPreferences(before, after)).toEqual([
      { code: 'interest.received', channel: 'email', enabled: true },
    ]);
  });

  it('is empty when nothing changed', () => {
    const rows = groupPreferences(flat);
    expect(diffPreferences(rows, rows)).toEqual([]);
  });
});

describe('time helpers', () => {
  it('validates HH:MM', () => {
    expect(isValidTime('22:00')).toBe(true);
    expect(isValidTime('24:00')).toBe(false);
    expect(isValidTime('7:00')).toBe(false);
  });

  it('trims seconds', () => {
    expect(toTimeInput('22:00:00')).toBe('22:00');
  });
});
