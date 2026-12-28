import { Test, type TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import { VideoNotFoundException } from '../common/exceptions/domain.exception';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { User } from '../users/entities/user.entity';
import { Video } from './entities/video.entity';
import { VideosService } from './videos.service';

const ALL_ENTITIES = [User, Channel, Video, RefreshToken, VerificationToken];
const PUBLIC_ID = 'abcDEF123_-';

describe('VideosService (integration)', () => {
  let module: TestingModule;
  let service: VideosService;
  let dataSource: DataSource;
  let owner: User;
  let otherUser: User;

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [
        TypeOrmModule.forRoot(createTestDataSource(ALL_ENTITIES).options),
        TypeOrmModule.forFeature([Video]),
      ],
      providers: [VideosService],
    }).compile();
    service = module.get(VideosService);
    dataSource = module.get(DataSource);
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    owner = await createUserWithChannel('owner');
    otherUser = await createUserWithChannel('other');
    const channel = await dataSource
      .getRepository(Channel)
      .findOneByOrFail({ user_id: owner.id });
    await dataSource.getRepository(Video).save({
      public_id: PUBLIC_ID,
      channel_id: channel.id,
      original_filename: 'aula.mp4',
      content_type: 'video/mp4',
      source_key: 'videos/some-id/original.mp4',
      upload_id: 'upload-id',
      size_bytes: 1024,
    });
  });

  afterAll(async () => {
    await cleanAllTables(dataSource);
    await module.close();
  });

  async function createUserWithChannel(name: string): Promise<User> {
    const user = await dataSource
      .getRepository(User)
      .save({ email: `${name}@example.com`, password: 'hashed' });
    await dataSource
      .getRepository(Channel)
      .save({ name, nickname: name, user_id: user.id });
    return user;
  }

  describe('findOwned', () => {
    it('should return the video to its owner without the upload ID', async () => {
      const video = await service.findOwned(PUBLIC_ID, owner.id);

      expect(video.public_id).toBe(PUBLIC_ID);
      expect(video.upload_id).toBeUndefined();
    });

    it('should load the upload ID when asked', async () => {
      const video = await service.findOwned(PUBLIC_ID, owner.id, {
        withUploadId: true,
      });

      expect(video.upload_id).toBe('upload-id');
      expect(video.original_filename).toBe('aula.mp4');
    });

    it('should reject a user who does not own the video', async () => {
      await expect(service.findOwned(PUBLIC_ID, otherUser.id)).rejects.toThrow(
        VideoNotFoundException,
      );
    });

    it('should reject an unknown ID', async () => {
      await expect(service.findOwned('unknown_id_', owner.id)).rejects.toThrow(
        VideoNotFoundException,
      );
    });
  });
});
