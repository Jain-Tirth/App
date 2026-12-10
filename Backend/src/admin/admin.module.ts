import { NotificationsModule } from '../notifications/notifications.module';
import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { env } from '../config/env';
import { StorageModule } from '../storage/storage.module';
import { AdminController } from './admin.controller';
import { AdminJwtStrategy } from './admin-jwt.strategy';
import { AdminService } from './admin.service';
import { PostgresReviewRepository } from './review/postgres-review.repository';
import { REVIEW_CLOCK, REVIEW_REPOSITORY } from './review/review.repository';
import { SecurityMonitor } from '../security/security-monitor.service';
import {
  AdminReviewService,
  REVIEW_AGE_MINIMUMS,
  REVIEW_ID_VIEW_POLICY,
  type IdViewPolicy,
  REVIEW_BUSINESS_HOURS,
} from './review/review.service';

@Module({
  imports: [JwtModule.register({}), StorageModule, NotificationsModule],
  controllers: [AdminController],
  providers: [
    AdminService,
    AdminJwtStrategy,
    AdminReviewService,
    { provide: REVIEW_REPOSITORY, useClass: PostgresReviewRepository },
    { provide: REVIEW_CLOCK, useValue: () => new Date() },
    { provide: REVIEW_BUSINESS_HOURS, useFactory: () => env.review },
    { provide: REVIEW_AGE_MINIMUMS, useFactory: () => env.ageMinimums },
    {
      provide: REVIEW_ID_VIEW_POLICY,
      inject: [SecurityMonitor],
      useFactory: (monitor: SecurityMonitor): IdViewPolicy => ({
        perHour: env.security.adminIdViewsPerHour,
        onBeyondLimit: () => monitor.record(['admin.bulk_id_view']),
      }),
    },
  ],
})
export class AdminModule {}
