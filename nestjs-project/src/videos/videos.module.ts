import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ChannelsModule } from '../channels/channels.module';
import { StorageModule } from '../storage/storage.module';
import { UsersModule } from '../users/users.module';
import { VideoJobsModule } from '../video-jobs/video-jobs.module';
import { Video } from './entities/video.entity';
import { VideoUploadsService } from './video-uploads.service';
import { VideosController } from './videos.controller';
import { VideosService } from './videos.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([Video]),
    ChannelsModule,
    UsersModule,
    StorageModule,
    VideoJobsModule,
  ],
  controllers: [VideosController],
  providers: [VideosService, VideoUploadsService],
  exports: [TypeOrmModule],
})
export class VideosModule {}
