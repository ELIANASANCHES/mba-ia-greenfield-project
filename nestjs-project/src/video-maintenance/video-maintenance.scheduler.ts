import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { Queue } from 'bullmq';
import { VIDEO_QUEUES } from '../video-jobs/video-jobs.constants';
import {
  VIDEO_MAINTENANCE_JOB_OPTIONS,
  VIDEO_MAINTENANCE_SCHEDULES,
} from './video-maintenance.constants';

/** Registers the schedules each time a worker starts. */
@Injectable()
export class VideoMaintenanceScheduler implements OnApplicationBootstrap {
  constructor(
    @InjectQueue(VIDEO_QUEUES.MAINTENANCE)
    private readonly queue: Queue,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    for (const { name, every } of VIDEO_MAINTENANCE_SCHEDULES) {
      await this.queue.upsertJobScheduler(
        name,
        { every },
        { name, opts: VIDEO_MAINTENANCE_JOB_OPTIONS },
      );
    }
  }
}
