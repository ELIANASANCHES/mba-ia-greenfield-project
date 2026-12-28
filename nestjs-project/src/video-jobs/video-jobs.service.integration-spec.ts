import { randomUUID } from 'node:crypto';
import { BullModule, getQueueToken } from '@nestjs/bullmq';
import { Test, type TestingModule } from '@nestjs/testing';
import { type Processor, Queue, UnrecoverableError, Worker } from 'bullmq';
import redisConfig from '../config/redis.config';
import { VIDEO_QUEUES } from './video-jobs.constants';
import { VideoJobsModule } from './video-jobs.module';
import { VideoJobsService } from './video-jobs.service';

describe('VideoJobsService (integration)', () => {
  const connection = redisConfig();
  // Keeps test jobs apart from the ones of the development environment
  const prefix = `video-jobs-test-${randomUUID()}`;

  let module: TestingModule;
  let service: VideoJobsService;
  let queue: Queue;
  let videoId: string;

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [BullModule.forRoot({ connection, prefix }), VideoJobsModule],
    }).compile();
    await module.init();
    service = module.get(VideoJobsService);
    queue = module.get<Queue>(getQueueToken(VIDEO_QUEUES.PROCESSING), {
      strict: false,
    });
  });

  beforeEach(async () => {
    videoId = randomUUID();
    await queue.obliterate({ force: true });
  });

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await module.close();
  });

  /** Runs a worker until one job completes or fails. */
  async function runOneJob(processor: Processor): Promise<void> {
    const worker = new Worker(VIDEO_QUEUES.PROCESSING, processor, {
      connection,
      prefix,
    });
    await new Promise<void>((resolve) => {
      worker.once('completed', () => resolve());
      worker.once('failed', () => resolve());
    });
    await worker.close();
  }

  it('should publish the job with the video ID and the retry policy', async () => {
    await service.publishProcessVideo(videoId);

    const job = await queue.getJob(videoId);
    expect(job?.name).toBe('process-video');
    expect(job?.data).toEqual({ videoId });
    expect(job?.opts).toMatchObject({
      attempts: 3,
      backoff: { type: 'exponential', delay: 30_000 },
      removeOnComplete: true,
      removeOnFail: { age: 604_800 },
    });
  });

  it('should keep one job when the same video is published twice', async () => {
    await service.publishProcessVideo(videoId);
    await service.publishProcessVideo(videoId);

    const jobs = await queue.getJobs();
    expect(jobs.map((job) => job.id)).toEqual([videoId]);
  });

  describe('getProcessVideoStatus', () => {
    it('should report a video without a job as missing', async () => {
      expect(await service.getProcessVideoStatus(videoId)).toBe('missing');
    });

    it('should report a waiting job as live', async () => {
      await service.publishProcessVideo(videoId);

      expect(await service.getProcessVideoStatus(videoId)).toBe('live');
    });

    it('should report a running job as live', async () => {
      await service.publishProcessVideo(videoId);
      let statusWhileRunning: string | undefined;

      await runOneJob(async () => {
        statusWhileRunning = await service.getProcessVideoStatus(videoId);
      });

      expect(statusWhileRunning).toBe('live');
    });

    it('should report a job waiting for its next attempt as live', async () => {
      await service.publishProcessVideo(videoId);

      await runOneJob(() => Promise.reject(new Error('transient')));

      expect(await queue.getJobState(videoId)).toBe('delayed');
      expect(await service.getProcessVideoStatus(videoId)).toBe('live');
    });

    it('should report a job that failed for good as failed', async () => {
      await service.publishProcessVideo(videoId);

      await runOneJob(() =>
        Promise.reject(new UnrecoverableError('permanent')),
      );

      expect(await service.getProcessVideoStatus(videoId)).toBe('failed');
    });

    it('should report a completed job as missing, because it is removed', async () => {
      await service.publishProcessVideo(videoId);

      await runOneJob(() => Promise.resolve());

      expect(await service.getProcessVideoStatus(videoId)).toBe('missing');
    });
  });
});
