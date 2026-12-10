import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { api } from '../api';
import { ApiError } from '../apiError';
import { ProfileCard } from '../components/DiscoveryCards';
import { ErrorNotice } from '../components/ErrorNotice';
import { Button } from '../components/ui/button';
import { describeError, type FriendlyError } from '../errors/messages';
import { mergePage } from '../lib/discovery';
import { EMPTY_ADVANCED, describeFilters, toFilters, toQuery, validateAdvanced, viewedAgo, type AdvancedForm } from '../lib/premiumSearch';
import type { DiscoveryCard, SavedSearch, ViewersResponse } from '../types';

const field = 'w-full rounded-lg border border-brand-border bg-white px-3 py-2 text-sm';

interface Shown {
  title: string;
  items: DiscoveryCard[];
  nextCursor: string | null;
  more: (cursor: string) => Promise<{ items: DiscoveryCard[]; nextCursor: string | null }>;
}

export function PremiumSearchPage({ token }: { token: string }) {
  const [viewers, setViewers] = useState<ViewersResponse | null>(null);
  const [saved, setSaved] = useState<SavedSearch[] | null>(null);
  const [savedLocked, setSavedLocked] = useState(false);
  const [form, setForm] = useState<AdvancedForm>(EMPTY_ADVANCED);
  const [problems, setProblems] = useState<string[]>([]);
  const [shown, setShown] = useState<Shown | null>(null);
  const [searched, setSearched] = useState<Record<string, string | number | boolean> | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<FriendlyError | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadSaved = useCallback(async () => {
    try {
      setSaved((await api.listSavedSearches(token)).items);
      setSavedLocked(false);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'ENTITLEMENT_REQUIRED') {
        setSavedLocked(true);
        setSaved([]);
      } else setError(describeError(err, 'premium'));
    }
  }, [token]);

  useEffect(() => {
    api.getViewers(token).then(setViewers).catch((err) => setError(describeError(err, 'premium')));
    void loadSaved();
  }, [token, loadSaved]);

  function set<K extends keyof AdvancedForm>(key: K, value: AdvancedForm[K]) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  async function search(event: React.FormEvent) {
    event.preventDefault();
    const found = validateAdvanced(form);
    setProblems(found);
    if (found.length > 0) return;
    const filters = toFilters(form);
    setBusy('search');
    setError(null);
    setNotice(null);
    try {
      const page = await api.advancedSearch(token, toQuery(filters));
      setSearched(filters);
      setShown({ title: 'Results', items: page.items, nextCursor: page.nextCursor, more: (cursor) => api.advancedSearch(token, toQuery(filters, cursor)) });
    } catch (err) {
      setError(describeError(err, 'premium'));
    } finally {
      setBusy(null);
    }
  }

  async function saveCurrent() {
    if (!searched || !name.trim()) return;
    setBusy('save');
    setError(null);
    try {
      await api.saveSearch(token, name.trim(), searched);
      setName('');
      setNotice('Search saved.');
      await loadSaved();
    } catch (err) {
      setError(describeError(err, 'premium'));
    } finally {
      setBusy(null);
    }
  }

  async function run(item: SavedSearch, onlyNew: boolean) {
    setBusy(`run-${item.id}`);
    setError(null);
    setNotice(null);
    try {
      const page = await api.runSavedSearch(token, item.id, { onlyNew });
      setShown({
        title: onlyNew ? `New for "${item.name}"` : `"${item.name}"`,
        items: page.items,
        nextCursor: page.nextCursor,
        more: (cursor) => api.runSavedSearch(token, item.id, { onlyNew, cursor }),
      });
      await loadSaved();
    } catch (err) {
      setError(describeError(err, 'premium'));
    } finally {
      setBusy(null);
    }
  }

  async function remove(item: SavedSearch) {
    setBusy(`del-${item.id}`);
    setError(null);
    try {
      await api.deleteSavedSearch(token, item.id);
      setNotice(`"${item.name}" was deleted.`);
      await loadSaved();
    } catch (err) {
      setError(describeError(err, 'premium'));
    } finally {
      setBusy(null);
    }
  }

  async function loadMore() {
    if (!shown?.nextCursor) return;
    setBusy('more');
    try {
      const page = await shown.more(shown.nextCursor);
      setShown({ ...shown, items: mergePage(shown.items, page.items), nextCursor: page.nextCursor });
    } catch (err) {
      setError(describeError(err, 'premium'));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="min-h-screen bg-brand-canvas text-brand-charcoal">
      <main className="mx-auto max-w-3xl space-y-8 px-4 py-8 sm:px-6">
        <Link to="/app" className="inline-flex items-center gap-1.5 text-sm font-semibold text-brand-primary hover:underline">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back
        </Link>
        <h1 className="font-serif text-3xl font-bold">More ways to find someone</h1>
        <div aria-live="polite" className="space-y-2">
          <ErrorNotice error={error} testId="premium-error" />
          {notice ? (
            <p role="status" data-testid="premium-notice" className="text-sm text-brand-muted">
              {notice}
            </p>
          ) : null}
        </div>

        <section aria-labelledby="viewers-heading" className="space-y-3">
          <h2 id="viewers-heading" className="font-serif text-2xl font-bold">
            Who viewed you
          </h2>
          {viewers === null ? (
            <p role="status" className="text-sm text-brand-muted">
              Loading...
            </p>
          ) : viewers.locked ? (
            <div data-testid="viewers-locked" className="rounded-2xl border border-brand-border bg-white p-4 text-sm">
              <p>
                {viewers.count === 0
                  ? `No one has viewed your profile in the last ${viewers.days} days.`
                  : `${viewers.count} ${viewers.count === 1 ? 'person' : 'people'} viewed your profile in the last ${viewers.days} days.`}
              </p>
              <p className="mt-1 text-brand-muted">
                Seeing who they are is part of the Prime plan. <Link to="/billing" className="font-semibold text-brand-primary hover:underline">See Plan</Link>
              </p>
            </div>
          ) : viewers.items.length === 0 ? (
            <p data-testid="viewers-empty" className="text-sm text-brand-muted">
              No one has viewed your profile yet.
            </p>
          ) : (
            <ul className="grid grid-cols-1 gap-6 sm:grid-cols-2" data-testid="viewers-list">
              {viewers.items.map((card) => (
                <ProfileCard key={card.profileRef} card={card} backSearch="" token={token}>
                  <p className="px-1 text-xs text-brand-muted" data-testid="viewer-when">
                    Viewed {viewedAgo(card.viewedAt)}
                  </p>
                </ProfileCard>
              ))}
            </ul>
          )}
        </section>

        <section aria-labelledby="advanced-heading" className="space-y-3">
          <h2 id="advanced-heading" className="font-serif text-2xl font-bold">
            Advanced search
          </h2>
          <form onSubmit={(e) => void search(e)} noValidate className="space-y-3 rounded-2xl border border-brand-border bg-white p-4">
            <div className="grid grid-cols-2 gap-3">
              <label className="space-y-1 text-sm">
                <span className="font-semibold">Age from</span>
                <input className={field} inputMode="numeric" value={form.ageMin} onChange={(e) => set('ageMin', e.target.value)} />
              </label>
              <label className="space-y-1 text-sm">
                <span className="font-semibold">Age to</span>
                <input className={field} inputMode="numeric" value={form.ageMax} onChange={(e) => set('ageMax', e.target.value)} />
              </label>
              <label className="space-y-1 text-sm">
                <span className="font-semibold">Height from (cm)</span>
                <input className={field} inputMode="numeric" value={form.heightMinCm} onChange={(e) => set('heightMinCm', e.target.value)} />
              </label>
              <label className="space-y-1 text-sm">
                <span className="font-semibold">Height to (cm)</span>
                <input className={field} inputMode="numeric" value={form.heightMaxCm} onChange={(e) => set('heightMaxCm', e.target.value)} />
              </label>
            </div>
            <label className="block space-y-1 text-sm">
              <span className="font-semibold">City</span>
              <input className={field} value={form.city} onChange={(e) => set('city', e.target.value)} />
            </label>
            <label className="block space-y-1 text-sm">
              <span className="font-semibold">Education</span>
              <input className={field} value={form.education} onChange={(e) => set('education', e.target.value)} />
            </label>
            <label className="block space-y-1 text-sm">
              <span className="font-semibold">Profession</span>
              <input className={field} value={form.profession} onChange={(e) => set('profession', e.target.value)} />
            </label>
            <label className="block space-y-1 text-sm">
              <span className="font-semibold">Language spoken</span>
              <input className={field} value={form.language} onChange={(e) => set('language', e.target.value)} />
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={form.verifiedOnly} onChange={(e) => set('verifiedOnly', e.target.checked)} />
              Verified profiles only
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={form.withPhoto} onChange={(e) => set('withPhoto', e.target.checked)} />
              Only profiles with a photo
            </label>
            {problems.length > 0 ? (
              <ul role="alert" data-testid="premium-problems" className="space-y-1 text-sm text-red-700">
                {problems.map((problem) => (
                  <li key={problem}>{problem}</li>
                ))}
              </ul>
            ) : null}
            <Button type="submit" disabled={busy !== null}>
              {busy === 'search' ? 'Searching...' : 'Search'}
            </Button>
          </form>

          {searched && Object.keys(searched).length > 0 ? (
            <div className="flex flex-wrap items-end gap-2 rounded-2xl border border-brand-border bg-white p-4" data-testid="save-search">
              <label className="min-w-[10rem] flex-1 space-y-1 text-sm">
                <span className="font-semibold">Save this search as</span>
                <input className={field} maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
              </label>
              <Button variant="outline" onClick={() => void saveCurrent()} disabled={busy !== null || !name.trim()}>
                Save search
              </Button>
            </div>
          ) : null}
        </section>

        <section aria-labelledby="saved-heading" className="space-y-3">
          <h2 id="saved-heading" className="font-serif text-2xl font-bold">
            Saved searches
          </h2>
          {saved === null ? (
            <p role="status" className="text-sm text-brand-muted">
              Loading...
            </p>
          ) : savedLocked ? (
            <p data-testid="saved-locked" className="rounded-2xl border border-brand-border bg-white p-4 text-sm text-brand-muted">
              Saving searches, and being told when new people match them, is part of the Prime plan.{' '}
              <Link to="/billing" className="font-semibold text-brand-primary hover:underline">
                See Plan
              </Link>
            </p>
          ) : saved.length === 0 ? (
            <p data-testid="saved-empty" className="text-sm text-brand-muted">
              No saved searches yet. Search above, then save it to come back to it.
            </p>
          ) : (
            <ul className="space-y-2">
              {saved.map((item) => (
                <li key={item.id} data-testid="saved-row" className="space-y-2 rounded-2xl border border-brand-border bg-white p-4">
                  <p className="font-semibold">{item.name}</p>
                  <p className="text-sm text-brand-muted">{describeFilters(item.filters)}</p>
                  <p data-testid="saved-new" className="text-sm">
                    {item.newCount === 0 ? 'Nothing new since you last looked.' : `${item.newCount}${item.newCountCapped ? '+' : ''} new since you last looked.`}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" onClick={() => void run(item, false)} disabled={busy !== null}>
                      Show matches
                    </Button>
                    {item.newCount > 0 ? (
                      <Button size="sm" variant="outline" onClick={() => void run(item, true)} disabled={busy !== null}>
                        Show only new
                      </Button>
                    ) : null}
                    <Button size="sm" variant="outline" aria-label={`Delete saved search ${item.name}`} onClick={() => void remove(item)} disabled={busy !== null}>
                      Delete
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        {shown ? (
          <section aria-labelledby="results-heading" className="space-y-3" data-testid="premium-results">
            <h2 id="results-heading" className="font-serif text-2xl font-bold">
              {shown.title}
            </h2>
            {shown.items.length === 0 ? (
              <p data-testid="premium-no-results" className="text-sm text-brand-muted">
                No profiles match. Try widening a filter.
              </p>
            ) : (
              <ul className="grid grid-cols-1 gap-6 sm:grid-cols-2">
                {shown.items.map((card) => (
                  <ProfileCard key={card.profileRef} card={card} backSearch="" token={token} />
                ))}
              </ul>
            )}
            {shown.nextCursor ? (
              <Button variant="outline" onClick={() => void loadMore()} disabled={busy !== null}>
                {busy === 'more' ? 'Loading...' : 'Load more'}
              </Button>
            ) : null}
          </section>
        ) : null}
      </main>
    </div>
  );
}
