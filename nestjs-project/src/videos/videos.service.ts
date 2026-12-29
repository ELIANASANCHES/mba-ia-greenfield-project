import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  VideoNotFoundException,
  VideoNotReadyException,
} from '../common/exceptions/domain.exception';
import { PRESIGNED_URL_TTL } from '../storage/storage.constants';
import { StorageService } from '../storage/storage.service';
import type { VideoDetailsResponseDto } from './dto/video-details-response.dto';
import type { VideoUrlResponseDto } from './dto/video-url-response.dto';
import { Video, VideoProcessingStatus } from './entities/video.entity';

@Injectable()
export class VideosService {
  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly storageService: StorageService,
  ) {}

  /**
   * Finds a video of the user's channel. A video of another user fails like a
   * missing one, so the API does not confirm that it exists.
   */
  async findOwned(
    publicId: string,
    userId: string,
    options: { withUploadId?: boolean } = {},
  ): Promise<Video> {
    const query = this.videoRepository
      .createQueryBuilder('video')
      .innerJoin('video.channel', 'channel')
      .where('video.public_id = :publicId', { publicId })
      .andWhere('channel.user_id = :userId', { userId });
    if (options.withUploadId) {
      query.addSelect('video.upload_id');
    }

    const video = await query.getOne();
    if (!video) {
      throw new VideoNotFoundException();
    }
    return video;
  }

  /** State and metadata, which clients poll to follow the processing. */
  async getDetails(
    publicId: string,
    userId: string,
  ): Promise<VideoDetailsResponseDto> {
    const video = await this.findOwned(publicId, userId);
    return {
      public_id: video.public_id,
      processing_status: video.processing_status,
      publication_status: video.publication_status,
      failure_code: video.failure_code,
      original_filename: video.original_filename,
      content_type: video.content_type,
      size_bytes: video.size_bytes,
      duration_seconds: video.duration_seconds,
      width: video.width,
      height: video.height,
      video_codec: video.video_codec,
      audio_codec: video.audio_codec,
      bitrate: video.bitrate,
      thumbnail_url: await this.presignThumbnail(video),
      created_at: video.created_at,
    };
  }

  /** URL that streams the original file, with support for Range requests. */
  async getPlaybackUrl(
    publicId: string,
    userId: string,
  ): Promise<VideoUrlResponseDto> {
    const video = await this.findReady(publicId, userId);
    return this.presignSource(video);
  }

  /** URL that saves the original file under the name it was sent with. */
  async getDownloadUrl(
    publicId: string,
    userId: string,
  ): Promise<VideoUrlResponseDto> {
    const video = await this.findReady(publicId, userId);
    return this.presignSource(video, video.original_filename);
  }

  private async findReady(publicId: string, userId: string): Promise<Video> {
    const video = await this.findOwned(publicId, userId);
    if (video.processing_status !== VideoProcessingStatus.READY) {
      throw new VideoNotReadyException();
    }
    return video;
  }

  private async presignSource(
    video: Video,
    attachmentFilename?: string,
  ): Promise<VideoUrlResponseDto> {
    // Read before signing, so the URL does not expire earlier than announced
    const issuedAt = Date.now();
    const url = await this.storageService.presignGetObject(video.source_key, {
      attachmentFilename,
    });
    return {
      url,
      expires_at: new Date(issuedAt + PRESIGNED_URL_TTL.GET_OBJECT * 1000),
    };
  }

  private async presignThumbnail(video: Video): Promise<string | null> {
    if (
      video.processing_status !== VideoProcessingStatus.READY ||
      video.thumbnail_key === null
    ) {
      return null;
    }
    return this.storageService.presignGetObject(video.thumbnail_key);
  }
}
