import type { JobsOptions } from 'bullmq';

export const VIDEO_QUEUES = {
  PROCESSING: 'video-processing',
  MAINTENANCE: 'video-maintenance',
} as const;

export const PROCESS_VIDEO_JOB = 'process-video';

export const PROCESS_VIDEO_JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 30_000 },
  removeOnComplete: true,
  removeOnFail: { age: 7 * 24 * 60 * 60 },
} as const satisfies JobsOptions;

export const PUBLISH_TIMEOUT_MS = 2_000;
