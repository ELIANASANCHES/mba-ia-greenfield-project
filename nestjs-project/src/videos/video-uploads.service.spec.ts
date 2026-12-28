import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { QueryFailedError } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import {
  InvalidUploadPartsException,
  UploadNotInProgressException,
  VideoTooLargeException,
} from '../common/exceptions/domain.exception';
import { MultipartUploadNotFoundError } from '../storage/storage.errors';
import { StorageService } from '../storage/storage.service';
import type { CreateVideoDto } from './dto/create-video.dto';
import { Video, VideoProcessingStatus } from './entities/video.entity';
import { VideoUploadsService } from './video-uploads.service';
import { VideosService } from './videos.service';

const USER_ID = 'user-id';
const LIMIT = 10_737_418_240;
const PART_SIZE = 67_108_864;
const HOUR_MS = 60 * 60 * 1000;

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
  const videosService = { findOwned: jest.fn() };
  const channelsService = { findByUserId: jest.fn() };
  const storageService = {
    createMultipartUpload: jest.fn(),
    abortMultipartUpload: jest.fn(),
    presignUploadPart: jest.fn(),
    listParts: jest.fn(),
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
        { provide: VideosService, useValue: videosService },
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

  /** A 2-part video whose upload is open. */
  function makeOpenUpload(overrides: Partial<Video> = {}): Partial<Video> {
    return {
      id: 'video-id',
      public_id: 'public-id',
      processing_status: VideoProcessingStatus.UPLOADING,
      source_key: 'videos/video-id/original.mp4',
      upload_id: 'upload-id',
      size_bytes: PART_SIZE + 1,
      created_at: new Date(),
      ...overrides,
    };
  }

  const closedUploads: [string, Partial<Video>][] = [
    [
      'the video is already uploaded',
      { processing_status: VideoProcessingStatus.UPLOADED, upload_id: null },
    ],
    [
      'the video failed',
      { processing_status: VideoProcessingStatus.FAILED, upload_id: null },
    ],
    [
      'the 24h window has elapsed',
      { created_at: new Date(Date.now() - 24 * HOUR_MS) },
    ],
  ];

  describe('getPartUrls', () => {
    beforeEach(() => {
      videosService.findOwned.mockResolvedValue(makeOpenUpload());
      storageService.presignUploadPart.mockImplementation(
        (_key: string, _uploadId: string, partNumber: number) =>
          Promise.resolve(`http://storage/${partNumber}`),
      );
    });

    it('should sign up to the last part, in the order requested', async () => {
      const result = await service.getPartUrls('public-id', USER_ID, {
        part_numbers: [2, 1],
      });

      expect(result.urls).toEqual([
        { part_number: 2, url: 'http://storage/2' },
        { part_number: 1, url: 'http://storage/1' },
      ]);
    });

    it('should reject a part number above the part count', async () => {
      await expect(
        service.getPartUrls('public-id', USER_ID, { part_numbers: [1, 3] }),
      ).rejects.toThrow(InvalidUploadPartsException);

      expect(storageService.presignUploadPart).not.toHaveBeenCalled();
    });

    it('should still accept an upload just before 24h', async () => {
      videosService.findOwned.mockResolvedValue(
        makeOpenUpload({
          created_at: new Date(Date.now() - 24 * HOUR_MS + 60_000),
        }),
      );

      await expect(
        service.getPartUrls('public-id', USER_ID, { part_numbers: [1] }),
      ).resolves.toBeDefined();
    });

    it.each(closedUploads)('should refuse when %s', async (_, overrides) => {
      videosService.findOwned.mockResolvedValue(makeOpenUpload(overrides));

      await expect(
        service.getPartUrls('public-id', USER_ID, { part_numbers: [1] }),
      ).rejects.toThrow(UploadNotInProgressException);
    });
  });

  describe('listParts', () => {
    it.each(closedUploads)('should refuse when %s', async (_, overrides) => {
      videosService.findOwned.mockResolvedValue(makeOpenUpload(overrides));

      await expect(service.listParts('public-id', USER_ID)).rejects.toThrow(
        UploadNotInProgressException,
      );
      expect(storageService.listParts).not.toHaveBeenCalled();
    });

    it('should refuse when storage no longer has the upload', async () => {
      videosService.findOwned.mockResolvedValue(makeOpenUpload());
      storageService.listParts.mockRejectedValue(
        new MultipartUploadNotFoundError('key'),
      );

      await expect(service.listParts('public-id', USER_ID)).rejects.toThrow(
        UploadNotInProgressException,
      );
    });
  });
});
