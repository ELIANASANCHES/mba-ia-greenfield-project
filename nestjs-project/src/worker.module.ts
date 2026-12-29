import { Module } from '@nestjs/common';
import { CoreModule } from './core/core.module';

/** Root module of the video worker process, which serves no HTTP. */
@Module({
  imports: [CoreModule],
})
export class WorkerModule {}
