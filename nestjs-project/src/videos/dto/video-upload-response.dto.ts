import { ApiProperty } from '@nestjs/swagger';
import {
  VideoProcessingStatus,
  VideoPublicationStatus,
} from '../entities/video.entity';

export class VideoUploadResponseDto {
  @ApiProperty({ example: 'dQw4w9WgXcQ' })
  public_id: string;

  @ApiProperty({
    enum: VideoProcessingStatus,
    example: VideoProcessingStatus.UPLOADING,
  })
  processing_status: VideoProcessingStatus;

  @ApiProperty({
    enum: VideoPublicationStatus,
    example: VideoPublicationStatus.DRAFT,
  })
  publication_status: VideoPublicationStatus;

  @ApiProperty({
    type: 'integer',
    example: 67108864,
    description: 'Size of every part except the last one',
  })
  part_size_bytes: number;

  @ApiProperty({ type: 'integer', minimum: 1, maximum: 160, example: 3 })
  part_count: number;

  @ApiProperty({ type: String, format: 'date-time' })
  upload_expires_at: Date;
}
