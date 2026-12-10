import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { FormAlert } from './FormAlert';

interface AdminPageShellProps {
  title: string;
  intro: string;
  /** Mapped sentence (never a raw error); announced as an alert. */
  error?: string | null;
  /** Confirmation sentence; announced politely. */
  notice?: string | null;
  testId: string;
  width?: 'narrow' | 'wide';
  children: ReactNode;
}

/** The frame of every phase 2 admin screen: back link, heading, one alert slot and one status slot. */
export function AdminPageShell({ title, intro, error, notice, testId, width = 'wide', children }: AdminPageShellProps) {
  return (
    <div className="min-h-screen bg-black px-4 py-8 text-white md:px-10" data-testid={testId}>
      <main className={`mx-auto space-y-6 ${width === 'narrow' ? 'max-w-xl' : 'max-w-5xl'}`}>
        <Link to="/" className="inline-flex items-center gap-1.5 text-sm text-neutral-300 hover:text-white">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back to dashboard
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        <p className="text-sm text-neutral-300">{intro}</p>
        <FormAlert text={error ?? null} testId={`${testId}-error`} />
        <p role="status" data-testid={`${testId}-notice`} className={notice ? 'rounded-md border border-neutral-700 bg-neutral-900 p-3 text-sm' : 'sr-only'}>
          {notice ?? ''}
        </p>
        {children}
      </main>
    </div>
  );
}

/** A titled block inside a page. */
export function Section({ title, children, testId }: { title: string; children: ReactNode; testId?: string }) {
  return (
    <section className="space-y-3 rounded-lg border border-neutral-800 bg-neutral-950 p-5" data-testid={testId} aria-label={title}>
      <h2 className="text-lg font-semibold">{title}</h2>
      {children}
    </section>
  );
}

export const selectClass = 'rounded-md border border-neutral-800 bg-neutral-950 px-3 py-2 text-sm text-white';
export const labelClass = 'block space-y-1.5 text-sm text-neutral-300';

/** Short local date and time for tables; the raw ISO value stays in the title attribute. */
export function when(iso: string | null | undefined): string {
  if (!iso) return '-';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '-' : date.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
}
