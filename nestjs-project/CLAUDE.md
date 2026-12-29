# CLAUDE.md

## Environment Startup Verification

**Default behavior:** starting the environment means starting **only infrastructure services** (database, mail, etc.) — **never** start the NestJS application server unless the user explicitly asks to run/serve the project (e.g., "rode o projeto", "suba o servidor", "run the app").

After starting infrastructure, always confirm the containers are up before proceeding:

```bash
docker compose ps   # all services must show status "running"
```

Then verify each infrastructure service is actually ready to accept connections — not just running:

- **PostgreSQL:** `docker compose exec db pg_isready -U streamtube` — expect `accepting connections`
- **Redis:** `docker compose exec redis redis-cli ping` — expect `PONG`
- **Object storage:** `docker compose exec storage curl -fsS -o /dev/null -w "%{http_code}" http://localhost:9000/minio/health/live` — expect `200`

Only start the NestJS dev server (`npm run start:dev`) or the video worker (`npm run start:worker:dev`) when the user **explicitly** asks to run the application — never as part of "start the environment". The worker is an application process, not infrastructure, even though it has its own container.

## Development Environment

This project runs inside Docker. Always use the container for development:

```bash
# Start containers
docker compose up -d

# Install dependencies (first time only)
docker compose exec nestjs-api npm install

# Run the dev server (watch mode)
docker compose exec nestjs-api npm run start:dev

# Run the video worker (watch mode), in its own container
docker compose exec video-worker npm run start:worker:dev
```

The worker dev script does not use `nest start --watch`: the API's watcher shares the same `dist/` and deletes it on each build. It also skips type checking, which `npx tsc --noEmit` covers. To run the compiled worker, build first and use `npm run start:worker:prod`.

Services:
- `nestjs-api` — NestJS API, port `3000`
- `video-worker` — video worker, same code and image as `nestjs-api` (FFmpeg included), no published port. The container stays idle until the process is started
- `db` — PostgreSQL 17, port `5432`, database `streamtube`, user/password `streamtube`
- `redis` — Redis 8, video queue (BullMQ), reachable only inside the Compose network at `redis:6379`
- `storage` — S3-compatible object storage (`pgsty/silo`), port `9000`, credentials from `STORAGE_ACCESS_KEY` / `STORAGE_SECRET_KEY` in `.env`. Containers use `STORAGE_ENDPOINT` (`http://storage:9000`); URLs handed to clients use `STORAGE_PUBLIC_ENDPOINT` (`http://localhost:9000`)

All verification and teardown commands run on the **host machine**:

```bash
# Verify NestJS is running (expect 200 + "Hello World!")
curl http://localhost:3000

# Verify PostgreSQL is ready (runs inside the db container)
docker compose exec db pg_isready -U streamtube

# Check container logs
docker compose logs nestjs-api
docker compose logs db

# Tear down the entire environment
docker compose down
```

## Commands

**Strict rule:** every `npm`, `npx`, `node`, `tsc`, and test command runs **inside the container**, never on the host. Running on the host causes env-var divergence (`DB_HOST` resolves to `localhost` instead of the Compose service), uses a different Node version, and produces results that do not reflect what runs in CI/prod.

### Container-only commands (always prefix with `docker compose exec nestjs-api`)

```bash
npm run start:dev                        # Dev server with hot-reload
npm run build                            # Compile to dist/
npm run start:prod                       # Run compiled build

npm test                                 # Unit tests
npm run test:watch                       # Unit tests in watch mode
npm run test:cov                         # Coverage report
npm run test:e2e                         # End-to-end tests (always with --runInBand)

npx tsc --noEmit                         # Type-check (required before declaring a task done)
npm run lint                             # ESLint with auto-fix
npm run format                           # Prettier formatting

npm run migration:run                    # Apply pending migrations
npm run build && node dist/openapi-export.js   # Update openapi.json
```

Export `openapi.json` from the compiled build after changing an endpoint or DTO. `npm run openapi:export` runs without the Swagger plugin and writes request DTOs with no fields.

### Host-only commands (Docker / connectivity probes)

```bash
docker compose ps
docker compose logs nestjs-api
docker compose exec db pg_isready -U streamtube
curl http://localhost:3000
```

### Test execution

**Stop the video worker process before running tests.** It would consume the jobs that the tests queue. The `video-worker` container itself can stay up; tests run in `nestjs-api`.

Integration and e2e suites share a single test database. They **must** be run with `--runInBand`:

```bash
docker compose exec nestjs-api npm test -- --runInBand
docker compose exec nestjs-api npm run test:e2e   # already configured
```

Parallel execution causes FK violations, deadlocks, and cross-suite contamination because suites truncate or seed shared tables concurrently.

During active development, run only the tests related to the file being changed (`npm test -- path/to/file.spec.ts`). Before declaring a task done, run the full suite — see the global `CLAUDE.md` → "Definition of Done (Technical)".

## Long-running Processes

Commands that never exit (dev server, watch modes) must be run in background in the Bash tool — otherwise the agent blocks indefinitely waiting for the process to return.

This applies to: `start:dev`, `start:prod`, `start:worker:dev`, `start:worker:prod`, `test:watch`, and any other persistent process.

## Test Type Selection

Choose the suffix by what the test really does, not by where the code under test lives. The suffix is a contract that drives Jest config (`testRegex`, parallelism), CI steps, and reader expectations.

| Suffix                  | Purpose                                                              | DB / external I/O | Location                     |
|-------------------------|----------------------------------------------------------------------|-------------------|------------------------------|
| `*.spec.ts`             | **Unit** — pure logic, all collaborators mocked                      | Forbidden         | Next to the source file      |
| `*.integration-spec.ts` | **Integration** — exercises real DB, real repositories, real modules | Required          | Next to the source file      |
| `*.e2e-spec.ts`         | **End-to-end** — full HTTP cycle via `supertest`                     | Required          | `nestjs-project/test/`       |

A test that constructs a `TypeOrmModule.forRoot`, opens a connection, or hits the `db` service **must** be `*.integration-spec.ts`, never `*.spec.ts`. A test that boots the full Nest application and makes HTTP calls **must** be `*.e2e-spec.ts`.

Conventions for **how to write** each kind of test (mocking patterns, AAA structure, override strategies for global guards, etc.) live in `.claude/rules/nestjs-testing.md` and load when you edit a test file.

## Jest Configuration

These settings are required in `package.json` (jest config) and `test/jest-e2e.json` for the project's tests to work correctly:

- `setupFiles: ["dotenv/config"]` — without this, `.env` is not loaded inside the Jest process. `DB_HOST`, `JWT_SECRET`, etc. fall back to undefined or to the host's `localhost`, breaking container-to-container DNS.
- `testRegex: '.*\\.(spec|integration-spec)\\.ts$'` — covers both unit (`*.spec.ts`) and integration (`*.integration-spec.ts`) suffixes.

Do not add new test-file suffixes; if a new test type is needed, update the regex deliberately.

## Environment File Conventions

`.env` is parsed by both Docker Compose and `dotenv` — values containing shell-special characters (`<`, `>`, `|`, `&`, spaces) **must be quoted** or rewritten:

```dotenv
# Wrong — the unquoted angle brackets are shell redirection syntax and break parsing
MAIL_FROM=StreamTube <noreply@streamtube.local>

# Right — quote the value
MAIL_FROM="StreamTube <noreply@streamtube.local>"
```

Whenever possible, prefer storing only the bare address in `.env` and composing display names in code (e.g., in `mail.config.ts`) so the file stays shell-safe.

## Build Assets

`tsc` (and therefore `nest build`) only emits compiled `.ts` files to `dist/`. Any non-TypeScript runtime asset — Handlebars templates (`.hbs`), JSON fixtures, static config files, etc. — must be declared in `nest-cli.json` under `compilerOptions.assets` (with `watchAssets: true` for dev). Without that, the file exists in `src/` but is missing in `dist/` and runtime fails only after build.

## Architecture

NestJS with standard module structure. Source lives in `src/`, compiled output in `dist/`.

- Each domain feature gets its own module (e.g., `UsersModule`, `VideosModule`)
- Controllers handle HTTP routing; Services hold business logic; both are scoped to their module
- The same code runs as two processes. `CoreModule` (configuration, database and Redis connections) is shared by both:
  - **API** — `src/main.ts` → `AppModule`, which imports `CoreModule`, `AuthModule` and `VideosModule`
  - **Video worker** — `src/worker.ts` → `WorkerModule`, which imports `CoreModule`, `VideoProcessingModule` and `VideoMaintenanceModule`. It serves no HTTP. Import these two feature modules only here: they start queue consumers, and the API must never run FFmpeg

## Videos

| Module | Folder | Responsibility |
|---|---|---|
| `VideosModule` | `src/videos/` | `Video` entity, `VideosController`, `VideosService` (ownership, details, playback and download URLs), `VideoUploadsService` (multipart upload) |
| `StorageModule` | `src/storage/` | `StorageService`: multipart operations, presigned URLs, object read/write/delete. Creates the bucket on startup, so the API and the worker do not start while storage is unreachable |
| `VideoJobsModule` | `src/video-jobs/` | Queue names and `VideoJobsService`, which publishes `process-video` jobs and reads their state |
| `VideoProcessingModule` | `src/video-processing/` | Worker only: queue consumer, `VideoProcessingService`, `FfmpegService` |
| `VideoMaintenanceModule` | `src/video-maintenance/` | Worker only: scheduled reconciliation and upload cleanup |

### Endpoints

All require an access token and work only for the owner of the video. A video of another user answers `404 VIDEO_NOT_FOUND`, never 403. The controller raises the throttler limit to 100 requests per minute per IP, counted per endpoint.

| Endpoint | Purpose |
|---|---|
| `POST /videos` | Pre-registers the video as a draft and opens a multipart upload |
| `POST /videos/{publicId}/upload/part-urls` | Issues presigned URLs to send parts |
| `GET /videos/{publicId}/upload/parts` | Lists the stored parts, to resume an upload |
| `POST /videos/{publicId}/upload/complete` | Assembles the file and queues the processing (202) |
| `GET /videos/{publicId}` | Status, metadata and thumbnail URL |
| `GET /videos/{publicId}/playback-url` | Presigned URL that answers Range requests |
| `GET /videos/{publicId}/download-url` | Presigned URL that downloads under the original filename |

- `{publicId}` is the video's `public_id` (11 URL-safe characters). Never expose the internal `id`, `upload_id` or storage keys
- `processing_status`: `uploading` → `uploaded` → `processing` → `ready` or `failed`, with the reason in `failure_code`. Change it with an `UPDATE` conditioned on the current status, because the API and the worker can write at the same time
- `publication_status` is `draft` or `published`; no endpoint publishes a video yet

### Storage

- File bytes never pass through the API. Clients send and read them through presigned URLs: 1h for upload parts, 6h for playback, download and thumbnail
- Two S3 clients: the internal one (`STORAGE_ENDPOINT`) for operations and for the URLs that the worker reads, the public one (`STORAGE_PUBLIC_ENDPOINT`) for URLs handed to clients. The host is part of the signature, so never rewrite it in a signed URL
- Keys: `videos/{id}/original.{mp4|webm}` and `videos/{id}/thumbnail.jpg`
- Limits: 10 GiB per file, 64 MiB per part, 24h to complete an upload (`src/videos/videos.constants.ts`)

### Queues and worker

| Queue | Job | Behavior |
|---|---|---|
| `video-processing` | `process-video` | Published when an upload completes. One at a time per worker, 3 attempts with exponential backoff from 30s. The job ID is the video ID, which prevents duplicates |
| `video-maintenance` | `reconcile-video-jobs` | Every 5 minutes: handles videos stuck in `uploaded` or `processing` for over 10 minutes, by publishing a lost job again or marking the video `failed` when its job died |
| `video-maintenance` | `cleanup-abandoned-uploads` | Every hour: closes uploads not completed within 24h |

- Accepted formats: MP4 with H.264 and AAC, WebM with VP8/VP9 and Vorbis/Opus; audio is optional
- An invalid or unsupported file fails at once and its original is deleted. Any other error is retried and the original is kept
- `POST .../upload/complete` still succeeds when Redis does not answer within 2s; reconciliation publishes the job later
- Known limitations are listed in `docs/phases/phase-03-videos/progress.md` (repository root)

## Code Conventions

- **TypeScript:** `nodenext` module resolution, `ES2023` target, `strictNullChecks` on, `noImplicitAny` off
- **Decorators:** `emitDecoratorMetadata` + `experimentalDecorators` enabled — required for NestJS DI
- **Prettier:** single quotes, trailing commas everywhere
- **ESLint:** `no-explicit-any` allowed; `no-floating-promises` and `no-unsafe-argument` are warnings

## REST Conventions

This is a RESTful API. All endpoints must follow standard REST conventions — correct HTTP methods, proper status codes, plural resource nouns, and consistent URL structure. Details are enforced via rules on controller files.
