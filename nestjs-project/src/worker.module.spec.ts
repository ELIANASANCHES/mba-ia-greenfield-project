import { HttpAdapterHost } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { WorkerModule } from './worker.module';

describe('WorkerModule', () => {
  it('should compile with the shared core and without an HTTP server', async () => {
    const module = await Test.createTestingModule({
      imports: [WorkerModule],
    }).compile();

    expect(module.get(DataSource, { strict: false }).isInitialized).toBe(true);
    expect(
      module.get(HttpAdapterHost, { strict: false }).httpAdapter,
    ).toBeUndefined();
    await module.close();
  });
});
