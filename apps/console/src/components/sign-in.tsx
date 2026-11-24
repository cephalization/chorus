import { useEffect, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { INVITE_HEADER, auth, hasAccounts } from '@/lib/auth';

type Mode = 'sign-in' | 'sign-up';

/** The page shown to anyone without a session: sign in, or make an account. */
export const SignIn = () => {
  const [mode, setMode] = useState<Mode>('sign-in');
  /** Undefined until the server has said whether any account exists. */
  const [first, setFirst] = useState<boolean>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    hasAccounts().then(
      (any) => {
        setFirst(!any);
        if (!any) setMode('sign-up');
      },
      (e: unknown) => setError(e instanceof Error ? e.message : String(e)),
    );
  }, []);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const field = (name: string) => {
      const value = form.get(name);
      return typeof value === 'string' ? value.trim() : '';
    };
    setBusy(true);
    setError(undefined);
    const result =
      mode === 'sign-in'
        ? await auth.signIn.email({ email: field('email'), password: field('password') })
        : await auth.signUp.email(
            { name: field('name'), email: field('email'), password: field('password') },
            { headers: { [INVITE_HEADER]: field('invite') } },
          );
    setBusy(false);
    if (result.error) setError(result.error.message ?? 'That did not work.');
  };

  const signUp = mode === 'sign-up';
  return (
    <main className="flex min-h-svh items-center justify-center p-4">
      <Card className="w-full max-w-sm">
        <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-6">
          <CardHeader>
            <CardTitle>
              {first ? 'Create the owner account' : signUp ? 'Create an account' : 'Sign in'}
            </CardTitle>
            <CardDescription>
              {first
                ? 'Nobody has an account yet. The first one owns this deployment and can invite others.'
                : signUp
                  ? 'You need the invite code from the owner of this deployment.'
                  : 'Sessions, transcripts and files are for signed-in people only.'}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <FieldGroup>
              {signUp && (
                <Field>
                  <FieldLabel htmlFor="sign-name">Name</FieldLabel>
                  <Input id="sign-name" name="name" required maxLength={40} autoComplete="name" />
                  <FieldDescription>
                    Shown on your lines in transcripts, and what the agent calls you.
                  </FieldDescription>
                </Field>
              )}
              <Field>
                <FieldLabel htmlFor="sign-email">Email</FieldLabel>
                <Input id="sign-email" name="email" type="email" required autoComplete="email" />
              </Field>
              <Field>
                <FieldLabel htmlFor="sign-password">Password</FieldLabel>
                <Input
                  id="sign-password"
                  name="password"
                  type="password"
                  required
                  minLength={8}
                  autoComplete={signUp ? 'new-password' : 'current-password'}
                />
              </Field>
              {signUp && !first && (
                <Field>
                  <FieldLabel htmlFor="sign-invite">Invite code</FieldLabel>
                  <Input id="sign-invite" name="invite" required autoComplete="off" />
                </Field>
              )}
              {error && <FieldError>{error}</FieldError>}
            </FieldGroup>
          </CardContent>
          <CardFooter className="flex-col gap-2">
            <Button type="submit" className="w-full" disabled={busy || first === undefined}>
              {busy && <Spinner />}
              {signUp ? 'Create account' : 'Sign in'}
            </Button>
            {first === false && (
              <Button
                type="button"
                variant="ghost"
                className="w-full"
                onClick={() => {
                  setError(undefined);
                  setMode(signUp ? 'sign-in' : 'sign-up');
                }}
              >
                {signUp ? 'I already have an account' : 'I have an invite code'}
              </Button>
            )}
          </CardFooter>
        </form>
      </Card>
    </main>
  );
};
