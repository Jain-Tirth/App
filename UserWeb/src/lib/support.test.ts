import { describe, expect, it } from 'vitest';
import { categoryLabel, statusText } from './support';

describe('support wording', () => {
  it('says what happens next for every status', () => {
    expect(statusText('open')).toBe('Waiting for our team');
    expect(statusText('pending')).toBe('We replied. Waiting for you');
    expect(statusText('resolved')).toBe('Resolved');
    expect(statusText('closed')).toBe('Closed');
  });

  it('names categories in plain words', () => {
    expect(categoryLabel('payment')).toBe('Payment or plan');
    expect(categoryLabel('safety')).toBe('Safety or a member');
  });
});
