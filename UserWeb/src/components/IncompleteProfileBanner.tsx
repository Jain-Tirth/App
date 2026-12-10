import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { missingItemLabel, missingItemTarget } from '../lib/profileStatus';
import type { ProfileChecklist } from '../types';

interface IncompleteProfileBannerProps {
  token: string;
  /** Changes whenever the profile is saved, so the list is fetched again. */
  refreshKey: string;
}

/**
 * Reminder for a draft or needsChanges member: what is still missing before
 * the profile can be submitted, each with a link to where it is fixed. Hidden
 * when the checklist cannot be loaded; the pages below still work without it.
 */
export function IncompleteProfileBanner({ token, refreshKey }: IncompleteProfileBannerProps) {
  const [checklist, setChecklist] = useState<ProfileChecklist | null>(null);

  useEffect(() => {
    let active = true;
    api.getChecklist(token).then(
      (result) => {
        if (active) setChecklist(result);
      },
      () => {
        // The banner is a reminder only: on failure it stays hidden rather than blocking the page.
        if (active) setChecklist(null);
      },
    );
    return () => {
      active = false;
    };
  }, [token, refreshKey]);

  if (!checklist || (checklist.status !== 'draft' && checklist.status !== 'needsChanges')) {
    return null;
  }

  if (checklist.missing.length === 0) {
    return (
      <div
        role="status"
        data-testid="incomplete-banner-ready"
        className="border-b border-emerald-200 bg-emerald-50 px-4 py-3 text-center text-sm text-emerald-800"
      >
        Your profile is complete.{' '}
        <Link to="/kyc" className="font-semibold underline">
          Submit it for review
        </Link>{' '}
        to start seeing matches.
      </div>
    );
  }

  return (
    <div
      role="status"
      data-testid="incomplete-banner"
      className="border-b border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"
    >
      <div className="mx-auto max-w-4xl">
        <p className="font-semibold">Your profile is not complete yet. Finish these to submit it for review:</p>
        <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
          {checklist.missing.map((item) => (
            <li key={item}>
              <Link
                to={missingItemTarget(item)}
                data-testid={`incomplete-item-${item}`}
                className="underline"
              >
                {missingItemLabel(item)}
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
