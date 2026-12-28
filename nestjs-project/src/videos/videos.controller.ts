import { Body, Controller, Post } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { JwtPayload } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ApiErrorEnvelope } from '../common/openapi/api-error-envelope.dto';
import { CreateVideoDto } from './dto/create-video.dto';
import { VideoUploadResponseDto } from './dto/video-upload-response.dto';
import { VideoUploadsService } from './video-uploads.service';
import { VIDEOS_THROTTLE } from './videos.constants';

@ApiTags('videos')
@ApiBearerAuth('access-token')
@ApiResponse({
  status: 401,
  description: 'Missing or invalid access token',
  schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
})
@ApiResponse({
  status: 429,
  description: 'More than 100 requests in one minute from the same IP',
})
@Throttle(VIDEOS_THROTTLE)
@Controller('videos')
export class VideosController {
  constructor(private readonly videoUploadsService: VideoUploadsService) {}

  @Post()
  @ApiOperation({
    summary: 'Start a video upload',
    description:
      "Opens a multipart upload and pre-registers the video as a draft in the caller's channel. The file is sent in parts, straight to storage.",
  })
  @ApiResponse({
    status: 201,
    description: 'Upload started',
    type: VideoUploadResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Validation failed',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 413,
    description: 'Declared size exceeds the 10 GiB limit',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async create(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateVideoDto,
  ): Promise<VideoUploadResponseDto> {
    return this.videoUploadsService.start(user.sub, dto);
  }
}
