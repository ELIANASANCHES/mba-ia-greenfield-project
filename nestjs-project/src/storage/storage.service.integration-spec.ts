import { randomBytes, randomUUID } from 'node:crypto';
import {
  DeleteBucketCommand,
  HeadBucketCommand,
  ListObjectsV2Command,
  S3Client,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { ConfigModule, type ConfigType } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import storageConfig from '../config/storage.config';
import { S3_INTERNAL_CLIENT } from './storage.constants';
import {
  InvalidPartListError,
  MultipartUploadNotFoundError,
} from './storage.errors';
import { StorageModule } from './storage.module';
import { StorageService } from './storage.service';
import type { CompletedUploadPart } from './storage.types';

type StorageConfig = ConfigType<typeof storageConfig>;

const MIN_PART_SIZE = 5 * 1024 * 1024;
const PUBLIC_ENDPOINT = 'http://public-storage.test:9000';

async function createModule(
  overrides: Partial<StorageConfig>,
): Promise<TestingModule> {
  const module = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
      StorageModule,
    ],
  })
    .overrideProvider(storageConfig.KEY)
    .useValue({ ...storageConfig(), ...overrides })
    .compile();
  return module.init();
}

describe('StorageService (integration)', () => {
  const bucket = `storage-test-${randomUUID()}`;
  const { endpoint } = storageConfig();

  let module: TestingModule;
  let service: StorageService;
  let client: S3Client;
  let key: string;

  beforeAll(async () => {
    // Presigned URLs keep their host, and the public one is not reachable
    // from inside the container, so fetched URLs use the internal endpoint.
    module = await createModule({ bucket, publicEndpoint: endpoint });
    service = module.get(StorageService);
    client = module.get<S3Client>(S3_INTERNAL_CLIENT);
  });

  beforeEach(() => {
    key = `videos/${randomUUID()}/original.mp4`;
  });

  afterAll(async () => {
    const { Contents = [] } = await client.send(
      new ListObjectsV2Command({ Bucket: bucket }),
    );
    for (const object of Contents) {
      await service.deleteObject(object.Key!);
    }
    await client.send(new DeleteBucketCommand({ Bucket: bucket }));
    await module.close();
  });

  async function uploadPart(
    uploadId: string,
    partNumber: number,
    body: Buffer,
  ): Promise<CompletedUploadPart> {
    const url = await service.presignUploadPart(key, uploadId, partNumber);
    const response = await fetch(url, {
      method: 'PUT',
      body: new Uint8Array(body),
    });
    expect(response.status).toBe(200);
    return { partNumber, etag: response.headers.get('etag')! };
  }

  describe('bucket', () => {
    it('should create the bucket on init and accept an existing one', async () => {
      await expect(
        client.send(new HeadBucketCommand({ Bucket: bucket })),
      ).resolves.toBeDefined();

      await expect(service.onModuleInit()).resolves.toBeUndefined();
    });

    it('should refuse an unsigned GET for a stored object', async () => {
      await service.putObject(key, Buffer.from('private'), 'video/mp4');

      const response = await fetch(`${endpoint}/${bucket}/${key}`);

      expect(response.status).toBe(403);
    });
  });

  describe('multipart upload', () => {
    it('should store the same bytes and size sent through presigned URLs', async () => {
      const content = randomBytes(MIN_PART_SIZE + 1234);
      const uploadId = await service.createMultipartUpload(key, 'video/mp4');
      const first = await uploadPart(
        uploadId,
        1,
        content.subarray(0, MIN_PART_SIZE),
      );
      const second = await uploadPart(
        uploadId,
        2,
        content.subarray(MIN_PART_SIZE),
      );

      await service.completeMultipartUpload(key, uploadId, [second, first]);

      expect(await service.headObject(key)).toEqual({
        size: content.length,
        contentType: 'video/mp4',
      });
      const response = await fetch(await service.presignGetObject(key));
      const stored = Buffer.from(await response.arrayBuffer());
      expect(stored.equals(content)).toBe(true);
    });

    it('should list only the parts already stored', async () => {
      const uploadId = await service.createMultipartUpload(key, 'video/mp4');
      expect(await service.listParts(key, uploadId)).toEqual([]);
      const first = await uploadPart(uploadId, 1, Buffer.from('one'));
      const third = await uploadPart(uploadId, 3, Buffer.from('three'));

      const parts = await service.listParts(key, uploadId);

      expect(parts).toEqual([
        { ...first, size: 3 },
        { ...third, size: 5 },
      ]);
      await service.abortMultipartUpload(key, uploadId);
    });

    it('should follow pagination when there are more than 1000 parts', async () => {
      const total = 1001;
      const uploadId = await service.createMultipartUpload(key, 'video/mp4');
      const pending = Array.from({ length: total }, (_, index) => index + 1);
      await Promise.all(
        Array.from({ length: 20 }, async () => {
          for (let part = pending.pop(); part; part = pending.pop()) {
            await client.send(
              new UploadPartCommand({
                Bucket: bucket,
                Key: key,
                UploadId: uploadId,
                PartNumber: part,
                Body: 'x',
              }),
            );
          }
        }),
      );

      const parts = await service.listParts(key, uploadId);

      expect(parts.map((part) => part.partNumber)).toEqual(
        Array.from({ length: total }, (_, index) => index + 1),
      );
      await service.abortMultipartUpload(key, uploadId);
    });

    it('should reject a wrong ETag and still allow completing afterwards', async () => {
      const uploadId = await service.createMultipartUpload(key, 'video/mp4');
      const part = await uploadPart(uploadId, 1, Buffer.from('content'));
      const wrongEtag = `"${'0'.repeat(32)}"`;

      await expect(
        service.completeMultipartUpload(key, uploadId, [
          { ...part, etag: wrongEtag },
        ]),
      ).rejects.toBeInstanceOf(InvalidPartListError);

      await service.completeMultipartUpload(key, uploadId, [part]);
      expect(await service.headObject(key)).toMatchObject({ size: 7 });
    });

    it('should reject a non-final part below the minimum size', async () => {
      const uploadId = await service.createMultipartUpload(key, 'video/mp4');
      const parts = [
        await uploadPart(uploadId, 1, Buffer.from('small')),
        await uploadPart(uploadId, 2, Buffer.from('last')),
      ];

      await expect(
        service.completeMultipartUpload(key, uploadId, parts),
      ).rejects.toBeInstanceOf(InvalidPartListError);
      await service.abortMultipartUpload(key, uploadId);
    });

    it('should report an aborted upload as not found when listing or completing', async () => {
      const uploadId = await service.createMultipartUpload(key, 'video/mp4');
      const part = await uploadPart(uploadId, 1, Buffer.from('content'));

      await service.abortMultipartUpload(key, uploadId);

      await expect(service.listParts(key, uploadId)).rejects.toBeInstanceOf(
        MultipartUploadNotFoundError,
      );
      await expect(
        service.completeMultipartUpload(key, uploadId, [part]),
      ).rejects.toBeInstanceOf(MultipartUploadNotFoundError);
    });
  });

  describe('objects', () => {
    it('should return null for an object that does not exist', async () => {
      expect(await service.headObject(key)).toBeNull();
    });

    it('should delete an object', async () => {
      await service.putObject(key, Buffer.from('content'), 'video/mp4');

      await service.deleteObject(key);

      expect(await service.headObject(key)).toBeNull();
    });

    it('should answer a Range request on a presigned GET with 206', async () => {
      const content = randomBytes(1000);
      await service.putObject(key, content, 'video/mp4');

      const response = await fetch(await service.presignGetObject(key), {
        headers: { Range: 'bytes=0-99' },
      });

      expect(response.status).toBe(206);
      const body = Buffer.from(await response.arrayBuffer());
      expect(body.equals(content.subarray(0, 100))).toBe(true);
    });

    it('should send the attachment filename only when one is given', async () => {
      await service.putObject(key, Buffer.from('content'), 'video/mp4');

      const inline = await fetch(await service.presignGetObject(key));
      const attachment = await fetch(
        await service.presignGetObject(key, {
          attachmentFilename: 'férias "2026".mp4',
        }),
      );

      expect(inline.headers.get('content-disposition')).toBeNull();
      expect(attachment.headers.get('content-disposition')).toBe(
        `attachment; filename="f_rias _2026_.mp4"; filename*=UTF-8''f%C3%A9rias%20%222026%22.mp4`,
      );
    });
  });

  describe('presigned URL host and expiry', () => {
    let publicModule: TestingModule;
    let publicService: StorageService;

    beforeAll(async () => {
      publicModule = await createModule({
        bucket,
        publicEndpoint: PUBLIC_ENDPOINT,
      });
      publicService = publicModule.get(StorageService);
    });

    afterAll(async () => {
      await publicModule.close();
    });

    it('should sign part URLs for the public host, valid for 1 hour', async () => {
      const url = new URL(await publicService.presignUploadPart(key, 'id', 1));

      expect(url.origin).toBe(PUBLIC_ENDPOINT);
      expect(url.searchParams.get('X-Amz-Expires')).toBe('3600');
    });

    it('should sign client GET URLs for the public host, valid for 6 hours', async () => {
      const url = new URL(await publicService.presignGetObject(key));

      expect(url.origin).toBe(PUBLIC_ENDPOINT);
      expect(url.searchParams.get('X-Amz-Expires')).toBe('21600');
    });

    it('should sign worker GET URLs for the internal host', async () => {
      const url = new URL(await publicService.presignInternalGetObject(key));

      expect(url.origin).toBe(endpoint);
      expect(url.searchParams.get('X-Amz-Expires')).toBe('21600');
    });
  });
});
