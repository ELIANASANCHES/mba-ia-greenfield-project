import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { Queue } from 'bullmq';
import {
  PROCESS_VIDEO_JOB,
  PROCESS_VIDEO_JOB_OPTIONS,
  PUBLISH_TIMEOUT_MS,
  VIDEO_QUEUES,
} from './video-jobs.constants';
import type { ProcessVideoJobData, VideoJobStatus } from './video-jobs.types';

@Injectable()
export class VideoJobsService {
  constructor(
    @InjectQueue(VIDEO_QUEUES.PROCESSING)
    private readonly queue: Queue<ProcessVideoJobData>,
  ) {}

  /**
   * Publishes the processing job. Does nothing when the video already has one.
   *
   * After a timeout the job may still be added once Redis is back. That is
   * safe: the job ID prevents duplicates and the processor is idempotent.
   */
  async publishProcessVideo(videoId: string): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () =>
          reject(
            new Error(
              `Queue did not accept the job for video ${videoId} within ${PUBLISH_TIMEOUT_MS}ms`,
            ),
          ),
        PUBLISH_TIMEOUT_MS,
      );
    });

    try {
      await Promise.race([
        this.queue.add(
          PROCESS_VIDEO_JOB,
          { videoId },
          { ...PROCESS_VIDEO_JOB_OPTIONS, jobId: videoId },
        ),
        timeout,
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  async getProcessVideoStatus(videoId: string): Promise<VideoJobStatus> {
    const state = await this.queue.getJobState(videoId);
    switch (state) {
      case 'unknown':
        return 'missing';
      case 'failed':
        return 'failed';
      default:
        return 'live';
    }
  }
}
