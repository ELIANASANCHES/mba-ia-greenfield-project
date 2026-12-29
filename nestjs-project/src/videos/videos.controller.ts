import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
} from '@nestjs/common';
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
import { CompleteUploadResponseDto } from './dto/complete-upload-response.dto';
import { CompleteUploadDto } from './dto/complete-upload.dto';
import { CreatePartUrlsDto } from './dto/create-part-urls.dto';
import { CreateVideoDto } from './dto/create-video.dto';
import { PartUrlsResponseDto } from './dto/part-urls-response.dto';
import { UploadPartsResponseDto } from './dto/upload-parts-response.dto';
import { VideoDetailsResponseDto } from './dto/video-details-response.dto';
import { VideoUploadResponseDto } from './dto/video-upload-response.dto';
import { VideoUrlResponseDto } from './dto/video-url-response.dto';
import { VideoUploadsService } from './video-uploads.service';
import { VIDEOS_THROTTLE } from './videos.constants';
import { VideosService } from './videos.service';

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
  constructor(
    private readonly videosService: VideosService,
    private readonly videoUploadsService: VideoUploadsService,
  ) {}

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

  @Post(':publicId/upload/part-urls')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Issue URLs to send upload parts',
    description:
      'Returns one presigned URL per part, valid for 1 hour. Can be called again for expired URLs or to resume an upload.',
  })
  @ApiResponse({
    status: 200,
    description: 'URLs issued',
    type: PartUrlsResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Validation failed',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found, or it belongs to another user',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'The video has no upload in progress',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 422,
    description: "A part number is above the video's part count",
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async createPartUrls(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
    @Body() dto: CreatePartUrlsDto,
  ): Promise<PartUrlsResponseDto> {
    return this.videoUploadsService.getPartUrls(publicId, user.sub, dto);
  }

  @Get(':publicId/upload/parts')
  @ApiOperation({
    summary: 'List the stored upload parts',
    description:
      'Returns the parts already in storage, so an interrupted upload sends only the missing ones.',
  })
  @ApiResponse({
    status: 200,
    description: 'Stored parts',
    type: UploadPartsResponseDto,
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found, or it belongs to another user',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'The video has no upload in progress',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async listUploadParts(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<UploadPartsResponseDto> {
    return this.videoUploadsService.listParts(publicId, user.sub);
  }

  @Post(':publicId/upload/complete')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Complete a video upload',
    description:
      'Assembles the parts, checks the size of the stored file and queues the video for processing. Does not wait for the processing.',
  })
  @ApiResponse({
    status: 202,
    description: 'Upload completed, processing queued',
    type: CompleteUploadResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Validation failed',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found, or it belongs to another user',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'The video has no upload in progress',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 413,
    description: 'The stored file exceeds the 10 GiB limit and was deleted',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 422,
    description:
      'Parts are missing or were rejected by storage; the upload stays open',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async completeUpload(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
    @Body() dto: CompleteUploadDto,
  ): Promise<CompleteUploadResponseDto> {
    return this.videoUploadsService.complete(publicId, user.sub, dto);
  }

  @Get(':publicId')
  @ApiOperation({
    summary: 'Get the status and metadata of a video',
    description:
      'Can be polled to follow the processing. The metadata is null until the video is ready.',
  })
  @ApiResponse({
    status: 200,
    description: 'Video found',
    type: VideoDetailsResponseDto,
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found, or it belongs to another user',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async getDetails(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<VideoDetailsResponseDto> {
    return this.videosService.getDetails(publicId, user.sub);
  }

  @Get(':publicId/playback-url')
  @ApiOperation({
    summary: 'Issue a URL to play a video',
    description:
      'Returns a presigned URL of the original file, valid for 6 hours. It answers Range requests, so playback starts without a full download.',
  })
  @ApiResponse({
    status: 200,
    description: 'URL issued',
    type: VideoUrlResponseDto,
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found, or it belongs to another user',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'The video is not ready',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async getPlaybackUrl(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<VideoUrlResponseDto> {
    return this.videosService.getPlaybackUrl(publicId, user.sub);
  }

  @Get(':publicId/download-url')
  @ApiOperation({
    summary: 'Issue a URL to download a video',
    description:
      'Returns a presigned URL, valid for 6 hours, that downloads the original file under its original name.',
  })
  @ApiResponse({
    status: 200,
    description: 'URL issued',
    type: VideoUrlResponseDto,
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found, or it belongs to another user',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'The video is not ready',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async getDownloadUrl(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<VideoUrlResponseDto> {
    return this.videosService.getDownloadUrl(publicId, user.sub);
  }
}
