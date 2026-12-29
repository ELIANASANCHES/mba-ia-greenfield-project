import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { StorageService } from '../storage/storage.service';
import { Video, VideoProcessingStatus } from '../videos/entities/video.entity';
import { FfmpegService } from './ffmpeg.service';
import {
  InvalidMediaError,
  TransientProcessingError,
} from './video-processing.errors';
import { VideoProcessingService } from './video-processing.service';

const VIDEO_ID = 'video-id';
const SOURCE_KEY = `videos/${VIDEO_ID}/original.mp4`;

describe('VideoProcessingService', () => {
  const repository = {
    update: jest.fn(),
    findOneBy: jest.fn(),
    findOneByOrFail: jest.fn(),
  };
  const storageService = {
    presignInternalGetObject: jest.fn(),
    putObject: jest.fn(),
    deleteObject: jest.fn(),
  };
  const ffmpegService = { probe: jest.fn(), extractThumbnail: jest.fn() };

  let service: VideoProcessingService;

  beforeEach(async () => {
    jest.resetAllMocks();
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
    const video = {
      id: VIDEO_ID,
      source_key: SOURCE_KEY,
      content_type: 'video/mp4',
    };
    repository.update.mockResolvedValue({ affected: 1 });
    repository.findOneBy.mockResolvedValue(video);
    repository.findOneByOrFail.mockResolvedValue(video);
    ffmpegService.probe.mockResolvedValue({
      container: 'mp4',
      durationSeconds: 20,
      width: 1920,
      height: 1080,
      videoCodec: 'h264',
      audioCodec: null,
      bitrate: 1000,
    });
    ffmpegService.extractThumbnail.mockResolvedValue(Buffer.from('jpeg'));

    const module = await Test.createTestingModule({
      providers: [
        VideoProcessingService,
        { provide: getRepositoryToken(Video), useValue: repository },
        { provide: StorageService, useValue: storageService },
        { provide: FfmpegService, useValue: ffmpegService },
      ],
    }).compile();
    service = module.get(VideoProcessingService);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  /** Statuses written, in order. */
  function writtenStatuses(): unknown[] {
    return repository.update.mock.calls.map(
      ([, changes]: [unknown, Partial<Video>]) => changes.processing_status,
    );
  }

  it('should skip a video that is not waiting for processing', async () => {
    repository.update.mockResolvedValue({ affected: 0 });

    await service.process(VIDEO_ID, { isLastAttempt: true });

    expect(ffmpegService.probe).not.toHaveBeenCalled();
    expect(repository.update).toHaveBeenCalledTimes(1);
  });

  it('should store the thumbnail before the video becomes ready', async () => {
    storageService.putObject.mockImplementation(() => {
      expect(writtenStatuses()).toEqual([VideoProcessingStatus.PROCESSING]);
    });

    await service.process(VIDEO_ID, { isLastAttempt: false });

    expect(storageService.putObject).toHaveBeenCalledTimes(1);
    expect(writtenStatuses()).toEqual([
      VideoProcessingStatus.PROCESSING,
      VideoProcessingStatus.READY,
    ]);
  });

  describe('permanent error', () => {
    const error = new InvalidMediaError('broken');

    beforeEach(() => {
      ffmpegService.probe.mockRejectedValue(error);
    });

    it('should fail the video at once and then delete the original', async () => {
      storageService.deleteObject.mockImplementation(() => {
        expect(writtenStatuses()).toContain(VideoProcessingStatus.FAILED);
      });

      await expect(
        service.process(VIDEO_ID, { isLastAttempt: false }),
      ).rejects.toBe(error);

      expect(repository.update).toHaveBeenLastCalledWith(expect.anything(), {
        processing_status: VideoProcessingStatus.FAILED,
        failure_code: 'INVALID_MEDIA',
      });
      expect(storageService.deleteObject).toHaveBeenCalledWith(SOURCE_KEY);
    });

    it('should keep the original when another run already ended the video', async () => {
      repository.update
        .mockResolvedValueOnce({ affected: 1 })
        .mockResolvedValueOnce({ affected: 0 });

      await expect(
        service.process(VIDEO_ID, { isLastAttempt: false }),
      ).rejects.toBe(error);

      expect(storageService.deleteObject).not.toHaveBeenCalled();
    });

    it('should not change the result when the deletion fails', async () => {
      storageService.deleteObject.mockRejectedValue(new Error('storage down'));

      await expect(
        service.process(VIDEO_ID, { isLastAttempt: false }),
      ).rejects.toBe(error);

      expect(writtenStatuses()).toEqual([
        VideoProcessingStatus.PROCESSING,
        VideoProcessingStatus.FAILED,
      ]);
    });
  });

  describe.each([
    ['a classified error', new TransientProcessingError('timeout')],
    ['an unknown error', new Error('storage down')],
  ])('transient error: %s', (_name, error) => {
    beforeEach(() => {
      ffmpegService.probe.mockRejectedValue(error);
    });

    it('should leave the video in processing before the last attempt', async () => {
      await expect(
        service.process(VIDEO_ID, { isLastAttempt: false }),
      ).rejects.toBe(error);

      expect(writtenStatuses()).toEqual([VideoProcessingStatus.PROCESSING]);
      expect(storageService.deleteObject).not.toHaveBeenCalled();
    });

    it('should fail the video on the last attempt and keep the original', async () => {
      await expect(
        service.process(VIDEO_ID, { isLastAttempt: true }),
      ).rejects.toBe(error);

      expect(repository.update).toHaveBeenLastCalledWith(expect.anything(), {
        processing_status: VideoProcessingStatus.FAILED,
        failure_code: 'PROCESSING_FAILED',
      });
      expect(storageService.deleteObject).not.toHaveBeenCalled();
    });
  });
});
