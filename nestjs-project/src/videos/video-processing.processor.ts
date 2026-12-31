import { createWriteStream } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Job } from 'bullmq';
import ffmpeg from 'fluent-ffmpeg';
import { Repository } from 'typeorm';
import { StorageService } from '../storage/storage.service';
import { Video, VideoStatus } from './entities/video.entity';

interface VideoMetadata {
  durationSeconds?: number;
  width?: number;
  height?: number;
}

function probeMetadata(path: string): Promise<VideoMetadata> {
  return new Promise((resolve, reject) => {
    ffmpeg.ffprobe(path, (err, metadata) => {
      if (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
        return;
      }
      const videoStream = metadata.streams.find(
        (s) => s.codec_type === 'video',
      );
      resolve({
        durationSeconds: metadata.format.duration
          ? Math.round(metadata.format.duration)
          : undefined,
        width: videoStream?.width,
        height: videoStream?.height,
      });
    });
  });
}

function generateThumbnail(
  inputPath: string,
  outputDir: string,
  filename: string,
): Promise<string> {
  return new Promise((resolve, reject) => {
    ffmpeg(inputPath)
      .screenshots({ timemarks: ['50%'], filename, folder: outputDir })
      .on('end', () => resolve(join(outputDir, filename)))
      .on('error', (err) =>
        reject(err instanceof Error ? err : new Error(String(err))),
      );
  });
}

@Injectable()
@Processor('video-processing')
export class VideoProcessingProcessor extends WorkerHost {
  private readonly logger = new Logger(VideoProcessingProcessor.name);

  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly storageService: StorageService,
  ) {
    super();
  }

  async process(job: Job<{ videoId: string }>): Promise<void> {
    const { videoId } = job.data;
    const video = await this.videoRepository.findOne({
      where: { id: videoId },
    });
    if (!video) {
      throw new Error(`Video ${videoId} not found`);
    }

    const tempDir = await mkdtemp(join(tmpdir(), 'streamtube-'));
    const originalPath = join(tempDir, 'original');

    try {
      const { body } = await this.storageService.getObject(
        video.original_file_key,
      );
      await pipeline(body, createWriteStream(originalPath));

      const metadata = await probeMetadata(originalPath);
      await generateThumbnail(originalPath, tempDir, 'thumbnail.jpg');

      const thumbnailKey = `videos/${video.id}/thumbnail.jpg`;
      const thumbnailBuffer = await readFile(join(tempDir, 'thumbnail.jpg'));
      await this.storageService.uploadObject(
        thumbnailKey,
        thumbnailBuffer,
        'image/jpeg',
      );

      video.status = VideoStatus.READY;
      video.duration_seconds = metadata.durationSeconds ?? null;
      video.width = metadata.width ?? null;
      video.height = metadata.height ?? null;
      video.thumbnail_key = thumbnailKey;
      await this.videoRepository.save(video);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  }

  onApplicationBootstrap(): void {
    this.worker.on('failed', (job, error) => {
      if (job?.data?.videoId) {
        void this.markAsError(job.data.videoId, error.message);
      }
    });
  }

  private async markAsError(videoId: string, message: string): Promise<void> {
    await this.videoRepository.update(videoId, {
      status: VideoStatus.ERROR,
      error_message: message,
    });
  }
}
