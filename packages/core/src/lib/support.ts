import type { TicketCategory, TicketStatus } from '../types';

export const CATEGORY_CHOICES: { value: TicketCategory; label: string }[] = [
  { value: 'account', label: 'My account or signing in' },
  { value: 'payment', label: 'Payment or plan' },
  { value: 'profile', label: 'My profile' },
  { value: 'safety', label: 'Safety or a member' },
  { value: 'technical', label: 'Something is not working' },
  { value: 'other', label: 'Something else' },
];

/** What a member should expect next, in plain words. */
export function statusText(status: TicketStatus): string {
  switch (status) {
    case 'open':
      return 'Waiting for our team';
    case 'pending':
      return 'We replied. Waiting for you';
    case 'resolved':
      return 'Resolved';
    case 'closed':
      return 'Closed';
  }
}

export function categoryLabel(category: TicketCategory): string {
  return CATEGORY_CHOICES.find((choice) => choice.value === category)?.label ?? 'Something else';
}
