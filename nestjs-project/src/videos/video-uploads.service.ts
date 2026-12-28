import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import { isUniqueViolationOnColumn } from '../common/database/unique-violation.util';
import {
  InvalidUploadPartsException,
  UploadNotInProgressException,
  VideoTooLargeException,
} from '../common/exceptions/domain.exception';
import { PRESIGNED_URL_TTL } from '../storage/storage.constants';
import { MultipartUploadNotFoundError } from '../storage/storage.errors';
import { StorageService } from '../storage/storage.service';
import type { StoredPart } from '../storage/storage.types';
import type { CreatePartUrlsDto } from './dto/create-part-urls.dto';
import type { CreateVideoDto } from './dto/create-video.dto';
import type { PartUrlsResponseDto } from './dto/part-urls-response.dto';
import type { UploadPartsResponseDto } from './dto/upload-parts-response.dto';
import type { VideoUploadResponseDto } from './dto/video-upload-response.dto';
import {
  Video,
  VideoProcessingStatus,
  VideoPublicationStatus,
} from './entities/video.entity';
import { generatePublicId } from './public-id.util';
import {
  MAX_VIDEO_SIZE_BYTES,
  UPLOAD_PART_SIZE_BYTES,
  UPLOAD_WINDOW_MS,
  VIDEO_EXTENSIONS,
} from './videos.constants';
import { VideosService } from './videos.service';

const PUBLIC_ID_COLUMN = 'public_id';
const MAX_PUBLIC_ID_RETRIES = 5;

/** A video that still accepts parts, so its upload ID is known. */
type OpenUpload = Video & { upload_id: string };

@Injectable()
export class VideoUploadsService {
  private readonly logger = new Logger(VideoUploadsService.name);

  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly videosService: VideosService,
    private readonly channelsService: ChannelsService,
    private readonly storageService: StorageService,
  ) {}

  /** Opens the multipart upload and pre-registers the video as a draft. */
  async start(
    userId: string,
    dto: CreateVideoDto,
  ): Promise<VideoUploadResponseDto> {
    if (dto.size_bytes > MAX_VIDEO_SIZE_BYTES) {
      throw new VideoTooLargeException();
    }

    const channel = await this.channelsService.findByUserId(userId);
    if (!channel) {
      // Registration always creates the channel, so this is corrupted data
      throw new Error(`User ${userId} has no channel`);
    }

    const id = randomUUID();
    const sourceKey = `videos/${id}/original.${VIDEO_EXTENSIONS[dto.content_type]}`;
    const uploadId = await this.storageService.createMultipartUpload(
      sourceKey,
      dto.content_type,
    );

    let video: Video;
    try {
      video = await this.insertWithPublicId({
        id,
        channel_id: channel.id,
        processing_status: VideoProcessingStatus.UPLOADING,
        publication_status: VideoPublicationStatus.DRAFT,
        original_filename: dto.filename,
        content_type: dto.content_type,
        source_key: sourceKey,
        upload_id: uploadId,
        size_bytes: dto.size_bytes,
      });
    } catch (error) {
      await this.abortAfterFailedInsert(sourceKey, uploadId);
      throw error;
    }

    return {
      public_id: video.public_id,
      processing_status: video.processing_status,
      publication_status: video.publication_status,
      part_size_bytes: UPLOAD_PART_SIZE_BYTES,
      part_count: this.getPartCount(video),
      upload_expires_at: this.getUploadExpiration(video),
    };
  }

  /** Issues URLs that send each part straight to storage. */
  async getPartUrls(
    publicId: string,
    userId: string,
    dto: CreatePartUrlsDto,
  ): Promise<PartUrlsResponseDto> {
    const video = await this.findOpenUpload(publicId, userId);
    const partCount = this.getPartCount(video);
    if (dto.part_numbers.some((partNumber) => partNumber > partCount)) {
      throw new InvalidUploadPartsException();
    }

    // Read before signing, so no URL expires earlier than announced
    const issuedAt = Date.now();
    const urls = await Promise.all(
      dto.part_numbers.map(async (partNumber) => ({
        part_number: partNumber,
        url: await this.storageService.presignUploadPart(
          video.source_key,
          video.upload_id,
          partNumber,
        ),
      })),
    );
    return {
      urls,
      expires_at: new Date(issuedAt + PRESIGNED_URL_TTL.UPLOAD_PART * 1000),
    };
  }

  /** Lists the parts already stored, so an interrupted upload can resume. */
  async listParts(
    publicId: string,
    userId: string,
  ): Promise<UploadPartsResponseDto> {
    const video = await this.findOpenUpload(publicId, userId);
    const parts = await this.listStoredParts(video);
    return {
      parts: parts.map(({ partNumber, etag, size }) => ({
        part_number: partNumber,
        etag,
        size_bytes: size,
      })),
      part_size_bytes: UPLOAD_PART_SIZE_BYTES,
      part_count: this.getPartCount(video),
      upload_expires_at: this.getUploadExpiration(video),
    };
  }

  private async findOpenUpload(
    publicId: string,
    userId: string,
  ): Promise<OpenUpload> {
    const video = await this.videosService.findOwned(publicId, userId, {
      withUploadId: true,
    });
    if (
      video.processing_status !== VideoProcessingStatus.UPLOADING ||
      video.upload_id === null ||
      Date.now() >= this.getUploadExpiration(video).getTime()
    ) {
      throw new UploadNotInProgressException();
    }
    return video as OpenUpload;
  }

  private async listStoredParts(video: OpenUpload): Promise<StoredPart[]> {
    try {
      return await this.storageService.listParts(
        video.source_key,
        video.upload_id,
      );
    } catch (error) {
      // Already assembled or aborted, although the row is not updated yet
      if (error instanceof MultipartUploadNotFoundError) {
        throw new UploadNotInProgressException();
      }
      throw error;
    }
  }

  private async insertWithPublicId(draft: Partial<Video>): Promise<Video> {
    for (let retries = 0; ; retries++) {
      const video = this.videoRepository.create({
        ...draft,
        public_id: generatePublicId(),
      });
      try {
        // `insert` also fills in the columns generated by the database
        await this.videoRepository.insert(video);
        return video;
      } catch (error) {
        if (
          !isUniqueViolationOnColumn(error, PUBLIC_ID_COLUMN) ||
          retries === MAX_PUBLIC_ID_RETRIES
        ) {
          throw error;
        }
      }
    }
  }

  /** Never throws, so the insert error is the one the caller sees. */
  private async abortAfterFailedInsert(
    sourceKey: string,
    uploadId: string,
  ): Promise<void> {
    try {
      await this.storageService.abortMultipartUpload(sourceKey, uploadId);
    } catch (error) {
      // Storage expires incomplete uploads by itself
      this.logger.error(`Could not abort the upload of ${sourceKey}`, error);
    }
  }

  private getPartCount(video: Video): number {
    return Math.ceil(video.size_bytes / UPLOAD_PART_SIZE_BYTES);
  }

  private getUploadExpiration(video: Video): Date {
    return new Date(video.created_at.getTime() + UPLOAD_WINDOW_MS);
  }
}
