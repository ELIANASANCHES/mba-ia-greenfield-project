import { randomUUID } from 'node:crypto';
import { getQueueToken } from '@nestjs/bullmq';
import { Test } from '@nestjs/testing';
import { PUBLISH_TIMEOUT_MS, VIDEO_QUEUES } from './video-jobs.constants';
import { VideoJobsService } from './video-jobs.service';

describe('VideoJobsService', () => {
  const videoId = randomUUID();
  const queue = { add: jest.fn() };
  let service: VideoJobsService;

  beforeEach(async () => {
    jest.useFakeTimers();
    queue.add.mockReset();
    const module = await Test.createTestingModule({
      providers: [
        VideoJobsService,
        { provide: getQueueToken(VIDEO_QUEUES.PROCESSING), useValue: queue },
      ],
    }).compile();
    service = module.get(VideoJobsService);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('should reject when the queue does not answer within 2 seconds', async () => {
    queue.add.mockReturnValue(new Promise(() => {}));
    const settled = jest.fn();

    const publish = service.publishProcessVideo(videoId);
    publish.catch(settled);
    await jest.advanceTimersByTimeAsync(1_999);
    expect(settled).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);

    expect(PUBLISH_TIMEOUT_MS).toBe(2_000);
    await expect(publish).rejects.toThrow(videoId);
  });

  it('should leave no timer running after the queue answers', async () => {
    queue.add.mockResolvedValue({});

    await service.publishProcessVideo(videoId);

    expect(jest.getTimerCount()).toBe(0);
  });

  it('should propagate a queue error', async () => {
    queue.add.mockRejectedValue(new Error('queue error'));

    await expect(service.publishProcessVideo(videoId)).rejects.toThrow(
      'queue error',
    );
    expect(jest.getTimerCount()).toBe(0);
  });
});
