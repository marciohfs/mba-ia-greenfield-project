import { VideoProcessingProcessor } from './video-processing.processor';

describe('VideoProcessingProcessor', () => {
  let processor: VideoProcessingProcessor;
  let videoRepository: {
    findOne: jest.Mock;
    save: jest.Mock;
    update: jest.Mock;
  };
  let storageService: { getObject: jest.Mock; uploadObject: jest.Mock };

  beforeEach(() => {
    videoRepository = {
      findOne: jest.fn(),
      save: jest.fn(),
      update: jest.fn(),
    };
    storageService = { getObject: jest.fn(), uploadObject: jest.fn() };
    processor = new VideoProcessingProcessor(
      videoRepository as never,
      storageService as never,
    );
  });

  it('should throw when the video is not found', async () => {
    videoRepository.findOne.mockResolvedValue(null);

    await expect(
      processor.process({ data: { videoId: 'missing' } } as never),
    ).rejects.toThrow('not found');
  });

  it('should propagate download errors', async () => {
    videoRepository.findOne.mockResolvedValue({
      id: 'video-1',
      original_file_key: 'videos/1/original.mp4',
    });
    storageService.getObject.mockRejectedValue(new Error('download failed'));

    await expect(
      processor.process({ data: { videoId: 'video-1' } } as never),
    ).rejects.toThrow('download failed');
  });
});
