import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { AuthService } from '../src/auth/auth.service';
import { Channel } from '../src/channels/entities/channel.entity';
import { DomainExceptionFilter } from '../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../src/common/filters/validation-exception.filter';
import { StorageService } from '../src/storage/storage.service';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { User } from '../src/users/entities/user.entity';
import { Video, VideoStatus } from '../src/videos/entities/video.entity';

describe('Videos (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let throttlerStorage: ThrottlerStorageService;

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    app.useGlobalFilters(
      new DomainExceptionFilter(),
      new ValidationExceptionFilter(),
    );
    await app.init();

    dataSource = moduleFixture.get(DataSource);
    throttlerStorage =
      moduleFixture.get<ThrottlerStorageService>(ThrottlerStorage);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    throttlerStorage.storage.clear();
  });

  async function registerConfirmAndLogin(email: string): Promise<string> {
    const authService = app.get(AuthService);
    const mailServiceInstance = (authService as any).mailService;
    let capturedToken = '';
    jest
      .spyOn(mailServiceInstance, 'sendConfirmationEmail')
      .mockImplementationOnce(async (_e: string, _n: string, t: string) => {
        capturedToken = t;
      });
    await request(app.getHttpServer())
      .post('/auth/register')
      .send({ email, password: 'password123' });
    await request(app.getHttpServer())
      .get('/auth/confirm-email')
      .query({ token: capturedToken });
    const res = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email, password: 'password123' });
    return res.body.access_token as string;
  }

  async function createReadyVideo(slug: string): Promise<Video> {
    const dataSource = app.get(DataSource);
    const storageService = app.get(StorageService);
    const userRepository = dataSource.getRepository(User);
    const channelRepository = dataSource.getRepository(Channel);
    const videoRepository = dataSource.getRepository(Video);

    const user = await userRepository.save(
      userRepository.create({
        email: `${slug}@example.com`,
        password: 'hash',
      }),
    );
    const channel = await channelRepository.save(
      channelRepository.create({
        name: 'Chan',
        nickname: slug,
        user_id: user.id,
      }),
    );

    const originalKey = `videos/${slug}/original.mp4`;
    const thumbnailKey = `videos/${slug}/thumbnail.jpg`;
    await storageService.uploadObject(
      originalKey,
      Buffer.from('0123456789'),
      'video/mp4',
    );
    await storageService.uploadObject(
      thumbnailKey,
      Buffer.from('thumb'),
      'image/jpeg',
    );

    return videoRepository.save(
      videoRepository.create({
        slug,
        title: 'Stream',
        channel_id: channel.id,
        original_file_key: originalKey,
        thumbnail_key: thumbnailKey,
        status: VideoStatus.READY,
        duration_seconds: 60,
        width: 320,
        height: 240,
      }),
    );
  }

  const validBody = {
    title: 'My Video',
    fileName: 'video.mp4',
    mimeType: 'video/mp4',
    fileSize: 10485760,
  };

  it('should initiate an upload and return presigned multipart info', async () => {
    const token = await registerConfirmAndLogin('vid@example.com');

    const res = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${token}`)
      .send(validBody);

    expect(res.status).toBe(201);
    expect(res.body.id).toBeTruthy();
    expect(res.body.slug).toBeTruthy();
    expect(res.body.uploadId).toBeTruthy();
    expect(res.body.parts).toHaveLength(2);
  });

  it('should return 401 without a token', async () => {
    const res = await request(app.getHttpServer())
      .post('/videos')
      .send(validBody);

    expect(res.status).toBe(401);
  });

  it('should return 400 with an invalid body', async () => {
    const token = await registerConfirmAndLogin('vid2@example.com');

    const res = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${token}`)
      .send({ title: '' });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('VALIDATION_ERROR');
  });

  it('should complete the upload and start processing', async () => {
    const token = await registerConfirmAndLogin('vid3@example.com');
    const createRes = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${token}`)
      .send({
        title: 'My Video',
        fileName: 'video.mp4',
        mimeType: 'video/mp4',
        fileSize: 1024,
      });

    const { id, uploadId, parts } = createRes.body;
    const partBody = Buffer.from('part-data');
    const putRes = await fetch(parts[0].uploadUrl, {
      method: 'PUT',
      body: partBody,
    });
    expect(putRes.ok).toBe(true);
    const etag = putRes.headers.get('etag');

    const completeRes = await request(app.getHttpServer())
      .post(`/videos/${id}/complete`)
      .set('Authorization', `Bearer ${token}`)
      .send({ uploadId, parts: [{ ETag: etag, PartNumber: 1 }] });

    expect(completeRes.status).toBe(200);
    expect(completeRes.body.status).toBe('processing');
  });

  it('should return 403 when completing another user video', async () => {
    const ownerToken = await registerConfirmAndLogin('owner@example.com');
    const createRes = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        title: 'My Video',
        fileName: 'video.mp4',
        mimeType: 'video/mp4',
        fileSize: 1024,
      });

    const otherToken = await registerConfirmAndLogin('other@example.com');
    const res = await request(app.getHttpServer())
      .post(`/videos/${createRes.body.id}/complete`)
      .set('Authorization', `Bearer ${otherToken}`)
      .send({
        uploadId: createRes.body.uploadId,
        parts: [{ ETag: 'etag', PartNumber: 1 }],
      });

    expect(res.status).toBe(403);
    expect(res.body.error).toBe('NOT_VIDEO_OWNER');
  });

  it('should return 404 when completing a non-existent video', async () => {
    const token = await registerConfirmAndLogin('vid4@example.com');

    const res = await request(app.getHttpServer())
      .post('/videos/00000000-0000-0000-0000-000000000000/complete')
      .set('Authorization', `Bearer ${token}`)
      .send({
        uploadId: 'upload-id',
        parts: [{ ETag: 'etag', PartNumber: 1 }],
      });

    expect(res.status).toBe(404);
    expect(res.body.error).toBe('UPLOAD_NOT_FOUND');
  });

  it('should return details for a video by slug', async () => {
    const video = await createReadyVideo('details-slug');

    const res = await request(app.getHttpServer()).get(`/videos/${video.slug}`);

    expect(res.status).toBe(200);
    expect(res.body.slug).toBe('details-slug');
    expect(res.body.status).toBe('ready');
    expect(res.body.durationSeconds).toBe(60);
  });

  it('should return 404 for a non-existent video slug', async () => {
    const res = await request(app.getHttpServer()).get('/videos/no-such-slug');

    expect(res.status).toBe(404);
    expect(res.body.error).toBe('VIDEO_NOT_FOUND');
  });

  it('should stream a video with Range support (206)', async () => {
    const video = await createReadyVideo('stream-slug');

    const res = await request(app.getHttpServer())
      .get(`/videos/${video.slug}/stream`)
      .set('Range', 'bytes=0-4');

    expect(res.status).toBe(206);
    expect(res.headers['content-range']).toBe('bytes 0-4/10');
    expect(Buffer.from(res.body).toString()).toBe('01234');
  });

  it('should return 409 when streaming a non-ready video', async () => {
    const video = await createReadyVideo('draft-slug');
    await app
      .get(DataSource)
      .getRepository(Video)
      .update(video.id, { status: VideoStatus.PROCESSING });

    const res = await request(app.getHttpServer()).get(
      `/videos/${video.slug}/stream`,
    );

    expect(res.status).toBe(409);
    expect(res.body.error).toBe('VIDEO_NOT_READY');
  });

  it('should download a video with Content-Disposition attachment', async () => {
    const video = await createReadyVideo('download-slug');

    const res = await request(app.getHttpServer()).get(
      `/videos/${video.slug}/download`,
    );

    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toContain('attachment');
  });

  it('should return the thumbnail image', async () => {
    const video = await createReadyVideo('thumb-slug');

    const res = await request(app.getHttpServer()).get(
      `/videos/${video.slug}/thumbnail`,
    );

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('image/jpeg');
  });

  it('should return 404 for a video without a thumbnail', async () => {
    const video = await createReadyVideo('no-thumb-slug');
    await app
      .get(DataSource)
      .getRepository(Video)
      .update(video.id, { thumbnail_key: null });

    const res = await request(app.getHttpServer()).get(
      `/videos/${video.slug}/thumbnail`,
    );

    expect(res.status).toBe(404);
    expect(res.body.error).toBe('THUMBNAIL_NOT_FOUND');
  });
});
