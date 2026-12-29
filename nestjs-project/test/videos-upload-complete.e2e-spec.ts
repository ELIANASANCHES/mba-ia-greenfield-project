import request from 'supertest';
import { StorageService } from '../src/storage/storage.service';
import { Video } from '../src/videos/entities/video.entity';
import { VideosE2eContext } from './videos-e2e.helper';

const ONE_PART = 1024;
const TWO_PARTS = 67108865;
/** Minimum that storage accepts for a part that is not the last one. */
const MIN_PART_SIZE = 5 * 1024 * 1024;
const UNKNOWN_ID = 'unknown_id_';

interface PartBody {
  part_number: number;
  etag: string;
}

describe('videos-upload-complete', () => {
  let context: VideosE2eContext;
  let token: string;

  beforeAll(async () => {
    context = await VideosE2eContext.create();
  });

  beforeEach(async () => {
    await context.reset();
    token = await context.signIn('owner@example.com');
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await context.close();
  });

  function complete(
    publicId: string,
    parts: PartBody[],
    accessToken = token,
  ): request.Test {
    return request(context.app.getHttpServer())
      .post(`/videos/${publicId}/upload/complete`)
      .auth(accessToken, { type: 'bearer' })
      .send({ parts });
  }

  async function uploadOnePart(): Promise<{
    publicId: string;
    parts: PartBody[];
  }> {
    const publicId = await context.createVideo(token, ONE_PART);
    const etag = await context.sendPart(token, publicId, 1, ONE_PART);
    return { publicId, parts: [{ part_number: 1, etag }] };
  }

  async function uploadTwoParts(): Promise<{
    publicId: string;
    parts: PartBody[];
  }> {
    const publicId = await context.createVideo(token, TWO_PARTS);
    const first = await context.sendPart(token, publicId, 1, MIN_PART_SIZE);
    const second = await context.sendPart(token, publicId, 2, 10);
    return {
      publicId,
      parts: [
        { part_number: 1, etag: first },
        { part_number: 2, etag: second },
      ],
    };
  }

  function findVideo(publicId: string): Promise<Video> {
    return context.dataSource
      .getRepository(Video)
      .createQueryBuilder('video')
      .addSelect('video.upload_id')
      .where('video.public_id = :publicId', { publicId })
      .getOneOrFail();
  }

  async function expectStillUploading(publicId: string): Promise<void> {
    const video = await findVideo(publicId);
    expect(video.processing_status).toBe('uploading');
    expect(await context.queue.getJobs()).toEqual([]);
  }

  // 1. POST /videos/{publicId}/upload/complete

  it('completes-upload-and-queues-job', async () => {
    const { publicId, parts } = await uploadTwoParts();

    const response = await complete(publicId, parts).expect(202);

    expect(response.body).toEqual({
      public_id: publicId,
      processing_status: 'uploaded',
    });
    const video = await findVideo(publicId);
    expect(video.processing_status).toBe('uploaded');
    expect(video.upload_id).toBeNull();
    expect(video.size_bytes).toBe(MIN_PART_SIZE + 10);
    const jobs = await context.queue.getJobs();
    expect(jobs).toHaveLength(1);
    expect(jobs[0].name).toBe('process-video');
    expect(jobs[0].data).toEqual({ videoId: video.id });
  });

  it('keeps-upload-open-after-invalid-parts', async () => {
    const { publicId, parts } = await uploadTwoParts();

    const missing = await complete(publicId, [parts[0]]).expect(422);
    expect(missing.body).toMatchObject({ error: 'INVALID_UPLOAD_PARTS' });

    const wrongEtag = await complete(publicId, [
      parts[0],
      { part_number: 2, etag: '"00000000000000000000000000000000"' },
    ]).expect(422);
    expect(wrongEtag.body).toMatchObject({ error: 'INVALID_UPLOAD_PARTS' });
    await expectStillUploading(publicId);

    const response = await complete(publicId, parts).expect(202);
    expect(response.body).toMatchObject({ processing_status: 'uploaded' });
  });

  it('rejects-stored-object-above-limit', async () => {
    const { publicId, parts } = await uploadOnePart();
    const storageService = context.app.get(StorageService, { strict: false });
    // A real object above 10 GiB is not practical, so only its size is faked
    const headSpy = jest
      .spyOn(storageService, 'headObject')
      .mockResolvedValue({ size: 10737418241, contentType: 'video/mp4' });

    const response = await complete(publicId, parts).expect(413);

    expect(response.body).toMatchObject({ error: 'VIDEO_TOO_LARGE' });
    headSpy.mockRestore();
    const video = await findVideo(publicId);
    await expect(
      storageService.headObject(video.source_key),
    ).resolves.toBeNull();
    expect(video.processing_status).toBe('failed');
    expect(video.failure_code).toBe('VIDEO_TOO_LARGE');
    expect(await context.queue.getJobs()).toEqual([]);
  });

  it('refuses-second-completion', async () => {
    const { publicId, parts } = await uploadOnePart();
    await complete(publicId, parts).expect(202);
    // Its fixed job ID would hide a second publish
    await context.queue.obliterate({ force: true });

    const response = await complete(publicId, parts).expect(409);

    expect(response.body).toMatchObject({ error: 'UPLOAD_NOT_IN_PROGRESS' });
    expect(await context.queue.getJobs()).toEqual([]);
  });

  it('succeeds-while-queue-is-unavailable', async () => {
    const { publicId, parts } = await uploadOnePart();
    // While Redis is down, `add` never settles
    const addSpy = jest
      .spyOn(context.queue, 'add')
      .mockReturnValue(new Promise(() => {}));

    const startedAt = Date.now();
    const response = await complete(publicId, parts).expect(202);

    expect(Date.now() - startedAt).toBeLessThan(5_000);
    expect(response.body).toMatchObject({ processing_status: 'uploaded' });
    expect(addSpy).toHaveBeenCalledTimes(1);
    const video = await findVideo(publicId);
    expect(video.processing_status).toBe('uploaded');
    expect(video.failure_code).toBeNull();
  });

  it('rejects-malformed-part-lists', async () => {
    const publicId = await context.createVideo(token, ONE_PART);
    const malformedLists: PartBody[][] = [
      [],
      [
        { part_number: 1, etag: '"a"' },
        { part_number: 1, etag: '"b"' },
      ],
      [{ part_number: 1, etag: '' }],
      // Not in the spec: nested validation skips null items by default
      [null as unknown as PartBody],
    ];

    for (const parts of malformedLists) {
      const response = await complete(publicId, parts).expect(400);
      expect(response.body).toMatchObject({ error: 'VALIDATION_ERROR' });
    }
    await expectStillUploading(publicId);
  });

  // 2. Access rules

  it('hides-videos-of-other-users', async () => {
    const { publicId, parts } = await uploadOnePart();
    const otherToken = await context.signIn('other@example.com');

    const foreign = await complete(publicId, parts, otherToken).expect(404);
    const unknown = await complete(UNKNOWN_ID, parts, otherToken).expect(404);

    expect(foreign.body).toMatchObject({ error: 'VIDEO_NOT_FOUND' });
    expect(unknown.body).toEqual(foreign.body);
    await expectStillUploading(publicId);
  });

  it('requires-access-token', async () => {
    const { publicId, parts } = await uploadOnePart();

    await request(context.app.getHttpServer())
      .post(`/videos/${publicId}/upload/complete`)
      .send({ parts })
      .expect(401);

    await expectStillUploading(publicId);
  });
});
