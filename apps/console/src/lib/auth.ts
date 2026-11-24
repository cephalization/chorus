/**
 * Who is signed in. Accounts live with the console's server (server/auth.ts); the browser
 * holds a session cookie and nothing else.
 */
import { inferAdditionalFields } from 'better-auth/client/plugins';
import { createAuthClient } from 'better-auth/react';
import { createContext, useContext } from 'react';
import { at } from './base.ts';

export const auth = createAuthClient({
  baseURL: `${location.origin}${at('/api/auth')}`,
  plugins: [inferAdditionalFields({ user: { role: { type: 'string', input: false } } })],
});

/** The header a new account's invite code is sent in (matches the server). */
export const INVITE_HEADER = 'x-teno-invite';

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

/** Whether any account exists yet: the first one made becomes the owner. */
export const hasAccounts = async (): Promise<boolean> => {
  const res = await fetch(at('/api/console/status'));
  if (!res.ok) throw new Error(`The console server answered HTTP ${res.status}.`);
  return ((await res.json()) as { hasUsers: boolean }).hasUsers;
};
