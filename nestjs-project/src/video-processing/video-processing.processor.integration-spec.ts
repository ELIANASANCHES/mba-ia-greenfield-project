import { randomUUID } from 'node:crypto';
import { BullModule, getQueueToken } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { type Job, Queue } from 'bullmq';
import redisConfig from '../config/redis.config';
import { VIDEO_QUEUES } from '../video-jobs/video-jobs.constants';
import { VideoJobsModule } from '../video-jobs/video-jobs.module';
import { VideoJobsService } from '../video-jobs/video-jobs.service';
import { UnsupportedFormatError } from './video-processing.errors';
import { VideoProcessingProcessor } from './video-processing.processor';
import { VideoProcessingService } from './video-processing.service';

describe('VideoProcessingProcessor (integration)', () => {
  const processingService = { process: jest.fn() };

  let module: TestingModule;
  let queue: Queue;
  let processor: VideoProcessingProcessor;
  let videoId: string;

  beforeAll(async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    module = await Test.createTestingModule({
      imports: [
        BullModule.forRoot({
          connection: redisConfig(),
          // Keeps test jobs apart from the development ones
          prefix: `video-processor-test-${randomUUID()}`,
        }),
        VideoJobsModule,
      ],
      providers: [
        VideoProcessingProcessor,
        { provide: VideoProcessingService, useValue: processingService },
      ],
    }).compile();
    await module.init();
    processor = module.get(VideoProcessingProcessor);
    queue = module.get<Queue>(getQueueToken(VIDEO_QUEUES.PROCESSING), {
      strict: false,
    });
  });

  beforeEach(() => {
    processingService.process.mockReset();
    videoId = randomUUID();
  });

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await module.close();
    jest.restoreAllMocks();
  });

  const nextEvent = (event: 'completed' | 'failed') =>
    new Promise<Job>((resolve) => {
      processor.worker.once(event, (job: Job) => resolve(job));
    });

  it('should consume a queued job, one at a time', async () => {
    const completed = nextEvent('completed');

    await module.get(VideoJobsService).publishProcessVideo(videoId);
    await completed;

    expect(processingService.process).toHaveBeenCalledTimes(1);
    expect(processingService.process).toHaveBeenCalledWith(videoId, {
      isLastAttempt: false,
    });
    expect(processor.worker.concurrency).toBe(1);
  });

  it('should not retry a permanent error', async () => {
    processingService.process.mockRejectedValue(
      new UnsupportedFormatError('codec'),
    );
    const failed = nextEvent('failed');

    await module.get(VideoJobsService).publishProcessVideo(videoId);
    const job = await failed;

    expect(job.attemptsMade).toBe(1);
    expect(await queue.getJobState(videoId)).toBe('failed');
  });

  it('should retry other errors and announce the last attempt', async () => {
    processingService.process.mockRejectedValue(new Error('storage down'));
    const finished = new Promise<void>((resolve) => {
      processor.worker.on('failed', (job) => {
        if (job?.attemptsMade === 2) resolve();
      });
    });

    // Without the real backoff, which starts at 30s
    await queue.add('process-video', { videoId }, { attempts: 2 });
    await finished;

    expect(processingService.process.mock.calls).toEqual([
      [videoId, { isLastAttempt: false }],
      [videoId, { isLastAttempt: true }],
    ]);
  });
});
