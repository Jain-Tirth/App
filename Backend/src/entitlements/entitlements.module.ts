import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { ENTITLEMENT_REPOSITORY } from './entitlement.types';
import { AdminEntitlementsController, EntitlementsController } from './entitlements.controller';
import { ENTITLEMENT_CLOCK, EntitlementsService } from './entitlements.service';
import { PostgresEntitlementsRepository } from './postgres-entitlements.repository';

@Module({
  imports: [JwtModule.register({})],
  controllers: [EntitlementsController, AdminEntitlementsController],
  providers: [
    EntitlementsService,
    PostgresEntitlementsRepository,
    { provide: ENTITLEMENT_REPOSITORY, useExisting: PostgresEntitlementsRepository },
    { provide: ENTITLEMENT_CLOCK, useValue: () => new Date() },
  ],
  exports: [EntitlementsService],
})
export class EntitlementsModule {}
