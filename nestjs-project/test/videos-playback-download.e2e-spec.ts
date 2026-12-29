import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import request from 'supertest';
import { Channel } from '../src/channels/entities/channel.entity';
import { StorageService } from '../src/storage/storage.service';
import { User } from '../src/users/entities/user.entity';
import {
  Video,
  VideoProcessingStatus,
} from '../src/videos/entities/video.entity';
import { generatePublicId } from '../src/videos/public-id.util';
import { VideosE2eContext } from './videos-e2e.helper';

const OWNER_EMAIL = 'owner@example.com';
const SIX_HOURS_MS = 6 * 60 * 60 * 1000;
const RATE_LIMIT = 100;
const SOURCE = Buffer.from(Array.from({ length: 2048 }, (_, i) => i % 256));
const THUMBNAIL = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x01, 0x02, 0xff, 0xd9]);
const METADATA = {
  duration_seconds: 12.5,
  width: 1920,
  height: 1080,
  video_codec: 'h264',
  audio_codec: 'aac',
  bitrate: 4_500_000,
};

interface UrlBody {
  url: string;
  expires_at: string;
}

interface Schema {
  $ref?: string;
  properties?: Record<string, Schema>;
  items?: Schema;
}

interface OpenApiDocument {
  paths: Record<
    string,
    Record<
      string,
      { requestBody?: { content: Record<string, { schema: Schema }> } }
    >
  >;
  components: { schemas: Record<string, Schema> };
}

describe('videos-playback-download', () => {
  let context: VideosE2eContext;
  let token: string;

  beforeAll(async () => {
    context = await VideosE2eContext.create();
  });

  beforeEach(async () => {
    await context.reset();
    token = await context.signIn(OWNER_EMAIL);
  });

  afterAll(async () => {
    await context.close();
  });

  function get(path: string, accessToken = token): request.Test {
    return request(context.app.getHttpServer())
      .get(path)
      .auth(accessToken, { type: 'bearer' });
  }

  /** Saves a video in the owner's channel, as the worker would leave it. */
  async function insertVideo(fields: Partial<Video>): Promise<Video> {
    const user = await context.dataSource
      .getRepository(User)
      .findOneByOrFail({ email: OWNER_EMAIL });
    const channel = await context.dataSource
      .getRepository(Channel)
      .findOneByOrFail({ user_id: user.id });
    const id = randomUUID();
    return context.dataSource.getRepository(Video).save({
      id,
      public_id: generatePublicId(),
      channel_id: channel.id,
      original_filename: 'aula.mp4',
      content_type: 'video/mp4',
      source_key: `videos/${id}/original.mp4`,
      size_bytes: SOURCE.length,
      ...fields,
    });
  }

  async function insertReadyVideo(fields: Partial<Video> = {}): Promise<Video> {
    const thumbnailKey = `videos/${randomUUID()}/thumbnail.jpg`;
    const video = await insertVideo({
      processing_status: VideoProcessingStatus.READY,
      thumbnail_key: thumbnailKey,
      ...METADATA,
      ...fields,
    });
    const storageService = context.app.get(StorageService, { strict: false });
    await storageService.putObject(video.source_key, SOURCE, 'video/mp4');
    await storageService.putObject(thumbnailKey, THUMBNAIL, 'image/jpeg');
    return video;
  }

  async function readBody(response: Response): Promise<Buffer> {
    return Buffer.from(await response.arrayBuffer());
  }

  function expectSixHoursFrom(requestedAt: number, expiresAt: string): void {
    const drift = Date.parse(expiresAt) - requestedAt - SIX_HOURS_MS;
    expect(Math.abs(drift)).toBeLessThan(5_000);
  }

  // 1. GET /videos/{publicId}

  it('returns-metadata-and-thumbnail-when-ready', async () => {
    const video = await insertReadyVideo();

    const response = await get(`/videos/${video.public_id}`).expect(200);

    const body = response.body as Record<string, unknown>;
    expect(body).toMatchObject({
      public_id: video.public_id,
      processing_status: 'ready',
      publication_status: 'draft',
      failure_code: null,
      original_filename: 'aula.mp4',
      content_type: 'video/mp4',
      size_bytes: SOURCE.length,
      ...METADATA,
    });
    for (const internal of ['id', 'upload_id', 'source_key', 'thumbnail_key']) {
      expect(body).not.toHaveProperty(internal);
    }

    const thumbnail = await fetch(body.thumbnail_url as string);
    expect(thumbnail.status).toBe(200);
    const content = await readBody(thumbnail);
    expect(content).toEqual(THUMBNAIL);
    expect(content.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
  });

  it('returns-failure-code-when-rejected', async () => {
    const video = await insertVideo({
      processing_status: VideoProcessingStatus.FAILED,
      failure_code: 'UNSUPPORTED_FORMAT',
    });

    const response = await get(`/videos/${video.public_id}`).expect(200);

    expect(response.body).toMatchObject({
      processing_status: 'failed',
      failure_code: 'UNSUPPORTED_FORMAT',
      thumbnail_url: null,
    });
  });

  // 2. Playback and download URLs

  it('playback-url-answers-range-requests', async () => {
    const video = await insertReadyVideo();
    const requestedAt = Date.now();

    const response = await get(
      `/videos/${video.public_id}/playback-url`,
    ).expect(200);

    const { url, expires_at } = response.body as UrlBody;
    expectSixHoursFrom(requestedAt, expires_at);
    expect(new URL(url).searchParams.get('X-Amz-Expires')).toBe('21600');

    const partial = await fetch(url, { headers: { Range: 'bytes=0-99' } });
    expect(partial.status).toBe(206);
    expect(await readBody(partial)).toEqual(SOURCE.subarray(0, 100));
  });

  it('download-url-keeps-original-name', async () => {
    const filename = 'Introdução à programação.mp4';
    const video = await insertReadyVideo({ original_filename: filename });
    const requestedAt = Date.now();

    const response = await get(
      `/videos/${video.public_id}/download-url`,
    ).expect(200);

    const { url, expires_at } = response.body as UrlBody;
    expectSixHoursFrom(requestedAt, expires_at);

    const file = await fetch(url);
    expect(file.status).toBe(200);
    expect(await readBody(file)).toEqual(SOURCE);
    const disposition = file.headers.get('content-disposition')!;
    expect(disposition).toMatch(/^attachment/);
    const encoded = /filename\*=UTF-8''([^;]+)/.exec(disposition)![1];
    expect(decodeURIComponent(encoded)).toBe(filename);
  });

  it('refuses-urls-while-processing', async () => {
    const video = await insertVideo({
      processing_status: VideoProcessingStatus.PROCESSING,
    });

    for (const operation of ['playback-url', 'download-url']) {
      const response = await get(
        `/videos/${video.public_id}/${operation}`,
      ).expect(409);
      expect(response.body).toMatchObject({ error: 'VIDEO_NOT_READY' });
    }
  });

  // 3. Access rules for the three endpoints

  it('hides-videos-and-requires-token', async () => {
    const video = await insertReadyVideo();
    const otherToken = await context.signIn('other@example.com');
    const paths = ['', '/playback-url', '/download-url'].map(
      (suffix) => `/videos/${video.public_id}${suffix}`,
    );

    for (const path of paths) {
      const response = await get(path, otherToken).expect(404);
      expect(response.body).toMatchObject({ error: 'VIDEO_NOT_FOUND' });
    }
    for (const path of paths) {
      await request(context.app.getHttpServer()).get(path).expect(401);
    }
  });

  // 4. Rate limit

  it('refuses-101st-status-request-in-a-minute', async () => {
    const video = await insertVideo({});
    const path = `/videos/${video.public_id}`;

    for (let i = 0; i < RATE_LIMIT; i++) {
      await get(path).expect(200);
    }

    await get(path).expect(429);
  });

  // 5. Published API contract

  it('openapi-file-describes-video-endpoints', () => {
    // Generated documents have empty request DTOs here: ts-jest runs no plugin
    const document = JSON.parse(
      readFileSync(join(__dirname, '../openapi.json'), 'utf-8'),
    ) as OpenApiDocument;
    const resolve = (schema: Schema): Schema =>
      schema.$ref
        ? document.components.schemas[schema.$ref.split('/').pop()!]
        : schema;
    const getRequestFields = (path: string): Record<string, Schema> => {
      const { requestBody } = document.paths[path].post;
      return resolve(requestBody!.content['application/json'].schema)
        .properties!;
    };

    const operations = Object.entries(document.paths)
      .filter(([path]) => path.startsWith('/videos'))
      .flatMap(([path, methods]) =>
        Object.keys(methods).map((method) => `${method.toUpperCase()} ${path}`),
      );
    expect(operations.sort()).toEqual(
      [
        'POST /videos',
        'POST /videos/{publicId}/upload/part-urls',
        'GET /videos/{publicId}/upload/parts',
        'POST /videos/{publicId}/upload/complete',
        'GET /videos/{publicId}',
        'GET /videos/{publicId}/playback-url',
        'GET /videos/{publicId}/download-url',
      ].sort(),
    );

    expect(Object.keys(getRequestFields('/videos')).sort()).toEqual([
      'content_type',
      'filename',
      'size_bytes',
    ]);
    expect(
      Object.keys(getRequestFields('/videos/{publicId}/upload/part-urls')),
    ).toEqual(['part_numbers']);
    const completeFields = getRequestFields(
      '/videos/{publicId}/upload/complete',
    );
    expect(Object.keys(completeFields)).toEqual(['parts']);
    expect(
      Object.keys(resolve(completeFields.parts.items!).properties!).sort(),
    ).toEqual(['etag', 'part_number']);
  });
});
