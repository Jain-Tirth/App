import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { api } from '../api';
import { ErrorNotice } from '../components/ErrorNotice';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Label } from '../components/ui/label';
import { Textarea } from '../components/ui/textarea';
import { describeError, type FriendlyError } from '../errors/messages';
import { STORY_MAX, storyActions, storyFormProblem, storyStatusLabel, weddingMonthLabel, type StoryAction } from '../lib/successStories';
import type { MySuccessStory } from '../types';

const EMPTY = { partnerProfileRef: '', displayNames: '', story: '', weddingMonth: '', city: '' };
const ACTION_LABELS: Record<StoryAction, string> = { consent: 'Agree to share', decline: 'Do not share', withdraw: 'Withdraw' };

/** Share how you met: the partner agrees, our team reviews, and only first names are ever shown. */
export function SuccessStoriesPage({ token }: { token: string }) {
  const [stories, setStories] = useState<MySuccessStory[] | null>(null);
  const [form, setForm] = useState(EMPTY);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [error, setError] = useState<FriendlyError | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(() => {
    api.mySuccessStories(token).then(
      (result) => setStories(result.items),
      (err) => setError(describeError(err, 'generic')),
    );
  }, [token]);
  useEffect(load, [load]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setNotice(null);
    setError(null);
    const found = storyFormProblem(form);
    setProblem(found);
    if (found) return;
    setBusy(true);
    try {
      await api.submitSuccessStory(token, {
        partnerProfileRef: form.partnerProfileRef.trim(),
        displayNames: form.displayNames.trim(),
        story: form.story.trim(),
        ...(form.weddingMonth ? { weddingMonth: form.weddingMonth } : {}),
        ...(form.city.trim() ? { city: form.city.trim() } : {}),
      });
      setForm(EMPTY);
      setNotice('Thank you! We have asked your partner to agree before anything is published.');
      load();
    } catch (err) {
      setError(describeError(err, 'generic'));
    } finally {
      setBusy(false);
    }
  }

  async function act(story: MySuccessStory, action: StoryAction) {
    if (action === 'withdraw' && !window.confirm('Withdraw this story? It will be taken down if it is public.')) return;
    setError(null);
    try {
      await api.answerSuccessStory(token, story.id, action);
      load();
    } catch (err) {
      setError(describeError(err, 'generic'));
    }
  }

  const set = (key: keyof typeof EMPTY) => (event: { target: { value: string } }) => setForm((f) => ({ ...f, [key]: event.target.value }));

  return (
    <div className="min-h-screen bg-brand-canvas text-brand-charcoal">
      <main className="mx-auto max-w-3xl space-y-5 px-4 py-8 sm:px-6">
        <Link to="/app" className="inline-flex items-center gap-1.5 text-sm font-semibold text-brand-primary hover:underline">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back
        </Link>
        <h1 className="font-serif text-3xl font-bold">Share your success story</h1>
        <p className="text-sm text-brand-muted">
          Found your match here? Tell other families. Your partner must agree, our team reviews every story, and only your first names are shown.
        </p>
        <ErrorNotice error={error} testId="story-error" />
        {notice ? (
          <p role="status" className="rounded-lg bg-white p-3 text-sm font-medium" data-testid="story-notice">
            {notice}
          </p>
        ) : null}

        <form className="space-y-4 rounded-2xl border border-brand-border bg-white p-5" onSubmit={(e) => void submit(e)} noValidate>
          <div className="space-y-1.5">
            <Label htmlFor="story-partner">Your partner’s profile ID</Label>
            <Input id="story-partner" data-testid="story-partner" value={form.partnerProfileRef} onChange={set('partnerProfileRef')} maxLength={40} />
            <p className="text-xs text-brand-muted">You can find it on their profile page. You must have matched here (an accepted interest).</p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="story-names">First names</Label>
            <Input
              id="story-names"
              data-testid="story-names"
              placeholder="Riya & Amit"
              value={form.displayNames}
              onChange={set('displayNames')}
              maxLength={80}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="story-text">Your story</Label>
            <Textarea id="story-text" data-testid="story-text" rows={6} value={form.story} onChange={set('story')} maxLength={STORY_MAX} />
            <p className="text-xs text-brand-muted">
              {form.story.trim().length}/{STORY_MAX}. Please leave out phone numbers, emails and surnames.
            </p>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="story-month">Wedding month (optional)</Label>
              <Input id="story-month" type="month" data-testid="story-month" value={form.weddingMonth} onChange={set('weddingMonth')} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="story-city">City (optional)</Label>
              <Input id="story-city" data-testid="story-city" value={form.city} onChange={set('city')} maxLength={80} />
            </div>
          </div>
          {problem ? (
            <p role="alert" className="text-sm font-medium text-red-700" data-testid="story-problem">
              {problem}
            </p>
          ) : null}
          <Button type="submit" disabled={busy} data-testid="story-submit">
            {busy ? 'Sending...' : 'Send for review'}
          </Button>
        </form>

        <section className="space-y-3" aria-labelledby="my-stories-heading">
          <h2 id="my-stories-heading" className="font-serif text-xl font-bold">
            Your stories
          </h2>
          {stories === null ? (
            !error ? (
              <p className="text-sm text-brand-muted">Loading...</p>
            ) : null
          ) : stories.length === 0 ? (
            <p className="text-sm text-brand-muted" data-testid="story-empty">
              No stories yet.
            </p>
          ) : (
            <ul className="space-y-3" data-testid="story-list">
              {stories.map((story) => (
                <li key={story.id} className="space-y-2 rounded-2xl border border-brand-border bg-white p-4" data-testid="story-item">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <strong>{story.displayNames}</strong>
                    <span className="text-xs font-semibold text-brand-muted" data-testid="story-status">
                      {storyStatusLabel(story)}
                    </span>
                  </div>
                  <p className="whitespace-pre-line text-sm">{story.story}</p>
                  {story.rejectReason && story.status === 'rejected' ? (
                    <p className="text-sm text-brand-muted" data-testid="story-reject-reason">
                      Reason: {story.rejectReason}
                    </p>
                  ) : null}
                  {weddingMonthLabel(story.weddingMonth) || story.city ? (
                    <p className="text-xs text-brand-muted">{[weddingMonthLabel(story.weddingMonth), story.city].filter(Boolean).join(' · ')}</p>
                  ) : null}
                  {storyActions(story).length > 0 ? (
                    <div className="flex flex-wrap gap-2">
                      {storyActions(story).map((action) => (
                        <Button
                          key={action}
                          type="button"
                          size="sm"
                          variant={action === 'consent' ? 'default' : 'outline'}
                          data-testid={`story-${action}`}
                          onClick={() => void act(story, action)}
                        >
                          {ACTION_LABELS[action]}
                        </Button>
                      ))}
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </section>
      </main>
    </div>
  );
}
