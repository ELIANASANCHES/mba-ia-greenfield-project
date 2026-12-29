import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { type Job, UnrecoverableError } from 'bullmq';
import { VIDEO_QUEUES } from '../video-jobs/video-jobs.constants';
import type { ProcessVideoJobData } from '../video-jobs/video-jobs.types';
import { PermanentProcessingError } from './video-processing.errors';
import { VideoProcessingService } from './video-processing.service';

/** One video at a time, because FFmpeg already uses every available core. */
@Processor(VIDEO_QUEUES.PROCESSING, { concurrency: 1 })
export class VideoProcessingProcessor extends WorkerHost {
  private readonly logger = new Logger(VideoProcessingProcessor.name);

  constructor(private readonly videoProcessingService: VideoProcessingService) {
    super();
  }

  async process(job: Job<ProcessVideoJobData>): Promise<void> {
    // `attemptsMade` does not count the attempt that is running
    const isLastAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
    try {
      await this.videoProcessingService.process(job.data.videoId, {
        isLastAttempt,
      });
    } catch (error) {
      if (error instanceof PermanentProcessingError) {
        throw new UnrecoverableError(error.message);
      }
      throw error;
    }
  }

  /** BullMQ does not log failed attempts by itself. */
  @OnWorkerEvent('failed')
  onFailed(job: Job<ProcessVideoJobData> | undefined, error: Error): void {
    this.logger.warn(
      `Attempt ${job?.attemptsMade} for video ${job?.data.videoId} failed: ${error.message}`,
    );
  }
}
