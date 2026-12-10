import { SocketRateLimiter } from './socket-rate-limit';

describe('SocketRateLimiter', () => {
  it('allows up to the limit in a window and refuses the next event with a wait time', () => {
    const limiter = new SocketRateLimiter(3, 10_000, 3);
    expect(limiter.check('a', 0)).toEqual({ ok: true });
    expect(limiter.check('a', 1_000)).toEqual({ ok: true });
    expect(limiter.check('a', 2_000)).toEqual({ ok: true });
    expect(limiter.check('a', 3_000)).toEqual({ ok: false, retryAfterSeconds: 7, disconnect: false });
  });

  it('lets the socket send again once the window has moved on', () => {
    const limiter = new SocketRateLimiter(2, 10_000, 3);
    limiter.check('a', 0);
    limiter.check('a', 100);
    expect(limiter.check('a', 200).ok).toBe(false);
    expect(limiter.check('a', 10_050)).toEqual({ ok: true });
  });

  it('judges every socket on its own', () => {
    const limiter = new SocketRateLimiter(1, 10_000, 3);
    expect(limiter.check('a', 0).ok).toBe(true);
    expect(limiter.check('a', 1).ok).toBe(false);
    expect(limiter.check('b', 2).ok).toBe(true);
  });

  it('asks for a disconnect after repeated violations, and forgives a socket that behaves in between', () => {
    const limiter = new SocketRateLimiter(1, 10_000, 3);
    limiter.check('a', 0);
    expect(limiter.check('a', 1)).toMatchObject({ ok: false, disconnect: false });
    expect(limiter.check('a', 2)).toMatchObject({ ok: false, disconnect: false });
    expect(limiter.check('a', 3)).toMatchObject({ ok: false, disconnect: true });

    const forgiving = new SocketRateLimiter(1, 10_000, 3);
    forgiving.check('b', 0);
    forgiving.check('b', 1);
    forgiving.check('b', 2);
    forgiving.check('b', 10_001); // allowed again: strikes reset
    expect(forgiving.check('b', 10_002)).toMatchObject({ ok: false, disconnect: false });
  });

  it('forgets a socket that left', () => {
    const limiter = new SocketRateLimiter(1, 10_000, 3);
    limiter.check('a', 0);
    limiter.forget('a');
    expect(limiter.check('a', 1).ok).toBe(true);
  });
});
