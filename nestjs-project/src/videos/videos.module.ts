import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ChannelsModule } from '../channels/channels.module';
import { UsersModule } from '../users/users.module';
import { Video } from './entities/video.entity';

@Module({
  imports: [TypeOrmModule.forFeature([Video]), ChannelsModule, UsersModule],
  exports: [TypeOrmModule],
})
export class VideosModule {}
