import { randomUUID } from 'node:crypto';
import type { S3Client } from '@aws-sdk/client-s3';
import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import storageConfig from '../config/storage.config';
import { S3_INTERNAL_CLIENT } from '../storage/storage.constants';
import { MultipartUploadNotFoundError } from '../storage/storage.errors';
import { StorageModule } from '../storage/storage.module';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { ageVideo, createTestVideo } from '../test/create-test-video';
import { removeTestBucket } from '../test/storage-bucket';
import { User } from '../users/entities/user.entity';
import { Video, VideoProcessingStatus } from '../videos/entities/video.entity';
import { UploadCleanupService } from './upload-cleanup.service';

const ALL_ENTITIES = [User, Channel, Video, RefreshToken, VerificationToken];
const HOUR = 60;

describe('UploadCleanupService (integration)', () => {
  const bucket = `upload-cleanup-test-${randomUUID()}`;

  let module: TestingModule;
  let service: UploadCleanupService;
  let storage: StorageService;
  let dataSource: DataSource;

  beforeAll(async () => {
    const config = storageConfig();
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
        TypeOrmModule.forRoot(createTestDataSource(ALL_ENTITIES).options),
        TypeOrmModule.forFeature([Video]),
        StorageModule,
      ],
      providers: [UploadCleanupService],
    })
      .overrideProvider(storageConfig.KEY)
      // The public host is not reachable from inside the container
      .useValue({ ...config, bucket, publicEndpoint: config.endpoint })
      .compile();
    await module.init();
    service = module.get(UploadCleanupService);
    storage = module.get(StorageService);
    dataSource = module.get(DataSource);
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
  });

  afterAll(async () => {
    await cleanAllTables(dataSource);
    await removeTestBucket(module.get<S3Client>(S3_INTERNAL_CLIENT), bucket);
    await module.close();
  });

  /** Opens an upload with one stored part. */
  async function createUpload(minutesOld: number) {
    const id = randomUUID();
    const key = `videos/${id}/original.mp4`;
    const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
    const url = await storage.presignUploadPart(key, uploadId, 1);
    const response = await fetch(url, { method: 'PUT', body: 'part' });
    const etag = response.headers.get('etag')!;
    await createTestVideo(dataSource, { id, upload_id: uploadId });
    await ageVideo(dataSource, id, 'created_at', minutesOld);
    return { id, key, uploadId, etag };
  }

  const load = (id: string) =>
    dataSource
      .getRepository(Video)
      .createQueryBuilder('video')
      .addSelect('video.upload_id')
      .where({ id })
      .getOneOrFail();

  it('should find only uploads open for more than 24h', async () => {
    const expired = await createUpload(24 * HOUR + 1);
    await createUpload(24 * HOUR - 1);
    const uploaded = await createTestVideo(dataSource, {
      processing_status: VideoProcessingStatus.UPLOADED,
    });
    await ageVideo(dataSource, uploaded.id, 'created_at', 48 * HOUR);

    expect(await service.findExpiredVideoIds()).toEqual([expired.id]);
  });

  it('should fail an expired upload and remove its parts', async () => {
    const { id, key, uploadId } = await createUpload(25 * HOUR);

    await service.expire(id);

    expect(await load(id)).toMatchObject({
      processing_status: 'failed',
      failure_code: 'UPLOAD_EXPIRED',
      upload_id: null,
    });
    await expect(storage.listParts(key, uploadId)).rejects.toBeInstanceOf(
      MultipartUploadNotFoundError,
    );
  });

  it('should accept an upload that storage no longer has', async () => {
    const { id, key, uploadId } = await createUpload(25 * HOUR);
    await storage.abortMultipartUpload(key, uploadId);
    // Other S3 servers answer a repeated abort with this error
    const abort = jest
      .spyOn(storage, 'abortMultipartUpload')
      .mockRejectedValueOnce(new MultipartUploadNotFoundError(key));

    await service.expire(id);

    expect(abort).toHaveBeenCalled();
    abort.mockRestore();
    expect((await load(id)).failure_code).toBe('UPLOAD_EXPIRED');
  });

  it('should delete an object assembled by an unfinished completion', async () => {
    const { id, key, uploadId, etag } = await createUpload(25 * HOUR);
    await storage.completeMultipartUpload(key, uploadId, [
      { partNumber: 1, etag },
    ]);

    await service.expire(id);

    expect((await load(id)).failure_code).toBe('UPLOAD_EXPIRED');
    expect(await storage.headObject(key)).toBeNull();
  });

  it('should keep the file of an upload completed after it was found', async () => {
    const { id, key } = await createUpload(25 * HOUR);
    await storage.putObject(key, Buffer.from('video'), 'video/mp4');
    await dataSource
      .getRepository(Video)
      .update(id, { processing_status: VideoProcessingStatus.UPLOADED });

    await service.expire(id);

    expect((await load(id)).processing_status).toBe('uploaded');
    expect(await storage.headObject(key)).not.toBeNull();
  });
});
