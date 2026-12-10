import { DevVideoProvider, uidFor } from './video-provider';

describe('video provider', () => {
  const provider = new DevVideoProvider('secret');
  const now = new Date('2026-12-07T10:00:00Z');

  it('issues a short-lived, room-scoped token with an expiry', () => {
    const token = provider.issue({ channel: 'room-a', uid: 7, canPublish: true, ttlSeconds: 900, now });
    expect(token.provider).toBe('dev');
    expect(token.channel).toBe('room-a');
    expect(token.expiresAt).toBe('2026-12-07T10:15:00.000Z');
    expect(token.token).toContain('room-a.7.p.');
  });

  it('marks a listen-only token and signs it differently', () => {
    const talk = provider.issue({ channel: 'room-a', uid: 7, canPublish: true, ttlSeconds: 900, now });
    const listen = provider.issue({ channel: 'room-a', uid: 7, canPublish: false, ttlSeconds: 900, now });
    expect(listen.canPublish).toBe(false);
    expect(listen.token).not.toBe(talk.token);
  });

  it('gives the same member the same uid in a room and a different one elsewhere', () => {
    expect(uidFor('user-1', 'room-a')).toBe(uidFor('user-1', 'room-a'));
    expect(uidFor('user-1', 'room-a')).not.toBe(uidFor('user-2', 'room-a'));
    expect(uidFor('user-1', 'room-a')).toBeGreaterThan(0);
  });
});
