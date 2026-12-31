import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../../auth/entities/refresh-token.entity';
import { VerificationToken } from '../../auth/entities/verification-token.entity';
import { Channel } from '../../channels/entities/channel.entity';
import {
  cleanAllTables,
  createTestDataSource,
} from '../../test/create-test-data-source';
import { User } from '../../users/entities/user.entity';
import { Video, VideoStatus } from './video.entity';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('Video entity (integration)', () => {
  let dataSource: DataSource;
  let userRepository: Repository<User>;
  let channelRepository: Repository<Channel>;
  let videoRepository: Repository<Video>;

  beforeAll(async () => {
    dataSource = createTestDataSource(ALL_ENTITIES);
    await dataSource.initialize();
    userRepository = dataSource.getRepository(User);
    channelRepository = dataSource.getRepository(Channel);
    videoRepository = dataSource.getRepository(Video);
  });

  afterAll(async () => {
    await cleanAllTables(dataSource);
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
  });

  let userCounter = 0;
  async function createChannel(): Promise<Channel> {
    const user = await userRepository.save(
      userRepository.create({
        email: `vid_user_${++userCounter}@example.com`,
        password: 'hashed',
      }),
    );
    return channelRepository.save(
      channelRepository.create({
        name: 'Chan',
        nickname: `chan_${userCounter}`,
        user_id: user.id,
      }),
    );
  }

  it('should default status to draft', async () => {
    const channel = await createChannel();
    const video = await videoRepository.save(
      videoRepository.create({
        slug: 'abc123',
        title: 'My Video',
        channel_id: channel.id,
        original_file_key: 'videos/abc/original.mp4',
      }),
    );

    expect(video.status).toBe(VideoStatus.DRAFT);
  });

  it('should enforce unique slug constraint', async () => {
    const channel = await createChannel();
    await videoRepository.save(
      videoRepository.create({
        slug: 'dup-slug',
        title: 'V1',
        channel_id: channel.id,
        original_file_key: 'videos/dup/original.mp4',
      }),
    );

    await expect(
      videoRepository.save(
        videoRepository.create({
          slug: 'dup-slug',
          title: 'V2',
          channel_id: channel.id,
          original_file_key: 'videos/dup2/original.mp4',
        }),
      ),
    ).rejects.toThrow();
  });

  it('should load the related channel via the ManyToOne relation', async () => {
    const channel = await createChannel();
    await videoRepository.save(
      videoRepository.create({
        slug: 'rel-slug',
        title: 'Rel',
        channel_id: channel.id,
        original_file_key: 'videos/rel/original.mp4',
      }),
    );

    const found = await videoRepository.findOne({
      where: { slug: 'rel-slug' },
      relations: ['channel'],
    });

    expect(found?.channel.id).toBe(channel.id);
  });

  it('should allow null thumbnail_key and metadata', async () => {
    const channel = await createChannel();
    const video = await videoRepository.save(
      videoRepository.create({
        slug: 'nullable-slug',
        title: 'Null',
        channel_id: channel.id,
        original_file_key: 'videos/null/original.mp4',
        thumbnail_key: null,
        metadata: null,
      }),
    );

    expect(video.thumbnail_key).toBeNull();
    expect(video.metadata).toBeNull();
  });

  it('should auto-populate created_at and updated_at', async () => {
    const channel = await createChannel();
    const video = await videoRepository.save(
      videoRepository.create({
        slug: 'ts-slug',
        title: 'TS',
        channel_id: channel.id,
        original_file_key: 'videos/ts/original.mp4',
      }),
    );

    expect(video.created_at).toBeInstanceOf(Date);
    expect(video.updated_at).toBeInstanceOf(Date);
  });
});
