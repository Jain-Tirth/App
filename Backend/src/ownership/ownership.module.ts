import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { ContactChangesService } from './contact-changes.service';
import { AdminRecoveryController, OwnershipController, PublicContactChangeController, PublicOwnershipController } from './ownership.controller';
import { OwnershipService } from './ownership.service';

@Module({
  imports: [JwtModule.register({})],
  controllers: [OwnershipController, PublicOwnershipController, PublicContactChangeController, AdminRecoveryController],
  providers: [OwnershipService, ContactChangesService],
})
export class OwnershipModule {}
