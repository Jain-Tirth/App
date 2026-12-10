import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { ReferralsAdminController, ReferralsController } from './referrals.controller';
import { ReferralsService } from './referrals.service';

@Module({
  imports: [JwtModule.register({})],
  controllers: [ReferralsController, ReferralsAdminController],
  providers: [ReferralsService],
  exports: [ReferralsService],
})
export class ReferralsModule {}
