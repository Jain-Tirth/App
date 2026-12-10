import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { EntitlementsModule } from '../entitlements/entitlements.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { BroadcastService } from './broadcast.service';
import { AppConfigController, OperationsAdminController, SupportController, TaxonomyController } from './operations.controller';
import { OperationsAdminService } from './operations-admin.service';
import { OperationsGate } from './operations.guard';
import { OPS_CLOCK, OpsSettingsService } from './ops-settings.service';
import { SupportService } from './support.service';
import { TaxonomyService } from './taxonomy.service';

@Module({
  imports: [JwtModule.register({}), EntitlementsModule, NotificationsModule],
  controllers: [AppConfigController, TaxonomyController, SupportController, OperationsAdminController],
  providers: [
    { provide: OPS_CLOCK, useValue: () => new Date() },
    OpsSettingsService,
    OperationsAdminService,
    SupportService,
    TaxonomyService,
    BroadcastService,
    // Runs before every route's own guards: maintenance mode and the minimum-version gate.
    { provide: APP_GUARD, useClass: OperationsGate },
  ],
  exports: [OpsSettingsService, BroadcastService],
})
export class OperationsModule {}
