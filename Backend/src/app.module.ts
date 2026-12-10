import { Module } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import { AccountModule } from './account/account.module';
import { AdminModule } from './admin/admin.module';
import { AuthModule } from './auth/auth.module';
import { ChatModule } from './chat/chat.module';
import { ApiExceptionFilter } from './common/api-exception.filter';
import { RequestIdInterceptor } from './common/request-id.interceptor';
import { ConsentsModule } from './consents/consents.module';
import { DatabaseModule } from './database/database.module';
import { EntitlementsModule } from './entitlements/entitlements.module';
import { InterestsModule } from './interests/interests.module';
import { KycModule } from './kyc/kyc.module';
import { MailModule } from './mail/mail.module';
import { NotificationsModule } from './notifications/notifications.module';
import { PasswordResetModule } from './password-reset/password-reset.module';
import { ProfilesModule } from './profiles/profiles.module';
import { BiodataModule } from './biodata/biodata.module';
import { OperationsModule } from './operations/operations.module';
import { ModerationModule } from './moderation/moderation.module';
import { HoroscopeModule } from './horoscope/horoscope.module';
import { ReferralsModule } from './referrals/referrals.module';
import { SuccessStoriesModule } from './success-stories/success-stories.module';
import { OwnershipModule } from './ownership/ownership.module';
import { ExperimentsModule } from './experiments/experiments.module';
import { EliteModule } from './elite/elite.module';
import { VideoModule } from './video/video.module';
import { PaymentsModule } from './payments/payments.module';
import { DevicesModule } from './devices/devices.module';
import { PushModule } from './push/push.module';
import { RealtimeModule } from './realtime/realtime.module';
import { SecurityModule } from './security/security.module';
import { ShortlistsModule } from './shortlists/shortlists.module';
import { SmsModule } from './sms/sms.module';

@Module({
  imports: [
    AccountModule,
    AdminModule,
    AuthModule,
    ChatModule,
    ConsentsModule,
    DatabaseModule,
    EntitlementsModule,
    InterestsModule,
    KycModule,
    MailModule,
    NotificationsModule,
    OperationsModule,
    ModerationModule,
    HoroscopeModule,
    ReferralsModule,
    SuccessStoriesModule,
    OwnershipModule,
    ExperimentsModule,
    EliteModule,
    VideoModule,
    PasswordResetModule,
    ProfilesModule,
    PushModule,
    DevicesModule,
    PaymentsModule,
    BiodataModule,
    RealtimeModule,
    SecurityModule,
    ShortlistsModule,
    SmsModule,
  ],
  providers: [
    {
      provide: APP_FILTER,
      useClass: ApiExceptionFilter,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: RequestIdInterceptor,
    },
  ],
})
export class AppModule { }
