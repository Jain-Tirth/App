import { Inject, Injectable, Logger } from '@nestjs/common';
import { MAIL_SENDER, MailDeliveryError, type MailSender } from '../mail/mail.types';
import { buildReminderEmail } from './profile-reminder';
import { ProfileSubmissionService, SUBMISSION_CLOCK } from './profile-submission.service';

export const PROFILE_REMINDER_REPOSITORY = Symbol('PROFILE_REMINDER_REPOSITORY');
export const PROFILE_REMINDER_CONFIG = Symbol('PROFILE_REMINDER_CONFIG');

export interface ReminderCandidate {
  userId: string;
  email: string;
  firstName: string;
}

export interface ProfileReminderConfig {
  /** Days after registration before the first reminder. */
  afterDays: number;
  /** Minimum days between two reminders to the same member. */
  everyDays: number;
  /** Reminders a member receives at most. */
  maxCount: number;
  /** Public UserWeb URL; the email links to `<url>/login`. */
  appPublicUrl: string;
}

export interface ProfileReminderRepository {
  /** Draft and needsChanges members who are due a reminder, oldest first. */
  findDue(now: Date, config: ProfileReminderConfig, limit: number): Promise<ReminderCandidate[]>;
  markSent(userId: string, now: Date): Promise<void>;
}

export interface ProfileReminderResult {
  sent: number;
  failed: number;
}

/** Members are processed in batches of this size per run. */
export const PROFILE_REMINDER_BATCH = 500;

/**
 * Emails members whose profile is still incomplete. Run it from a scheduler,
 * for example once a day: `npm run profile:remind`.
 */
@Injectable()
export class ProfileReminderService {
  private readonly logger = new Logger(ProfileReminderService.name);

  constructor(
    @Inject(PROFILE_REMINDER_REPOSITORY) private readonly repository: ProfileReminderRepository,
    @Inject(PROFILE_REMINDER_CONFIG) private readonly config: ProfileReminderConfig,
    @Inject(MAIL_SENDER) private readonly mail: MailSender,
    @Inject(SUBMISSION_CLOCK) private readonly clock: () => Date,
    private readonly submission: ProfileSubmissionService,
  ) {}

  async run(): Promise<ProfileReminderResult> {
    const now = this.clock();
    const due = await this.repository.findDue(now, this.config, PROFILE_REMINDER_BATCH);
    const result: ProfileReminderResult = { sent: 0, failed: 0 };
    const loginUrl = `${this.config.appPublicUrl.replace(/\/+$/, '')}/login`;

    for (const candidate of due) {
      const { missing } = await this.submission.checklist(candidate.userId);
      const email = buildReminderEmail({ firstName: candidate.firstName, missing, loginUrl });

      try {
        await this.mail.send({ to: candidate.email, ...email });
      } catch (error) {
        // One member's failed delivery must not stop the batch; it is retried on the next run.
        if (error instanceof MailDeliveryError) {
          this.logger.warn(`Reminder not delivered to member ${candidate.userId}: ${error.message}`);
          result.failed += 1;
          continue;
        }
        throw error;
      }

      await this.repository.markSent(candidate.userId, now);
      result.sent += 1;
    }

    return result;
  }
}
