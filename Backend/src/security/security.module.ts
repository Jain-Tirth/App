import { Global, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { MailModule } from '../mail/mail.module';
import { AdminNetworkGuard } from './admin-network.guard';
import { SecurityAdminController } from './security.controller';
import { SECURITY_CLOCK, SecurityMonitor } from './security-monitor.service';

@Global()
@Module({
  imports: [JwtModule.register({}), MailModule],
  controllers: [SecurityAdminController],
  providers: [{ provide: SECURITY_CLOCK, useValue: () => new Date() }, SecurityMonitor, { provide: APP_GUARD, useClass: AdminNetworkGuard }],
  exports: [SecurityMonitor],
})
export class SecurityModule {}
