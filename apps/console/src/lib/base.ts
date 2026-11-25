/**
 * Where the console is served from. Usually the top of its address, but it can be put under a
 * path (CONSOLE_BASE=/chorus) to share an address with other things. The server writes that
 * path into the page's <base> element; everything the browser asks for goes through `at`.
 */
export const BASE = new URL(document.baseURI).pathname.replace(/\/+$/, '');

/** A path of this console (`/api/models`, `/sessions/abc`) as the browser must ask for it. */
export const at = (path: string) => `${BASE}${path}`;

/** The reverse, for the address bar: the console's own path, whatever it is served under. */
export const appPath = (pathname: string) =>
  BASE && (pathname === BASE || pathname.startsWith(`${BASE}/`))
    ? pathname.slice(BASE.length) || '/'
    : pathname;
