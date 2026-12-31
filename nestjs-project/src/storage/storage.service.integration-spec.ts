import { randomUUID } from 'node:crypto';
import storageConfig from '../config/storage.config';
import { StorageService } from './storage.service';

describe('StorageService (integration)', () => {
  let service: StorageService;

  beforeAll(async () => {
    service = new StorageService(storageConfig());
    await service.ensureBucket();
  });

  afterAll(() => {
    service.destroy();
  });

  it('should complete a multipart upload and read the object back', async () => {
    const key = `videos/${randomUUID()}/original.mp4`;
    const contentType = 'video/mp4';
    const partBody = Buffer.from('fake-video-content-part-1');

    const uploadId = await service.createMultipartUpload(key, contentType);
    const uploadUrl = await service.presignUploadPart(key, uploadId, 1);

    const putResponse = await fetch(uploadUrl, {
      method: 'PUT',
      body: partBody,
    });
    expect(putResponse.ok).toBe(true);

    const etag = putResponse.headers.get('etag');
    expect(etag).toBeTruthy();

    await service.completeMultipartUpload(key, uploadId, [
      { ETag: etag!, PartNumber: 1 },
    ]);

    const { body } = await service.getObject(key);
    const chunks: Buffer[] = [];
    for await (const chunk of body) {
      chunks.push(Buffer.from(chunk));
    }

    expect(Buffer.concat(chunks).toString()).toBe(partBody.toString());
  });
});
