import { BullModule, getQueueToken } from '@nestjs/bullmq';
import { Test } from '@nestjs/testing';
import { VIDEO_QUEUES } from './video-jobs.constants';
import { VideoJobsModule } from './video-jobs.module';
import { VideoJobsService } from './video-jobs.service';

describe('VideoJobsModule', () => {
  it('should compile and export VideoJobsService', async () => {
    const module = await Test.createTestingModule({
      imports: [BullModule.forRoot({ connection: {} }), VideoJobsModule],
    })
      // A real queue connects to Redis as soon as it is created
      .overrideProvider(getQueueToken(VIDEO_QUEUES.PROCESSING))
      .useValue({})
      .compile();

    expect(module.get(VideoJobsService)).toBeInstanceOf(VideoJobsService);
    await module.close();
  });
});
