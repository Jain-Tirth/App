import { Module } from '@nestjs/common';
import { EntitlementsModule } from '../entitlements/entitlements.module';
import { EventsService } from './events.service';
import { EventsAdminController, EventsController, VideoController } from './video.controller';
import { createVideoProvider, VIDEO_PROVIDER } from './video-provider';
import { VideoService } from './video.service';

@Module({
  imports: [EntitlementsModule],
  controllers: [VideoController, EventsController, EventsAdminController],
  providers: [VideoService, EventsService, { provide: VIDEO_PROVIDER, useFactory: createVideoProvider }],
})
export class VideoModule {}
