import { randomUUID } from 'node:crypto';
import { extname } from 'node:path';
import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Queue } from 'bullmq';
import { nanoid } from 'nanoid';
import { Repository } from 'typeorm';
import { Channel } from '../channels/entities/channel.entity';
import {
  ChannelNotFoundException,
  NotVideoOwnerException,
  UploadNotFoundException,
  VideoNotFoundException,
  VideoNotReadyException,
  VideoProcessingFailedException,
} from '../common/exceptions/domain.exception';
import { StorageService } from '../storage/storage.service';
import { CompleteUploadDto } from './dto/complete-upload.dto';
import { CreateVideoDto } from './dto/create-video.dto';
import { Video, VideoStatus } from './entities/video.entity';

const PART_SIZE = 5 * 1024 * 1024; // 5MB per part
const SLUG_LENGTH = 11;
const MAX_SLUG_ATTEMPTS = 5;

function extractExtension(fileName: string): string {
  const ext = extname(fileName).replace('.', '');
  return ext || 'mp4';
}

export interface UploadPart {
  partNumber: number;
  uploadUrl: string;
}

export interface UploadInitiationResult {
  id: string;
  slug: string;
  uploadId: string;
  parts: UploadPart[];
}

@Injectable()
export class VideosService {
  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    @InjectRepository(Channel)
    private readonly channelRepository: Repository<Channel>,
    private readonly storageService: StorageService,
    @InjectQueue('video-processing')
    private readonly videoQueue: Queue,
  ) {}

  async createDraft(
    userId: string,
    dto: CreateVideoDto,
  ): Promise<UploadInitiationResult> {
    const channel = await this.channelRepository.findOne({
      where: { user_id: userId },
    });
    if (!channel) {
      throw new ChannelNotFoundException();
    }

    const slug = await this.generateUniqueSlug();
    const videoId = randomUUID();
    const originalFileKey = `videos/${videoId}/original.${extractExtension(dto.fileName)}`;

    const video = await this.videoRepository.save(
      this.videoRepository.create({
        id: videoId,
        slug,
        title: dto.title,
        description: dto.description ?? null,
        channel_id: channel.id,
        status: VideoStatus.DRAFT,
        original_file_key: originalFileKey,
        mime_type: dto.mimeType,
        file_size_bytes: String(dto.fileSize),
      }),
    );

    const uploadId = await this.storageService.createMultipartUpload(
      originalFileKey,
      dto.mimeType,
    );

    const partCount = Math.ceil(dto.fileSize / PART_SIZE);
    const parts: UploadPart[] = [];
    for (let partNumber = 1; partNumber <= partCount; partNumber++) {
      const uploadUrl = await this.storageService.presignUploadPart(
        originalFileKey,
        uploadId,
        partNumber,
      );
      parts.push({ partNumber, uploadUrl });
    }

    return { id: video.id, slug: video.slug, uploadId, parts };
  }

  async completeUpload(
    userId: string,
    videoId: string,
    dto: CompleteUploadDto,
  ): Promise<Video> {
    const video = await this.videoRepository.findOne({
      where: { id: videoId },
      relations: ['channel'],
    });
    if (!video) {
      throw new UploadNotFoundException();
    }
    if (video.channel.user_id !== userId) {
      throw new NotVideoOwnerException();
    }

    await this.storageService.completeMultipartUpload(
      video.original_file_key,
      dto.uploadId,
      dto.parts,
    );

    video.status = VideoStatus.PROCESSING;
    await this.videoRepository.save(video);

    await this.videoQueue.add(
      'process',
      { videoId: video.id },
      { attempts: 5, backoff: { type: 'exponential', delay: 2000 } },
    );

    return video;
  }

  async getBySlug(slug: string): Promise<Video> {
    const video = await this.videoRepository.findOne({ where: { slug } });
    if (!video) {
      throw new VideoNotFoundException();
    }
    return video;
  }

  async getStreamableVideo(slug: string): Promise<Video> {
    const video = await this.getBySlug(slug);
    if (video.status === VideoStatus.READY) {
      return video;
    }
    if (video.status === VideoStatus.ERROR) {
      throw new VideoProcessingFailedException();
    }
    throw new VideoNotReadyException();
  }

  private async generateUniqueSlug(): Promise<string> {
    for (let attempt = 0; attempt < MAX_SLUG_ATTEMPTS; attempt++) {
      const slug = nanoid(SLUG_LENGTH);
      const existing = await this.videoRepository.findOne({ where: { slug } });
      if (!existing) {
        return slug;
      }
    }
    throw new Error('Could not generate a unique slug after max attempts');
  }
}
