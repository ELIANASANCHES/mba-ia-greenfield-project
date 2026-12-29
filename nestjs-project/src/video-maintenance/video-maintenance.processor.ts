import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import { VIDEO_QUEUES } from '../video-jobs/video-jobs.constants';
import { UploadCleanupService } from './upload-cleanup.service';
import { VIDEO_MAINTENANCE_JOBS } from './video-maintenance.constants';
import { VideoReconciliationService } from './video-reconciliation.service';

@Processor(VIDEO_QUEUES.MAINTENANCE)
export class VideoMaintenanceProcessor extends WorkerHost {
  private readonly logger = new Logger(VideoMaintenanceProcessor.name);

  constructor(
    private readonly reconciliationService: VideoReconciliationService,
    private readonly cleanupService: UploadCleanupService,
  ) {
    super();
  }

  async process(job: Job): Promise<void> {
    switch (job.name) {
      case VIDEO_MAINTENANCE_JOBS.RECONCILE:
        return this.runForEach(
          job.name,
          await this.reconciliationService.findStuckVideoIds(),
          (videoId) => this.reconciliationService.reconcile(videoId),
        );
      case VIDEO_MAINTENANCE_JOBS.CLEANUP:
        return this.runForEach(
          job.name,
          await this.cleanupService.findExpiredVideoIds(),
          (videoId) => this.cleanupService.expire(videoId),
        );
      default:
        throw new Error(`Unknown maintenance job "${job.name}"`);
    }
  }

  /** BullMQ does not log failed jobs by itself. */
  @OnWorkerEvent('failed')
  onFailed(job: Job | undefined, error: Error): void {
    this.logger.error(`${job?.name} failed: ${error.message}`);
  }

  /** One video with a problem must not block the others. */
  private async runForEach(
    task: string,
    videoIds: string[],
    run: (videoId: string) => Promise<void>,
  ): Promise<void> {
    for (const videoId of videoIds) {
      try {
        await run(videoId);
      } catch (error) {
        this.logger.error(`${task} failed for video ${videoId}`, error);
      }
    }
  }
}
