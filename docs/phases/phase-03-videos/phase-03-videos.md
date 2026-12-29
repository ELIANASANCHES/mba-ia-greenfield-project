---
kind: phase
name: phase-03-videos
test_specs_aware: true
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-28T22:37:15-03:00"
  docs/phases/phase-03-videos/library-refs.md: "2026-12-27T21:38:34-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-28T22:37:15-03:00"
  docs/decisions/technical-decisions-openapi-docs-nestjs.md: "2026-12-27T11:50:39-03:00"
---

# Phase 03 — Upload e Processamento de Vídeos

## Objective

Deliver the backend for video upload and processing — file storage, background queue, uploads of up to 10GB pre-registered as drafts, automatic extraction of duration and metadata, automatic thumbnail generation, a unique URL per video, streaming playback, and download.

---

## Step Implementations

### SI-03.1 — Infra: Dependencies, Configuration and Docker Services

**Description:** Add the libraries, configuration namespaces and Compose services (Redis and object storage) that every later step needs.

**Technical actions:**

1. Install in `nestjs-project`: `bullmq@^6.9.3`, `@nestjs/bullmq@^11.0.5` (stay on 11.x; 12.x is ESM-only), `ioredis@^6.2.0` (per `phase-03-videos/TD-01`), `@aws-sdk/client-s3@^3.1197.0` and `@aws-sdk/s3-request-presigner@^3.1197.0` (per `phase-03-videos/TD-12`)
2. Create `src/config/redis.config.ts` (`REDIS_HOST`, `REDIS_PORT`) and `src/config/storage.config.ts` (`STORAGE_ENDPOINT`, `STORAGE_PUBLIC_ENDPOINT`, `STORAGE_REGION`, `STORAGE_BUCKET`, `STORAGE_ACCESS_KEY`, `STORAGE_SECRET_KEY`) with `registerAs` (per `phase-01-configuracao-base/TD-03`, `phase-03-videos/TD-13`)
3. Update `src/config/env.validation.ts` — `STORAGE_ACCESS_KEY` and `STORAGE_SECRET_KEY` required, the others with defaults that use the Compose service names `redis` and `storage` (public endpoint: `http://localhost:9000`). Load both configs in `AppModule`, and add the variables to `.env.example` and the local `.env`
4. Update `compose.yaml` — add `redis` (append-only persistence, `noeviction` policy, named volume, healthcheck) and `storage` with image `pgsty/silo:RELEASE.2026-12-16T00-00-00Z`, port 9000 published, named volume, healthcheck, `MINIO_API_STALE_UPLOADS_EXPIRY=48h` (per `phase-03-videos/TD-11`) and CORS for the frontend origin `http://localhost:3001` with `ETag` exposed (per `phase-03-videos/TD-13`). `nestjs-api` depends on both
5. Update `nestjs-project/CLAUDE.md` — list the new services and their readiness checks

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `envValidationSchema` | Integration: storage credentials required, defaults applied for the other variables | `src/config/env.validation.integration-spec.ts` |

**Dependencies:** none

**Acceptance criteria:**

- `docker compose up -d` leaves `redis` and `storage` healthy, and `docker compose exec redis redis-cli ping` returns `PONG`
- Starting the application without `STORAGE_ACCESS_KEY` or `STORAGE_SECRET_KEY` fails with a validation error naming the variable
- A cross-origin request to storage from `http://localhost:3001` returns an allowed origin and lists `ETag` in `Access-Control-Expose-Headers`
- Objects and queued jobs survive `docker compose restart`

---

### SI-03.2 — Storage Module

**Description:** Wrap the S3 API in one service, so no other module deals with clients, endpoints, buckets or signatures.

**Technical actions:**

1. Create `src/storage/storage.constants.ts` — injection tokens for the two S3 clients and the lifetimes of presigned URLs (parts 1h, GET 6h per `phase-03-videos/TD-06`)
2. Create `src/storage/storage.module.ts` — two `S3Client` providers with `forcePathStyle: true` and `requestChecksumCalculation: 'WHEN_REQUIRED'`: internal (`STORAGE_ENDPOINT`) for API and worker operations, public (`STORAGE_PUBLIC_ENDPOINT`) only for signing URLs handed to clients (per `phase-03-videos/TD-13`). Export `StorageService`
3. Create `src/storage/storage.service.ts` with the multipart operations — create, presign part, list parts (following pagination), complete, abort (per `phase-03-videos/TD-02`). Translate the storage errors callers must tell apart (upload not found, invalid part list) into typed storage errors; let the others propagate
4. Add the object operations — head, put, delete, presigned GET for clients (public client, optional attachment filename) and presigned GET for the worker (internal client, per `phase-03-videos/TD-04`). Always pass `expiresIn`, whose default is 15 minutes
5. On module init, create the private bucket when it does not exist (per `phase-03-videos/TD-12`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `StorageService` | Integration (real `storage` container): multipart round trip, resume listing, abort, Range request on a presigned GET, attachment filename, host and expiry of public URLs | `src/storage/storage.service.integration-spec.ts` |
| `StorageModule` | Unit: compilation | `src/storage/storage.module.spec.ts` |

Presigned URLs keep the host they were signed for, and `localhost:9000` is not reachable from inside the container. Tests that fetch a URL must set `STORAGE_PUBLIC_ENDPOINT` to the internal endpoint; a separate test asserts the public host without fetching.

**Dependencies:** SI-03.1 — storage service and configuration

**Acceptance criteria:**

- A file uploaded in parts through presigned URLs is stored with the same bytes and size
- A presigned GET with `Range: bytes=0-99` returns `206` with 100 bytes
- An unsigned GET for a stored object returns `403`
- URLs for clients use the public endpoint host; URLs for the worker use the internal one
- After an upload is aborted, its parts can no longer be listed

---

### SI-03.3 — Shared Core Module and Video Queue

**Description:** Extract the global infrastructure that the API and the worker both need, and create the queue with its only publisher.

**Technical actions:**

1. Create `src/core/core.module.ts` — move `ConfigModule.forRoot` and `TypeOrmModule.forRootAsync` out of `AppModule` unchanged and add `BullModule.forRootAsync` with the Redis connection. `AppModule` imports it, and the worker reuses it (per `phase-03-videos/TD-03`)
2. Create `src/video-jobs/video-jobs.constants.ts` — queue names `video-processing` and `video-maintenance`, job name `process-video`, and job options: 3 attempts, exponential backoff from 30s, completed jobs removed, failed jobs kept 7 days (per `phase-03-videos/TD-10`)
3. Create `src/video-jobs/video-jobs.service.ts` — publishes `process-video` with `{ videoId }` and `jobId = videoId`, and reports whether a video's job is missing, live or failed (per `phase-03-videos/TD-09`). `queue.add` waits indefinitely while Redis is down, so publishing gives up after 2s and rejects
4. Create `src/video-jobs/video-jobs.module.ts` — registers the `video-processing` queue and exports `VideoJobsService`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `CoreModule` | Unit: compilation | `src/core/core.module.spec.ts` |
| `VideoJobsService` | Integration (real Redis): payload and options, no duplicate for a live job, job state report | `src/video-jobs/video-jobs.service.integration-spec.ts` |
| `VideoJobsService` | Unit: rejects when the queue does not answer within 2s | `src/video-jobs/video-jobs.service.spec.ts` |
| `VideoJobsModule` | Unit: compilation | `src/video-jobs/video-jobs.module.spec.ts` |

**Dependencies:** SI-03.1 — Redis service and configuration

**Acceptance criteria:**

- The API starts and existing endpoints behave as before the extraction
- Publishing the same video twice leaves one job in the `video-processing` queue
- With Redis stopped, a publish attempt fails within about 2s instead of hanging

---

### SI-03.4 — Video Entity and Migration

**Description:** Create the `videos` table with separate processing and publication statuses and the unique public identifier.

**Technical actions:**

1. Create `src/videos/entities/video.entity.ts` — all columns, defaults and indexes from the Data Model, including the `number` transformer for `size_bytes` and `select: false` on `upload_id` (per `phase-03-videos/TD-07`, `phase-03-videos/TD-08`, `phase-03-videos/TD-14`)
2. Add the `@OneToMany` side to `src/channels/entities/channel.entity.ts`
3. Create `src/videos/videos.module.ts` — `TypeOrmModule.forFeature([Video])` plus `ChannelsModule` and `UsersModule`; import it in `AppModule`
4. Generate the migration with `npm run migration:generate -- src/database/migrations/CreateVideos`, review the SQL, and make `down()` drop both enum types
5. Update the existing test setup — `Channel` now references `Video`, so add `Video` to every `ALL_ENTITIES` array, clear `videos` before `channels` in `cleanAllTables`, and adapt `migrations.integration-spec.ts` to the third migration (table and enum cleanup, counts, and which tables the last revert removes)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `Video` | Integration: unique `public_id`, status defaults, enum rejection, channel FK, `upload_id` excluded by default, `size_bytes` returned as a number for 10 GiB | `src/videos/entities/video.entity.integration-spec.ts` |
| `CreateVideos` migration | Integration: apply and revert | `src/database/migrations.integration-spec.ts` |
| `VideosModule` | Unit: compilation | `src/videos/videos.module.spec.ts` |

**Dependencies:** SI-03.3 — `CoreModule` provides the database connection

**Acceptance criteria:**

- `npm run migration:run` creates `videos` with every column, constraint and index in the Data Model; `npm run migration:revert` removes the table and its enum types
- Inserting a second video with an existing `public_id` fails with a unique constraint violation
- Inserting a video for a channel that does not exist fails with a foreign key violation
- A video inserted without statuses is stored as `uploading` and `draft`

---

### SI-03.5 — Endpoint POST /videos

**Route:** POST /videos
**Test Specs:** see `nestjs-project/specs/videos-create.plan.md`
**Authorization:** Authenticated

**Description:** Start an upload — open the multipart upload in storage and pre-register the video as a draft in the caller's channel.

**Technical actions:**

1. Create `src/videos/public-id.util.ts` — 8 random bytes from Node's `crypto` as base64url, 11 characters (per `phase-03-videos/TD-07`) — and `src/videos/videos.constants.ts` with the size limit (10737418240), part size (64 MiB), 24h upload window and content type to extension map
2. Add `ChannelsService.findByUserId`, and the five video exceptions from the Error Catalog to `src/common/exceptions/domain.exception.ts`
3. Create `src/videos/video-uploads.service.ts` with `start` — reject oversized files with `VIDEO_TOO_LARGE` (per `phase-03-videos/TD-02`), open the multipart upload for `videos/{id}/original.<ext>` (per `phase-03-videos/TD-12`), then insert the draft (per `phase-03-videos/TD-08`). Retry with a new `public_id` on a unique violation, up to 5 times; abort the multipart upload if the insert fails for good
4. Create `src/videos/dto/create-video.dto.ts` and the response DTO, per API Contracts → POST /videos
5. Create `src/videos/videos.controller.ts` — `POST /videos` with OpenAPI decorators (per `openapi-docs-nestjs/TD-01`) and `@Throttle({ default: { limit: 100, ttl: 60000 } })` on the class, which replaces the global limit of 10 for every video endpoint (per `phase-02-auth/TD-08`). Import `StorageModule` in `VideosModule`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `public-id.util` | Unit: length, alphabet, different values | `src/videos/public-id.util.spec.ts` |
| `VideoUploadsService` | Unit: size limit, `public_id` collision retry, abort after a failed insert | `src/videos/video-uploads.service.spec.ts` |
| `VideoUploadsService` | Integration (real DB and storage): draft row and open multipart upload | `src/videos/video-uploads.service.integration-spec.ts` |
| `ChannelsService` | Integration: `findByUserId` | `src/channels/channels.service.integration-spec.ts` |

The rate limit needs an E2E scenario: 100 requests accepted, the 101st refused. `/plan-test-specs` writes it from the acceptance criterion below.

**Dependencies:** SI-03.2 — multipart operations; SI-03.4 — `Video` entity

**Acceptance criteria:**

- `POST /videos` with a valid MP4 declaration returns `201` with an 11-character `public_id`, `processing_status: "uploading"` and `publication_status: "draft"`, and the video belongs to the caller's channel
- `POST /videos` with `size_bytes` 10737418240 returns `201` with `part_count: 160`
- `POST /videos` with `size_bytes` 10737418241 returns `413` with `VIDEO_TOO_LARGE`, and no video is created
- `POST /videos` with `content_type: "video/x-msvideo"` returns `400` with `VALIDATION_ERROR`
- `POST /videos` without an access token returns `401`
- Within one minute, the first 100 requests from the same IP to `POST /videos` are not answered with `429`, and the 101st is

---

### SI-03.6 — Endpoints for Sending and Resuming Parts

**Route:** POST /videos/{publicId}/upload/part-urls, GET /videos/{publicId}/upload/parts
**Test Specs:** see `nestjs-project/specs/videos-upload-parts.plan.md`
**Authorization:** Owner

**Description:** Give the client presigned URLs for each part and the list of parts already stored, so 10GB uploads bypass the API and can resume.

**Technical actions:**

1. Create `src/videos/videos.service.ts` with `findOwned(publicId, userId)` — joins the channel and throws `VIDEO_NOT_FOUND` both when the video is missing and when it belongs to another user (per `phase-03-videos/TD-06`). It loads `upload_id` only when asked
2. Add `getPartUrls` and `listParts` to `VideoUploadsService` — require status `uploading` inside the 24h window (`UPLOAD_NOT_IN_PROGRESS`, per `phase-03-videos/TD-11`), reject part numbers above `part_count` (`INVALID_UPLOAD_PARTS`), and sign for the public endpoint (per `phase-03-videos/TD-13`)
3. Create the request and response DTOs, per API Contracts and Validation Rules — Upload
4. Add both handlers to `VideosController` with OpenAPI decorators; `part-urls` returns `200`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService` | Integration: `findOwned` for owner, non-owner and unknown ID; `upload_id` only when asked | `src/videos/videos.service.integration-spec.ts` |
| `VideoUploadsService` | Unit: status, 24h window and part number rules | `src/videos/video-uploads.service.spec.ts` |
| `VideoUploadsService` | Integration: send a part through an issued URL, then list it | `src/videos/video-uploads.service.integration-spec.ts` |

**Dependencies:** SI-03.5 — upload creation and controller

**Acceptance criteria:**

- `POST /videos/{publicId}/upload/part-urls` with `[1, 2]` returns `200` with two URLs on the public storage host, and a `PUT` to each one returns an `ETag`
- `POST /videos/{publicId}/upload/part-urls` with a number above `part_count` returns `422` with `INVALID_UPLOAD_PARTS`
- `POST /videos/{publicId}/upload/part-urls` with an empty list, duplicates or more than 100 items returns `400` with `VALIDATION_ERROR`
- `GET /videos/{publicId}/upload/parts` after an interrupted upload returns exactly the parts already stored, with number, ETag and size
- Both endpoints return `404` with `VIDEO_NOT_FOUND` for another user's video, the same response as for an ID that does not exist
- Both endpoints return `409` with `UPLOAD_NOT_IN_PROGRESS` 24h after the video was created
- Both endpoints return `401` without an access token

---

### SI-03.7 — Endpoint POST /videos/{publicId}/upload/complete

**Route:** POST /videos/{publicId}/upload/complete
**Test Specs:** see `nestjs-project/specs/videos-upload-complete.plan.md`
**Authorization:** Owner

**Description:** Assemble the uploaded file, enforce the size limit on the stored object and queue the video for processing.

**Technical actions:**

1. Create the request and response DTOs, per API Contracts, with nested validation of `parts`
2. Add `complete` to `VideoUploadsService` — require exactly the parts 1 to `part_count`, assemble the object, and map a part list rejected by storage to `INVALID_UPLOAD_PARTS`. If the multipart upload no longer exists but the object does, continue: an earlier call assembled it and failed before saving
3. Check the stored size (per `phase-03-videos/TD-02`) — above the limit, delete the object, mark the video `failed` with `VIDEO_TOO_LARGE` and throw it. Otherwise update `uploading` → `uploaded` conditionally, saving the real size and clearing `upload_id`; if no row changed, throw `UPLOAD_NOT_IN_PROGRESS`, and delete the object when cleanup had already closed the video as `failed`
4. Publish with `VideoJobsService` after the update commits (per `phase-03-videos/TD-09`). A publish failure is logged and the request still succeeds, because reconciliation recovers it. Import `VideoJobsModule` in `VideosModule`
5. Add the handler to `VideosController` with `202` and OpenAPI decorators

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoUploadsService` | Unit: incomplete parts, oversized object, already assembled object, lost race, publish failure | `src/videos/video-uploads.service.spec.ts` |
| `VideoUploadsService` | Integration (real DB, storage and Redis): object assembled, row updated, job queued | `src/videos/video-uploads.service.integration-spec.ts` |

**Dependencies:** SI-03.6 — ownership lookup and part listing; SI-03.3 — job publisher

**Acceptance criteria:**

- `POST /videos/{publicId}/upload/complete` with every part returns `202` with `processing_status: "uploaded"`, and one `process-video` job exists for the video
- `POST /videos/{publicId}/upload/complete` with a missing part or a wrong ETag returns `422` with `INVALID_UPLOAD_PARTS`, and the upload can still be completed afterwards
- `POST /videos/{publicId}/upload/complete` for a stored object above 10 GiB returns `413` with `VIDEO_TOO_LARGE`; the object is gone and the video is `failed`
- A second `POST /videos/{publicId}/upload/complete` returns `409` with `UPLOAD_NOT_IN_PROGRESS` and queues no other job
- With Redis stopped, `POST /videos/{publicId}/upload/complete` still returns `202` and the video stays `uploaded`
- `POST /videos/{publicId}/upload/complete` with an empty `parts` list, repeated part numbers or an empty `etag` returns `400` with `VALIDATION_ERROR`, and the video stays `uploading`
- `POST /videos/{publicId}/upload/complete` returns `404` with `VIDEO_NOT_FOUND` for another user's video, the same response as for an ID that does not exist
- `POST /videos/{publicId}/upload/complete` without an access token returns `401`

---

### SI-03.8 — Infra: Video Worker Process and Container

**Description:** Run the worker as a separate process and container from the same codebase, so processing never competes with the API.

**Technical actions:**

1. Create `src/worker.module.ts` (`CoreModule` plus the worker-only modules) and `src/worker.ts`, which starts it with `NestFactory.createApplicationContext` and shutdown hooks, without an HTTP server (per `phase-03-videos/TD-03`)
2. Add scripts to `package.json` — `start:worker:prod` (`node dist/worker`) and `start:worker:dev` (`node --watch` with `ts-node`). The dev script must not use `nest start --watch`: the API's watcher shares the same `dist/` and deletes it on each build
3. Install `ffmpeg`, which includes `ffprobe`, in `Dockerfile.dev` (per `phase-03-videos/TD-14`). The API and the worker share this development image, so the full test suite still runs in `nestjs-api`; API code never calls FFmpeg
4. Add the `video-worker` service to `compose.yaml` — same build and source volume, no published port, depends on `db`, `redis` and `storage`. Like `nestjs-api`, it stays idle until the process is started
5. Update `nestjs-project/CLAUDE.md` — the new service, how to start the worker, that it is an application process rather than infrastructure, and that it must be stopped while tests run, because it would consume the jobs the tests queue

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `WorkerModule` | Unit: compilation | `src/worker.module.spec.ts` |

**Dependencies:** SI-03.3 — `CoreModule`

**Acceptance criteria:**

- `docker compose exec video-worker ffprobe -version` and `ffmpeg -version` succeed
- `docker compose exec video-worker npm run start:worker:dev` keeps running and listens on no HTTP port
- Stopping the worker does not affect API responses
- `npm run build` followed by `npm run start:worker:prod` starts the worker from the compiled output

---

### SI-03.9 — FFmpeg Service: Metadata, Format Check and Thumbnail

**Description:** Isolate every FFmpeg call and the accepted-format rules in one worker-only module that reads the video by URL.

**Technical actions:**

1. Create `src/video-processing/ffmpeg.service.ts` with `probe(url)` — run `ffprobe` with JSON output through `child_process` with an argument array, never a shell, and a timeout; return container, duration, displayed width and height (considering rotation), codecs and bitrate (per `phase-03-videos/TD-14`, `phase-03-videos/TD-04`)
2. Add `extractThumbnail(url, durationSeconds)` — seek to 10% of the duration before opening the input, so only part of the file is read. If there is no frame at that point, use the first frame. Return one JPEG at most 1280 px wide, keeping the aspect ratio and never upscaling (per `phase-03-videos/TD-14`)
3. Create `src/video-processing/media-format.util.ts` — accept only the containers and codecs in Validation Rules — Upload, and require the container to match `content_type` (per `phase-03-videos/TD-05`). `ffprobe` reports MOV like MP4 and MKV like WebM: reject MOV by its major brand, and MKV by its DocType. For the DocType, `probe` reads the start of the file with a Range request and a parser in this util extracts the value from the EBML header; only `webm` is accepted, so `matroska` is `UNSUPPORTED_FORMAT` even with WebM codecs
4. Create `src/video-processing/video-processing.errors.ts` — permanent errors carrying `INVALID_MEDIA` or `UNSUPPORTED_FORMAT`, and a transient error (per `phase-03-videos/TD-10`). Unreadable data, no video stream or no duration is permanent; timeouts, network failures and unrecognized failures are transient. Remove presigned URLs from messages and logs
5. Create `src/video-processing/video-processing.module.ts` and import it only in `WorkerModule` (per `phase-03-videos/TD-03`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `media-format.util` | Unit: every accepted combination, video without audio, rejected containers and codecs, mismatch with `content_type`, DocType `webm` accepted and `matroska` rejected with the same codecs | `src/video-processing/media-format.util.spec.ts` |
| `FfmpegService` | Integration (real FFmpeg and storage; short samples generated with FFmpeg): MP4 and WebM metadata, MKV with VP9 and Opus rejected, rotated video, thumbnail size, no frame at 10% of the duration, corrupt file, unreachable URL | `src/video-processing/ffmpeg.service.integration-spec.ts` |
| `VideoProcessingModule` | Unit: compilation | `src/video-processing/video-processing.module.spec.ts` |

**Dependencies:** SI-03.8 — FFmpeg in the image and `WorkerModule`; SI-03.2 — presigned URLs for the worker

**Acceptance criteria:**

- A 1920x1080 H.264/AAC MP4 yields its real duration, width, height, codecs and bitrate, and a 1280x720 JPEG
- A 640x360 video yields a 640x360 thumbnail
- A video whose image track ends before 10% of the duration yields a thumbnail of its first frame
- A video without audio is accepted and has no audio codec
- An MP4 with HEVC video is classified as `UNSUPPORTED_FORMAT`; a text file renamed to `.mp4` as `INVALID_MEDIA`
- An MKV with VP9 video and Opus audio, sent as `video/webm`, is classified as `UNSUPPORTED_FORMAT`
- An unreachable storage host is classified as transient, not as an invalid file

---

### SI-03.10 — Video Processing Job

**Description:** Consume `process-video` jobs — extract metadata, store the thumbnail and take the video to `ready` or `failed`.

**Technical actions:**

1. Create `src/video-processing/video-processing.service.ts` with the job flow — skip videos already `ready` or `failed`, change to `processing`, probe the source through an internal presigned URL (per `phase-03-videos/TD-04`), check the format, store the thumbnail at `videos/{id}/thumbnail.jpg`, then save metadata, `thumbnail_key` and `ready` in one update
2. Add the failure policy (per `phase-03-videos/TD-10`) — a permanent error marks the video `failed` with its code at once and then deletes the original file; an error in that deletion is logged and does not change the result. A transient error propagates for retry and, on the last attempt, marks the video `failed` with `PROCESSING_FAILED` and keeps the original file
3. Create `src/video-processing/video-processing.processor.ts` — a thin `WorkerHost` on `video-processing` with concurrency 1 that calls the service and turns permanent errors into `UnrecoverableError` (per `phase-03-videos/TD-01`)
4. Register the service and processor in `VideoProcessingModule`, importing `VideosModule` (which exports `TypeOrmModule`), `StorageModule` and `VideoJobsModule`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoProcessingService` | Unit: skip rules, permanent error deletes the original, transient error before and on the last attempt keeps it, deletion error | `src/video-processing/video-processing.service.spec.ts` |
| `VideoProcessingService` | Integration (real DB, storage and FFmpeg): sample video to `ready`, unsupported video to `failed` with the original deleted, retries exhausted to `failed` with the original still stored, second run changes nothing | `src/video-processing/video-processing.service.integration-spec.ts` |
| `VideoProcessingProcessor` | Integration (real Redis): a queued job is consumed, and a permanent error is not retried | `src/video-processing/video-processing.processor.integration-spec.ts` |

**Dependencies:** SI-03.9 — FFmpeg service and error classes; SI-03.7 — produces `uploaded` videos and jobs

**Acceptance criteria:**

- With the worker running, a completed MP4 upload reaches `ready` with duration, width, height, codecs and bitrate filled in, and its thumbnail exists in storage
- A video with an unsupported codec becomes `failed` with `UNSUPPORTED_FORMAT` after a single attempt, and its original file is gone from storage; the same happens with `INVALID_MEDIA`
- With storage unavailable during all 3 attempts, the video becomes `failed` with `PROCESSING_FAILED` and its original file is kept; if storage recovers before the last attempt, it becomes `ready`
- Processing the same video twice leaves one thumbnail and the same metadata
- API requests are answered normally while a video is being processed

---

### SI-03.11 — Scheduled Reconciliation and Upload Cleanup

**Description:** Recover videos whose job was lost and close uploads abandoned for 24h, on schedules run by the worker.

**Technical actions:**

1. Create `src/video-maintenance/video-reconciliation.service.ts` — for videos `uploaded` or `processing` and unchanged for 10 minutes, act on the job state from `VideoJobsService`: missing republishes, failed marks the video `failed` with `PROCESSING_FAILED` and keeps the original file (per `phase-03-videos/TD-10`), live does nothing (per `phase-03-videos/TD-09`)
2. Create `src/video-maintenance/upload-cleanup.service.ts` — for videos `uploading` for more than 24h, change them conditionally to `failed` with `UPLOAD_EXPIRED`, then abort the multipart upload and delete any assembled object, tolerating ones already gone (per `phase-03-videos/TD-11`)
3. Create `src/video-maintenance/video-maintenance.processor.ts` — consumes `video-maintenance` and dispatches by job name. An error on one video is logged and does not stop the others
4. On worker startup, register both schedules with `queue.upsertJobScheduler` and fixed IDs: reconciliation every 5 minutes, cleanup every hour (per `phase-03-videos/TD-15`). The old `repeat` option does not exist in BullMQ 6
5. Create `src/video-maintenance/video-maintenance.module.ts` — registers the queue; import it only in `WorkerModule`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoReconciliationService` | Integration (real DB and Redis): missing, live and failed job; recent video ignored | `src/video-maintenance/video-reconciliation.service.integration-spec.ts` |
| `UploadCleanupService` | Integration (real DB and storage): expired and recent uploads, multipart upload already gone | `src/video-maintenance/upload-cleanup.service.integration-spec.ts` |
| `VideoMaintenanceProcessor` | Unit: dispatch by name, one failure does not stop the rest | `src/video-maintenance/video-maintenance.processor.spec.ts` |
| `VideoMaintenanceModule` | Integration (real Redis): starting twice leaves one schedule per task | `src/video-maintenance/video-maintenance.module.integration-spec.ts` |

**Dependencies:** SI-03.10 — processing flow it recovers; SI-03.7 — conditional completion it can race with

**Acceptance criteria:**

- A video left `uploaded` because Redis was down at completion reaches `ready` without user action once Redis is back
- A video whose job stalled until BullMQ gave up becomes `failed` with `PROCESSING_FAILED`
- A video still `uploading` after 24h becomes `failed` with `UPLOAD_EXPIRED`, and its parts are gone from storage
- A video `uploading` for less than 24h is not changed
- Restarting the worker, or running two, leaves one schedule per task

---

### SI-03.12 — Endpoints for Status, Playback and Download

**Route:** GET /videos/{publicId}, GET /videos/{publicId}/playback-url, GET /videos/{publicId}/download-url
**Test Specs:** see `nestjs-project/specs/videos-playback-download.plan.md`
**Authorization:** Owner

**Description:** Let the owner follow processing, stream the video and download the original file.

**Technical actions:**

1. Add `getDetails` to `VideosService` — the fields in API Contracts → GET /videos/{publicId}, with `thumbnail_url` presigned only when the video is `ready`
2. Add `getPlaybackUrl` and `getDownloadUrl` to `VideosService` — require `ready` (`VIDEO_NOT_READY`) and presign the original file for 6h on the public endpoint; the download URL sets the attachment filename to `original_filename`, encoded safely for non-ASCII names and quotes (per `phase-03-videos/TD-05`, `phase-03-videos/TD-06`, `phase-03-videos/TD-13`)
3. Create the response DTOs with `@ApiProperty` on every field, marking nullable ones
4. Add the three handlers to `VideosController` with OpenAPI decorators
5. Update `openapi.json` with every endpoint of this phase (per `openapi-docs-nestjs/TD-02`). Build and run `node dist/openapi-export.js`: `npm run openapi:export` runs without the Swagger plugin and exports request DTOs with no fields

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService` | Unit: `VIDEO_NOT_READY` for each other status, null thumbnail before `ready`, filename encoding | `src/videos/videos.service.spec.ts` |
| `VideosService` | Integration (real DB and storage): details, Range request on the playback URL, download filename | `src/videos/videos.service.integration-spec.ts` |

**Dependencies:** SI-03.6 — ownership lookup; SI-03.10 — produces `ready` videos

**Acceptance criteria:**

- `GET /videos/{publicId}` for a `ready` video returns `200` with its metadata and a `thumbnail_url` that opens a JPEG
- `GET /videos/{publicId}` for a rejected video returns `200` with `processing_status: "failed"` and its `failure_code`
- `GET /videos/{publicId}/playback-url` returns `200` with a URL that answers a Range request with `206` and expires in 6h
- `GET /videos/{publicId}/download-url` returns `200` with a URL that downloads the file under its original name, including accented names
- `GET /videos/{publicId}/playback-url` and `/download-url` return `409` with `VIDEO_NOT_READY` while the video is processing
- All three endpoints return `404` with `VIDEO_NOT_FOUND` for another user's video, and `401` without an access token
- Within one minute, the first 100 status requests from the same IP to `GET /videos/{publicId}` are not answered with `429`, and the 101st is
- `openapi.json` lists the seven video endpoints with the fields of their request bodies

---

## Technical Specifications

### Data Model

#### Video

| Field | Type | Constraints |
|-------|------|-------------|
| id | uuid | PK, generated — internal; also names the storage keys (`phase-03-videos/TD-12`) and the queue job |
| public_id | varchar(11) | unique, not null — random short ID, 8 bytes from Node's `crypto` as base64url (`phase-03-videos/TD-07`) |
| channel_id | uuid | FK → channels.id, not null |
| processing_status | enum `uploading`, `uploaded`, `processing`, `ready`, `failed` | not null, default `uploading` (`phase-03-videos/TD-08`) |
| publication_status | enum `draft`, `published` | not null, default `draft` — nothing in this phase changes it (`phase-03-videos/TD-08`) |
| failure_code | varchar(50) | nullable — set only when `processing_status = 'failed'`; values in Error Catalog |
| original_filename | varchar(255) | not null — used as the download filename |
| content_type | varchar(50) | not null, `video/mp4` or `video/webm` (`phase-03-videos/TD-05`) |
| source_key | varchar(255) | not null — `videos/{id}/original.<ext>`; keeps its value after the file is deleted by a failure |
| thumbnail_key | varchar(255) | nullable — `videos/{id}/thumbnail.jpg`, set when processing succeeds |
| upload_id | varchar(1024) | nullable, `select: false` — S3 multipart upload ID; cleared when the upload completes or is aborted |
| size_bytes | bigint | not null — declared size at creation, replaced by the stored object's size at completion; mapped to `number` with a column transformer |
| duration_seconds | double precision | nullable (`phase-03-videos/TD-14`) |
| width | integer | nullable (`phase-03-videos/TD-14`) |
| height | integer | nullable (`phase-03-videos/TD-14`) |
| video_codec | varchar(50) | nullable (`phase-03-videos/TD-14`) |
| audio_codec | varchar(50) | nullable — stays null for videos without audio (`phase-03-videos/TD-14`) |
| bitrate | integer | nullable, bits per second (`phase-03-videos/TD-14`) |
| created_at | timestamp | not null, `@CreateDateColumn` — start of the 24h upload window (`phase-03-videos/TD-11`) |
| updated_at | timestamp | not null, `@UpdateDateColumn` — age reference for reconciliation (`phase-03-videos/TD-09`) |

**Relations:** `Video` belongs to `Channel` (many-to-one, owning side via `channel_id`); `Channel` has many `Video` (one-to-many)
**Indexes:** unique on `public_id`; `(channel_id)`; `(processing_status, created_at)` for cleanup; `(processing_status, updated_at)` for reconciliation

**Processing status transitions** — every transition is a conditional update on the current status, so concurrent API, worker and cleanup writes cannot overwrite each other:

| From | To | Trigger |
|------|----|---------|
| — | `uploading` | Upload started; the draft row is created |
| `uploading` | `uploaded` | Multipart upload completed and size check passed. The video waits here for the worker, even while the queue is unavailable (`phase-03-videos/TD-08`) |
| `uploading` | `failed` | Stored object exceeds the limit (`VIDEO_TOO_LARGE`), or 24h elapsed (`UPLOAD_EXPIRED`) |
| `uploaded` | `processing` | Worker picked up the job |
| `processing` | `processing` | Automatic retry after a transient error |
| `processing` | `ready` | Metadata and thumbnail stored |
| `uploaded` or `processing` | `failed` | Permanent error, or retries exhausted |

### API Contracts

All endpoints are served by `nestjs-project` and require an access token. `{publicId}` is the video's `public_id`; the internal `id` is never exposed. File bytes never pass through the API: clients exchange them directly with storage through presigned URLs signed for the public endpoint (`phase-03-videos/TD-02`, `phase-03-videos/TD-06`, `phase-03-videos/TD-13`).

Every endpoint also returns 429 above 100 requests per minute from the same IP (see Authorization Matrix). It comes from the throttler guard and has no code in the Error Catalog.

#### POST /videos (SI-03.5)

Starts an upload and pre-registers the video as a draft.

**Request headers:**
- Authorization: Bearer <access_token>
- Content-Type: application/json

**Request body:**
- filename: string, required — 1 to 255 characters
- content_type: string, required — `video/mp4` or `video/webm`
- size_bytes: integer, required — min 1; limit of 10737418240 (10 GiB)

**Response 201:**
- public_id: string (11 characters)
- processing_status: string — `uploading`
- publication_status: string — `draft`
- part_size_bytes: integer — 67108864 (64 MiB); every part except the last must have this size
- part_count: integer — 1 to 160
- upload_expires_at: string (ISO 8601) — 24h after creation

**Error responses:**
- 400 validation error: when the request body fails schema validation
- 401: when the access token is missing or invalid
- 413 VIDEO_TOO_LARGE: when `size_bytes` exceeds the limit; no video is created

---

#### POST /videos/{publicId}/upload/part-urls (SI-03.6)

Issues presigned `UploadPart` URLs. The client sends each part with `PUT` and keeps the `ETag` response header. Can be called again for expired URLs or to resume.

**Request headers:**
- Authorization: Bearer <access_token>
- Content-Type: application/json

**Request body:**
- part_numbers: integer[], required — 1 to 100 unique items, each between 1 and the video's `part_count`

**Response 200:**
- urls: array of `{ part_number: integer, url: string }`
- expires_at: string (ISO 8601) — 1h after issue

**Error responses:**
- 400 validation error: when the request body fails schema validation
- 401: when the access token is missing or invalid
- 404 VIDEO_NOT_FOUND: when the video does not exist or belongs to another user
- 409 UPLOAD_NOT_IN_PROGRESS: when the video is not `uploading` or its 24h window has elapsed
- 422 INVALID_UPLOAD_PARTS: when a part number is greater than `part_count`

---

#### GET /videos/{publicId}/upload/parts (SI-03.6)

Lists the parts already stored, so an interrupted upload can resume.

**Request headers:**
- Authorization: Bearer <access_token>

**Response 200:**
- parts: array of `{ part_number: integer, etag: string, size_bytes: integer }`
- part_size_bytes: integer
- part_count: integer
- upload_expires_at: string (ISO 8601)

**Error responses:**
- 401: when the access token is missing or invalid
- 404 VIDEO_NOT_FOUND: when the video does not exist or belongs to another user
- 409 UPLOAD_NOT_IN_PROGRESS: when the video is not `uploading` or its 24h window has elapsed

---

#### POST /videos/{publicId}/upload/complete (SI-03.7)

Assembles the file, checks its stored size and queues it for processing. The response does not wait for processing, and it does not depend on the queue being reachable (`phase-03-videos/TD-09`).

**Request headers:**
- Authorization: Bearer <access_token>
- Content-Type: application/json

**Request body:**
- parts: array, required — 1 to 160 items of `{ part_number: integer, etag: string }`, unique part numbers

**Response 202:**
- public_id: string
- processing_status: string — `uploaded`

**Error responses:**
- 400 validation error: when the request body fails schema validation
- 401: when the access token is missing or invalid
- 404 VIDEO_NOT_FOUND: when the video does not exist or belongs to another user
- 409 UPLOAD_NOT_IN_PROGRESS: when the video is not `uploading` or its 24h window has elapsed
- 413 VIDEO_TOO_LARGE: when the stored object exceeds the limit; the object is deleted and the video becomes `failed`
- 422 INVALID_UPLOAD_PARTS: when parts are missing or storage rejects the part list; the upload stays open

---

#### GET /videos/{publicId} (SI-03.12)

Returns the video's state and metadata. Clients poll it to follow processing.

**Request headers:**
- Authorization: Bearer <access_token>

**Response 200:**
- public_id: string
- processing_status: string — `uploading`, `uploaded`, `processing`, `ready` or `failed`
- publication_status: string — `draft` or `published`
- failure_code: string or null
- original_filename: string
- content_type: string
- size_bytes: integer
- duration_seconds: number or null
- width: integer or null
- height: integer or null
- video_codec: string or null
- audio_codec: string or null
- bitrate: integer or null
- thumbnail_url: string or null — presigned GET URL, valid for 6h; null until `ready`
- created_at: string (ISO 8601)

**Error responses:**
- 401: when the access token is missing or invalid
- 404 VIDEO_NOT_FOUND: when the video does not exist or belongs to another user

---

#### GET /videos/{publicId}/playback-url (SI-03.12)

Returns a URL for the original file. Storage answers HTTP Range requests on it, so playback starts without a full download (`phase-03-videos/TD-05`).

**Request headers:**
- Authorization: Bearer <access_token>

**Response 200:**
- url: string — presigned GET URL
- expires_at: string (ISO 8601) — 6h after issue

**Error responses:**
- 401: when the access token is missing or invalid
- 404 VIDEO_NOT_FOUND: when the video does not exist or belongs to another user
- 409 VIDEO_NOT_READY: when `processing_status` is not `ready`

---

#### GET /videos/{publicId}/download-url (SI-03.12)

Same as `playback-url`, but the URL makes storage send `Content-Disposition: attachment` with `original_filename`.

**Request headers:**
- Authorization: Bearer <access_token>

**Response 200:**
- url: string — presigned GET URL
- expires_at: string (ISO 8601) — 6h after issue

**Error responses:**
- 401: when the access token is missing or invalid
- 404 VIDEO_NOT_FOUND: when the video does not exist or belongs to another user
- 409 VIDEO_NOT_READY: when `processing_status` is not `ready`

---

#### Validation Rules — Upload

- `filename`: required, string, 1 to 255 characters
- `content_type`: required, one of `video/mp4`, `video/webm`
- `size_bytes`: required, integer, min 1; the 10 GiB limit is a domain rule (413), not a schema rule
- `part_numbers`: required, 1 to 100 unique integers, each min 1; the upper bound is a domain rule (422)
- `parts`: required, 1 to 160 items; `part_number` integer min 1, `etag` non-empty string
- Declared `content_type` is only a first filter. The real container and codecs are checked by the worker: MP4 with H.264 video and AAC or no audio; WebM with VP8 or VP9 video and Vorbis or Opus audio. MKV is refused by its DocType (`matroska`), even with WebM codecs (`phase-03-videos/TD-05`)

### Authorization Matrix

| Endpoint | Anonymous | Authenticated | Owner |
|----------|-----------|---------------|-------|
| POST /videos | ✗ | ✓ | — |
| POST /videos/{publicId}/upload/part-urls | ✗ | ✗ | ✓ |
| GET /videos/{publicId}/upload/parts | ✗ | ✗ | ✓ |
| POST /videos/{publicId}/upload/complete | ✗ | ✗ | ✓ |
| GET /videos/{publicId} | ✗ | ✗ | ✓ |
| GET /videos/{publicId}/playback-url | ✗ | ✗ | ✓ |
| GET /videos/{publicId}/download-url | ✗ | ✗ | ✓ |

- **Owner** is the user whose channel owns the video (`videos.channel_id` → `channels.user_id` = JWT `sub`). A new video goes to the caller's own channel.
- Authenticated non-owners get 404 `VIDEO_NOT_FOUND`, not 403, so the API does not confirm that a video exists.
- Owner-only access applies to this phase (`phase-03-videos/TD-06`); Phase 04 adds the visibility rules.
- Presigned URLs work for anyone who holds them until they expire. The API checks access only when it issues them.
- The global limit of 10 requests per minute per IP is meant for auth endpoints. The videos controller raises it to 100 requests per minute with `@Throttle()` (`phase-02-auth/TD-08`), because sending parts and polling the status exceed 10, but the API must not be left unprotected. The throttler counts each endpoint separately.

### Error Catalog

HTTP errors use the inherited `{ statusCode, error, message }` format (`phase-02-auth/TD-07`), with the code in `error`.

| errorCode | HTTP | Trigger |
|-----------|------|---------|
| VIDEO_NOT_FOUND | 404 | The video does not exist or belongs to another user |
| VIDEO_TOO_LARGE | 413 | Declared or stored size exceeds 10737418240 bytes |
| UPLOAD_NOT_IN_PROGRESS | 409 | Upload operation on a video that is not `uploading`, or after its 24h window |
| INVALID_UPLOAD_PARTS | 422 | Part number above `part_count`, missing parts, or part list rejected by storage |
| VIDEO_NOT_READY | 409 | Playback or download URL requested before `processing_status` is `ready` |

**Failure codes** — stored in `videos.failure_code` and returned by `GET /videos/{publicId}`; they are not HTTP errors:

| failure_code | Set by | Retried | Trigger |
|--------------|--------|---------|---------|
| VIDEO_TOO_LARGE | API | No | Stored object exceeds the limit at completion |
| UPLOAD_EXPIRED | Worker (cleanup) | No | Upload not completed within 24h |
| INVALID_MEDIA | Worker | No | ffprobe cannot read the file, or it has no video stream or duration |
| UNSUPPORTED_FORMAT | Worker | No | Container or codecs outside the accepted list, including any MKV |
| PROCESSING_FAILED | Worker | After all attempts | Transient errors (storage, network, FFmpeg process) persisted through every retry, or the job stalled repeatedly |

Only `PROCESSING_FAILED` keeps the original file in storage. `INVALID_MEDIA` and `UNSUPPORTED_FORMAT` delete it (`phase-03-videos/TD-10`), as do `VIDEO_TOO_LARGE` (`phase-03-videos/TD-02`) and `UPLOAD_EXPIRED` (`phase-03-videos/TD-11`).

### Events/Messages

Two BullMQ queues on the `redis` Compose service: `video-processing` for FFmpeg work and `video-maintenance` for scheduled tasks, so a long video never delays maintenance. Only the worker container loads their processors (`phase-03-videos/TD-03`).

#### process-video

Queue: `video-processing`

**Payload:**

```json
{ "videoId": "uuid" }
```

**Producer:** `VideoJobsService`, called by `VideoUploadsService` after the completion update commits and by reconciliation for missing jobs (per `phase-03-videos/TD-09`)
**Consumer:** `VideoProcessingProcessor`, in the worker container, concurrency 1 (per `phase-03-videos/TD-03`)
**Trigger:** a video changes to `uploaded`
**Delivery semantics:** at-least-once (per `phase-03-videos/TD-09`). The job uses `videoId` as `jobId`, so a job that still exists is not duplicated. Completed jobs are removed; failed jobs are kept for 7 days, which does not block anything because a `failed` video is never republished. The processor is idempotent: it skips videos already `ready` or `failed` and overwrites the same `thumbnail_key`.
**Retries:** 3 attempts with exponential backoff starting at 30s for transient errors. Permanent errors (`INVALID_MEDIA`, `UNSUPPORTED_FORMAT`) throw `UnrecoverableError` and are not retried (per `phase-03-videos/TD-10`)
**Final failure:** the processor marks the video `failed` with its `failure_code` before the job ends, and deletes the original file only for permanent errors (per `phase-03-videos/TD-10`). Jobs that die outside the processor, such as repeated stalls after a worker crash, are closed by reconciliation.

#### reconcile-video-jobs

Queue: `video-maintenance`

**Payload:** none

**Producer:** Job Scheduler with a fixed ID, upserted when the worker starts, every 5 minutes (per `phase-03-videos/TD-15`)
**Consumer:** `VideoMaintenanceProcessor`, in the worker container
**Trigger:** schedule. Checks videos in `uploaded` or `processing` whose `updated_at` is more than 10 minutes old: with no job, republishes `process-video`; with a job in the failed state, marks the video `failed` with `PROCESSING_FAILED`; with a live job, does nothing (per `phase-03-videos/TD-09`)
**Delivery semantics:** best-effort; a missed run is covered by the next one

#### cleanup-abandoned-uploads

Queue: `video-maintenance`

**Payload:** none

**Producer:** Job Scheduler with a fixed ID, upserted when the worker starts, every hour (per `phase-03-videos/TD-15`)
**Consumer:** `VideoMaintenanceProcessor`, in the worker container
**Trigger:** schedule. For videos still `uploading` 24h after `created_at`, marks the video `failed` with `UPLOAD_EXPIRED` and aborts the multipart upload (per `phase-03-videos/TD-11`)
**Delivery semantics:** best-effort. Storage expires incomplete uploads by itself after 48h through `MINIO_API_STALE_UPLOADS_EXPIRY`, which covers runs that fail (per `phase-03-videos/TD-11`, `phase-03-videos/TD-12`)

---

## Dependency Map

```
SI-03.1 (root)
├── SI-03.2 — depends on SI-03.1 (storage service and configuration)
└── SI-03.3 — depends on SI-03.1 (Redis service and configuration)
    ├── SI-03.4 — depends on SI-03.3 (database connection from CoreModule)
    │   └── SI-03.5 — depends on SI-03.4 + SI-03.2 (entity and multipart operations)
    │       └── SI-03.6 — depends on SI-03.5 (upload creation and controller)
    │           └── SI-03.7 — depends on SI-03.6 + SI-03.3 (ownership lookup and job publisher)
    └── SI-03.8 — depends on SI-03.3 (CoreModule)
        └── SI-03.9 — depends on SI-03.8 + SI-03.2 (FFmpeg in the image and worker URLs)

SI-03.7 + SI-03.9
└── SI-03.10 — processes the videos and jobs that uploads produce
    ├── SI-03.11 — depends on SI-03.10 + SI-03.7 (recovers the full flow)
    └── SI-03.12 — depends on SI-03.10 + SI-03.6 (needs `ready` videos)
```

Implementation order: SI-03.1 → SI-03.2, SI-03.3 → SI-03.4, SI-03.8 → SI-03.5, SI-03.9 → SI-03.6 → SI-03.7 → SI-03.10 → SI-03.11, SI-03.12. Steps separated by commas can run in parallel.

---

## Deliverables

- [ ] SI-03.1 — Infra: Dependencies, Configuration and Docker Services
- [ ] SI-03.2 — Storage Module
- [ ] SI-03.3 — Shared Core Module and Video Queue
- [ ] SI-03.4 — Video Entity and Migration
- [ ] SI-03.5 — Endpoint POST /videos
- [ ] SI-03.6 — Endpoints for Sending and Resuming Parts
- [ ] SI-03.7 — Endpoint POST /videos/{publicId}/upload/complete
- [ ] SI-03.8 — Infra: Video Worker Process and Container
- [ ] SI-03.9 — FFmpeg Service: Metadata, Format Check and Thumbnail
- [ ] SI-03.10 — Video Processing Job
- [ ] SI-03.11 — Scheduled Reconciliation and Upload Cleanup
- [ ] SI-03.12 — Endpoints for Status, Playback and Download

**Full test suites** (run from `nestjs-project/`, with the worker process stopped):

- [ ] Unit and integration tests pass (`docker compose exec nestjs-api npm test -- --runInBand`)
- [ ] E2E tests pass (`docker compose exec nestjs-api npm run test:e2e`)
- [ ] Type check passes (`docker compose exec nestjs-api npx tsc --noEmit`)
- [ ] Lint passes (`docker compose exec nestjs-api npm run lint`)
- [ ] Project builds successfully (`docker compose exec nestjs-api npm run build`)
