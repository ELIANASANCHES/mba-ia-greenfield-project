import { Module } from '@nestjs/common';
import { StorageModule } from '../storage/storage.module';
import { VideoJobsModule } from '../video-jobs/video-jobs.module';
import { VideosModule } from '../videos/videos.module';
import { FfmpegService } from './ffmpeg.service';
import { VideoProcessingProcessor } from './video-processing.processor';
import { VideoProcessingService } from './video-processing.service';

/** Imported only by `WorkerModule`: the API never runs FFmpeg. */
@Module({
  imports: [VideosModule, StorageModule, VideoJobsModule],
  providers: [FfmpegService, VideoProcessingService, VideoProcessingProcessor],
  exports: [FfmpegService],
})
export class VideoProcessingModule {}
