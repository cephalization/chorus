/**
 * Who is signed in. Accounts live with the console's server (server/auth.ts); the browser
 * holds a session cookie and nothing else.
 */
import { oauthProviderClient } from '@better-auth/oauth-provider/client';
import { inferAdditionalFields } from 'better-auth/client/plugins';
import { createAuthClient } from 'better-auth/react';
import { createContext, useContext } from 'react';
import { at } from './base.ts';

export const auth = createAuthClient({
  baseURL: `${location.origin}${at('/api/auth')}`,
  plugins: [
    inferAdditionalFields({ user: { role: { type: 'string', input: false } } }),
    // Someone sent here to sign in on the way to Executor (single sign-on) is sent on to it
    // once they have: the sign-in request carries what the address they arrived at asked for.
    oauthProviderClient(),
  ],
});

/** The header a new account's invite code is sent in (matches the server). */
export const INVITE_HEADER = 'x-chorus-invite';

export type User = {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly owner: boolean;
};

export const UserContext = createContext<User | null>(null);

/** The signed-in person. Everything inside the workspace is only drawn once there is one. */
export const useUser = (): User => {
  const user = useContext(UserContext);
  if (!user) throw new Error('useUser is used outside the signed-in app');
  return user;
};

/**
 * Where previews of servers the workers run are served, or undefined when this deployment has
 * none. Without a configured address it is this host on the preview port. Asked once.
 */
let previews: Promise<string | undefined> | undefined;
export const previewAddress = (): Promise<string | undefined> =>
  (previews ??= fetch(at('/api/console/status'))
    .then(async (res) => {
      if (!res.ok) return undefined;
      const { preview } = (await res.json()) as {
        preview?: { url: string | null; port: number | null } | null;
      };
      if (!preview) return undefined;
      return preview.url ?? `${location.protocol}//${location.hostname}:${preview.port ?? 3001}/`;
    })
    .catch(() => undefined));

/** The address that opens one session's preview: it picks that session, then shows its server. */
export const previewOf = (base: string, sessionId: string) =>
  `${base.replace(/\/+$/, '')}/__chorus/open?session=${encodeURIComponent(sessionId)}`;

/** Whether any account exists yet: the first one made becomes the owner. */
export const hasAccounts = async (): Promise<boolean> => {
  const res = await fetch(at('/api/console/status'));
  if (!res.ok) throw new Error(`The console server answered HTTP ${res.status}.`);
  return ((await res.json()) as { hasUsers: boolean }).hasUsers;
};
