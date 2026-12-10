import { dateOfBirthHint } from './age';
import type { Gender } from '../types';

export const WIZARD_TOTAL_STEPS = 5;

export interface WizardValues {
  step1: { gender: Gender; dateOfBirth: string; heightCm: number; weightKg: number };
  step3: { state: string; city: string };
  step4: { education: string };
  step5: { aboutMyself: string };
}

/**
 * Why the current step cannot be saved yet, or null when it passes every
 * client-side check. The Save button stays disabled while this is non-null.
 * The server re-checks everything; this only stops requests that would fail.
 */
export function stepProblem(step: number, values: WizardValues): string | null {
  if (step === 1) {
    const { gender, dateOfBirth, heightCm, weightKg } = values.step1;
    if (!dateOfBirth) return 'Enter your date of birth.';
    const ageProblem = dateOfBirthHint(gender, dateOfBirth);
    if (ageProblem) return ageProblem;
    if (!Number.isFinite(heightCm) || heightCm < 120 || heightCm > 230) {
      return 'Enter a height between 120 and 230 cm.';
    }
    if (weightKg && (weightKg < 30 || weightKg > 180)) {
      return 'Enter a weight between 30 and 180 kg, or leave it empty.';
    }
    return null;
  }
  if (step === 3) {
    if (!values.step3.state.trim() || !values.step3.city.trim()) return 'Enter your state and city.';
    return null;
  }
  if (step === 4) {
    if (!values.step4.education.trim()) return 'Enter your highest qualification.';
    return null;
  }
  if (step === 5) {
    if (!values.step5.aboutMyself.trim()) return 'Share a few lines about yourself.';
    return null;
  }
  return null;
}

/**
 * Progress shown above the wizard: only steps already saved count, so moving
 * to a new step does not advance the bar until that step is saved too.
 */
export function wizardProgress(completedSteps: number | undefined): number {
  const done = Math.min(Math.max(completedSteps ?? 0, 0), WIZARD_TOTAL_STEPS);
  return Math.round((done / WIZARD_TOTAL_STEPS) * 100);
}

export interface SignupValues {
  fullName: string;
  email: string;
  password: string;
  mobileNumber: string;
}

/** Same limits the API validates; Create account stays disabled until they all pass. */
export function signupReady(values: SignupValues): boolean {
  return (
    values.fullName.trim().length >= 2 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.email.trim()) &&
    values.password.length >= 8 &&
    values.password.length <= 20 &&
    /^\d{10}$/.test(values.mobileNumber)
  );
}
