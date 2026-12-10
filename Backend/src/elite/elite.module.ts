import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { EliteAdminController, EliteController } from './elite.controller';
import { EliteService } from './elite.service';

@Module({
  imports: [JwtModule.register({})],
  controllers: [EliteController, EliteAdminController],
  providers: [EliteService],
})
export class EliteModule {}
