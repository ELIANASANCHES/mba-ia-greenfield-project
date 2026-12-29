import { S3Client } from '@aws-sdk/client-s3';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { VideoNotReadyException } from '../common/exceptions/domain.exception';
import storageConfig from '../config/storage.config';
import {
  S3_INTERNAL_CLIENT,
  S3_PUBLIC_CLIENT,
} from '../storage/storage.constants';
import { StorageService } from '../storage/storage.service';
import { Video, VideoProcessingStatus } from './entities/video.entity';
import { VideosService } from './videos.service';

const PUBLIC_ID = 'abcDEF123_-';
const USER_ID = 'user-id';
const SIX_HOURS_S = 6 * 60 * 60;
const NOT_READY = Object.values(VideoProcessingStatus).filter(
  (status) => status !== VideoProcessingStatus.READY,
);

function buildVideo(fields: Partial<Video> = {}): Partial<Video> {
  return {
    id: 'video-id',
    public_id: PUBLIC_ID,
    processing_status: VideoProcessingStatus.READY,
    original_filename: 'aula.mp4',
    source_key: 'videos/video-id/original.mp4',
    thumbnail_key: 'videos/video-id/thumbnail.jpg',
    ...fields,
  };
}

describe('VideosService', () => {
  const query = {
    innerJoin: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    getOne: jest.fn(),
  };

  let service: VideosService;

  beforeEach(async () => {
    // Signing is local, so the real storage service runs without a network
    const client = new S3Client({
      endpoint: 'http://public.test:9000',
      region: 'us-east-1',
      credentials: { accessKeyId: 'key', secretAccessKey: 'secret' },
      forcePathStyle: true,
    });
    const module = await Test.createTestingModule({
      providers: [
        VideosService,
        StorageService,
        {
          provide: getRepositoryToken(Video),
          useValue: { createQueryBuilder: () => query },
        },
        { provide: S3_INTERNAL_CLIENT, useValue: client },
        { provide: S3_PUBLIC_CLIENT, useValue: client },
        { provide: storageConfig.KEY, useValue: { bucket: 'videos' } },
      ],
    }).compile();
    service = module.get(VideosService);
  });

  describe('getDetails', () => {
    it.each(NOT_READY)(
      'should not return a thumbnail while the video is %s',
      async (status) => {
        query.getOne.mockResolvedValue(
          buildVideo({ processing_status: status }),
        );

        const details = await service.getDetails(PUBLIC_ID, USER_ID);

        expect(details.processing_status).toBe(status);
        expect(details.thumbnail_url).toBeNull();
      },
    );

    it('should sign the thumbnail of a ready video', async () => {
      query.getOne.mockResolvedValue(buildVideo());

      const details = await service.getDetails(PUBLIC_ID, USER_ID);

      const url = new URL(details.thumbnail_url!);
      expect(url.host).toBe('public.test:9000');
      expect(url.pathname).toBe('/videos/videos/video-id/thumbnail.jpg');
      expect(url.searchParams.get('X-Amz-Expires')).toBe(String(SIX_HOURS_S));
    });
  });

  describe.each(['getPlaybackUrl', 'getDownloadUrl'] as const)(
    '%s',
    (method) => {
      it.each(NOT_READY)('should reject a video that is %s', async (status) => {
        query.getOne.mockResolvedValue(
          buildVideo({ processing_status: status }),
        );

        await expect(service[method](PUBLIC_ID, USER_ID)).rejects.toThrow(
          VideoNotReadyException,
        );
      });

      it('should sign the original file for 6 hours', async () => {
        query.getOne.mockResolvedValue(buildVideo());
        const before = Date.now();

        const result = await service[method](PUBLIC_ID, USER_ID);

        const url = new URL(result.url);
        expect(url.host).toBe('public.test:9000');
        expect(url.pathname).toBe('/videos/videos/video-id/original.mp4');
        expect(url.searchParams.get('X-Amz-Expires')).toBe(String(SIX_HOURS_S));
        const lifetime = result.expires_at.getTime() - before;
        expect(lifetime).toBeGreaterThanOrEqual(SIX_HOURS_S * 1000);
        expect(lifetime).toBeLessThan(SIX_HOURS_S * 1000 + 5_000);
      });
    },
  );

  describe('attachment filename', () => {
    async function getDisposition(filename: string): Promise<string | null> {
      query.getOne.mockResolvedValue(
        buildVideo({ original_filename: filename }),
      );
      const { url } = await service.getDownloadUrl(PUBLIC_ID, USER_ID);
      return new URL(url).searchParams.get('response-content-disposition');
    }

    it('should encode accents and quotes', async () => {
      await expect(getDisposition('Lição "1".mp4')).resolves.toBe(
        `attachment; filename="Li__o _1_.mp4"; filename*=UTF-8''Li%C3%A7%C3%A3o%20%221%22.mp4`,
      );
    });

    it('should not set it on the playback URL', async () => {
      query.getOne.mockResolvedValue(buildVideo());

      const { url } = await service.getPlaybackUrl(PUBLIC_ID, USER_ID);

      expect(url).not.toContain('response-content-disposition');
    });
  });
});
