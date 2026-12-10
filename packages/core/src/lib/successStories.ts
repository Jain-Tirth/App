import type { MySuccessStory, SuccessStoryStatus } from '../types';

export const STORY_MIN = 30;
export const STORY_MAX = 2000;

const LABELS: Record<SuccessStoryStatus, string> = {
  awaitingPartner: 'Waiting for your partner to agree',
  pendingReview: 'Being reviewed by our team',
  published: 'Published',
  rejected: 'Not published',
  declined: 'Your partner chose not to share',
  withdrawn: 'Withdrawn',
};

/** What the member reads for a story's state; the partner sees their own wording while it waits for them. */
export function storyStatusLabel(story: Pick<MySuccessStory, 'status' | 'isSubmitter'>): string {
  if (story.status === 'awaitingPartner' && !story.isSubmitter) return 'Waiting for you to agree';
  return LABELS[story.status];
}

export type StoryAction = 'consent' | 'decline' | 'withdraw';

/** Actions the server will accept for this member: only the partner answers; either partner withdraws a live story. */
export function storyActions(story: Pick<MySuccessStory, 'status' | 'isSubmitter'>): StoryAction[] {
  const actions: StoryAction[] = [];
  if (story.status === 'awaitingPartner' && !story.isSubmitter) actions.push('consent', 'decline');
  if (story.status === 'awaitingPartner' || story.status === 'pendingReview' || story.status === 'published') actions.push('withdraw');
  return actions;
}

/** "2026-11" -> "November 2026"; anything else is returned untouched. */
export function weddingMonthLabel(month: string | null): string | null {
  if (!month) return null;
  const match = /^(\d{4})-(\d{2})$/.exec(month);
  if (!match) return month;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, 1));
  return date.toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

/** Client-side form check that mirrors the server's length rules; contact details are left to the server. */
export function storyFormProblem(form: { partnerProfileRef: string; displayNames: string; story: string }): string | null {
  if (!form.partnerProfileRef.trim()) return 'Enter your partner’s profile ID.';
  if (form.displayNames.trim().length < 3) return 'Enter your first names, for example “Riya & Amit”.';
  const length = form.story.trim().length;
  if (length < STORY_MIN) return `Please write at least ${STORY_MIN} characters.`;
  if (length > STORY_MAX) return `Please keep it under ${STORY_MAX} characters.`;
  return null;
}
