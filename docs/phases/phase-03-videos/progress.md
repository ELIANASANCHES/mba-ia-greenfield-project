# phase-03-videos — Progress

**Status:** completed
**SIs:** 12/12 completed

### SI-03.1 — Infra: Dependencies, Configuration and Docker Services
- **Status:** completed
- **Tests:** 7 passing (env.validation.integration-spec.ts)
- **Observations:**
  - **Deviation:** no TypeORM 0.3.x accepts `ioredis` 6 (optional peer `^5.0.4`), so the planned `ioredis@^6.2.0` did not install. Kept the planned version and added an npm `overrides` entry limited to `typeorm`. TypeORM only uses `ioredis` for its Redis query cache, which this project does not enable.
  - **Chosen values:** image `redis:8`; Redis port not published to the host; default bucket `streamtube`; default region `us-east-1`; local credentials `streamtube` / `streamtube-secret`. Compose reads the storage credentials from `.env` and stops with a clear message when they are missing.
  - Checked by hand: both services healthy, `PONG`, CORS with `ETag` exposed only for `http://localhost:3001`, startup fails naming the missing credential, object and job survive a restart of `redis` and `storage`.
  - Out of scope: `MAIL_FROM` in `.env.example` is not quoted the way `CLAUDE.md` requires.

### SI-03.2 — Storage Module
- **Status:** completed
- **Tests:** 16 passing (storage.service.integration-spec.ts, storage.module.spec.ts)
- **Observations:**
  - **Deviation:** `listParts` follows pagination with its own loop instead of the SDK's `paginateListParts`. The storage server answers the last page with `NextPartNumberMarker: 0`, and the SDK paginator ignores `IsTruncated`, so it restarted the listing forever. A test with 1001 parts covers it.
  - **Chosen values:** worker GET URLs use the same 6h lifetime as client GET URLs, because the plan gives a single GET lifetime. Storage codes `InvalidPart`, `InvalidPartOrder` and `EntityTooSmall` count as an invalid part list.
  - `headObject` returns `null` when the object does not exist, so SI-03.7 can tell an assembled object from a missing one.
  - The attachment filename is already encoded here for quotes and non-ASCII names (RFC 6266), because the header would otherwise be invalid. SI-03.12 should pass the raw `original_filename`.
  - The storage server accepts a repeated abort without error; other S3 servers may answer `NoSuchUpload`, which becomes `MultipartUploadNotFoundError`. SI-03.11 must tolerate both.
  - Added `storage.errors.ts` and `storage.types.ts`, which the plan does not name. The tests use their own temporary bucket.
  - The application does not start while storage is unreachable, because the bucket check runs on init. This applies once `VideosModule` imports `StorageModule` (SI-03.5).

### SI-03.3 — Shared Core Module and Video Queue
- **Status:** completed
- **Tests:** 13 passing (video-jobs.service.integration-spec.ts, video-jobs.service.spec.ts, video-jobs.module.spec.ts, core.module.spec.ts); 52 existing e2e tests passing
- **Observations:**
  - Checked by hand: with the `redis` container stopped, publishing was rejected after 2000ms.
  - After a timeout the job can still be added when Redis returns. This is safe, because the job ID prevents duplicates and the processor is planned to be idempotent.
  - With Redis down, closing the Nest application did not finish within 8s, because the queue's `close()` waits for the connection. The API has no shutdown hooks, so it is not affected today; the worker will have them (SI-03.8), and so will tests that stop Redis (SI-03.7).
  - `VideoJobsModule` is not imported in `AppModule`; SI-03.7 imports it through `VideosModule`.
  - Added `video-jobs.types.ts`, which the plan does not name. The integration test uses its own Redis key prefix, so it never touches development jobs.

### SI-03.4 — Video Entity and Migration
- **Status:** completed
- **Tests:** 11 passing (video.entity.integration-spec.ts, videos.module.spec.ts, migrations.integration-spec.ts); full suite: 185 unit/integration and 52 e2e passing
- **Observations:**
  - Checked by hand: `migration:run` creates every column, constraint and index in the Data Model, and `migration:revert` removes the table and both enums. The development database is left with the migration applied.
  - The generated `down()` already dropped both enum types, so only formatting changed.
  - `VideosModule` exports `TypeOrmModule`, following the existing modules; SI-03.10 depends on it.
  - `failure_code` and `content_type` are plain strings limited by length, as in the Data Model. The database does not check their values.

### SI-03.5 — Endpoint POST /videos
- **Status:** completed
- **Tests:** 31 passing (public-id.util.spec.ts, video-uploads.service.spec.ts, video-uploads.service.integration-spec.ts, channels.service.spec.ts, channels.service.integration-spec.ts, videos.module.spec.ts, videos-create.e2e-spec.ts)
- **Observations:**
  - **Chosen values:** `public_id` collisions allow 5 retries after the first attempt (6 inserts at most), like the nickname retry in `ChannelsService`. The e2e suites of this phase use a 30s time limit, as the unit configuration does, because the default 5s was too short for the application to start on a busy machine.
  - A user without a channel gets a 500 error, because registration always creates one and the Error Catalog has no code for it. No upload is opened in that case.
  - The unique violation check of `ChannelsService` moved to `src/common/database/unique-violation.util.ts`, so both services share it.
  - Added `src/test/storage-bucket.ts` and `test/videos-e2e.helper.ts`, which the plan does not name. The tests use their own temporary buckets.
  - `videos.module.spec.ts` now loads the storage configuration, because `VideosModule` imports `StorageModule`.

### SI-03.6 — Endpoints for Sending and Resuming Parts
- **Status:** completed
- **Tests:** 35 passing (videos.service.integration-spec.ts, video-uploads.service.spec.ts, video-uploads.service.integration-spec.ts, videos.module.spec.ts, videos-upload-parts.e2e-spec.ts)
- **Observations:**
  - When storage no longer has the multipart upload but the video is still `uploading` (assembled or aborted before the row was updated), listing parts returns `409 UPLOAD_NOT_IN_PROGRESS`. The plan does not name this case; without the mapping it would be a 500 error.
  - Part numbers above `part_count` are refused before any URL is signed, so a request never gets partial results.
  - URLs come back in the order requested.

### SI-03.7 — Endpoint POST /videos/{publicId}/upload/complete
- **Status:** completed
- **Tests:** 52 passing (video-uploads.service.spec.ts, video-uploads.service.integration-spec.ts, videos.module.spec.ts, videos-upload-complete.e2e-spec.ts); full suite: 236 unit/integration and 73 e2e passing
- **Observations:**
  - Checked by hand: with the queue client pointed at a port where no Redis listens, completing an upload returned 202 in about 2s and the video stayed `uploaded`. The `redis` container itself was not stopped.
  - **Chosen values:** the e2e time limit of 30s moved from the video suites (SI-03.5) to `test/jest-e2e.json`. In one full run `swagger.e2e-spec.ts` exceeded the default 5s while the application started, and Jest never exited.
  - When neither the multipart upload nor the object exists, completing returns `409 UPLOAD_NOT_IN_PROGRESS`. The plan does not name this case.
  - `null` items in `parts` are refused with 400. Nested validation skips them by default, so they would have caused a 500 error. The e2e scenario for malformed lists covers it, beyond the spec.
  - The e2e suites empty the development `video-processing` queue, as the spec asks; the integration test uses its own Redis key prefix.

### SI-03.8 — Infra: Video Worker Process and Container
- **Status:** completed
- **Tests:** 2 passing (worker.module.spec.ts, core.module.spec.ts)
- **Observations:**
  - **Known limit until SI-03.10:** the worker has no queue consumer yet, so nothing keeps the process alive once the idle database connections close. The compiled worker started, then exited by itself with code 0 about 10s later. With `start:worker:dev` the watcher keeps running and waits for file changes. No artificial keep-alive was added, because the consumer of SI-03.10 holds a Redis connection open; SI-03.10 must check that the process stays up.
  - **Chosen values:** the dev script uses `ts-node/register/transpile-only`. With type checking the worker took 52s to start, against 31s without it, measured side by side; `npx tsc --noEmit` still covers types. FFmpeg is the Debian 12 package (5.1.9), with no pinned version.
  - Checked by hand: `ffmpeg` and `ffprobe` run in `video-worker`, the worker opens no port, the build output starts, and the API kept answering 200 after a worker was stopped.
  - Not confirmed: a file changed on the Windows host did not restart the dev worker in the one attempt made, which happened while it was starting. If it does not reload, restart the script.
  - `nestjs-api` was recreated to use the new image.

### SI-03.9 — FFmpeg Service: Metadata, Format Check and Thumbnail
- **Status:** completed
- **Tests:** 47 passing (media-format.util.spec.ts, ffmpeg.service.integration-spec.ts, video-processing.module.spec.ts); before the adjustment of 2026-12-28, full suite: 282 unit/integration and 73 e2e passing
- **Observations:**
  - **Beyond the plan:** FFmpeg may only open MP4/MOV and Matroska/WebM files, and only over HTTP. An uploaded playlist could otherwise make the worker request other addresses. A file in any other container is therefore refused by `probe` itself, with `UNSUPPORTED_FORMAT`.
  - **Beyond the plan:** the displayed size also considers non-square pixels, in the metadata and in the thumbnail.
  - A connection dropped during a read also makes FFmpeg report invalid data. Any network message in its output makes the error transient, so a storage failure never deletes a valid original.
  - **Chosen values:** time limit of 60s for `probe` and 120s for the thumbnail; JPEG quality `-q:v 3`; 4096 bytes read for the DocType; 32 MiB of FFmpeg output at most.
  - An MP4/MOV file without a major brand counts as MOV, and a Matroska file without a DocType counts as MKV. Brands other than QuickTime, such as 3GP, count as MP4; their codecs are still checked.
  - `probe` returns the container and codecs, but does not check them against `content_type`. SI-03.10 must call `assertAcceptedFormat` after it.
  - **Adjusted on 2026-12-28 (revision of TD-14):** if a video has no frame at or after 10% of the duration (for example, one frame with a long audio track), the thumbnail uses the first frame. Before, the video would end as `PROCESSING_FAILED`. A dropped connection does not trigger this and is still retried.
  - Cover art is not treated as a video stream. Added `video-processing.constants.ts` and `video-processing.types.ts`, which the plan does not name, and both failure codes to `VIDEO_FAILURE_CODES`.

### SI-03.10 — Video Processing Job
- **Status:** completed
- **Tests:** 18 passing (video-processing.service.spec.ts, video-processing.service.integration-spec.ts, video-processing.processor.integration-spec.ts); the other suites of `src/video-processing` and worker.module.spec.ts also pass
- **Observations:**
  - **Known limit of SI-03.8 closed:** the compiled worker stayed up for 96s, idle for most of it, until it was stopped. Before, it exited by itself after about 10s. It also stops within a few seconds of `SIGTERM` when idle.
  - Checked by hand with the compiled API and worker: a 1920x1080 MP4 uploaded through the API reached `ready` with every metadata field and its thumbnail; a text file sent as MP4 became `failed` with `INVALID_MEDIA` after one attempt, with its file gone. The API kept answering in under 10ms.
  - **Beyond the plan:** the original is deleted only by the run that marks the video as failed. If a stalled job runs twice, a late failure cannot delete the file of a video that is already `ready`.
  - **Beyond the plan:** the processor logs every failed attempt, because BullMQ does not log them.
  - A video that no longer exists, or is still `uploading`, is skipped like one that already ended.
  - A worker stopped in the middle of a job closes the database while the job still runs, so that attempt can fail and be retried. Found by reading the shutdown order; not tested.
  - `ffmpeg.service.integration-spec.ts` no longer imports `VideoProcessingModule`, because the module now starts a queue consumer.

### SI-03.11 — Scheduled Reconciliation and Upload Cleanup
- **Status:** completed
- **Tests:** 16 passing (video-reconciliation.service.integration-spec.ts, upload-cleanup.service.integration-spec.ts, video-maintenance.processor.spec.ts, video-maintenance.module.integration-spec.ts); full suite: 318 unit/integration and 73 e2e passing
- **Observations:**
  - Checked by hand with two compiled workers running at once: one schedule per task; a video left `uploaded` without a job for 11 minutes reached `ready`; an upload of 25h became `failed` with `UPLOAD_EXPIRED`, and one of 23h did not change. Both workers were still up after 58s. Redis itself was not stopped.
  - **Chosen values:** the job name is also the schedule ID. Maintenance jobs have no retries, because the next run covers a failed one; completed ones are removed and failed ones are kept for 7 days, like the `process-video` jobs.
  - BullMQ runs both tasks as soon as they are first scheduled, not only after the first interval.
  - `upload_id` is cleared only after storage is clean. If storage fails at that point, the video stays `failed` and the cleanup does not try again: storage expires the parts after 48h, but an object already assembled would stay. In that case `upload_id` is still filled in, which identifies the video.
  - Added `video-maintenance.scheduler.ts`, `video-maintenance.constants.ts` and `src/test/create-test-video.ts`, which the plan does not name.
  - The full suite ran in groups, in parallel, each with its own temporary database. In the first run one test of `upload-cleanup.service.integration-spec.ts` failed, because the e2e group was using the same database by mistake and emptied its tables. With the databases separated, every affected group passed.
  - Out of scope: the application reads the database name from `DB_NAME`, but `create-test-data-source.ts` reads `DB_DATABASE`. Both default to `streamtube`, so it only matters when another database is chosen.

### SI-03.12 — Endpoints for Status, Playback and Download
- **Status:** completed
- **Tests:** 36 passing (videos.service.spec.ts, videos.service.integration-spec.ts, videos-playback-download.e2e-spec.ts); full suite: 342 unit/integration and 81 e2e passing; `npx tsc --noEmit`, `npm run lint` (warnings only) and `npm run build` pass
- **Observations:**
  - The playback and download endpoints share one response DTO, because their contracts are the same.
  - Nullable fields are always present in the response, but `openapi.json` marks them as not required, following the project rule for DTOs.
  - Exporting `openapi.json` from the compiled build also filled in the request DTOs of the auth endpoints, which the committed file had with no fields.
  - The full suite ran in groups, each with its own temporary database. The first run was stopped because the machine ran low on memory; the groups that had not finished ran again from the start, two at a time.
  - Out of scope: `next-frontend/openapi.json` was not synchronized (`scripts/sync-openapi.sh`), and the root `README.md` and `docs/diagrams/software-arch.mermaid` still describe the worker, storage and queue as planned or undefined.

## Known limitations

- **Original file kept after a permanent failure:** when a file is rejected (`INVALID_MEDIA` or `UNSUPPORTED_FORMAT`), the video becomes `failed` before its original is deleted. If that deletion fails, the error is only logged and nothing tries again, so the file stays in storage.
- **Assembled file kept after an expired upload:** the cleanup marks the video `failed` with `UPLOAD_EXPIRED` before touching storage. If storage fails at that point, later runs skip the video. Storage expires loose parts after 48h, but a file already assembled stays. `upload_id` is still filled in, which identifies the video.
- **Not tested:** a real Redis outage during use (the tests simulate a queue that does not answer), and a worker stopped in the middle of processing a video.
