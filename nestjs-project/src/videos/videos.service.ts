import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { VideoNotFoundException } from '../common/exceptions/domain.exception';
import { Video } from './entities/video.entity';

@Injectable()
export class VideosService {
  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
  ) {}

  /**
   * Finds a video of the user's channel. A video of another user fails like a
   * missing one, so the API does not confirm that it exists.
   */
  async findOwned(
    publicId: string,
    userId: string,
    options: { withUploadId?: boolean } = {},
  ): Promise<Video> {
    const query = this.videoRepository
      .createQueryBuilder('video')
      .innerJoin('video.channel', 'channel')
      .where('video.public_id = :publicId', { publicId })
      .andWhere('channel.user_id = :userId', { userId });
    if (options.withUploadId) {
      query.addSelect('video.upload_id');
    }

    const video = await query.getOne();
    if (!video) {
      throw new VideoNotFoundException();
    }
    return video;
  }
}
