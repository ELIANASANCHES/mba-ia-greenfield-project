import { ApiProperty } from '@nestjs/swagger';

export class VideoUrlResponseDto {
  @ApiProperty({
    format: 'uri',
    description:
      'Presigned URL of the original file, open to anyone who has it',
  })
  url: string;

  @ApiProperty({ type: String, format: 'date-time' })
  expires_at: Date;
}
