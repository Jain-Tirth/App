import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { EntitlementsModule } from '../entitlements/entitlements.module';
import { ProfilesModule } from '../profiles/profiles.module';
import { StorageModule } from '../storage/storage.module';
import { AdminHoroscopeController, OwnHoroscopeController, ViewedHoroscopeController } from './horoscope.controller';
import { GunaMilanService } from './guna-milan.service';
import { HoroscopeService } from './horoscope.service';
import { JanampatriService } from './janampatri.service';
import { ChartAdminController } from './chart/chart.controller';

@Module({
  // ProfilesModule provides PROFILE_STATUS_READER for ApprovedProfileGuard; JwtModule serves AdminJwtAuthGuard.
  imports: [JwtModule.register({}), EntitlementsModule, ProfilesModule, StorageModule],
  controllers: [OwnHoroscopeController, ViewedHoroscopeController, AdminHoroscopeController, ChartAdminController],
  providers: [HoroscopeService, JanampatriService, GunaMilanService],
  exports: [HoroscopeService],
})
export class HoroscopeModule {}
