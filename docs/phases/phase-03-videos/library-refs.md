---
libs:
  bullmq:
    version: "^6.9.3"
    context7_id: "/taskforcesh/bullmq"
    fetched_at: "2026-12-27T21:38:34-03:00"
  "@nestjs/bullmq":
    version: "^11.0.5"
    context7_id: "/nestjs/bull"
    fetched_at: "2026-12-27T21:38:34-03:00"
  ioredis:
    version: "^6.2.0"
    context7_id: "/redis/ioredis"
    fetched_at: "2026-12-27T21:38:34-03:00"
  "@aws-sdk/client-s3":
    version: "^3.1197.0"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-12-27T21:38:34-03:00"
  "@aws-sdk/s3-request-presigner":
    version: "^3.1197.0"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-12-27T21:38:34-03:00"
sources_mtime:
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-27T21:37:57-03:00"
---

# phase-03-videos — Library References

Distilled docs for the libraries decided in this phase. API content comes from Context7; version numbers, peer dependencies and module formats come from the npm registry (2026-12-27).

## bullmq

**Source:** `/taskforcesh/bullmq` (Context7). Maps to `phase-03-videos/TD-01`, `TD-09`, `TD-10`, `TD-15`.

### Connection

`ioredis` is an **optional peer dependency** in v6 and is not installed with `bullmq`; the project must install it. With plain options, BullMQ creates the ioredis client itself:

```typescript
new Queue('myqueue', { connection: { host: 'redis', port: 6379 } });
```

The defaults are `127.0.0.1:6379`, so the Compose service name must always be passed. Workers need `maxRetriesPerRequest: null`; BullMQ sets it when given plain options, but an ioredis instance passed in must already have it.

### Retries and permanent failures

`attempts` defaults to 1 (no retries). `UnrecoverableError` moves the job to failed without using the remaining attempts.

```typescript
import { Worker, UnrecoverableError } from 'bullmq';

await queue.add('process', { videoId }, { attempts: 3, backoff: { type: 'exponential', delay: 1000 } });
// inside the worker, for a permanent error:
throw new UnrecoverableError('reason');
```

The delay above is illustrative, not a decision.

### Custom job ID

Adding a job whose `jobId` already exists is skipped. This matters for TD-09: a completed or failed job still stored under the same ID also blocks a republish.

### Scheduled jobs (Job Schedulers)

The `repeat` option, the `Repeat` class and `getRepeatableJobs`/`removeRepeatable*` were **removed in v6**. Use Job Schedulers:

```typescript
await queue.upsertJobScheduler(
  'scheduler-id',
  { every: 60_000 }, // or { pattern: '0 15 3 * * *', tz: 'UTC' }
  { name: 'job-name', data: {}, opts: { attempts: 5, backoff: 3000 } },
);
```

Upserting with the same ID replaces the schedule instead of adding another. The template cannot set `jobId`, `delay` or `deduplication`. While no worker runs, jobs do not pile up.

## @nestjs/bullmq

**Source:** `/nestjs/bull` (Context7). Maps to `phase-03-videos/TD-01`, `TD-03`.

**Version:** stay on 11.x. Version 12.x is ESM-only (`"type": "module"`), while this backend compiles to CommonJS and tests with ts-jest. 11.0.5 is CommonJS and its peers accept `bullmq ^6.0.0` and NestJS 11. Context7 did not serve version-specific docs for 11.0.5, so check signatures against the installed types.

```typescript
BullModule.forRootAsync({
  inject: [ConfigService],
  useFactory: (config: ConfigService) => ({ connection: config.get('bullmq.connection') }),
});
```

The project convention is to inject namespaced configs through `ConfigType` instead of `ConfigService`.

```typescript
import { Processor, WorkerHost, OnWorkerEvent } from '@nestjs/bullmq';
import { Job } from 'bullmq';

@Processor('emails', { concurrency: 1 })
export class EmailConsumer extends WorkerHost {
  async process(job: Job): Promise<void> {}

  @OnWorkerEvent('failed')
  onFailed(job: Job, err: Error) {}
}
```

A `@Processor` class starts a worker in whichever process loads it, so it belongs only in the worker's module tree (TD-03).

## ioredis

**Source:** `/redis/ioredis` (Context7). Maps to `phase-03-videos/TD-01`.

- v6 requires Node.js 20+ and uses RESP3 by default; `protocol: 2` restores the v5 wire protocol.
- `maxRetriesPerRequest` defaults to 20; BullMQ workers need `null`.
- `retryStrategy` defaults to exponential backoff capped at 5s plus jitter. BullMQ replaces it with its own when given plain options.
- BullMQ 6.9.3 declares `ioredis >=5.0.0` and is itself developed against 6.2.0.

## @aws-sdk/client-s3

**Source:** `/aws/aws-sdk-js-v3` (Context7). Maps to `phase-03-videos/TD-02`, `TD-11`, `TD-12`, `TD-13`.

```typescript
new S3Client({
  endpoint: 'http://<storage-host>:9000',
  forcePathStyle: true, // bucket goes in the path, not in the hostname
  region: 'us-east-1',
  credentials: { accessKeyId, secretAccessKey },
});
```

TD-13 needs two clients, one per endpoint: internal for API/worker operations and public for URLs handed to clients.

- **Multipart commands:** `CreateMultipartUploadCommand`, `UploadPartCommand`, `ListPartsCommand` (part numbers, ETags and sizes, used for resume), `CompleteMultipartUploadCommand` (takes `MultipartUpload.Parts` with `PartNumber` and `ETag`), `AbortMultipartUploadCommand`.
- **Checksums:** `requestChecksumCalculation` defaults to `WHEN_SUPPORTED`, which selects a default checksum when the operation supports one. With `WHEN_REQUIRED`, `UploadPart` gets none unless requested. Test this setting early with presigned part URLs.

## @aws-sdk/s3-request-presigner

**Source:** `/aws/aws-sdk-js-v3` (Context7). Maps to `phase-03-videos/TD-02`, `TD-04`, `TD-06`, `TD-13`.

```typescript
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { GetObjectCommand } from '@aws-sdk/client-s3';

const url = await getSignedUrl(
  publicClient,
  new GetObjectCommand({ Bucket, Key, ResponseContentDisposition: 'attachment; filename="video.mp4"' }),
  { expiresIn: 21600 }, // 6 hours (TD-06)
);
```

- `expiresIn` is in seconds and defaults to 900, so the 6-hour lifetime must always be passed.
- The URL is signed for the endpoint of the client passed in; choose the client by who will use the URL.
- `ResponseContentDisposition` only works on signed requests.
