import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { signupReady, stepProblem, wizardProgress, type WizardValues } from './wizard';

function values(overrides: Partial<WizardValues['step1']> = {}): WizardValues {
  return {
    step1: { gender: 'male', dateOfBirth: '1995-05-05', heightCm: 170, weightKg: 65, ...overrides },
    step3: { state: 'Gujarat', city: 'Surat' },
    step4: { education: 'B.Com' },
    step5: { aboutMyself: 'Hello' },
  };
}

describe('stepProblem', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-06T08:00:00Z'));
  });
  afterEach(() => vi.useRealTimers());

  it('passes a complete, valid step 1', () => {
    expect(stepProblem(1, values())).toBeNull();
  });

  it('blocks step 1 without a date of birth', () => {
    expect(stepProblem(1, values({ dateOfBirth: '' }))).toBe('Enter your date of birth.');
  });

  it('blocks a man under 21 and a woman under 18 (age gate)', () => {
    expect(stepProblem(1, values({ dateOfBirth: '2006-01-01' }))).not.toBeNull();
    expect(stepProblem(1, values({ gender: 'female', dateOfBirth: '2006-01-01' }))).toBeNull();
    expect(stepProblem(1, values({ gender: 'female', dateOfBirth: '2010-01-01' }))).not.toBeNull();
  });

  it('blocks a future date of birth', () => {
    expect(stepProblem(1, values({ dateOfBirth: '2030-01-01' }))).not.toBeNull();
  });

  it('blocks a height or weight out of range, but allows an empty weight', () => {
    expect(stepProblem(1, values({ heightCm: 0 }))).toBe('Enter a height between 120 and 230 cm.');
    expect(stepProblem(1, values({ weightKg: 250 }))).not.toBeNull();
    expect(stepProblem(1, values({ weightKg: 0 }))).toBeNull();
  });

  it('requires state and city, qualification, and about-me on their steps', () => {
    const v = values();
    expect(stepProblem(3, { ...v, step3: { state: 'Gujarat', city: ' ' } })).toBe(
      'Enter your state and city.',
    );
    expect(stepProblem(4, { ...v, step4: { education: '' } })).toBe(
      'Enter your highest qualification.',
    );
    expect(stepProblem(5, { ...v, step5: { aboutMyself: '' } })).toBe(
      'Share a few lines about yourself.',
    );
    expect(stepProblem(2, v)).toBeNull();
  });
});

describe('wizardProgress', () => {
  it('counts saved steps only', () => {
    expect(wizardProgress(0)).toBe(0);
    expect(wizardProgress(undefined)).toBe(0);
    expect(wizardProgress(1)).toBe(20);
    expect(wizardProgress(5)).toBe(100);
    expect(wizardProgress(9)).toBe(100);
  });
});

describe('signupReady', () => {
  const ok = { fullName: 'Asha Patel', email: 'asha@example.com', password: 'secret123', mobileNumber: '9876543210' };

  it('accepts a complete form', () => {
    expect(signupReady(ok)).toBe(true);
  });

  it.each([
    ['short name', { fullName: 'A' }],
    ['bad email', { email: 'asha@' }],
    ['short password', { password: 'short' }],
    ['long password', { password: 'x'.repeat(21) }],
    ['9-digit mobile', { mobileNumber: '987654321' }],
  ])('rejects a %s', (_label, change) => {
    expect(signupReady({ ...ok, ...change })).toBe(false);
  });
});
