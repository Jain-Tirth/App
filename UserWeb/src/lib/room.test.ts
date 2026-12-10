import { describe, expect, it } from 'vitest';
import { joinRoom, renewDelayMs } from './room';

describe('room', () => {
  it('renews a minute before expiry but never sooner than 30 seconds', () => {
    const now = Date.parse('2026-12-07T10:00:00Z');
    expect(renewDelayMs('2026-12-07T10:15:00Z', now)).toBe(14 * 60_000);
    expect(renewDelayMs('2026-12-07T10:00:20Z', now)).toBe(30_000);
  });

  it('does not connect anything for the dev provider and says so', async () => {
    const handle = await joinRoom(
      { provider: 'dev', appId: '', channel: 'c', uid: 1, token: 'dev.x', expiresAt: '2026-12-07T10:15:00Z', canPublish: true },
      { video: true, remoteContainer: null, localContainer: null },
    );
    expect(handle.connected).toBe(false);
    await expect(handle.leave()).resolves.toBeUndefined();
  });
});
