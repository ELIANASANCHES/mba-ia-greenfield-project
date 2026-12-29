import { randomUUID } from 'node:crypto';
import type { S3Client } from '@aws-sdk/client-s3';
import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import { VideoNotFoundException } from '../common/exceptions/domain.exception';
import storageConfig from '../config/storage.config';
import { S3_INTERNAL_CLIENT } from '../storage/storage.constants';
import { StorageModule } from '../storage/storage.module';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { removeTestBucket } from '../test/storage-bucket';
import { User } from '../users/entities/user.entity';
import { Video, VideoProcessingStatus } from './entities/video.entity';
import { VideosService } from './videos.service';

const ALL_ENTITIES = [User, Channel, Video, RefreshToken, VerificationToken];
const PUBLIC_ID = 'abcDEF123_-';
const SOURCE_KEY = 'videos/some-id/original.mp4';
const THUMBNAIL_KEY = 'videos/some-id/thumbnail.jpg';
const SOURCE = Buffer.from(Array.from({ length: 1024 }, (_, i) => i % 256));
const THUMBNAIL = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x01, 0x02]);

describe('VideosService (integration)', () => {
  const bucket = `videos-test-${randomUUID()}`;
  let module: TestingModule;
  let service: VideosService;
  let dataSource: DataSource;
  let owner: User;
  let otherUser: User;

  beforeAll(async () => {
    const config = storageConfig();
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
        TypeOrmModule.forRoot(createTestDataSource(ALL_ENTITIES).options),
        TypeOrmModule.forFeature([Video]),
        StorageModule,
      ],
      providers: [VideosService],
    })
      .overrideProvider(storageConfig.KEY)
      // The public host is not reachable from inside the container
      .useValue({ ...config, bucket, publicEndpoint: config.endpoint })
      .compile();
    await module.init();

    const storageService = module.get(StorageService, { strict: false });
    await storageService.putObject(SOURCE_KEY, SOURCE, 'video/mp4');
    await storageService.putObject(THUMBNAIL_KEY, THUMBNAIL, 'image/jpeg');
    service = module.get(VideosService);
    dataSource = module.get(DataSource);
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    owner = await createUserWithChannel('owner');
    otherUser = await createUserWithChannel('other');
    const channel = await dataSource
      .getRepository(Channel)
      .findOneByOrFail({ user_id: owner.id });
    await dataSource.getRepository(Video).save({
      public_id: PUBLIC_ID,
      channel_id: channel.id,
      original_filename: 'aula.mp4',
      content_type: 'video/mp4',
      source_key: SOURCE_KEY,
      upload_id: 'upload-id',
      size_bytes: 1024,
    });
  });

  afterAll(async () => {
    await cleanAllTables(dataSource);
    await removeTestBucket(
      module.get<S3Client>(S3_INTERNAL_CLIENT, { strict: false }),
      bucket,
    );
    await module.close();
  });

  async function createUserWithChannel(name: string): Promise<User> {
    const user = await dataSource
      .getRepository(User)
      .save({ email: `${name}@example.com`, password: 'hashed' });
    await dataSource
      .getRepository(Channel)
      .save({ name, nickname: name, user_id: user.id });
    return user;
  }

  async function markAsReady(fields: Partial<Video> = {}): Promise<void> {
    await dataSource.getRepository(Video).update(
      { public_id: PUBLIC_ID },
      {
        processing_status: VideoProcessingStatus.READY,
        thumbnail_key: THUMBNAIL_KEY,
        upload_id: null,
        duration_seconds: 12.5,
        width: 1920,
        height: 1080,
        video_codec: 'h264',
        audio_codec: 'aac',
        bitrate: 4_500_000,
        ...fields,
      },
    );
  }

  describe('findOwned', () => {
    it('should return the video to its owner without the upload ID', async () => {
      const video = await service.findOwned(PUBLIC_ID, owner.id);

      expect(video.public_id).toBe(PUBLIC_ID);
      expect(video.upload_id).toBeUndefined();
    });

    it('should load the upload ID when asked', async () => {
      const video = await service.findOwned(PUBLIC_ID, owner.id, {
        withUploadId: true,
      });

      expect(video.upload_id).toBe('upload-id');
      expect(video.original_filename).toBe('aula.mp4');
    });

    it('should reject a user who does not own the video', async () => {
      await expect(service.findOwned(PUBLIC_ID, otherUser.id)).rejects.toThrow(
        VideoNotFoundException,
      );
    });

    it('should reject an unknown ID', async () => {
      await expect(service.findOwned('unknown_id_', owner.id)).rejects.toThrow(
        VideoNotFoundException,
      );
    });
  });

  describe('getDetails', () => {
    it('should return the stored metadata and a thumbnail that opens', async () => {
      await markAsReady();

      const details = await service.getDetails(PUBLIC_ID, owner.id);

      expect(details).toEqual({
        public_id: PUBLIC_ID,
        processing_status: 'ready',
        publication_status: 'draft',
        failure_code: null,
        original_filename: 'aula.mp4',
        content_type: 'video/mp4',
        size_bytes: 1024,
        duration_seconds: 12.5,
        width: 1920,
        height: 1080,
        video_codec: 'h264',
        audio_codec: 'aac',
        bitrate: 4_500_000,
        thumbnail_url: expect.any(String) as string,
        created_at: expect.any(Date) as Date,
      });
      const response = await fetch(details.thumbnail_url!);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe('image/jpeg');
      expect(Buffer.from(await response.arrayBuffer())).toEqual(THUMBNAIL);
    });

    it('should return null metadata before processing', async () => {
      const details = await service.getDetails(PUBLIC_ID, owner.id);

      expect(details).toMatchObject({
        processing_status: 'uploading',
        duration_seconds: null,
        width: null,
        height: null,
        video_codec: null,
        audio_codec: null,
        bitrate: null,
        thumbnail_url: null,
      });
    });

    it('should reject a user who does not own the video', async () => {
      await expect(service.getDetails(PUBLIC_ID, otherUser.id)).rejects.toThrow(
        VideoNotFoundException,
      );
    });
  });

  describe('getPlaybackUrl', () => {
    it('should return a URL that answers Range requests', async () => {
      await markAsReady();

      const { url } = await service.getPlaybackUrl(PUBLIC_ID, owner.id);

      const response = await fetch(url, {
        headers: { Range: 'bytes=100-199' },
      });
      expect(response.status).toBe(206);
      expect(response.headers.get('content-range')).toBe('bytes 100-199/1024');
      expect(Buffer.from(await response.arrayBuffer())).toEqual(
        SOURCE.subarray(100, 200),
      );
    });

    it('should reject a user who does not own the video', async () => {
      await markAsReady();

      await expect(
        service.getPlaybackUrl(PUBLIC_ID, otherUser.id),
      ).rejects.toThrow(VideoNotFoundException);
    });
  });

  describe('getDownloadUrl', () => {
    it('should return a URL that downloads the file under its original name', async () => {
      const filename = 'Aula "1" – programação.mp4';
      await markAsReady({ original_filename: filename });

      const { url } = await service.getDownloadUrl(PUBLIC_ID, owner.id);

      const response = await fetch(url);
      expect(response.status).toBe(200);
      const header = response.headers.get('content-disposition')!;
      expect(header).toMatch(/^attachment;/);
      const encoded = /filename\*=UTF-8''(\S+)$/.exec(header)![1];
      expect(decodeURIComponent(encoded)).toBe(filename);
      expect(Buffer.from(await response.arrayBuffer())).toEqual(SOURCE);
    });

    it('should reject a user who does not own the video', async () => {
      await markAsReady();

      await expect(
        service.getDownloadUrl(PUBLIC_ID, otherUser.id),
      ).rejects.toThrow(VideoNotFoundException);
    });
  });
});
