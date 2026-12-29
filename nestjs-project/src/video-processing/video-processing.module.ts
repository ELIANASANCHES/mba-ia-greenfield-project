import { Module } from '@nestjs/common';
import { FfmpegService } from './ffmpeg.service';

/** Imported only by `WorkerModule`: the API never runs FFmpeg. */
@Module({
  providers: [FfmpegService],
  exports: [FfmpegService],
})
export class VideoProcessingModule {}
