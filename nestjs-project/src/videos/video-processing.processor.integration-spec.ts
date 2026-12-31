import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { DataSource, Repository } from 'typeorm';
import { Job } from 'bullmq';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import storageConfig from '../config/storage.config';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { User } from '../users/entities/user.entity';
import { Video, VideoStatus } from './entities/video.entity';
import { VideoProcessingProcessor } from './video-processing.processor';

const execFileAsync = promisify(execFile);
const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('VideoProcessingProcessor (integration)', () => {
  let dataSource: DataSource;
  let userRepository: Repository<User>;
  let channelRepository: Repository<Channel>;
  let videoRepository: Repository<Video>;
  let storageService: StorageService;
  let processor: VideoProcessingProcessor;

  beforeAll(async () => {
    dataSource = createTestDataSource(ALL_ENTITIES);
    await dataSource.initialize();
    userRepository = dataSource.getRepository(User);
    channelRepository = dataSource.getRepository(Channel);
    videoRepository = dataSource.getRepository(Video);

    storageService = new StorageService(storageConfig());
    await storageService.ensureBucket();
    processor = new VideoProcessingProcessor(videoRepository, storageService);
  });

  afterAll(async () => {
    await cleanAllTables(dataSource);
    await dataSource.destroy();
    storageService.destroy();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
  });

  it('should process a real video: metadata + thumbnail + status ready', async () => {
    // 1. build a small test video with ffmpeg
    const tempDir = await mkdtemp(join(tmpdir(), 'streamtube-test-'));
    const inputPath = join(tempDir, 'input.mp4');
    try {
      await execFileAsync('ffmpeg', [
        '-f',
        'lavfi',
        '-i',
        'testsrc=duration=1:size=320x240:rate=10',
        '-pix_fmt',
        'yuv420p',
        inputPath,
      ]);

      // 2. upload the original to storage
      const originalKey = `videos/test/original.mp4`;
      await storageService.uploadObject(
        originalKey,
        await readFile(inputPath),
        'video/mp4',
      );

      // 3. create a draft video pointing at the original
      const user = await userRepository.save(
        userRepository.create({ email: 'w@example.com', password: 'hash' }),
      );
      const channel = await channelRepository.save(
        channelRepository.create({
          name: 'Chan',
          nickname: 'chan',
          user_id: user.id,
        }),
      );
      const video = await videoRepository.save(
        videoRepository.create({
          slug: 'proc-slug',
          title: 'Processed',
          channel_id: channel.id,
          original_file_key: originalKey,
          status: VideoStatus.PROCESSING,
        }),
      );

      // 4. process the job
      await processor.process({ data: { videoId: video.id } } as Job);

      // 5. assert ready + metadata + thumbnail
      const processed = await videoRepository.findOne({
        where: { id: video.id },
      });
      expect(processed!.status).toBe(VideoStatus.READY);
      expect(processed!.duration_seconds).toBeGreaterThan(0);
      expect(processed!.width).toBe(320);
      expect(processed!.height).toBe(240);
      expect(processed!.thumbnail_key).toContain('thumbnail.jpg');
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});
