import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, Heart } from 'lucide-react';
import { api } from '../api';
import { ErrorNotice } from '../components/ErrorNotice';
import { describeError, type FriendlyError } from '../errors/messages';
import { weddingMonthLabel } from '../lib/successStories';
import type { PublicSuccessStory } from '../types';

/** Public page: published stories only, first names only, no sign-in needed. */
export function PublicStoriesPage({ backTo }: { backTo: string }) {
  const [stories, setStories] = useState<PublicSuccessStory[] | null>(null);
  const [error, setError] = useState<FriendlyError | null>(null);

  useEffect(() => {
    api.publicSuccessStories().then(
      (result) => setStories(result.items),
      (err) => setError(describeError(err, 'generic')),
    );
  }, []);

  return (
    <div className="min-h-screen bg-brand-canvas text-brand-charcoal">
      <main className="mx-auto max-w-4xl space-y-6 px-4 py-8 sm:px-6">
        <Link to={backTo} className="inline-flex items-center gap-1.5 text-sm font-semibold text-brand-primary hover:underline">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back
        </Link>
        <h1 className="font-serif text-3xl font-bold">Success stories</h1>
        <p className="text-sm text-brand-muted">Couples from our community who met here and chose to share their story.</p>
        <ErrorNotice error={error} testId="stories-error" />
        {stories === null ? (
          !error ? (
            <p className="text-sm text-brand-muted">Loading...</p>
          ) : null
        ) : stories.length === 0 ? (
          <p className="text-sm text-brand-muted" data-testid="stories-empty">
            The first stories will appear here soon.
          </p>
        ) : (
          <ul className="grid gap-4 sm:grid-cols-2" data-testid="stories-list">
            {stories.map((story) => (
              <li key={story.id} className="space-y-2 rounded-2xl border border-brand-border bg-white p-5" data-testid="stories-item">
                <h2 className="flex items-center gap-2 font-serif text-lg font-bold">
                  <Heart className="h-4 w-4 text-brand-primary" aria-hidden="true" />
                  {story.displayNames}
                </h2>
                <p className="whitespace-pre-line text-sm">{story.story}</p>
                {weddingMonthLabel(story.weddingMonth) || story.city ? (
                  <p className="text-xs text-brand-muted">{[weddingMonthLabel(story.weddingMonth), story.city].filter(Boolean).join(' · ')}</p>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </main>
    </div>
  );
}
