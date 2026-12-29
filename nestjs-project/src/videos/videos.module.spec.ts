import { BullModule, getQueueToken } from '@nestjs/bullmq';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { getRepositoryToken, TypeOrmModule } from '@nestjs/typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import storageConfig from '../config/storage.config';
import { createTestDataSource } from '../test/create-test-data-source';
import { User } from '../users/entities/user.entity';
import { VIDEO_QUEUES } from '../video-jobs/video-jobs.constants';
import { Video } from './entities/video.entity';
import { VideosController } from './videos.controller';
import { VideosModule } from './videos.module';

const ALL_ENTITIES = [User, Channel, Video, RefreshToken, VerificationToken];

describe('VideosModule', () => {
  it('should compile and provide the Video repository and controller', async () => {
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
        TypeOrmModule.forRoot(createTestDataSource(ALL_ENTITIES).options),
        BullModule.forRoot({ connection: {} }),
        VideosModule,
      ],
    })
      // A real queue connects to Redis as soon as it is created
      .overrideProvider(getQueueToken(VIDEO_QUEUES.PROCESSING))
      .useValue({})
      .compile();

    expect(module.get(getRepositoryToken(Video))).toBeDefined();
    expect(module.get(VideosController)).toBeInstanceOf(VideosController);
    await module.close();
  }, 30000);
});
