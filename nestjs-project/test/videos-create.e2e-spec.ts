import request from 'supertest';
import { Channel } from '../src/channels/entities/channel.entity';
import { Video } from '../src/videos/entities/video.entity';
import { VideosE2eContext } from './videos-e2e.helper';

const DAY_MS = 24 * 60 * 60 * 1000;

// Same limit as the other suites; the default 5s is short for the app to start
jest.setTimeout(30_000);

describe('videos-create', () => {
  const validBody = {
    filename: 'aula.mp4',
    content_type: 'video/mp4',
    size_bytes: 1048576,
  };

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

  function createVideo(body: object, accessToken = token): request.Test {
    return request(context.app.getHttpServer())
      .post('/videos')
      .auth(accessToken, { type: 'bearer' })
      .send(body);
  }

  const countVideos = (): Promise<number> =>
    context.dataSource.getRepository(Video).count();

  // 1. POST /videos

  it('creates-draft-in-callers-channel', async () => {
    await context.signIn('other@example.com');

    const response = await createVideo(validBody).expect(201);

    const body = response.body as Record<string, string>;
    expect(body).toEqual({
      public_id: expect.stringMatching(/^[A-Za-z0-9_-]{11}$/),
      processing_status: 'uploading',
      publication_status: 'draft',
      part_size_bytes: 67108864,
      part_count: 1,
      upload_expires_at: expect.any(String),
    });
    const expiresIn = Date.parse(body.upload_expires_at) - Date.now();
    expect(Math.abs(expiresIn - DAY_MS)).toBeLessThan(5_000);

    const video = await context.dataSource
      .getRepository(Video)
      .findOneByOrFail({ public_id: body.public_id });
    const channel = await context.dataSource
      .getRepository(Channel)
      .findOneByOrFail({ user: { email: 'owner@example.com' } });
    expect(video.channel_id).toBe(channel.id);
  });

  it('accepts-exactly-10-gib', async () => {
    const response = await createVideo({
      ...validBody,
      size_bytes: 10737418240,
    }).expect(201);

    expect(response.body).toMatchObject({ part_count: 160 });
  });

  it('rejects-one-byte-above-10-gib', async () => {
    const response = await createVideo({
      ...validBody,
      size_bytes: 10737418241,
    }).expect(413);

    expect(response.body).toMatchObject({ error: 'VIDEO_TOO_LARGE' });
    expect(await countVideos()).toBe(0);
  });

  it('rejects-unsupported-content-type', async () => {
    const response = await createVideo({
      ...validBody,
      content_type: 'video/x-msvideo',
    }).expect(400);

    expect(response.body).toMatchObject({ error: 'VALIDATION_ERROR' });
  });

  it('requires-access-token', async () => {
    await request(context.app.getHttpServer())
      .post('/videos')
      .send(validBody)
      .expect(401);

    expect(await countVideos()).toBe(0);
  });

  // 2. Rate limit

  it('refuses-101st-request-in-a-minute', async () => {
    // Guards run before validation, so invalid bodies count without opening
    // 100 multipart uploads
    const statuses: number[] = [];
    for (let i = 0; i < 100; i++) {
      statuses.push((await createVideo({})).status);
    }
    expect(new Set(statuses)).toEqual(new Set([400]));

    await createVideo({}).expect(429);
  });
});
