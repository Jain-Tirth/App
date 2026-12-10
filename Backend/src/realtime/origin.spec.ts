import { isOriginAllowed } from './origin';

describe('isOriginAllowed', () => {
  const allowed = ['https://app.example.com'];

  it('accepts any origin outside production', () => {
    expect(isOriginAllowed('https://evil.example', false, allowed)).toBe(true);
  });

  it('in production accepts only the configured origins, exactly', () => {
    expect(isOriginAllowed('https://app.example.com', true, allowed)).toBe(true);
    expect(isOriginAllowed('https://evil.example', true, allowed)).toBe(false);
    expect(isOriginAllowed('https://app.example.com.evil.example', true, allowed)).toBe(false);
    expect(isOriginAllowed('http://app.example.com', true, allowed)).toBe(false);
    expect(isOriginAllowed('https://APP.example.com', true, allowed)).toBe(false);
  });

  it('in production with nothing configured, no browser origin is accepted', () => {
    expect(isOriginAllowed('https://app.example.com', true, [])).toBe(false);
  });

  it('lets a client without an Origin header through to the token check', () => {
    expect(isOriginAllowed(undefined, true, allowed)).toBe(true);
    expect(isOriginAllowed('', true, allowed)).toBe(true);
  });
});
