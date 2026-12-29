import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, LessThan, Repository } from 'typeorm';
import { VideoJobsService } from '../video-jobs/video-jobs.service';
import { Video, VideoProcessingStatus } from '../videos/entities/video.entity';
import { VIDEO_FAILURE_CODES } from '../videos/videos.constants';
import { RECONCILIATION_AGE_MS } from './video-maintenance.constants';

const PENDING_STATUSES = [
  VideoProcessingStatus.UPLOADED,
  VideoProcessingStatus.PROCESSING,
];

/** Recovers videos whose processing job was lost or died. */
@Injectable()
export class VideoReconciliationService {
  private readonly logger = new Logger(VideoReconciliationService.name);

  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly videoJobsService: VideoJobsService,
  ) {}

  async findStuckVideoIds(): Promise<string[]> {
    const videos = await this.videoRepository.find({
      select: { id: true },
      where: {
        processing_status: In(PENDING_STATUSES),
        updated_at: LessThan(new Date(Date.now() - RECONCILIATION_AGE_MS)),
      },
      order: { updated_at: 'ASC' },
    });
    return videos.map((video) => video.id);
  }

  async reconcile(videoId: string): Promise<void> {
    const status = await this.videoJobsService.getProcessVideoStatus(videoId);
    if (status === 'missing') {
      // Safe if the video has just ended: the processor will skip it
      await this.videoJobsService.publishProcessVideo(videoId);
      this.logger.log(`Queued video ${videoId} again`);
    } else if (status === 'failed') {
      await this.markAsFailed(videoId);
    }
  }

  /** The original file is kept: it may be valid. */
  private async markAsFailed(videoId: string): Promise<void> {
    const { affected } = await this.videoRepository.update(
      { id: videoId, processing_status: In(PENDING_STATUSES) },
      {
        processing_status: VideoProcessingStatus.FAILED,
        failure_code: VIDEO_FAILURE_CODES.PROCESSING_FAILED,
      },
    );
    if (affected) {
      this.logger.warn(`Video ${videoId} failed: its job had already died`);
    }
  }
}
