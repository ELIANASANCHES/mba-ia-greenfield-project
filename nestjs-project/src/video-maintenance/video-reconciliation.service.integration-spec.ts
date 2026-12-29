import { randomUUID } from 'node:crypto';
import { BullModule, getQueueToken } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Queue, UnrecoverableError, Worker } from 'bullmq';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import redisConfig from '../config/redis.config';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { ageVideo, createTestVideo } from '../test/create-test-video';
import { User } from '../users/entities/user.entity';
import { VIDEO_QUEUES } from '../video-jobs/video-jobs.constants';
import { VideoJobsModule } from '../video-jobs/video-jobs.module';
import { VideoJobsService } from '../video-jobs/video-jobs.service';
import { Video, VideoProcessingStatus } from '../videos/entities/video.entity';
import { VideoReconciliationService } from './video-reconciliation.service';

const ALL_ENTITIES = [User, Channel, Video, RefreshToken, VerificationToken];

describe('VideoReconciliationService (integration)', () => {
  const connection = redisConfig();
  // Keeps test jobs apart from the development ones
  const prefix = `reconciliation-test-${randomUUID()}`;

  let module: TestingModule;
  let service: VideoReconciliationService;
  let videoJobsService: VideoJobsService;
  let videoRepository: Repository<Video>;
  let dataSource: DataSource;
  let queue: Queue;

  beforeAll(async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    module = await Test.createTestingModule({
      imports: [
        TypeOrmModule.forRoot(createTestDataSource(ALL_ENTITIES).options),
        TypeOrmModule.forFeature([Video]),
        BullModule.forRoot({ connection, prefix }),
        VideoJobsModule,
      ],
      providers: [VideoReconciliationService],
    }).compile();
    await module.init();
    service = module.get(VideoReconciliationService);
    videoJobsService = module.get(VideoJobsService);
    dataSource = module.get(DataSource);
    videoRepository = dataSource.getRepository(Video);
    queue = module.get<Queue>(getQueueToken(VIDEO_QUEUES.PROCESSING), {
      strict: false,
    });
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    await queue.obliterate({ force: true });
  });

  afterAll(async () => {
    await cleanAllTables(dataSource);
    await queue.obliterate({ force: true });
    await module.close();
    jest.restoreAllMocks();
  });

  async function createVideo(
    processing_status: VideoProcessingStatus,
    minutesUnchanged: number,
  ): Promise<string> {
    const { id } = await createTestVideo(dataSource, { processing_status });
    await ageVideo(dataSource, id, 'updated_at', minutesUnchanged);
    return id;
  }

  async function failJob(videoId: string): Promise<void> {
    await videoJobsService.publishProcessVideo(videoId);
    const worker = new Worker(
      VIDEO_QUEUES.PROCESSING,
      () => Promise.reject(new UnrecoverableError('stalled')),
      { connection, prefix },
    );
    await new Promise((resolve) => worker.once('failed', resolve));
    await worker.close();
  }

  it('should find only pending videos unchanged for 10 minutes', async () => {
    const uploaded = await createVideo(VideoProcessingStatus.UPLOADED, 12);
    const processing = await createVideo(VideoProcessingStatus.PROCESSING, 11);
    await createVideo(VideoProcessingStatus.UPLOADED, 9);
    await createVideo(VideoProcessingStatus.UPLOADING, 60);
    await createVideo(VideoProcessingStatus.READY, 60);
    await createVideo(VideoProcessingStatus.FAILED, 60);

    expect(await service.findStuckVideoIds()).toEqual([uploaded, processing]);
  });

  it('should queue a video without a job again', async () => {
    const videoId = await createVideo(VideoProcessingStatus.UPLOADED, 11);

    await service.reconcile(videoId);

    expect(await queue.getJobState(videoId)).toBe('waiting');
    expect(await videoRepository.findOneBy({ id: videoId })).toMatchObject({
      processing_status: 'uploaded',
      failure_code: null,
    });
  });

  it('should not touch a video whose job can still run', async () => {
    const videoId = await createVideo(VideoProcessingStatus.PROCESSING, 11);
    await videoJobsService.publishProcessVideo(videoId);
    const before = await videoRepository.findOneBy({ id: videoId });

    await service.reconcile(videoId);

    expect(await videoRepository.findOneBy({ id: videoId })).toEqual(before);
    expect(await queue.getJobCountByTypes('waiting')).toBe(1);
  });

  it('should fail a video whose job died', async () => {
    const videoId = await createVideo(VideoProcessingStatus.PROCESSING, 11);
    await failJob(videoId);

    await service.reconcile(videoId);

    expect(await videoRepository.findOneBy({ id: videoId })).toMatchObject({
      processing_status: 'failed',
      failure_code: 'PROCESSING_FAILED',
    });
  });

  it('should not change a video that ended after it was found', async () => {
    const videoId = await createVideo(VideoProcessingStatus.READY, 11);
    await failJob(videoId);

    await service.reconcile(videoId);

    expect(await videoRepository.findOneBy({ id: videoId })).toMatchObject({
      processing_status: 'ready',
      failure_code: null,
    });
  });
});
