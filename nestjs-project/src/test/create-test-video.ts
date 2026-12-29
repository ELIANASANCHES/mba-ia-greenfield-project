import { randomUUID } from 'node:crypto';
import type { DataSource } from 'typeorm';
import { Channel } from '../channels/entities/channel.entity';
import { User } from '../users/entities/user.entity';
import { Video } from '../videos/entities/video.entity';
import { generatePublicId } from '../videos/public-id.util';

/** Saves an MP4 video, with its own user and channel. */
export async function createTestVideo(
  dataSource: DataSource,
  fields: Partial<Video> = {},
): Promise<Video> {
  const id = fields.id ?? randomUUID();
  const user = await dataSource
    .getRepository(User)
    .save({ email: `${id}@example.com`, password: 'hashed' });
  const channel = await dataSource
    .getRepository(Channel)
    .save({ name: 'owner', nickname: id.slice(0, 8), user_id: user.id });
  return dataSource.getRepository(Video).save({
    id,
    public_id: generatePublicId(),
    channel_id: channel.id,
    original_filename: 'aula.mp4',
    content_type: 'video/mp4',
    source_key: `videos/${id}/original.mp4`,
    size_bytes: 1024,
    ...fields,
  });
}

/** Moves a timestamp of the video to the given number of minutes ago. */
export async function ageVideo(
  dataSource: DataSource,
  videoId: string,
  column: 'created_at' | 'updated_at',
  minutes: number,
): Promise<void> {
  await dataSource.query(
    `UPDATE "videos" SET "${column}" = now() - $1 * interval '1 minute' WHERE "id" = $2`,
    [minutes, videoId],
  );
}
