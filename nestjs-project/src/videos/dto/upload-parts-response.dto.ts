import { ApiProperty } from '@nestjs/swagger';

export class StoredPartDto {
  @ApiProperty({ type: 'integer', example: 1 })
  part_number: number;

  @ApiProperty({ example: '"5d41402abc4b2a76b9719d911017c592"' })
  etag: string;

  @ApiProperty({ type: 'integer', example: 67108864 })
  size_bytes: number;
}

export class UploadPartsResponseDto {
  @ApiProperty({ type: [StoredPartDto] })
  parts: StoredPartDto[];

  @ApiProperty({ type: 'integer', example: 67108864 })
  part_size_bytes: number;

  @ApiProperty({ type: 'integer', minimum: 1, maximum: 160, example: 3 })
  part_count: number;

  @ApiProperty({ type: String, format: 'date-time' })
  upload_expires_at: Date;
}
