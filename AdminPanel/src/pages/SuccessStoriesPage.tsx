import { useCallback, useEffect, useState } from 'react';
import { opsApi } from '../api';
import { AdminPageShell, Section, labelClass, selectClass, when } from '../components/AdminPageShell';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { Button } from '../components/ui/button';
import { Textarea } from '../components/ui/textarea';
import { useAdminAction } from '../lib/useAdminAction';
import { STORY_STATUSES, type AdminSuccessStory, type StoryStatus } from '../opsTypes';

const STATUS_LABEL: Record<StoryStatus, string> = {
  pendingReview: 'Waiting for review',
  published: 'Published',
  rejected: 'Rejected',
  awaitingPartner: 'Waiting for partner consent',
  declined: 'Partner declined',
  withdrawn: 'Withdrawn',
};

/** Success stories: both partners have agreed before a story reaches this queue; approving publishes first names only. */
export function SuccessStoriesPage({ token }: { token: string }) {
  const { busy, error, notice, run } = useAdminAction();
  const [status, setStatus] = useState<StoryStatus>('pendingReview');
  const [items, setItems] = useState<AdminSuccessStory[] | null>(null);
  const [rejecting, setRejecting] = useState<AdminSuccessStory | null>(null);
  const [reason, setReason] = useState('');

  const load = useCallback(async () => {
    const result = await run(() => opsApi.successStories(token, status));
    if (result.ok) setItems(result.value.items);
  }, [run, token, status]);

  useEffect(() => {
    void load();
  }, [load]);

  async function approve(story: AdminSuccessStory) {
    const result = await run(() => opsApi.approveStory(token, story.id), `Published the story of ${story.displayNames}.`);
    if (result.ok) setItems((current) => current?.filter((s) => s.id !== story.id) ?? null);
  }

  async function reject() {
    if (!rejecting) return;
    const story = rejecting;
    const result = await run(() => opsApi.rejectStory(token, story.id, reason.trim()), 'Story rejected. The members can see the reason.');
    setRejecting(null);
    setReason('');
    if (result.ok) setItems((current) => current?.filter((s) => s.id !== story.id) ?? null);
  }

  return (
    <AdminPageShell
      title="Success stories"
      intro="Both partners agreed before a story reaches review. Approving publishes it on the public page with first names only; either partner can withdraw it at any time."
      error={error}
      notice={notice}
      testId="stories"
    >
      <Section title="Stories" testId="stories-queue">
        <label className={labelClass}>
          <span>Show</span>
          <select className={selectClass} value={status} data-testid="stories-status" onChange={(e) => setStatus(e.target.value as StoryStatus)}>
            {STORY_STATUSES.map((s) => (
              <option key={s} value={s}>
                {STATUS_LABEL[s]}
              </option>
            ))}
          </select>
        </label>
        {items === null ? (
          <p className="text-sm text-neutral-400">Loading...</p>
        ) : items.length === 0 ? (
          <p className="text-sm text-neutral-400" data-testid="stories-empty">
            Nothing here.
          </p>
        ) : (
          <ul className="space-y-3">
            {items.map((story) => (
              <li key={story.id} className="space-y-2 rounded-md border border-neutral-800 p-4" data-testid="stories-row">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <strong>{story.displayNames}</strong>
                  <span className="text-xs text-neutral-400">Submitted {when(story.createdAt)}</span>
                </div>
                <p className="whitespace-pre-line text-sm text-neutral-200">{story.story}</p>
                <p className="text-xs text-neutral-400">
                  {[story.weddingMonth, story.city].filter(Boolean).join(' · ') || 'No date or city'} · Profiles {story.submitterProfileRef ?? '-'} and{' '}
                  {story.partnerProfileRef ?? '-'}
                </p>
                {story.rejectReason ? <p className="text-xs text-neutral-400">Reason: {story.rejectReason}</p> : null}
                {story.status === 'pendingReview' ? (
                  <div className="flex gap-2">
                    <Button size="sm" disabled={busy} data-testid="stories-approve" onClick={() => void approve(story)}>
                      Approve and publish
                    </Button>
                    <Button size="sm" variant="outline" disabled={busy} data-testid="stories-reject" onClick={() => setRejecting(story)}>
                      Reject
                    </Button>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </Section>
      {rejecting ? (
        <ConfirmDialog
          title={`Reject the story of ${rejecting.displayNames}?`}
          confirmLabel="Reject"
          busyLabel="Rejecting..."
          busy={busy}
          confirmDisabled={reason.trim().length < 5}
          onConfirm={() => void reject()}
          onClose={() => {
            setRejecting(null);
            setReason('');
          }}
          testId="stories-reject-dialog"
        >
          <label className={labelClass}>
            <span>Reason the members will see (at least 5 characters)</span>
            <Textarea value={reason} maxLength={300} data-testid="stories-reject-reason" onChange={(e) => setReason(e.target.value)} />
          </label>
        </ConfirmDialog>
      ) : null}
    </AdminPageShell>
  );
}
