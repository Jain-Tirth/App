import { describe, expect, it } from 'vitest';
import { getDeviceId } from './deviceId';

function memory() {
  const data = new Map<string, string>();
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
}

describe('getDeviceId', () => {
  it('creates a url-safe random id once and then reuses it', () => {
    const store = memory();
    const first = getDeviceId(store);
    expect(first).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(getDeviceId(store)).toBe(first);
    expect(getDeviceId(memory())).not.toBe(first);
  });

  it('replaces a malformed stored value', () => {
    const store = memory();
    store.setItem('dhobi.admin.deviceId', 'bad id!');
    expect(getDeviceId(store)).toMatch(/^[A-Za-z0-9_-]{32}$/);
  });
});
