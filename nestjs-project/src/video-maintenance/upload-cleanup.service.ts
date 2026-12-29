import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { LessThan, Repository } from 'typeorm';
import { MultipartUploadNotFoundError } from '../storage/storage.errors';
import { StorageService } from '../storage/storage.service';
import { Video, VideoProcessingStatus } from '../videos/entities/video.entity';
import {
  UPLOAD_WINDOW_MS,
  VIDEO_FAILURE_CODES,
} from '../videos/videos.constants';

/** Closes uploads that were not completed within their window. */
@Injectable()
export class UploadCleanupService {
  private readonly logger = new Logger(UploadCleanupService.name);

  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly storageService: StorageService,
  ) {}

  async findExpiredVideoIds(): Promise<string[]> {
    const videos = await this.videoRepository.find({
      select: { id: true },
      where: {
        processing_status: VideoProcessingStatus.UPLOADING,
        created_at: LessThan(new Date(Date.now() - UPLOAD_WINDOW_MS)),
      },
      order: { created_at: 'ASC' },
    });
    return videos.map((video) => video.id);
  }

  async expire(videoId: string): Promise<void> {
    // Before touching storage, so a completion that won the race keeps its file
    const { affected } = await this.videoRepository.update(
      { id: videoId, processing_status: VideoProcessingStatus.UPLOADING },
      {
        processing_status: VideoProcessingStatus.FAILED,
        failure_code: VIDEO_FAILURE_CODES.UPLOAD_EXPIRED,
      },
    );
    if (!affected) {
      return;
    }

    const { source_key, upload_id } = await this.videoRepository.findOneOrFail({
      select: { id: true, source_key: true, upload_id: true },
      where: { id: videoId },
    });
    if (upload_id !== null) {
      await this.abortUpload(source_key, upload_id);
    }
    // A completion that stopped halfway leaves the assembled object behind.
    // Storage accepts the deletion of an object that does not exist.
    await this.storageService.deleteObject(source_key);
    await this.videoRepository.update({ id: videoId }, { upload_id: null });
    this.logger.log(`Closed the expired upload of video ${videoId}`);
  }

  private async abortUpload(key: string, uploadId: string): Promise<void> {
    try {
      await this.storageService.abortMultipartUpload(key, uploadId);
    } catch (error) {
      // Already assembled, aborted or expired by storage itself
      if (!(error instanceof MultipartUploadNotFoundError)) {
        throw error;
      }
    }
  }
}
