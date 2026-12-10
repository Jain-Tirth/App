import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { ExperimentsAdminController, ExperimentsController } from './experiments.controller';
import { ExperimentsService } from './experiments.service';

@Module({
  imports: [JwtModule.register({})],
  controllers: [ExperimentsController, ExperimentsAdminController],
  providers: [ExperimentsService],
  exports: [ExperimentsService],
})
export class ExperimentsModule {}
