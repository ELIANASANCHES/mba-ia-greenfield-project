import { Module } from '@nestjs/common';
import { CoreModule } from './core/core.module';
import { VideoProcessingModule } from './video-processing/video-processing.module';

/** Root module of the video worker process, which serves no HTTP. */
@Module({
  imports: [CoreModule, VideoProcessingModule],
})
export class WorkerModule {}
