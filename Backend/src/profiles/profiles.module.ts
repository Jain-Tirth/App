import { Module } from '@nestjs/common';
import { env } from '../config/env';
import { ConsentsModule } from '../consents/consents.module';
import { ConsentsService } from '../consents/consents.service';
import { NotificationsModule } from '../notifications/notifications.module';
import {
  DiscoveryController,
  ProfileDetailController,
} from '../discovery/discovery.controller';
import { EntitlementsModule } from '../entitlements/entitlements.module';
import { PremiumDiscoveryController } from '../discovery/premium-discovery.controller';
import { PREMIUM_CLOCK, PremiumDiscoveryService } from '../discovery/premium-discovery.service';
import { DiscoveryService } from '../discovery/discovery.service';
import {
  DISCOVERY_AGE_MINIMUMS,
  DISCOVERY_DAILY_COUNT,
  DISCOVERY_REPOSITORY,
} from '../discovery/discovery.types';
import { PostgresDiscoveryRepository } from '../discovery/postgres-discovery.repository';
import {
  ApprovedProfileGuard,
  EditableProfileGuard,
} from './profile-status.guards';
import {
  PROFILE_STATUS_READER,
  PROFILE_SUBMISSION_REPOSITORY,
} from './profile-submission.repository';
import {
  ProfileSubmissionService,
  SUBMISSION_AGE_MINIMUMS,
  SUBMISSION_CLOCK,
  SUBMISSION_CONSENT_GATE,
} from './profile-submission.service';
import { PostgresProfileReminderRepository } from './postgres-profile-reminder.repository';
import { PostgresProfileSubmissionRepository } from './postgres-profile-submission.repository';
import {
  PROFILE_REMINDER_CONFIG,
  PROFILE_REMINDER_REPOSITORY,
  ProfileReminderService,
} from './profile-reminder.service';
import { ProfilesController } from './profiles.controller';
import { ProfilesService } from './profiles.service';

@Module({
  imports: [ConsentsModule, NotificationsModule, EntitlementsModule],
  // ProfileDetailController owns `/profiles/:profileRef`, so it must come after
  // ProfilesController, whose literal routes (`me`, `matches`) match first.
  controllers: [ProfilesController, DiscoveryController, PremiumDiscoveryController, ProfileDetailController],
  // Read-only ports other modules (interests) build on.
  exports: [PROFILE_STATUS_READER, DISCOVERY_REPOSITORY],
  providers: [
    DiscoveryService,
    PremiumDiscoveryService,
    { provide: PREMIUM_CLOCK, useValue: () => new Date() },
    PostgresDiscoveryRepository,
    { provide: DISCOVERY_REPOSITORY, useExisting: PostgresDiscoveryRepository },
    { provide: DISCOVERY_AGE_MINIMUMS, useFactory: () => env.ageMinimums },
    { provide: DISCOVERY_DAILY_COUNT, useFactory: () => env.dailyRecommendations },
    ProfilesService,
    ProfileSubmissionService,
    ApprovedProfileGuard,
    EditableProfileGuard,
    PostgresProfileSubmissionRepository,
    {
      provide: PROFILE_SUBMISSION_REPOSITORY,
      useExisting: PostgresProfileSubmissionRepository,
    },
    {
      provide: PROFILE_STATUS_READER,
      useExisting: PostgresProfileSubmissionRepository,
    },
    { provide: SUBMISSION_CONSENT_GATE, useExisting: ConsentsService },
    { provide: SUBMISSION_CLOCK, useValue: () => new Date() },
    { provide: SUBMISSION_AGE_MINIMUMS, useFactory: () => env.ageMinimums },
    ProfileReminderService,
    PostgresProfileReminderRepository,
    { provide: PROFILE_REMINDER_REPOSITORY, useExisting: PostgresProfileReminderRepository },
    {
      provide: PROFILE_REMINDER_CONFIG,
      useFactory: () => ({ ...env.profileReminder, appPublicUrl: env.mail.appPublicUrl }),
    },
  ],
})
export class ProfilesModule {}
