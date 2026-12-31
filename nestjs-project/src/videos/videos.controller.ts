import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { JwtPayload } from '../auth/auth.types';
import { ApiErrorEnvelope } from '../common/openapi/api-error-envelope.dto';
import { Public } from '../auth/decorators/public.decorator';
import { ThumbnailNotFoundException } from '../common/exceptions/domain.exception';
import { StorageService } from '../storage/storage.service';
import { CompleteUploadDto } from './dto/complete-upload.dto';
import { CreateVideoDto } from './dto/create-video.dto';
import { UploadInitiationResponseDto } from './dto/upload-initiation-response.dto';
import { VideoResponseDto } from './dto/video-response.dto';
import { VideosService } from './videos.service';

@ApiTags('videos')
@Controller('videos')
export class VideosController {
  constructor(
    private readonly videosService: VideosService,
    private readonly storageService: StorageService,
  ) {}

  @Post()
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Initiate a video upload',
    description:
      'Pre-registers the video as a draft and returns the presigned multipart upload URLs for direct-to-storage upload.',
  })
  @ApiResponse({
    status: 201,
    description: 'Upload initiated',
    type: UploadInitiationResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Validation failed',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  create(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateVideoDto,
  ): Promise<UploadInitiationResponseDto> {
    return this.videosService.createDraft(user.sub, dto);
  }

  @Post(':id/complete')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Complete a video upload',
    description:
      'Finalizes the multipart upload and enqueues the video for background processing.',
  })
  @ApiResponse({
    status: 200,
    description: 'Upload completed, processing started',
    schema: {
      properties: {
        id: { type: 'string', format: 'uuid' },
        status: { type: 'string', example: 'processing' },
      },
    },
  })
  @ApiResponse({
    status: 400,
    description: 'Validation failed or incomplete upload',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 403,
    description: 'Not the owner of this video',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Video/upload not found',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async complete(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body() dto: CompleteUploadDto,
  ): Promise<{ id: string; status: string }> {
    const video = await this.videosService.completeUpload(user.sub, id, dto);
    return { id: video.id, status: video.status };
  }

  @Public()
  @Get(':slug')
  @ApiOperation({
    summary: 'Get video details',
    description: 'Returns public details for a video by its unique slug.',
  })
  @ApiResponse({
    status: 200,
    description: 'Video details',
    type: VideoResponseDto,
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async getOne(@Param('slug') slug: string): Promise<VideoResponseDto> {
    const video = await this.videosService.getBySlug(slug);
    return {
      id: video.id,
      slug: video.slug,
      title: video.title,
      description: video.description,
      status: video.status,
      durationSeconds: video.duration_seconds,
      width: video.width,
      height: video.height,
      createdAt: video.created_at,
    };
  }

  @Public()
  @Get(':slug/stream')
  @ApiOperation({
    summary: 'Stream a video',
    description:
      'Streams the video with HTTP Range support (206 Partial Content).',
  })
  @ApiResponse({ status: 200, description: 'Full video stream' })
  @ApiResponse({ status: 206, description: 'Partial content (Range)' })
  @ApiResponse({
    status: 409,
    description: 'Video not ready',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async stream(
    @Param('slug') slug: string,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const video = await this.videosService.getStreamableVideo(slug);
    const range = req.headers.range;
    const { body, contentType, contentLength, contentRange } =
      await this.storageService.getObject(video.original_file_key, range);

    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Type', contentType ?? 'application/octet-stream');
    if (contentLength !== undefined) {
      res.setHeader('Content-Length', String(contentLength));
    }
    if (contentRange) {
      res.setHeader('Content-Range', contentRange);
      res.status(206);
    } else {
      res.status(200);
    }
    body.pipe(res);
  }

  @Public()
  @Get(':slug/download')
  @ApiOperation({
    summary: 'Download a video',
    description:
      'Streams the full video with a Content-Disposition attachment.',
  })
  @ApiResponse({ status: 200, description: 'Video download' })
  @ApiResponse({
    status: 409,
    description: 'Video not ready',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async download(
    @Param('slug') slug: string,
    @Res() res: Response,
  ): Promise<void> {
    const video = await this.videosService.getStreamableVideo(slug);
    const { body, contentType, contentLength } =
      await this.storageService.getObject(video.original_file_key);

    res.setHeader('Content-Type', contentType ?? 'application/octet-stream');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${video.slug}.mp4"`,
    );
    if (contentLength !== undefined) {
      res.setHeader('Content-Length', String(contentLength));
    }
    res.status(200);
    body.pipe(res);
  }

  @Public()
  @Get(':slug/thumbnail')
  @ApiOperation({
    summary: 'Get video thumbnail',
    description: 'Returns the generated thumbnail image for a video.',
  })
  @ApiResponse({ status: 200, description: 'Thumbnail image' })
  @ApiResponse({
    status: 404,
    description: 'Video or thumbnail not found',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async thumbnail(
    @Param('slug') slug: string,
    @Res() res: Response,
  ): Promise<void> {
    const video = await this.videosService.getBySlug(slug);
    if (!video.thumbnail_key) {
      throw new ThumbnailNotFoundException();
    }
    const { body, contentType } = await this.storageService.getObject(
      video.thumbnail_key,
    );

    res.setHeader('Content-Type', contentType ?? 'image/jpeg');
    res.status(200);
    body.pipe(res);
  }
}
