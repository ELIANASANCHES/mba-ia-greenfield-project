import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { VIDEO_QUEUES } from './video-jobs.constants';
import { VideoJobsService } from './video-jobs.service';

@Module({
  imports: [BullModule.registerQueue({ name: VIDEO_QUEUES.PROCESSING })],
  providers: [VideoJobsService],
  exports: [VideoJobsService],
})
export class VideoJobsModule {}
