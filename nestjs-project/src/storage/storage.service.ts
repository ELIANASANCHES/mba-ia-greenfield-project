import {
  AbortMultipartUploadCommand,
  BucketAlreadyOwnedByYou,
  CompleteMultipartUploadCommand,
  CreateBucketCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListPartsCommand,
  NotFound,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import {
  Inject,
  Injectable,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import storageConfig from '../config/storage.config';
import {
  PRESIGNED_URL_TTL,
  S3_INTERNAL_CLIENT,
  S3_PUBLIC_CLIENT,
} from './storage.constants';
import {
  InvalidPartListError,
  MultipartUploadNotFoundError,
} from './storage.errors';
import type {
  CompletedUploadPart,
  StoredObject,
  StoredPart,
} from './storage.types';

const UPLOAD_NOT_FOUND_CODE = 'NoSuchUpload';
const INVALID_PART_LIST_CODES = [
  'InvalidPart',
  'InvalidPartOrder',
  'EntityTooSmall',
];

@Injectable()
export class StorageService implements OnModuleInit, OnModuleDestroy {
  private readonly bucket: string;

  constructor(
    @Inject(S3_INTERNAL_CLIENT) private readonly internalClient: S3Client,
    @Inject(S3_PUBLIC_CLIENT) private readonly publicClient: S3Client,
    @Inject(storageConfig.KEY) config: ConfigType<typeof storageConfig>,
  ) {
    this.bucket = config.bucket;
  }

  async onModuleInit(): Promise<void> {
    await this.ensureBucket();
  }

  onModuleDestroy(): void {
    this.internalClient.destroy();
    this.publicClient.destroy();
  }

  async createMultipartUpload(
    key: string,
    contentType: string,
  ): Promise<string> {
    const { UploadId } = await this.internalClient.send(
      new CreateMultipartUploadCommand({
        Bucket: this.bucket,
        Key: key,
        ContentType: contentType,
      }),
    );
    if (!UploadId) {
      throw new Error(`Storage returned no upload ID for "${key}"`);
    }
    return UploadId;
  }

  async presignUploadPart(
    key: string,
    uploadId: string,
    partNumber: number,
  ): Promise<string> {
    return getSignedUrl(
      this.publicClient,
      new UploadPartCommand({
        Bucket: this.bucket,
        Key: key,
        UploadId: uploadId,
        PartNumber: partNumber,
      }),
      { expiresIn: PRESIGNED_URL_TTL.UPLOAD_PART },
    );
  }

  async listParts(key: string, uploadId: string): Promise<StoredPart[]> {
    const parts: StoredPart[] = [];
    let marker: string | undefined;
    try {
      // Not `paginateListParts`: it ignores IsTruncated, and the storage server
      // answers the last page with marker 0, which restarts the listing forever
      do {
        const page = await this.internalClient.send(
          new ListPartsCommand({
            Bucket: this.bucket,
            Key: key,
            UploadId: uploadId,
            PartNumberMarker: marker,
          }),
        );
        for (const part of page.Parts ?? []) {
          parts.push({
            partNumber: part.PartNumber!,
            etag: part.ETag!,
            size: part.Size!,
          });
        }
        marker = page.IsTruncated ? page.NextPartNumberMarker : undefined;
      } while (marker);
    } catch (error) {
      throw this.translateMultipartError(error, key);
    }
    return parts;
  }

  async completeMultipartUpload(
    key: string,
    uploadId: string,
    parts: CompletedUploadPart[],
  ): Promise<void> {
    try {
      await this.internalClient.send(
        new CompleteMultipartUploadCommand({
          Bucket: this.bucket,
          Key: key,
          UploadId: uploadId,
          MultipartUpload: {
            // S3 rejects lists that are not in ascending order
            Parts: [...parts]
              .sort((a, b) => a.partNumber - b.partNumber)
              .map(({ partNumber, etag }) => ({
                PartNumber: partNumber,
                ETag: etag,
              })),
          },
        }),
      );
    } catch (error) {
      throw this.translateMultipartError(error, key);
    }
  }

  async abortMultipartUpload(key: string, uploadId: string): Promise<void> {
    try {
      await this.internalClient.send(
        new AbortMultipartUploadCommand({
          Bucket: this.bucket,
          Key: key,
          UploadId: uploadId,
        }),
      );
    } catch (error) {
      throw this.translateMultipartError(error, key);
    }
  }

  /** Returns `null` when the object does not exist. */
  async headObject(key: string): Promise<StoredObject | null> {
    try {
      const { ContentLength, ContentType } = await this.internalClient.send(
        new HeadObjectCommand({ Bucket: this.bucket, Key: key }),
      );
      return { size: ContentLength!, contentType: ContentType };
    } catch (error) {
      if (error instanceof NotFound) {
        return null;
      }
      throw error;
    }
  }

  async putObject(
    key: string,
    body: Buffer,
    contentType: string,
  ): Promise<void> {
    await this.internalClient.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
      }),
    );
  }

  async deleteObject(key: string): Promise<void> {
    await this.internalClient.send(
      new DeleteObjectCommand({ Bucket: this.bucket, Key: key }),
    );
  }

  /** URL for clients outside the Docker network. */
  async presignGetObject(
    key: string,
    options: { attachmentFilename?: string } = {},
  ): Promise<string> {
    const { attachmentFilename } = options;
    return getSignedUrl(
      this.publicClient,
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ResponseContentDisposition:
          attachmentFilename === undefined
            ? undefined
            : this.buildAttachmentHeader(attachmentFilename),
      }),
      { expiresIn: PRESIGNED_URL_TTL.GET_OBJECT },
    );
  }

  /** URL for the worker, which reads storage inside the Docker network. */
  async presignInternalGetObject(key: string): Promise<string> {
    return getSignedUrl(
      this.internalClient,
      new GetObjectCommand({ Bucket: this.bucket, Key: key }),
      { expiresIn: PRESIGNED_URL_TTL.GET_OBJECT },
    );
  }

  private async ensureBucket(): Promise<void> {
    try {
      await this.internalClient.send(
        new HeadBucketCommand({ Bucket: this.bucket }),
      );
      return;
    } catch (error) {
      if (!(error instanceof NotFound)) {
        throw error;
      }
    }

    try {
      await this.internalClient.send(
        new CreateBucketCommand({ Bucket: this.bucket }),
      );
    } catch (error) {
      // The API and the worker can start together and race to create it
      if (!(error instanceof BucketAlreadyOwnedByYou)) {
        throw error;
      }
    }
  }

  /** RFC 6266: ASCII fallback plus the exact name in UTF-8. */
  private buildAttachmentHeader(filename: string): string {
    const fallback = filename.replace(/[^\x20-\x7e]|["\\]/g, '_');
    const encoded = encodeURIComponent(filename).replace(
      /['()*]/g,
      (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
    );
    return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
  }

  private translateMultipartError(error: unknown, key: string): unknown {
    if (error instanceof S3ServiceException) {
      if (error.name === UPLOAD_NOT_FOUND_CODE) {
        return new MultipartUploadNotFoundError(key, { cause: error });
      }
      if (INVALID_PART_LIST_CODES.includes(error.name)) {
        return new InvalidPartListError(key, { cause: error });
      }
    }
    return error;
  }
}
