import { randomUUID } from 'node:crypto';
import { BullModule, getQueueToken } from '@nestjs/bullmq';
import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import type { Queue } from 'bullmq';
import { DataSource } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import redisConfig from '../config/redis.config';
import storageConfig from '../config/storage.config';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { User } from '../users/entities/user.entity';
import { VIDEO_QUEUES } from '../video-jobs/video-jobs.constants';
import { Video } from '../videos/entities/video.entity';
import { VideoMaintenanceModule } from './video-maintenance.module';

const ALL_ENTITIES = [User, Channel, Video, RefreshToken, VerificationToken];

describe('VideoMaintenanceModule (integration)', () => {
  // Keeps test schedules apart from the development ones
  const prefix = `maintenance-test-${randomUUID()}`;
  const workers: TestingModule[] = [];

  async function startWorker(): Promise<Queue> {
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
        TypeOrmModule.forRoot(createTestDataSource(ALL_ENTITIES).options),
        BullModule.forRoot({ connection: redisConfig(), prefix }),
        VideoMaintenanceModule,
      ],
    }).compile();
    workers.push(module);
    // The tasks run as soon as they are scheduled
    await cleanAllTables(module.get(DataSource));
    await module.init();
    return module.get<Queue>(getQueueToken(VIDEO_QUEUES.MAINTENANCE));
  }

  afterAll(async () => {
    const queue = workers[0].get<Queue>(
      getQueueToken(VIDEO_QUEUES.MAINTENANCE),
    );
    for (const { key } of await queue.getJobSchedulers()) {
      await queue.removeJobScheduler(key);
    }
    await queue.obliterate({ force: true });
    await workers[0]
      .get<Queue>(getQueueToken(VIDEO_QUEUES.PROCESSING), { strict: false })
      .obliterate({ force: true });
    for (const worker of workers) {
      await worker.close();
    }
  });

  it('should leave one schedule per task when two workers start', async () => {
    await startWorker();
    const queue = await startWorker();

    const schedules = await queue.getJobSchedulers();
    expect(schedules).toHaveLength(2);
    expect(
      Object.fromEntries(schedules.map(({ key, every }) => [key, every])),
    ).toEqual({
      'reconcile-video-jobs': 5 * 60 * 1000,
      'cleanup-abandoned-uploads': 60 * 60 * 1000,
    });
  });
});
