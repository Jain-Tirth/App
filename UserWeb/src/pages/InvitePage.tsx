import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { api } from '../api';
import { ErrorNotice } from '../components/ErrorNotice';
import { Button } from '../components/ui/button';
import { describeError, type FriendlyError } from '../errors/messages';
import { inviteMessage } from '../lib/referrals';
import type { MyReferrals } from '../types';

/** The member's invite link and how their invitations are doing. */
export function InvitePage({ token }: { token: string }) {
  const [referrals, setReferrals] = useState<MyReferrals | null>(null);
  const [error, setError] = useState<FriendlyError | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    api.myReferrals(token).then(setReferrals, (err) => setError(describeError(err, 'generic')));
  }, [token]);

  async function copy() {
    if (!referrals) return;
    try {
      await navigator.clipboard.writeText(referrals.link);
      setNotice('Link copied.');
    } catch {
      setNotice('Copy did not work here. Please select the link and copy it.');
    }
  }

  async function share() {
    if (!referrals) return;
    const text = inviteMessage(referrals.link);
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ text });
        return;
      } catch {
        // Closed by the member: nothing to do.
        return;
      }
    }
    window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank', 'noopener,noreferrer');
  }

  return (
    <div className="min-h-screen bg-brand-canvas text-brand-charcoal">
      <main className="mx-auto max-w-3xl space-y-5 px-4 py-8 sm:px-6">
        <Link to="/app" className="inline-flex items-center gap-1.5 text-sm font-semibold text-brand-primary hover:underline">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back
        </Link>
        <h1 className="font-serif text-3xl font-bold">Invite friends and family</h1>
        <p className="text-sm text-brand-muted">
          Share your link with families looking for a match in our community. Every new member is verified before they can see profiles.
        </p>
        <ErrorNotice error={error} testId="invite-error" />
        {referrals ? (
          <>
            <section className="space-y-3 rounded-2xl border border-brand-border bg-white p-5" aria-labelledby="invite-link-heading">
              <h2 id="invite-link-heading" className="font-semibold">
                Your invite link
              </h2>
              <p className="text-sm">
                Code: <strong data-testid="invite-code">{referrals.code}</strong>
              </p>
              <p className="rounded-lg bg-brand-canvas px-3 py-2 text-sm [overflow-wrap:anywhere]" data-testid="invite-link">
                {referrals.link}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button type="button" data-testid="invite-share" onClick={() => void share()}>
                  Share
                </Button>
                <Button type="button" variant="outline" data-testid="invite-copy" onClick={() => void copy()}>
                  Copy link
                </Button>
              </div>
              {notice ? (
                <p role="status" className="text-sm text-brand-muted" data-testid="invite-notice">
                  {notice}
                </p>
              ) : null}
            </section>
            <section className="rounded-2xl border border-brand-border bg-white p-5" aria-labelledby="invite-stats-heading">
              <h2 id="invite-stats-heading" className="mb-3 font-semibold">
                Your invitations
              </h2>
              <dl className="grid grid-cols-3 gap-3 text-center" data-testid="invite-stats">
                <div>
                  <dt className="text-xs text-brand-muted">Link opened</dt>
                  <dd className="text-2xl font-bold" data-testid="invite-visits">
                    {referrals.visits}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-brand-muted">Joined</dt>
                  <dd className="text-2xl font-bold" data-testid="invite-joined">
                    {referrals.joined}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-brand-muted">Verified</dt>
                  <dd className="text-2xl font-bold" data-testid="invite-approved">
                    {referrals.approved}
                  </dd>
                </div>
              </dl>
            </section>
          </>
        ) : !error ? (
          <p role="status" className="text-sm text-brand-muted">
            Loading...
          </p>
        ) : null}
      </main>
    </div>
  );
}
