import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { EntitlementsModule } from '../entitlements/entitlements.module';
import { BiodataAdminController, BiodataController, SharedBiodataController } from './biodata.controller';
import { BIODATA_CLOCK, BiodataService } from './biodata.service';

@Module({
  imports: [JwtModule.register({}), EntitlementsModule],
  controllers: [BiodataController, SharedBiodataController, BiodataAdminController],
  providers: [BiodataService, { provide: BIODATA_CLOCK, useValue: () => new Date() }],
  exports: [BiodataService],
})
export class BiodataModule {}
