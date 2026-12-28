import {
  IsIn,
  IsInt,
  IsString,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  VIDEO_CONTENT_TYPES,
  type VideoContentType,
} from '../videos.constants';

export class CreateVideoDto {
  /** Original file name, used later as the download name. */
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  filename: string;

  @IsIn(VIDEO_CONTENT_TYPES)
  content_type: VideoContentType;

  /** Total file size. Above 10737418240 (10 GiB) the upload is refused. */
  @IsInt()
  @Min(1)
  size_bytes: number;
}
