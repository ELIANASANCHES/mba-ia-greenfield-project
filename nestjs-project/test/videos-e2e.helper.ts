import { randomUUID } from 'node:crypto';
import type { S3Client } from '@aws-sdk/client-s3';
import { getQueueToken } from '@nestjs/bullmq';
import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import type { Queue } from 'bullmq';
import request from 'supertest';
import type { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { DomainExceptionFilter } from '../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../src/common/filters/validation-exception.filter';
import storageConfig from '../src/config/storage.config';
import { MailService } from '../src/mail/mail.service';
import { S3_INTERNAL_CLIENT } from '../src/storage/storage.constants';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { removeTestBucket } from '../src/test/storage-bucket';
import { VIDEO_QUEUES } from '../src/video-jobs/video-jobs.constants';

const PASSWORD = 'password123';

/** Application, database and temporary bucket shared by the video suites. */
export class VideosE2eContext {
  private constructor(
    readonly app: INestApplication<App>,
    readonly dataSource: DataSource,
    private readonly bucket: string,
  ) {}

  static async create(): Promise<VideosE2eContext> {
    const bucket = `videos-e2e-${randomUUID()}`;
    process.env.STORAGE_BUCKET = bucket;
    // `localhost:9000`, the default public host, is not reachable from here
    process.env.STORAGE_PUBLIC_ENDPOINT = storageConfig().endpoint;

    const module = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    const app = module.createNestApplication<INestApplication<App>>();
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
    return new VideosE2eContext(app, module.get(DataSource), bucket);
  }

  get queue(): Queue {
    return this.app.get<Queue>(getQueueToken(VIDEO_QUEUES.PROCESSING), {
      strict: false,
    });
  }

  async reset(): Promise<void> {
    await cleanAllTables(this.dataSource);
    this.app
      .get<ThrottlerStorageService>(ThrottlerStorage, { strict: false })
      .storage.clear();
    await this.queue.obliterate({ force: true });
  }

  async close(): Promise<void> {
    await cleanAllTables(this.dataSource);
    await this.queue.obliterate({ force: true });
    await removeTestBucket(
      this.app.get<S3Client>(S3_INTERNAL_CLIENT, { strict: false }),
      this.bucket,
    );
    await this.app.close();
  }

  /** Registers, confirms and logs in a user. Returns the access token. */
  async signIn(email: string): Promise<string> {
    const server = this.app.getHttpServer();
    let token = '';
    jest
      .spyOn(
        this.app.get(MailService, { strict: false }),
        'sendConfirmationEmail',
      )
      .mockImplementationOnce((_email, _name, confirmationToken) => {
        token = confirmationToken;
        return Promise.resolve();
      });

    await request(server)
      .post('/auth/register')
      .send({ email, password: PASSWORD })
      .expect(201);
    await request(server)
      .get('/auth/confirm-email')
      .query({ token })
      .expect(204);
    const response = await request(server)
      .post('/auth/login')
      .send({ email, password: PASSWORD })
      .expect(200);
    return (response.body as { access_token: string }).access_token;
  }

  /** Starts an upload of the given size. Returns the public ID. */
  async createVideo(token: string, sizeBytes: number): Promise<string> {
    const response = await request(this.app.getHttpServer())
      .post('/videos')
      .auth(token, { type: 'bearer' })
      .send({
        filename: 'aula.mp4',
        content_type: 'video/mp4',
        size_bytes: sizeBytes,
      })
      .expect(201);
    return (response.body as { public_id: string }).public_id;
  }

  /** Sends one part through a URL issued by the API. Returns its ETag. */
  async sendPart(
    token: string,
    publicId: string,
    partNumber: number,
    sizeBytes: number,
  ): Promise<string> {
    const response = await request(this.app.getHttpServer())
      .post(`/videos/${publicId}/upload/part-urls`)
      .auth(token, { type: 'bearer' })
      .send({ part_numbers: [partNumber] })
      .expect(200);
    const { urls } = response.body as { urls: { url: string }[] };
    const upload = await fetch(urls[0].url, {
      method: 'PUT',
      body: new Uint8Array(sizeBytes),
    });
    expect(upload.status).toBe(200);
    return upload.headers.get('etag')!;
  }
}
