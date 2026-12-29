import { randomBytes, randomUUID } from 'node:crypto';
import { type DataSource, type DeepPartial, type Repository } from 'typeorm';
import { RefreshToken } from '../../auth/entities/refresh-token.entity';
import { VerificationToken } from '../../auth/entities/verification-token.entity';
import { Channel } from '../../channels/entities/channel.entity';
import {
  cleanAllTables,
  createTestDataSource,
} from '../../test/create-test-data-source';
import { User } from '../../users/entities/user.entity';
import {
  Video,
  type VideoProcessingStatus,
  type VideoPublicationStatus,
} from './video.entity';

const ALL_ENTITIES = [User, Channel, Video, RefreshToken, VerificationToken];

const UNIQUE_VIOLATION = '23505';
const FOREIGN_KEY_VIOLATION = '23503';
const INVALID_ENUM_VALUE = '22P02';

describe('Video entity (integration)', () => {
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let channel: Channel;

  beforeAll(async () => {
    dataSource = createTestDataSource(ALL_ENTITIES);
    await dataSource.initialize();
    videoRepository = dataSource.getRepository(Video);
  });

  afterAll(async () => {
    await cleanAllTables(dataSource);
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    const user = await dataSource.getRepository(User).save({
      email: `${randomUUID()}@example.com`,
      password: 'hashed',
    });
    channel = await dataSource.getRepository(Channel).save({
      name: 'Channel',
      nickname: 'channel',
      user_id: user.id,
    });
  });

  function saveVideo(overrides: DeepPartial<Video> = {}): Promise<Video> {
    const id = randomUUID();
    return videoRepository.save(
      videoRepository.create({
        id,
        public_id: randomBytes(8).toString('base64url'),
        channel_id: channel.id,
        original_filename: 'holiday.mp4',
        content_type: 'video/mp4',
        source_key: `videos/${id}/original.mp4`,
        size_bytes: 1024,
        ...overrides,
      }),
    );
  }

  it('should enforce a unique public_id', async () => {
    const { public_id } = await saveVideo();

    await expect(saveVideo({ public_id })).rejects.toMatchObject({
      code: UNIQUE_VIOLATION,
    });
  });

  it('should default to uploading and draft', async () => {
    const { id } = await saveVideo();

    const video = await videoRepository.findOneByOrFail({ id });
    expect(video.processing_status).toBe('uploading');
    expect(video.publication_status).toBe('draft');
  });

  it('should reject a processing_status outside the enum', async () => {
    await expect(
      saveVideo({ processing_status: 'paused' as VideoProcessingStatus }),
    ).rejects.toMatchObject({ code: INVALID_ENUM_VALUE });
  });

  it('should reject a publication_status outside the enum', async () => {
    await expect(
      saveVideo({ publication_status: 'hidden' as VideoPublicationStatus }),
    ).rejects.toMatchObject({ code: INVALID_ENUM_VALUE });
  });

  it('should reject a channel that does not exist', async () => {
    await expect(saveVideo({ channel_id: randomUUID() })).rejects.toMatchObject(
      { code: FOREIGN_KEY_VIOLATION },
    );
  });

  it('should load both sides of the channel relation', async () => {
    const { id } = await saveVideo();

    const video = await videoRepository.findOneOrFail({
      where: { id },
      relations: ['channel'],
    });
    const owner = await dataSource.getRepository(Channel).findOneOrFail({
      where: { id: channel.id },
      relations: ['videos'],
    });

    expect(video.channel.id).toBe(channel.id);
    expect(owner.videos.map((item) => item.id)).toEqual([id]);
  });

  it('should exclude upload_id unless it is selected', async () => {
    const { id } = await saveVideo({ upload_id: 'upload-1' });

    const video = await videoRepository.findOneByOrFail({ id });
    const withUploadId = await videoRepository.findOneOrFail({
      where: { id },
      select: ['id', 'upload_id'],
    });

    expect(video.upload_id).toBeUndefined();
    expect(withUploadId.upload_id).toBe('upload-1');
  });

  it('should return size_bytes as a number for a 10 GiB file', async () => {
    const tenGiB = 10 * 1024 ** 3;
    const { id } = await saveVideo({ size_bytes: tenGiB });

    const video = await videoRepository.findOneByOrFail({ id });

    expect(video.size_bytes).toBe(tenGiB);
  });
});
