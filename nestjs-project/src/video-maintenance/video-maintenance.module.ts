import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { StorageModule } from '../storage/storage.module';
import { VIDEO_QUEUES } from '../video-jobs/video-jobs.constants';
import { VideoJobsModule } from '../video-jobs/video-jobs.module';
import { VideosModule } from '../videos/videos.module';
import { UploadCleanupService } from './upload-cleanup.service';
import { VideoMaintenanceProcessor } from './video-maintenance.processor';
import { VideoMaintenanceScheduler } from './video-maintenance.scheduler';
import { VideoReconciliationService } from './video-reconciliation.service';

/** Imported only by `WorkerModule`, which runs the scheduled tasks. */
@Module({
  imports: [
    BullModule.registerQueue({ name: VIDEO_QUEUES.MAINTENANCE }),
    VideosModule,
    StorageModule,
    VideoJobsModule,
  ],
  providers: [
    VideoReconciliationService,
    UploadCleanupService,
    VideoMaintenanceProcessor,
    VideoMaintenanceScheduler,
  ],
})
export class VideoMaintenanceModule {}
