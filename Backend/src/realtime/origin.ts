/**
 * Browsers open sockets from a page and send their `Origin`; in production only the configured origins may.
 * A client with no Origin (a mobile app, a script) passes this check and still needs a valid token to do anything.
 */
export function isOriginAllowed(origin: string | undefined, production: boolean, allowed: readonly string[]): boolean {
  if (!production || origin === undefined || origin === '') return true;
  return allowed.includes(origin);
}
