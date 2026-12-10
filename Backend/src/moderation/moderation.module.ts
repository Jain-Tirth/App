import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { ModerationAdminController } from './moderation.controller';
import { DEFAULT_MODERATION_RULE, MODERATION_CLOCK, MODERATION_RULE, ModerationService } from './moderation.service';

/** SEC-35: report queue, decisions and automatic hiding after repeated reports. */
@Module({
  imports: [JwtModule.register({})],
  controllers: [ModerationAdminController],
  providers: [
    ModerationService,
    { provide: MODERATION_CLOCK, useValue: () => new Date() },
    { provide: MODERATION_RULE, useFactory: DEFAULT_MODERATION_RULE },
  ],
})
export class ModerationModule {}
