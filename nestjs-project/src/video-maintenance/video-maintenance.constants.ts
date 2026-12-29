import type { JobSchedulerTemplateOptions } from 'bullmq';

const MINUTE_MS = 60 * 1000;

export const VIDEO_MAINTENANCE_JOBS = {
  RECONCILE: 'reconcile-video-jobs',
  CLEANUP: 'cleanup-abandoned-uploads',
} as const;

/** The job name is also the fixed ID that keeps one schedule per task. */
export const VIDEO_MAINTENANCE_SCHEDULES = [
  { name: VIDEO_MAINTENANCE_JOBS.RECONCILE, every: 5 * MINUTE_MS },
  { name: VIDEO_MAINTENANCE_JOBS.CLEANUP, every: 60 * MINUTE_MS },
] as const;

/** No retries: the next run covers a failed one. */
export const VIDEO_MAINTENANCE_JOB_OPTIONS = {
  removeOnComplete: true,
  removeOnFail: { age: 7 * 24 * 60 * 60 },
} as const satisfies JobSchedulerTemplateOptions;

/** Time without changes after which the job of a video is checked. */
export const RECONCILIATION_AGE_MS = 10 * MINUTE_MS;
