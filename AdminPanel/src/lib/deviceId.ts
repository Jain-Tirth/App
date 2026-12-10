const KEY = 'dhobi.admin.deviceId';

/**
 * A random id for this browser, sent at sign-in so the server can tell a known device from a new one (SEC-17). It is
 * not a secret and identifies nothing about the person; the server stores only a keyed hash of it.
 */
export function getDeviceId(storage: Pick<Storage, 'getItem' | 'setItem'> | null = typeof localStorage === 'undefined' ? null : localStorage): string {
  const existing = storage?.getItem(KEY);
  if (existing && /^[A-Za-z0-9_-]{16,128}$/.test(existing)) return existing;
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  const id = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  try {
    storage?.setItem(KEY, id);
  } catch {
    // Private mode: a new id each time just means a code each time.
  }
  return id;
}
