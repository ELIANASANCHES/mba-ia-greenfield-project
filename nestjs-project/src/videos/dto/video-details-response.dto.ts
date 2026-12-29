import { ApiProperty } from '@nestjs/swagger';
import {
  VideoProcessingStatus,
  VideoPublicationStatus,
} from '../entities/video.entity';
import { VIDEO_CONTENT_TYPES, VIDEO_FAILURE_CODES } from '../videos.constants';

export class VideoDetailsResponseDto {
  @ApiProperty({ example: 'dQw4w9WgXcQ' })
  public_id: string;

  @ApiProperty({
    enum: VideoProcessingStatus,
    example: VideoProcessingStatus.READY,
  })
  processing_status: VideoProcessingStatus;

  @ApiProperty({
    enum: VideoPublicationStatus,
    example: VideoPublicationStatus.DRAFT,
  })
  publication_status: VideoPublicationStatus;

  @ApiProperty({
    type: String,
    enum: Object.values(VIDEO_FAILURE_CODES),
    required: false,
    nullable: true,
    example: null,
    description: 'Why the video failed; null unless it is `failed`',
  })
  failure_code: string | null;

  @ApiProperty({ example: 'aula.mp4' })
  original_filename: string;

  @ApiProperty({ enum: VIDEO_CONTENT_TYPES, example: 'video/mp4' })
  content_type: string;

  @ApiProperty({ type: 'integer', example: 104857600 })
  size_bytes: number;

  @ApiProperty({
    type: Number,
    required: false,
    nullable: true,
    example: 12.5,
  })
  duration_seconds: number | null;

  @ApiProperty({
    type: 'integer',
    required: false,
    nullable: true,
    example: 1920,
  })
  width: number | null;

  @ApiProperty({
    type: 'integer',
    required: false,
    nullable: true,
    example: 1080,
  })
  height: number | null;

  @ApiProperty({
    type: String,
    required: false,
    nullable: true,
    example: 'h264',
  })
  video_codec: string | null;

  @ApiProperty({
    type: String,
    required: false,
    nullable: true,
    example: 'aac',
    description: 'Null when the video has no audio',
  })
  audio_codec: string | null;

  @ApiProperty({
    type: 'integer',
    required: false,
    nullable: true,
    example: 4500000,
    description: 'Bits per second',
  })
  bitrate: number | null;

  @ApiProperty({
    type: String,
    format: 'uri',
    required: false,
    nullable: true,
    description: 'Presigned URL, valid for 6 hours; null until `ready`',
  })
  thumbnail_url: string | null;

  @ApiProperty({ type: String, format: 'date-time' })
  created_at: Date;
}
