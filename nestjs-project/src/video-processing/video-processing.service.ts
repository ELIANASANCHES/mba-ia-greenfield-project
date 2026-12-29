import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { StorageService } from '../storage/storage.service';
import { Video, VideoProcessingStatus } from '../videos/entities/video.entity';
import {
  VIDEO_FAILURE_CODES,
  type VideoContentType,
} from '../videos/videos.constants';
import { FfmpegService } from './ffmpeg.service';
import { assertAcceptedFormat } from './media-format.util';
import { THUMBNAIL_CONTENT_TYPE } from './video-processing.constants';
import { PermanentProcessingError } from './video-processing.errors';

const PENDING_STATUSES = [
  VideoProcessingStatus.UPLOADED,
  VideoProcessingStatus.PROCESSING,
];

@Injectable()
export class VideoProcessingService {
  private readonly logger = new Logger(VideoProcessingService.name);

  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly storageService: StorageService,
    private readonly ffmpegService: FfmpegService,
  ) {}

  /**
   * Takes the video to `ready`, or to `failed` when trying again cannot help.
   * Safe to repeat: a video that already ended is skipped.
   */
  async process(
    videoId: string,
    options: { isLastAttempt: boolean },
  ): Promise<void> {
    try {
      const video = await this.claim(videoId);
      if (!video) {
        this.logger.log(`Video ${videoId} needs no processing`);
        return;
      }
      await this.processSource(video);
    } catch (error) {
      if (error instanceof PermanentProcessingError) {
        await this.rejectSource(videoId, error);
      } else if (options.isLastAttempt) {
        // The original file is kept: it may be valid
        await this.markAsFailed(videoId, VIDEO_FAILURE_CODES.PROCESSING_FAILED);
      }
      throw error;
    }
  }

  /** Returns `null` when there is nothing left to do for the video. */
  private async claim(videoId: string): Promise<Video | null> {
    const { affected } = await this.videoRepository.update(
      { id: videoId, processing_status: In(PENDING_STATUSES) },
      { processing_status: VideoProcessingStatus.PROCESSING },
    );
    return affected ? this.videoRepository.findOneBy({ id: videoId }) : null;
  }

  private async processSource(video: Video): Promise<void> {
    const url = await this.storageService.presignInternalGetObject(
      video.source_key,
    );
    const metadata = await this.ffmpegService.probe(url);
    assertAcceptedFormat(metadata, video.content_type as VideoContentType);

    const thumbnail = await this.ffmpegService.extractThumbnail(
      url,
      metadata.durationSeconds,
    );
    const thumbnailKey = `videos/${video.id}/thumbnail.jpg`;
    await this.storageService.putObject(
      thumbnailKey,
      thumbnail,
      THUMBNAIL_CONTENT_TYPE,
    );

    await this.videoRepository.update(
      { id: video.id, processing_status: VideoProcessingStatus.PROCESSING },
      {
        processing_status: VideoProcessingStatus.READY,
        thumbnail_key: thumbnailKey,
        duration_seconds: metadata.durationSeconds,
        width: metadata.width,
        height: metadata.height,
        video_codec: metadata.videoCodec,
        audio_codec: metadata.audioCodec,
        bitrate: metadata.bitrate,
      },
    );
  }

  private async rejectSource(
    videoId: string,
    { failureCode }: PermanentProcessingError,
  ): Promise<void> {
    // Another run may have ended the video, and its file must then stay
    if (!(await this.markAsFailed(videoId, failureCode))) {
      return;
    }
    try {
      const { source_key } = await this.videoRepository.findOneByOrFail({
        id: videoId,
      });
      await this.storageService.deleteObject(source_key);
    } catch (error) {
      // The video has already failed for good, so there is nothing to retry
      this.logger.error(`Could not delete the file of ${videoId}`, error);
    }
  }

  private async markAsFailed(
    videoId: string,
    failureCode: string,
  ): Promise<boolean> {
    const { affected } = await this.videoRepository.update(
      { id: videoId, processing_status: In(PENDING_STATUSES) },
      {
        processing_status: VideoProcessingStatus.FAILED,
        failure_code: failureCode,
      },
    );
    return Boolean(affected);
  }
}
