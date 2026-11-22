import type { ReactNode } from 'react';
import { Shield } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/card';

interface AuthShellProps {
  title: string;
  description: ReactNode;
  children: ReactNode;
}

/** The dark centred card the admin sign in, forgot and reset pages share. */
export function AuthShell({ title, description, children }: AuthShellProps) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-black px-4 py-12">
      <div className="w-full max-w-md">
        <div className="mb-6 flex items-center justify-center gap-2">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-neutral-800 bg-neutral-950 text-white shadow-subtle">
            <Shield className="h-5 w-5" aria-hidden="true" />
          </div>
          <div className="text-left">
            <span className="block text-sm font-semibold tracking-tight text-white">Dhobi Matrimony</span>
            <span className="block text-xs uppercase tracking-widest text-neutral-400">Admin Control</span>
          </div>
        </div>

        <Card className="border-neutral-800 bg-neutral-950/80 shadow-elevated backdrop-blur-xl">
          <CardHeader className="space-y-1 pb-4">
            <CardTitle className="text-xl font-semibold tracking-tight text-white">{title}</CardTitle>
            <CardDescription className="text-sm text-neutral-400">{description}</CardDescription>
          </CardHeader>
          <CardContent className="pt-2">{children}</CardContent>
        </Card>
      </div>
    </div>
  );
}
