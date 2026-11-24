import { StrictMode, useMemo } from 'react';
import { createRoot } from 'react-dom/client';
import { SignIn } from './components/sign-in.tsx';
import { Spinner } from './components/ui/spinner.tsx';
import { UserContext, auth, type User } from './lib/auth.ts';
import { Shell } from './workspace/shell.tsx';
import { SyncProvider } from './zero/provider.tsx';
import './index.css';

/** The workspace for someone signed in; the sign-in page for anyone else. */
const App = () => {
  const session = auth.useSession();
  const signedIn = session.data?.user;
  const user = useMemo<User | null>(
    () =>
      signedIn
        ? {
            id: signedIn.id,
            name: signedIn.name,
            email: signedIn.email,
            owner: signedIn.role === 'owner',
          }
        : null,
    [signedIn?.id, signedIn?.name, signedIn?.email, signedIn?.role],
  );
  if (!user) {
    return session.isPending ? (
      <main className="flex min-h-svh items-center justify-center">
        <Spinner />
      </main>
    ) : (
      <SignIn />
    );
  }
  return (
    <UserContext value={user}>
      {/* The sync connection is only opened with a session: the server refuses it otherwise. */}
      <SyncProvider>
        <Shell />
      </SyncProvider>
    </UserContext>
  );
};

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
