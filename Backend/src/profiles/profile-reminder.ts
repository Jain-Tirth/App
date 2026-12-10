/** Plain words for a missing-item name from the submission checklist. */
export function reminderItemLabel(item: string): string {
  switch (item) {
    case 'step-1':
      return 'Personal details (step 1)';
    case 'step-2':
      return 'Religion and community (step 2)';
    case 'step-3':
      return 'Location (step 3)';
    case 'step-4':
      return 'Education and career (step 4)';
    case 'step-5':
      return 'Family and about you (step 5)';
    case 'ageGate':
      return 'A date of birth that meets the minimum age';
    case 'consent':
      return 'Accepting the latest terms and privacy policy';
    case 'kycPhoto':
      return 'Your photo';
    case 'kycId':
      return 'Your government ID document';
    default:
      return 'One more required item';
  }
}

export interface ReminderEmail {
  subject: string;
  text: string;
}

/** The reminder for one member. An empty `missing` list means only the submit step is left. */
export function buildReminderEmail(input: {
  firstName: string;
  missing: readonly string[];
  loginUrl: string;
}): ReminderEmail {
  const greeting = `Hello ${input.firstName},`;

  if (input.missing.length === 0) {
    return {
      subject: 'Your Dhobi Matrimony profile is ready to submit',
      text:
        `${greeting}\n\nEverything is filled in. Submit your profile for review so you can start seeing matches.\n\n` +
        `Sign in: ${input.loginUrl}\n`,
    };
  }

  const list = input.missing.map((item) => `- ${reminderItemLabel(item)}`).join('\n');

  return {
    subject: 'Finish your Dhobi Matrimony profile',
    text:
      `${greeting}\n\nYour profile is not complete yet, so it cannot be reviewed and you cannot see matches. Still to do:\n\n` +
      `${list}\n\nSign in to finish: ${input.loginUrl}\n`,
  };
}
