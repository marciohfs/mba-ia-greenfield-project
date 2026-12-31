import { getQueueToken } from '@nestjs/bullmq';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Channel } from '../channels/entities/channel.entity';
import { StorageService } from '../storage/storage.service';
import { Video, VideoStatus } from './entities/video.entity';
import { VideosService } from './videos.service';

describe('VideosService', () => {
  let service: VideosService;
  let videoRepository: {
    findOne: jest.Mock;
    save: jest.Mock;
    create: jest.Mock;
  };
  let channelRepository: { findOne: jest.Mock };
  let storageService: {
    createMultipartUpload: jest.Mock;
    presignUploadPart: jest.Mock;
    completeMultipartUpload: jest.Mock;
  };
  let videoQueue: { add: jest.Mock };

  beforeEach(async () => {
    videoRepository = {
      findOne: jest.fn(),
      save: jest.fn(),
      create: jest.fn((v) => v),
    };
    channelRepository = { findOne: jest.fn() };
    storageService = {
      createMultipartUpload: jest.fn(),
      presignUploadPart: jest.fn(),
      completeMultipartUpload: jest.fn(),
    };
    videoQueue = { add: jest.fn() };

    const module = await Test.createTestingModule({
      providers: [
        VideosService,
        { provide: getRepositoryToken(Video), useValue: videoRepository },
        { provide: getRepositoryToken(Channel), useValue: channelRepository },
        { provide: StorageService, useValue: storageService },
        { provide: getQueueToken('video-processing'), useValue: videoQueue },
      ],
    }).compile();

    service = module.get(VideosService);
  });

  const dto = {
    title: 'My Video',
    fileName: 'video.mp4',
    mimeType: 'video/mp4',
    fileSize: 10 * 1024 * 1024, // 10MB → 2 parts
  };

  it('should persist a draft and return presigned upload info', async () => {
    channelRepository.findOne.mockResolvedValue({ id: 'channel-1' });
    videoRepository.findOne.mockResolvedValue(null);
    videoRepository.save.mockImplementation(async (v) => ({
      ...v,
      id: 'video-1',
    }));
    storageService.createMultipartUpload.mockResolvedValue('upload-id');
    storageService.presignUploadPart.mockResolvedValue('http://presigned/part');

    const result = await service.createDraft('user-1', dto);

    expect(result.id).toBe('video-1');
    expect(result.uploadId).toBe('upload-id');
    expect(result.parts).toHaveLength(2);
  });

  it('should retry slug generation on collision', async () => {
    channelRepository.findOne.mockResolvedValue({ id: 'channel-1' });
    videoRepository.findOne
      .mockResolvedValueOnce({ id: 'existing' })
      .mockResolvedValue(null);
    videoRepository.save.mockImplementation(async (v) => ({
      ...v,
      id: 'video-1',
    }));
    storageService.createMultipartUpload.mockResolvedValue('upload-id');
    storageService.presignUploadPart.mockResolvedValue('http://presigned/part');

    const result = await service.createDraft('user-1', dto);

    expect(videoRepository.findOne).toHaveBeenCalledTimes(2);
    expect(result.slug).toBeDefined();
  });

  it('should complete the upload, mark processing and enqueue a job', async () => {
    videoRepository.findOne.mockResolvedValue({
      id: 'video-1',
      slug: 'slug1',
      channel: { user_id: 'user-1' },
      original_file_key: 'videos/1/original.mp4',
      status: VideoStatus.DRAFT,
    });
    videoRepository.save.mockImplementation(async (v) => v);
    storageService.completeMultipartUpload.mockResolvedValue(undefined);
    videoQueue.add.mockResolvedValue(undefined);

    const video = await service.completeUpload('user-1', 'video-1', {
      uploadId: 'upload-id',
      parts: [{ ETag: 'etag', PartNumber: 1 }],
    });

    expect(storageService.completeMultipartUpload).toHaveBeenCalledWith(
      'videos/1/original.mp4',
      'upload-id',
      [{ ETag: 'etag', PartNumber: 1 }],
    );
    expect(video.status).toBe(VideoStatus.PROCESSING);
    expect(videoQueue.add).toHaveBeenCalledWith(
      'process',
      { videoId: 'video-1' },
      expect.anything(),
    );
  });
});
