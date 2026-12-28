import request from 'supertest';
import { Video } from '../src/videos/entities/video.entity';
import { VideosE2eContext } from './videos-e2e.helper';

const HOUR_MS = 60 * 60 * 1000;
const TWO_PARTS = 67108865;
const THREE_PARTS = 134217729;
const UNKNOWN_ID = 'unknown_id_';

// Same limit as the other suites; the default 5s is short for the app to start
jest.setTimeout(30_000);

describe('videos-upload-parts', () => {
  let context: VideosE2eContext;
  let token: string;

  beforeAll(async () => {
    context = await VideosE2eContext.create();
  });

  beforeEach(async () => {
    await context.reset();
    token = await context.signIn('owner@example.com');
  });

  afterAll(async () => {
    await context.close();
  });

  function postPartUrls(
    publicId: string,
    partNumbers: number[],
    accessToken = token,
  ): request.Test {
    return request(context.app.getHttpServer())
      .post(`/videos/${publicId}/upload/part-urls`)
      .auth(accessToken, { type: 'bearer' })
      .send({ part_numbers: partNumbers });
  }

  function getParts(publicId: string, accessToken = token): request.Test {
    return request(context.app.getHttpServer())
      .get(`/videos/${publicId}/upload/parts`)
      .auth(accessToken, { type: 'bearer' });
  }

  // 1. POST /videos/{publicId}/upload/part-urls

  it('issues-urls-that-accept-parts', async () => {
    const publicId = await context.createVideo(token, TWO_PARTS);

    const response = await postPartUrls(publicId, [1, 2]).expect(200);

    const body = response.body as {
      urls: { part_number: number; url: string }[];
      expires_at: string;
    };
    expect(body.urls.map((item) => item.part_number)).toEqual([1, 2]);
    const expiresIn = Date.parse(body.expires_at) - Date.now();
    expect(Math.abs(expiresIn - HOUR_MS)).toBeLessThan(5_000);

    const publicHost = new URL(process.env.STORAGE_PUBLIC_ENDPOINT!).host;
    for (const { url } of body.urls) {
      expect(new URL(url).host).toBe(publicHost);
      const upload = await fetch(url, { method: 'PUT', body: 'part' });
      expect(upload.status).toBe(200);
      expect(upload.headers.get('etag')).toBeTruthy();
    }
  });

  it('rejects-part-number-above-part-count', async () => {
    const publicId = await context.createVideo(token, TWO_PARTS);

    const response = await postPartUrls(publicId, [1, 3]).expect(422);

    expect(response.body).toMatchObject({ error: 'INVALID_UPLOAD_PARTS' });
  });

  it('rejects-invalid-part-lists', async () => {
    const publicId = await context.createVideo(token, TWO_PARTS);
    const tooMany = Array.from({ length: 101 }, (_, index) => index + 1);

    for (const partNumbers of [[], [1, 1], tooMany]) {
      const response = await postPartUrls(publicId, partNumbers).expect(400);
      expect(response.body).toMatchObject({ error: 'VALIDATION_ERROR' });
    }
  });

  // 2. GET /videos/{publicId}/upload/parts

  it('lists-only-stored-parts', async () => {
    const publicId = await context.createVideo(token, THREE_PARTS);
    const firstEtag = await context.sendPart(token, publicId, 1, 10);
    const thirdEtag = await context.sendPart(token, publicId, 3, 20);

    const response = await getParts(publicId).expect(200);

    expect(response.body).toMatchObject({
      parts: [
        { part_number: 1, etag: firstEtag, size_bytes: 10 },
        { part_number: 3, etag: thirdEtag, size_bytes: 20 },
      ],
      part_count: 3,
      part_size_bytes: 67108864,
    });
  });

  // 3. Access rules for both endpoints

  it('hides-videos-of-other-users', async () => {
    const publicId = await context.createVideo(token, TWO_PARTS);
    const otherToken = await context.signIn('other@example.com');

    const foreignUrls = await postPartUrls(publicId, [1], otherToken);
    const unknownUrls = await postPartUrls(UNKNOWN_ID, [1], otherToken);
    expect(foreignUrls.status).toBe(404);
    expect(foreignUrls.body).toMatchObject({ error: 'VIDEO_NOT_FOUND' });
    expect(unknownUrls.status).toBe(404);
    expect(unknownUrls.body).toEqual(foreignUrls.body);

    const foreignParts = await getParts(publicId, otherToken);
    const unknownParts = await getParts(UNKNOWN_ID, otherToken);
    expect(foreignParts.status).toBe(404);
    expect(foreignParts.body).toMatchObject({ error: 'VIDEO_NOT_FOUND' });
    expect(unknownParts.status).toBe(404);
    expect(unknownParts.body).toEqual(foreignParts.body);
  });

  it('refuses-both-after-24h', async () => {
    const publicId = await context.createVideo(token, TWO_PARTS);
    await context.dataSource
      .getRepository(Video)
      .update(
        { public_id: publicId },
        { created_at: new Date(Date.now() - 24 * HOUR_MS - 60_000) },
      );

    const urls = await postPartUrls(publicId, [1]).expect(409);
    expect(urls.body).toMatchObject({ error: 'UPLOAD_NOT_IN_PROGRESS' });

    const parts = await getParts(publicId).expect(409);
    expect(parts.body).toMatchObject({ error: 'UPLOAD_NOT_IN_PROGRESS' });
  });

  it('requires-access-token', async () => {
    const publicId = await context.createVideo(token, TWO_PARTS);
    const server = context.app.getHttpServer();

    await request(server)
      .post(`/videos/${publicId}/upload/part-urls`)
      .send({ part_numbers: [1] })
      .expect(401);
    await request(server).get(`/videos/${publicId}/upload/parts`).expect(401);
  });
});
