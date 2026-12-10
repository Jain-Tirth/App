import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { getDeviceId } from '../lib/deviceId';
import type { AdminStepUpChallenge } from '../types';
import { describeLoginError } from '../errors/messages';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Card, CardHeader, CardTitle, CardDescription, CardContent, CardFooter } from '../components/ui/card';
import { Shield, ArrowRight, Lock, Mail, AlertCircle } from 'lucide-react';

interface LoginPageProps {
  onLogin: (token: string, name: string) => void;
  /** A one-off message shown above the form, for example after a password change. */
  notice?: string | null;
}

export function LoginPage({ onLogin, notice = null }: LoginPageProps) {
  const emailRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (notice) emailRef.current?.focus();
  }, [notice]);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [challenge, setChallenge] = useState<AdminStepUpChallenge | null>(null);
  const [code, setCode] = useState('');

  async function handleCode(event: FormEvent) {
    event.preventDefault();
    if (!challenge) return;
    setLoading(true);
    setError('');
    try {
      const response = await api.verifyLogin(challenge.challengeId, code.trim());
      onLogin(response.accessToken, response.admin.name);
    } catch (err) {
      setError(describeLoginError(err));
    } finally {
      setLoading(false);
    }
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setLoading(true);
    setError('');

    try {
      getDeviceId();
      const response = await api.login(email, password);
      if ('stepUpRequired' in response) {
        setChallenge(response);
        setCode('');
        return;
      }
      onLogin(response.accessToken, response.admin.name);
    } catch (err) {
      setError(describeLoginError(err));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-black px-4 py-12">
      <div className="w-full max-w-md">
        <div className="mb-6 flex items-center justify-center gap-2">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-neutral-800 bg-neutral-950 text-white shadow-subtle">
            <Shield className="h-5 w-5" />
          </div>
          <div className="text-left">
            <span className="block text-sm font-semibold tracking-tight text-white">Dhobi Matrimony</span>
            <span className="block text-xs uppercase tracking-widest text-neutral-400">Admin Control</span>
          </div>
        </div>

        <Card className="border-neutral-800 bg-neutral-950/80 shadow-elevated backdrop-blur-xl">
          <CardHeader className="space-y-1 pb-4">
            <CardTitle className="text-xl font-semibold tracking-tight text-white">
              Authentication
            </CardTitle>
            <CardDescription className="text-sm text-neutral-400">
              Enter your administrative credentials to access moderation tools.
            </CardDescription>
          </CardHeader>

          {challenge ? (
            <form onSubmit={handleCode} data-testid="login-step-up">
              <CardContent className="space-y-4 pt-2">
                <p role="status" className="rounded-md border border-neutral-700 bg-neutral-900/90 p-3 text-xs text-neutral-200">
                  This is a new {challenge.reason === 'newCountry' ? 'location' : 'device'} for your account. We sent a 6-digit code to {challenge.sentTo}. It expires in{' '}
                  {challenge.expiresInMinutes} minutes.
                </p>
                {error ? (
                  <div role="alert" data-testid="login-error" className="flex items-center gap-2 rounded-md border border-neutral-700 bg-neutral-900/90 p-3 text-xs text-neutral-200">
                    <AlertCircle className="h-4 w-4 shrink-0 text-white" aria-hidden="true" />
                    <span>{error}</span>
                  </div>
                ) : null}
                <div className="space-y-1.5">
                  <label htmlFor="admin-login-code" className="text-xs font-medium uppercase tracking-wider text-neutral-400">
                    Code from the email
                  </label>
                  <Input
                    id="admin-login-code"
                    data-testid="login-code"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    value={code}
                    required
                    onChange={(event) => setCode(event.target.value.replace(/D/g, ''))}
                  />
                </div>
              </CardContent>
              <CardFooter className="flex flex-col gap-2 pt-2">
                <Button type="submit" data-testid="login-code-submit" disabled={loading || code.length !== 6} className="w-full justify-center gap-2 font-medium">
                  {loading ? 'Checking...' : 'Verify and sign in'}
                </Button>
                <button type="button" className="text-xs text-neutral-400 underline" onClick={() => { setChallenge(null); setError(''); }}>
                  Start again
                </button>
              </CardFooter>
            </form>
          ) : (
            <form onSubmit={handleSubmit}>
              <CardContent className="space-y-4 pt-2">
                {notice ? (
                  <p
                    role="status"
                    data-testid="login-notice"
                    className="rounded-md border border-neutral-700 bg-neutral-900/90 p-3 text-xs text-neutral-200"
                  >
                    {notice}
                  </p>
                ) : null}
  
                {error ? (
                  <div role="alert" data-testid="login-error" className="flex items-center gap-2 rounded-md border border-neutral-700 bg-neutral-900/90 p-3 text-xs text-neutral-200">
                    <AlertCircle className="h-4 w-4 shrink-0 text-white" aria-hidden="true" />
                    <span>{error}</span>
                  </div>
                ) : null}
  
                <div className="space-y-1.5">
                  <label htmlFor="admin-login-email" className="text-xs font-medium uppercase tracking-wider text-neutral-400">
                    Email
                  </label>
                  <div className="relative">
                    <Mail className="absolute left-3 top-3 h-4 w-4 text-neutral-500" aria-hidden="true" />
                    <Input
                      id="admin-login-email"
                      ref={emailRef}
                      className="pl-9"
                      placeholder="admin@dhobimatrimony.com"
                      type="email"
                      value={email}
                      autoComplete="email"
                      required
                      onChange={(event) => setEmail(event.target.value)}
                    />
                  </div>
                </div>
  
                <div className="space-y-1.5">
                  <label htmlFor="admin-login-password" className="text-xs font-medium uppercase tracking-wider text-neutral-400">
                    Password
                  </label>
                  <div className="relative">
                    <Lock className="absolute left-3 top-3 h-4 w-4 text-neutral-500" aria-hidden="true" />
                    <Input
                      id="admin-login-password"
                      className="pl-9"
                      placeholder="••••••••"
                      type="password"
                      value={password}
                      autoComplete="current-password"
                      required
                      onChange={(event) => setPassword(event.target.value)}
                    />
                  </div>
                </div>
  
                <p className="text-right text-sm">
                  <Link
                    to="/forgot-password"
                    data-testid="login-to-forgot"
                    className="font-medium text-white underline underline-offset-4"
                  >
                    Forgot password?
                  </Link>
                </p>
              </CardContent>
  
              <CardFooter className="pt-2">
                <Button
                  type="submit"
                  disabled={loading}
                  className="w-full justify-center gap-2 font-medium"
                >
                  {loading ? 'Authenticating...' : 'Sign In to Console'}
                  {!loading && <ArrowRight className="h-4 w-4" />}
                </Button>
              </CardFooter>
            </form>
          )}
        </Card>

        <p className="mt-6 text-center text-xs text-neutral-400">
          Strictly authorized personnel only. All access attempts are audited.
        </p>
      </div>
    </div>
  );
}
