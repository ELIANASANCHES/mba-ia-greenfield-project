import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Job } from 'bullmq';
import { UploadCleanupService } from './upload-cleanup.service';
import { VideoMaintenanceProcessor } from './video-maintenance.processor';
import { VideoReconciliationService } from './video-reconciliation.service';

const job = (name: string) => ({ name }) as Job;

describe('VideoMaintenanceProcessor', () => {
  const reconciliationService = {
    findStuckVideoIds: jest.fn(),
    reconcile: jest.fn(),
  };
  const cleanupService = { findExpiredVideoIds: jest.fn(), expire: jest.fn() };

  let processor: VideoMaintenanceProcessor;
  let logError: jest.SpyInstance;

  beforeEach(async () => {
    jest.resetAllMocks();
    logError = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    reconciliationService.findStuckVideoIds.mockResolvedValue(['a', 'b']);
    cleanupService.findExpiredVideoIds.mockResolvedValue(['c', 'd']);

    const module = await Test.createTestingModule({
      providers: [
        VideoMaintenanceProcessor,
        {
          provide: VideoReconciliationService,
          useValue: reconciliationService,
        },
        { provide: UploadCleanupService, useValue: cleanupService },
      ],
    }).compile();
    processor = module.get(VideoMaintenanceProcessor);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('should only reconcile stuck videos on reconcile-video-jobs', async () => {
    await processor.process(job('reconcile-video-jobs'));

    expect(reconciliationService.reconcile.mock.calls).toEqual([['a'], ['b']]);
    expect(cleanupService.expire).not.toHaveBeenCalled();
  });

  it('should only close expired uploads on cleanup-abandoned-uploads', async () => {
    await processor.process(job('cleanup-abandoned-uploads'));

    expect(cleanupService.expire.mock.calls).toEqual([['c'], ['d']]);
    expect(reconciliationService.reconcile).not.toHaveBeenCalled();
  });

  it.each([
    ['reconcile-video-jobs', reconciliationService.reconcile],
    ['cleanup-abandoned-uploads', cleanupService.expire],
  ])(
    'should log the failure of one video in %s and go on',
    async (name, run) => {
      run.mockRejectedValueOnce(new Error('storage down'));

      await processor.process(job(name));

      expect(run).toHaveBeenCalledTimes(2);
      expect(logError).toHaveBeenCalledTimes(1);
    },
  );

  it('should refuse an unknown job', async () => {
    await expect(processor.process(job('other'))).rejects.toThrow('other');
  });
});
