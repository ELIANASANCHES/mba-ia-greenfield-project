import { randomUUID } from 'node:crypto';
import type { S3Client } from '@aws-sdk/client-s3';
import { BullModule, getQueueToken } from '@nestjs/bullmq';
import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import type { Queue } from 'bullmq';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import redisConfig from '../config/redis.config';
import storageConfig from '../config/storage.config';
import { S3_INTERNAL_CLIENT } from '../storage/storage.constants';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { removeTestBucket } from '../test/storage-bucket';
import { User } from '../users/entities/user.entity';
import { VIDEO_QUEUES } from '../video-jobs/video-jobs.constants';
import type { CreateVideoDto } from './dto/create-video.dto';
import { Video } from './entities/video.entity';
import { VideoUploadsService } from './video-uploads.service';
import { VideosModule } from './videos.module';

const ALL_ENTITIES = [User, Channel, Video, RefreshToken, VerificationToken];
const DAY_MS = 24 * 60 * 60 * 1000;

describe('VideoUploadsService (integration)', () => {
  const bucket = `video-uploads-test-${randomUUID()}`;
  const dto: CreateVideoDto = {
    filename: 'aula.webm',
    content_type: 'video/webm',
    size_bytes: 1024,
  };

  let module: TestingModule;
  let service: VideoUploadsService;
  let storageService: StorageService;
  let videoRepository: Repository<Video>;
  let dataSource: DataSource;
  let queue: Queue;
  let channel: Channel;

  beforeAll(async () => {
    const config = storageConfig();
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
        TypeOrmModule.forRoot(createTestDataSource(ALL_ENTITIES).options),
        // The prefix keeps test jobs apart from the development ones
        BullModule.forRoot({ connection: redisConfig(), prefix: bucket }),
        VideosModule,
      ],
    })
      .overrideProvider(storageConfig.KEY)
      // The public host is not reachable from inside the container
      .useValue({ ...config, bucket, publicEndpoint: config.endpoint })
      .compile();
    await module.init();

    service = module.get(VideoUploadsService);
    storageService = module.get(StorageService, { strict: false });
    dataSource = module.get(DataSource);
    queue = module.get<Queue>(getQueueToken(VIDEO_QUEUES.PROCESSING), {
      strict: false,
    });
    videoRepository = dataSource.getRepository(Video);
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    await queue.obliterate({ force: true });
    const user = await dataSource
      .getRepository(User)
      .save({ email: 'owner@example.com', password: 'hashed' });
    channel = await dataSource
      .getRepository(Channel)
      .save({ name: 'owner', nickname: 'owner', user_id: user.id });
  });

  afterAll(async () => {
    await cleanAllTables(dataSource);
    await queue.obliterate({ force: true });
    await removeTestBucket(
      module.get<S3Client>(S3_INTERNAL_CLIENT, { strict: false }),
      bucket,
    );
    await module.close();
  });

  async function findVideo(publicId: string): Promise<Video> {
    return videoRepository
      .createQueryBuilder('video')
      .addSelect('video.upload_id')
      .where('video.public_id = :publicId', { publicId })
      .getOneOrFail();
  }

  describe('start', () => {
    it('should store a draft in the channel of the user', async () => {
      const result = await service.start(channel.user_id, dto);

      const video = await findVideo(result.public_id);
      expect(video).toMatchObject({
        channel_id: channel.id,
        processing_status: 'uploading',
        publication_status: 'draft',
        original_filename: 'aula.webm',
        content_type: 'video/webm',
        source_key: `videos/${video.id}/original.webm`,
        size_bytes: 1024,
      });
      expect(result.upload_expires_at.getTime()).toBe(
        video.created_at.getTime() + DAY_MS,
      );
    });

    it('should leave an open multipart upload in storage', async () => {
      const { public_id } = await service.start(channel.user_id, dto);

      const video = await findVideo(public_id);
      await expect(
        storageService.listParts(video.source_key, video.upload_id!),
      ).resolves.toEqual([]);
    });
  });

  async function sendPart(
    publicId: string,
    partNumber: number,
    body: Uint8Array<ArrayBuffer>,
  ): Promise<string> {
    const { urls } = await service.getPartUrls(publicId, channel.user_id, {
      part_numbers: [partNumber],
    });
    const response = await fetch(urls[0].url, { method: 'PUT', body });
    expect(response.status).toBe(200);
    return response.headers.get('etag')!;
  }

  describe('getPartUrls and listParts', () => {
    it('should list a part sent through an issued URL', async () => {
      const { public_id } = await service.start(channel.user_id, dto);
      const etag = await sendPart(public_id, 1, new Uint8Array(1024));

      const result = await service.listParts(public_id, channel.user_id);

      expect(result.parts).toEqual([
        { part_number: 1, etag, size_bytes: 1024 },
      ]);
      expect(result.part_count).toBe(1);
    });
  });

  describe('complete', () => {
    it('should assemble the object, update the row and queue the job', async () => {
      const { public_id } = await service.start(channel.user_id, dto);
      const etag = await sendPart(public_id, 1, new Uint8Array(500));

      await service.complete(public_id, channel.user_id, {
        parts: [{ part_number: 1, etag }],
      });

      const video = await findVideo(public_id);
      expect(video).toMatchObject({
        processing_status: 'uploaded',
        size_bytes: 500,
        upload_id: null,
      });
      await expect(
        storageService.headObject(video.source_key),
      ).resolves.toMatchObject({ size: 500, contentType: 'video/webm' });
      const jobs = await queue.getJobs();
      expect(jobs.map((job) => job.data as unknown)).toEqual([
        { videoId: video.id },
      ]);
    });

    it('should recover when the object was assembled but never saved', async () => {
      const { public_id } = await service.start(channel.user_id, dto);
      const etag = await sendPart(public_id, 1, new Uint8Array(500));
      const video = await findVideo(public_id);
      await storageService.completeMultipartUpload(
        video.source_key,
        video.upload_id!,
        [{ partNumber: 1, etag }],
      );

      await expect(
        service.complete(public_id, channel.user_id, {
          parts: [{ part_number: 1, etag }],
        }),
      ).resolves.toMatchObject({ processing_status: 'uploaded' });
    });

    it('should accept only one of two concurrent completions', async () => {
      const { public_id } = await service.start(channel.user_id, dto);
      const etag = await sendPart(public_id, 1, new Uint8Array(500));
      const body = { parts: [{ part_number: 1, etag }] };

      const results = await Promise.allSettled([
        service.complete(public_id, channel.user_id, body),
        service.complete(public_id, channel.user_id, body),
      ]);

      expect(results.map((result) => result.status).sort()).toEqual([
        'fulfilled',
        'rejected',
      ]);
      const video = await findVideo(public_id);
      await expect(
        storageService.headObject(video.source_key),
      ).resolves.not.toBeNull();
    });
  });
});
