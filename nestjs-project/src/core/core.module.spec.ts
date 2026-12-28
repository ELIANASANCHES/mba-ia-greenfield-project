import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import databaseConfig from '../config/database.config';
import redisConfig from '../config/redis.config';
import storageConfig from '../config/storage.config';
import { CoreModule } from './core.module';

describe('CoreModule', () => {
  it('should compile and provide configuration and the database connection', async () => {
    const module = await Test.createTestingModule({
      imports: [CoreModule],
    }).compile();

    expect(module.get(DataSource, { strict: false }).isInitialized).toBe(true);
    for (const config of [databaseConfig, redisConfig, storageConfig]) {
      expect(module.get(config.KEY, { strict: false })).toEqual(config());
    }
    await module.close();
  });
});
