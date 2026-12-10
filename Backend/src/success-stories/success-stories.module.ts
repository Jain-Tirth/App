import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PublicSuccessStoriesController, SuccessStoriesAdminController, SuccessStoriesController } from './success-stories.controller';
import { SuccessStoriesService } from './success-stories.service';

@Module({
  imports: [JwtModule.register({})],
  controllers: [SuccessStoriesController, PublicSuccessStoriesController, SuccessStoriesAdminController],
  providers: [SuccessStoriesService],
})
export class SuccessStoriesModule {}
