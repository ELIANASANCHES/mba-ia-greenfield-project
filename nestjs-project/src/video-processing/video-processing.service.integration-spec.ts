import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { S3Client } from '@aws-sdk/client-s3';
import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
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
import { Video, VideoProcessingStatus } from '../videos/entities/video.entity';
import { generatePublicId } from '../videos/public-id.util';
import { FfmpegService } from './ffmpeg.service';
import {
  InvalidMediaError,
  UnsupportedFormatError,
} from './video-processing.errors';
import { VideoProcessingService } from './video-processing.service';

const run = promisify(execFile);
const ALL_ENTITIES = [User, Channel, Video, RefreshToken, VerificationToken];
const NOT_LAST = { isLastAttempt: false };

describe('VideoProcessingService (integration)', () => {
  const bucket = `video-processing-test-${randomUUID()}`;

  let module: TestingModule;
  let service: VideoProcessingService;
  let storage: StorageService;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let directory: string;
  let mp4: Buffer;
  let hevc: Buffer;

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'video-processing-test-'));
    mp4 = await sample('h264.mp4', ['-c:v', 'libx264', '-pix_fmt', 'yuv420p']);
    hevc = await sample('hevc.mp4', [
      ...['-c:v', 'libx265', '-x265-params', 'log-level=none'],
    ]);

    // Without the module, so that no worker consumes development jobs
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
        TypeOrmModule.forRoot(createTestDataSource(ALL_ENTITIES).options),
        TypeOrmModule.forFeature([Video]),
        StorageModule,
      ],
      providers: [FfmpegService, VideoProcessingService],
    })
      .overrideProvider(storageConfig.KEY)
      .useValue({ ...storageConfig(), bucket })
      .compile();
    await module.init();
    service = module.get(VideoProcessingService);
    storage = module.get(StorageService);
    dataSource = module.get(DataSource);
    videoRepository = dataSource.getRepository(Video);
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await cleanAllTables(dataSource);
    await removeTestBucket(module.get<S3Client>(S3_INTERNAL_CLIENT), bucket);
    await module.close();
    await rm(directory, { recursive: true });
  });

  async function sample(name: string, codec: string[]): Promise<Buffer> {
    const path = join(directory, name);
    await run('ffmpeg', [
      ...['-v', 'error', '-f', 'lavfi'],
      ...['-i', 'testsrc=size=640x360:rate=10:duration=2'],
      ...['-f', 'lavfi', '-i', 'sine=duration=2', '-c:a', 'aac'],
      ...[...codec, '-preset', 'ultrafast', path],
    ]);
    return readFile(path);
  }

  /** Stores the file and a video that finished uploading. */
  async function createUploadedVideo(content: Buffer): Promise<Video> {
    const user = await dataSource
      .getRepository(User)
      .save({ email: 'owner@example.com', password: 'hashed' });
    const channel = await dataSource
      .getRepository(Channel)
      .save({ name: 'owner', nickname: 'owner', user_id: user.id });
    const id = randomUUID();
    const sourceKey = `videos/${id}/original.mp4`;
    await storage.putObject(sourceKey, content, 'video/mp4');
    return videoRepository.save({
      id,
      public_id: generatePublicId(),
      channel_id: channel.id,
      processing_status: VideoProcessingStatus.UPLOADED,
      original_filename: 'aula.mp4',
      content_type: 'video/mp4',
      source_key: sourceKey,
      size_bytes: content.length,
    });
  }

  const reload = (video: Video) =>
    videoRepository.findOneByOrFail({ id: video.id });

  it('should take a valid video to ready with metadata and thumbnail', async () => {
    const video = await createUploadedVideo(mp4);

    await service.process(video.id, NOT_LAST);

    const thumbnailKey = `videos/${video.id}/thumbnail.jpg`;
    const ready = await reload(video);
    expect(ready).toMatchObject({
      processing_status: 'ready',
      failure_code: null,
      thumbnail_key: thumbnailKey,
      width: 640,
      height: 360,
      video_codec: 'h264',
      audio_codec: 'aac',
    });
    expect(ready.duration_seconds).toBeCloseTo(2, 1);
    expect(ready.bitrate).toBeGreaterThan(0);
    expect(await storage.headObject(thumbnailKey)).toMatchObject({
      contentType: 'image/jpeg',
    });
    expect(await storage.headObject(video.source_key)).not.toBeNull();
  });

  it('should change nothing when the video is processed again', async () => {
    const video = await createUploadedVideo(mp4);
    await service.process(video.id, NOT_LAST);
    const ready = await reload(video);

    await service.process(video.id, NOT_LAST);

    expect(await reload(video)).toEqual(ready);
  });

  it.each([
    [
      'an unsupported codec',
      () => hevc,
      UnsupportedFormatError,
      'UNSUPPORTED_FORMAT',
    ],
    [
      'an unreadable file',
      () => Buffer.from('this is not a video\n'),
      InvalidMediaError,
      'INVALID_MEDIA',
    ],
  ])(
    'should fail %s at once and delete the original',
    async (_name, content, errorClass, code) => {
      const video = await createUploadedVideo(content());

      await expect(service.process(video.id, NOT_LAST)).rejects.toBeInstanceOf(
        errorClass,
      );

      expect(await reload(video)).toMatchObject({
        processing_status: 'failed',
        failure_code: code,
        thumbnail_key: null,
      });
      expect(await storage.headObject(video.source_key)).toBeNull();
    },
  );

  describe('with storage unavailable', () => {
    let video: Video;

    beforeEach(async () => {
      video = await createUploadedVideo(mp4);
      jest
        .spyOn(storage, 'presignInternalGetObject')
        .mockResolvedValueOnce('http://storage:9/video')
        .mockResolvedValueOnce('http://storage:9/video');
    });

    it('should fail the video on the last attempt and keep the original', async () => {
      await expect(service.process(video.id, NOT_LAST)).rejects.toThrow();
      expect((await reload(video)).processing_status).toBe('processing');

      await expect(
        service.process(video.id, { isLastAttempt: true }),
      ).rejects.toThrow();

      expect(await reload(video)).toMatchObject({
        processing_status: 'failed',
        failure_code: 'PROCESSING_FAILED',
      });
      expect(await storage.headObject(video.source_key)).not.toBeNull();
    });

    it('should reach ready when storage is back on the last attempt', async () => {
      await expect(service.process(video.id, NOT_LAST)).rejects.toThrow();
      await expect(service.process(video.id, NOT_LAST)).rejects.toThrow();

      await service.process(video.id, { isLastAttempt: true });

      expect((await reload(video)).processing_status).toBe('ready');
    });
  });
});
