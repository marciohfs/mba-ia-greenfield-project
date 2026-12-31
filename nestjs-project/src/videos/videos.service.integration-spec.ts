import { DataSource, Repository } from 'typeorm';
import { Queue } from 'bullmq';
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
import { VideosService } from './videos.service';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('VideosService (integration)', () => {
  let dataSource: DataSource;
  let userRepository: Repository<User>;
  let channelRepository: Repository<Channel>;
  let videoRepository: Repository<Video>;
  let storageService: StorageService;
  let videoQueue: { add: jest.Mock };
  let service: VideosService;

  beforeAll(async () => {
    dataSource = createTestDataSource(ALL_ENTITIES);
    await dataSource.initialize();
    userRepository = dataSource.getRepository(User);
    channelRepository = dataSource.getRepository(Channel);
    videoRepository = dataSource.getRepository(Video);

    storageService = new StorageService(storageConfig());
    await storageService.ensureBucket();
    videoQueue = { add: jest.fn() };
    service = new VideosService(
      videoRepository,
      channelRepository,
      storageService,
      videoQueue as unknown as Queue,
    );
  });

  afterAll(async () => {
    await cleanAllTables(dataSource);
    await dataSource.destroy();
    storageService.destroy();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
  });

  async function createChannelForUser(): Promise<{
    user: User;
    channel: Channel;
  }> {
    const user = await userRepository.save(
      userRepository.create({ email: 'vid@example.com', password: 'hash' }),
    );
    const channel = await channelRepository.save(
      channelRepository.create({
        name: 'Chan',
        nickname: 'chan',
        user_id: user.id,
      }),
    );
    return { user, channel };
  }

  it('should persist a draft video and return presigned upload info', async () => {
    const { user, channel } = await createChannelForUser();

    const result = await service.createDraft(user.id, {
      title: 'My Video',
      fileName: 'video.mp4',
      mimeType: 'video/mp4',
      fileSize: 10 * 1024 * 1024,
    });

    expect(result.uploadId).toBeTruthy();
    expect(result.parts).toHaveLength(2);

    const video = await videoRepository.findOne({
      where: { slug: result.slug },
    });
    expect(video).toBeDefined();
    expect(video!.status).toBe(VideoStatus.DRAFT);
    expect(video!.channel_id).toBe(channel.id);
    expect(video!.original_file_key).toContain('videos/');
  });

  it('should complete the upload, mark processing and enqueue a job', async () => {
    const { user } = await createChannelForUser();

    const draft = await service.createDraft(user.id, {
      title: 'My Video',
      fileName: 'video.mp4',
      mimeType: 'video/mp4',
      fileSize: 1024, // 1 part
    });

    const partBody = Buffer.from('part-data');
    const putResponse = await fetch(draft.parts[0].uploadUrl, {
      method: 'PUT',
      body: partBody,
    });
    expect(putResponse.ok).toBe(true);
    const etag = putResponse.headers.get('etag');

    const video = await service.completeUpload(user.id, draft.id, {
      uploadId: draft.uploadId,
      parts: [{ ETag: etag!, PartNumber: 1 }],
    });

    expect(video.status).toBe(VideoStatus.PROCESSING);
    expect(videoQueue.add).toHaveBeenCalledWith(
      'process',
      { videoId: draft.id },
      expect.anything(),
    );
  });
});
