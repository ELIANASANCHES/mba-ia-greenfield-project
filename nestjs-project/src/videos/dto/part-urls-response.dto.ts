import { ApiProperty } from '@nestjs/swagger';

export class PartUrlDto {
  @ApiProperty({ type: 'integer', example: 1 })
  part_number: number;

  @ApiProperty({
    format: 'uri',
    description: 'Send the part here with PUT and keep the ETag header',
  })
  url: string;
}

export class PartUrlsResponseDto {
  @ApiProperty({ type: [PartUrlDto] })
  urls: PartUrlDto[];

  @ApiProperty({ type: String, format: 'date-time' })
  expires_at: Date;
}
