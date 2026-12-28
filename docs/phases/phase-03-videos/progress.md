# phase-03-videos — Progress

**Status:** in_progress
**SIs:** 1/12 completed

### SI-03.1 — Infra: Dependencies, Configuration and Docker Services
- **Status:** completed
- **Tests:** 7 passing (env.validation.integration-spec.ts)
- **Observations:**
  - **Deviation:** no TypeORM 0.3.x accepts `ioredis` 6 (optional peer `^5.0.4`), so the planned `ioredis@^6.2.0` did not install. Kept the planned version and added an npm `overrides` entry limited to `typeorm`. TypeORM only uses `ioredis` for its Redis query cache, which this project does not enable.
  - **Chosen values:** image `redis:8`; Redis port not published to the host; default bucket `streamtube`; default region `us-east-1`; local credentials `streamtube` / `streamtube-secret`. Compose reads the storage credentials from `.env` and stops with a clear message when they are missing.
  - Checked by hand: both services healthy, `PONG`, CORS with `ETag` exposed only for `http://localhost:3001`, startup fails naming the missing credential, object and job survive a restart of `redis` and `storage`.
  - Out of scope: `MAIL_FROM` in `.env.example` is not quoted the way `CLAUDE.md` requires.

### SI-03.2 — Storage Module
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.3 — Shared Core Module and Video Queue
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.4 — Video Entity and Migration
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.5 — Endpoint POST /videos
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.6 — Endpoints for Sending and Resuming Parts
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.7 — Endpoint POST /videos/{publicId}/upload/complete
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.8 — Infra: Video Worker Process and Container
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.9 — FFmpeg Service: Metadata, Format Check and Thumbnail
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.10 — Video Processing Job
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.11 — Scheduled Reconciliation and Upload Cleanup
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.12 — Endpoints for Status, Playback and Download
- **Status:** pending
- **Tests:** —
- **Observations:** none
