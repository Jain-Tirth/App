import { describe, expect, it } from 'vitest';
import { storyActions, storyFormProblem, storyStatusLabel, weddingMonthLabel } from './successStories';

describe('success story helpers', () => {
  it('only the partner answers a waiting story; either partner withdraws a live one', () => {
    expect(storyActions({ status: 'awaitingPartner', isSubmitter: false })).toEqual(['consent', 'decline', 'withdraw']);
    expect(storyActions({ status: 'awaitingPartner', isSubmitter: true })).toEqual(['withdraw']);
    expect(storyActions({ status: 'published', isSubmitter: false })).toEqual(['withdraw']);
    expect(storyActions({ status: 'rejected', isSubmitter: true })).toEqual([]);
    expect(storyActions({ status: 'withdrawn', isSubmitter: true })).toEqual([]);
  });

  it('labels the waiting state from each side', () => {
    expect(storyStatusLabel({ status: 'awaitingPartner', isSubmitter: true })).toMatch(/partner/);
    expect(storyStatusLabel({ status: 'awaitingPartner', isSubmitter: false })).toBe('Waiting for you to agree');
    expect(storyStatusLabel({ status: 'published', isSubmitter: false })).toBe('Published');
  });

  it('formats the wedding month', () => {
    expect(weddingMonthLabel('2026-11')).toBe('November 2026');
    expect(weddingMonthLabel(null)).toBeNull();
    expect(weddingMonthLabel('soon')).toBe('soon');
  });

  it('checks the form like the server', () => {
    const ok = { partnerProfileRef: 'a'.repeat(32), displayNames: 'Riya & Amit', story: 'x'.repeat(30) };
    expect(storyFormProblem(ok)).toBeNull();
    expect(storyFormProblem({ ...ok, partnerProfileRef: ' ' })).toMatch(/profile ID/);
    expect(storyFormProblem({ ...ok, displayNames: 'R' })).toMatch(/first names/);
    expect(storyFormProblem({ ...ok, story: 'short' })).toMatch(/at least 30/);
    expect(storyFormProblem({ ...ok, story: 'x'.repeat(2001) })).toMatch(/under 2000/);
  });
});
