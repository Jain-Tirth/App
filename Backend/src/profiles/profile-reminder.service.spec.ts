import { MailDeliveryError, type MailMessage, type MailSender } from '../mail/mail.types';
import { buildReminderEmail, reminderItemLabel } from './profile-reminder';
import {
  ProfileReminderService,
  type ProfileReminderConfig,
  type ProfileReminderRepository,
  type ReminderCandidate,
} from './profile-reminder.service';
import type { ProfileSubmissionService } from './profile-submission.service';

const CONFIG: ProfileReminderConfig = {
  afterDays: 2,
  everyDays: 7,
  maxCount: 3,
  appPublicUrl: 'https://app.example.com/',
};
const NOW = new Date('2026-12-06T08:00:00.000Z');

function harness(
  candidates: ReminderCandidate[],
  missingByUser: Record<string, string[]>,
  send: (message: MailMessage) => Promise<void> = async () => undefined,
) {
  const sent: MailMessage[] = [];
  const marked: string[] = [];
  const repository: ProfileReminderRepository = {
    findDue: jest.fn(async () => candidates),
    markSent: jest.fn(async (userId: string) => {
      marked.push(userId);
    }),
  };
  const mail: MailSender = {
    send: async (message) => {
      await send(message);
      sent.push(message);
    },
  };
  const submission = {
    checklist: jest.fn(async (userId: string) => ({
      status: 'draft',
      missing: missingByUser[userId] ?? [],
    })),
  } as unknown as ProfileSubmissionService;
  const service = new ProfileReminderService(repository, CONFIG, mail, () => NOW, submission);

  return { service, repository, sent, marked };
}

describe('buildReminderEmail', () => {
  it('lists each missing item in plain words with the sign-in link', () => {
    const email = buildReminderEmail({
      firstName: 'Asha',
      missing: ['step-3', 'kycId'],
      loginUrl: 'https://app.example.com/login',
    });

    expect(email.subject).toBe('Finish your Dhobi Matrimony profile');
    expect(email.text).toContain('Hello Asha,');
    expect(email.text).toContain('- Location (step 3)');
    expect(email.text).toContain('- Your government ID document');
    expect(email.text).toContain('https://app.example.com/login');
  });

  it('asks a complete draft to submit', () => {
    const email = buildReminderEmail({ firstName: 'Asha', missing: [], loginUrl: 'u' });

    expect(email.subject).toBe('Your Dhobi Matrimony profile is ready to submit');
  });

  it('has a label for every item name the checklist produces', () => {
    for (const item of ['step-1', 'step-2', 'step-3', 'step-4', 'step-5', 'ageGate', 'consent', 'kycPhoto', 'kycId']) {
      expect(reminderItemLabel(item)).not.toBe('One more required item');
    }
  });
});

describe('ProfileReminderService.run', () => {
  const asha = { userId: 'u1', email: 'asha@example.com', firstName: 'Asha' };
  const ravi = { userId: 'u2', email: 'ravi@example.com', firstName: 'Ravi' };

  it('emails every due member and records each send', async () => {
    const { service, sent, marked, repository } = harness([asha, ravi], {
      u1: ['step-2'],
      u2: [],
    });

    const result = await service.run();

    expect(result).toEqual({ sent: 2, failed: 0 });
    expect(sent.map((message) => message.to)).toEqual(['asha@example.com', 'ravi@example.com']);
    expect(sent[0].text).toContain('https://app.example.com/login');
    expect(marked).toEqual(['u1', 'u2']);
    expect(repository.findDue).toHaveBeenCalledWith(NOW, CONFIG, 500);
  });

  it('counts a failed delivery, does not record it, and carries on', async () => {
    const { service, marked } = harness([asha, ravi], {}, async (message) => {
      if (message.to === 'asha@example.com') {
        throw new MailDeliveryError('Resend refused the message with status 422', 422);
      }
    });

    const result = await service.run();

    expect(result).toEqual({ sent: 1, failed: 1 });
    expect(marked).toEqual(['u2']);
  });

  it('stops on an unexpected error', async () => {
    const { service } = harness([asha], {}, async () => {
      throw new TypeError('bug');
    });

    await expect(service.run()).rejects.toBeInstanceOf(TypeError);
  });
});
