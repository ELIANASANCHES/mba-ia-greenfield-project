import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { QueryFailedError } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import { VideoTooLargeException } from '../common/exceptions/domain.exception';
import { StorageService } from '../storage/storage.service';
import type { CreateVideoDto } from './dto/create-video.dto';
import { Video } from './entities/video.entity';
import { VideoUploadsService } from './video-uploads.service';

const USER_ID = 'user-id';
const LIMIT = 10_737_418_240;

function uniqueViolation(column: string): QueryFailedError {
  return Object.assign(new QueryFailedError('INSERT', [], new Error()), {
    code: '23505',
    detail: `Key (${column})=(abc) already exists.`,
  });
}

describe('VideoUploadsService', () => {
  const repository = {
    create: jest.fn((video: Partial<Video>) => ({ ...video })),
    insert: jest.fn(),
  };
  const channelsService = { findByUserId: jest.fn() };
  const storageService = {
    createMultipartUpload: jest.fn(),
    abortMultipartUpload: jest.fn(),
  };

  let service: VideoUploadsService;

  beforeEach(async () => {
    jest.resetAllMocks();
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
    repository.create.mockImplementation((video) => ({ ...video }));
    channelsService.findByUserId.mockResolvedValue({ id: 'channel-id' });
    storageService.createMultipartUpload.mockResolvedValue('upload-id');

    const module = await Test.createTestingModule({
      providers: [
        VideoUploadsService,
        { provide: getRepositoryToken(Video), useValue: repository },
        { provide: ChannelsService, useValue: channelsService },
        { provide: StorageService, useValue: storageService },
      ],
    }).compile();
    service = module.get(VideoUploadsService);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('start', () => {
    const dto: CreateVideoDto = {
      filename: 'aula.mp4',
      content_type: 'video/mp4',
      size_bytes: 1024,
    };

    /** The database fills in `created_at` on insert. */
    const insertSucceeds = (video: Partial<Video>): Promise<void> => {
      video.created_at = new Date();
      return Promise.resolve();
    };

    const insertedPublicIds = (): string[] =>
      repository.insert.mock.calls.map(([video]: [Video]) => video.public_id);

    it.each([
      [1, 1],
      [67_108_864, 1],
      [67_108_865, 2],
      [LIMIT, 160],
    ])('should split %i bytes into %i part(s)', async (size, partCount) => {
      repository.insert.mockImplementation(insertSucceeds);

      const result = await service.start(USER_ID, { ...dto, size_bytes: size });

      expect(result.part_count).toBe(partCount);
    });

    it('should reject a size above the limit before touching storage', async () => {
      await expect(
        service.start(USER_ID, { ...dto, size_bytes: LIMIT + 1 }),
      ).rejects.toThrow(VideoTooLargeException);

      expect(storageService.createMultipartUpload).not.toHaveBeenCalled();
      expect(repository.insert).not.toHaveBeenCalled();
    });

    it('should not open an upload for a user without a channel', async () => {
      channelsService.findByUserId.mockResolvedValue(null);

      await expect(service.start(USER_ID, dto)).rejects.toThrow(
        'has no channel',
      );

      expect(storageService.createMultipartUpload).not.toHaveBeenCalled();
    });

    it('should retry with a new public_id after a collision', async () => {
      repository.insert
        .mockRejectedValueOnce(uniqueViolation('public_id'))
        .mockImplementationOnce(insertSucceeds);

      const result = await service.start(USER_ID, dto);

      const [first, second] = insertedPublicIds();
      expect(second).not.toBe(first);
      expect(result.public_id).toBe(second);
      expect(storageService.createMultipartUpload).toHaveBeenCalledTimes(1);
      expect(storageService.abortMultipartUpload).not.toHaveBeenCalled();
    });

    it('should give up after 5 retries and abort the upload', async () => {
      const error = uniqueViolation('public_id');
      repository.insert.mockRejectedValue(error);

      await expect(service.start(USER_ID, dto)).rejects.toBe(error);

      expect(new Set(insertedPublicIds()).size).toBe(6);
      expect(storageService.abortMultipartUpload).toHaveBeenCalledTimes(1);
    });

    it('should abort the upload without retrying after any other error', async () => {
      const error = new Error('connection lost');
      repository.insert.mockRejectedValue(error);

      await expect(service.start(USER_ID, dto)).rejects.toBe(error);

      expect(repository.insert).toHaveBeenCalledTimes(1);
      expect(storageService.abortMultipartUpload).toHaveBeenCalledWith(
        expect.stringMatching(/^videos\/[0-9a-f-]{36}\/original\.mp4$/),
        'upload-id',
      );
    });

    it('should report the insert error even when the abort also fails', async () => {
      const error = new Error('connection lost');
      repository.insert.mockRejectedValue(error);
      storageService.abortMultipartUpload.mockRejectedValue(
        new Error('storage down'),
      );

      await expect(service.start(USER_ID, dto)).rejects.toBe(error);
    });
  });
});
