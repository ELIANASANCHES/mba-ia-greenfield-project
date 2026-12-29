---
scope_type: phase
related_phases: [3]
status: decided
date: 2026-12-27
scope_description: "Video upload up to 10GB, background processing with FFmpeg, unique video URLs, streaming/download delivery, status lifecycle, and failure handling."
---

# Technical Decisions — Phase 03: Upload e Processamento de Vídeos

_Subprojects in scope:_

- `nestjs-project/` — owns the videos domain, upload orchestration, job publishing, the video worker, and playback/download endpoints. Covered by every TD below.
- `next-frontend/` — covered by the Cross-layer TDs (TD-02, TD-05, TD-06, TD-07, TD-08), which fix the contracts the browser and BFF consume. No Frontend-only TD: Phase 03 has no screen ("Telas") bullet in `project-plan.md`; the management panel and player belong to Phases 04 and 05.

_Constraints already settled (not reopened here):_

- **Storage:** S3-compatible object storage, MinIO locally. Given by the project scope.
- **BFF:** the browser never calls the NestJS API directly (`next-frontend-config-base/TD-03`). That TD already anticipates large media using presigned storage URLs.
- **Errors, validation, auth, config:** `phase-02-auth/TD-07`, `TD-06`, `TD-02`, and `phase-01-configuracao-base/TD-01..TD-04` apply unchanged.

_Findings that affect several TDs:_

- **MinIO image source.** The `minio/minio` repository was archived on 2026-04-25, and its community edition is now distributed as source only. The Docker Hub API returned "not found" for `minio/minio` on 2026-12-27; availability on Quay could not be confirmed. The storage choice stands, but the local image must be sourced deliberately: build from source, or use a community fork such as `pgsty/silo` (formerly `pgsty/minio`). Application code should use only the standard S3 API.
- **Two storage addresses.** A presigned URL's signature covers the host. The API and worker reach storage by its Compose service name, but the browser needs a host-reachable address, so any presigned option requires separate internal and public endpoint settings.
- **Runtime.** The backend container runs Node 25.6.0, and the backend compiles to CommonJS and tests with Jest/ts-jest. ESM-only packages may need extra Jest configuration.

---

## TD-01: Queue Technology

**Scope:** Backend

**Capability:** Serviço de processamento em segundo plano (filas)

**Context:** The architecture diagram leaves the message queue as "TBD". Load is low-volume, but each job is long (minutes, for large files), so detecting dead workers without killing healthy long jobs matters more than throughput. This choice shapes TD-08 and TD-09.

**Options:**

### Option A: BullMQ + Redis
- Redis-backed job queue integrated through the official `@nestjs/bullmq` package (11.x supports the installed NestJS 11).
- **Pros:** First-party NestJS integration. Job locks (30s default) renew automatically while a job runs, so long jobs work without a fixed time limit. Built-in retries with fixed/exponential backoff and `UnrecoverableError` for permanent failures. Ships a CommonJS build.
- **Cons:** Adds Redis, which must run with `maxmemory-policy=noeviction`. The database write and job publish cannot share a transaction (see TD-09). No retries unless `attempts` is set.

### Option B: pg-boss (PostgreSQL)
- Job queue stored in the existing PostgreSQL, using `SKIP LOCKED`.
- **Pros:** No new infrastructure. `send()` accepts a `db` executor, so a job can be enqueued in the same transaction as the video update, removing the TD-09 problem. Retries, backoff, and dead-letter queues are built in.
- **Cons:** No official NestJS module, and no TypeORM adapter in the documented list, so both need small wrappers. Jobs expire after 15 minutes by default and heartbeats are off; both must be configured for long videos. v12 is ESM-only and needs `pg ^8.23.1` (8.20.0 is installed). Queue load shares the main database.

### Option C: BullMQ + PostgreSQL backend
- BullMQ 6 (released 2026-07-30) can use PostgreSQL instead of Redis through `createPostgresBackend`.
- **Pros:** BullMQ API and lock renewal without Redis. Switching to Redis later keeps most code intact.
- **Cons:** About five months old; the docs call Redis "the most battle-tested option". Requires explicit schema migrations separate from TypeORM's. Enqueueing inside the application's own transaction is not documented. Compatibility of `@nestjs/bullmq` with this backend was not confirmed.

### Option D: RabbitMQ
- Dedicated AMQP broker, consumed through `@nestjs/microservices` or `@golevelup/nestjs-rabbitmq`.
- **Pros:** Language-agnostic, so a future non-Node worker is easy. Mature routing and dead-lettering.
- **Cons:** Adds a broker. The default 30-minute acknowledgement timeout can close the channel during long jobs unless raised. Delayed retries with backoff must be assembled by hand. No job state to query. Same transaction gap as Option A.

**Recommendation:** **Option A (BullMQ + Redis)** — automatic lock renewal and the official NestJS module fit long FFmpeg jobs with the least custom code, and a separate queue matches the architecture diagram. The cost is Redis plus the publish gap in TD-09. Option B is a close second, and the better choice if avoiding new infrastructure matters more than integration effort.

**Decision:** A (BullMQ + Redis)
**Libraries:** bullmq, @nestjs/bullmq, ioredis

**Justificativa:** Os trabalhos são poucos, mas demorados. O BullMQ renova sozinho a reserva de um trabalho em andamento, permite novas tentativas e tem integração oficial com o NestJS, o que reduz o código próprio. O Redis sobe como serviço separado no Docker Compose. O custo é mais um serviço e a possibilidade de um pedido se perder entre a gravação no banco e a publicação na fila, tratada na TD-09.

**Revisions:**

- 2026-12-27 — Bibliotecas registradas: `bullmq` ^6.9.3, `@nestjs/bullmq` ^11.0.5 e `ioredis` ^6.2.0. O `@nestjs/bullmq` fica na linha 11.x porque a 12.x é distribuída só como ESM; a 11.0.5 aceita BullMQ 6 e NestJS 11. O `ioredis` é dependência direta porque o BullMQ 6 o declara como peer opcional e não o instala. Rationale: IC-1, a decisão não registrava bibliotecas.

---

## TD-02: Upload Protocol for Files up to 10GB

**Scope:** Cross-layer

**Capability:** Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance

**Context:** The plan also requires resuming after a connection failure. A single S3 PUT is limited to 5GB, so one presigned PUT cannot meet the requirement. The protocol sets the handshake on both sides: API endpoints on the backend, chunking and resume logic in the browser.

**Options:**

### Option A: Presigned S3 multipart, direct from browser to storage
- **Backend:** creates the multipart upload, signs part URLs, lists uploaded parts for resume, and completes the upload. It never handles video bytes.
- **Frontend:** slices the file, uploads parts in parallel, retries failed parts, and calls the control endpoints through the BFF. Can be hand-written or use `@uppy/aws-s3`.
- **Pros:** No video traffic through the API or Next.js. Failed parts retry individually. Fits S3 limits easily (10,000 parts of 5MiB–5GiB; 64MiB parts give 160 parts for 10GiB). Consistent with the BFF decision.
- **Cons:** More client logic and several endpoints. Storage needs CORS that exposes `ETag`, plus the public endpoint setting. The declared size must be verified on completion, since the API does not see the bytes.

### Option B: tus resumable protocol through the API
- **Backend:** hosts `@tus/server` with `@tus/s3-store`, which spools chunks to temporary disk and then sends them to S3.
- **Frontend:** uses `tus-js-client`, which handles chunking and resume.
- **Pros:** Open resumable protocol with ready-made client and server. Simplest client code. Size and authorization are enforced on the server.
- **Cons:** All 10GB passes through the API (and through Next.js too, unless the BFF rule gets an exception), using bandwidth and temporary disk. Multiple API instances need a shared locker and shared upload cache.

### Option C: Streaming multipart/form-data through the API
- **Backend:** pipes the request body to S3 with `@aws-sdk/lib-storage`, without buffering the whole file.
- **Frontend:** sends one ordinary form request.
- **Pros:** Smallest implementation on both sides. No storage CORS or public endpoint for uploads.
- **Cons:** No resume: a drop at 9GB restarts from zero, which conflicts with the plan's attention point. Very long requests hit proxy and server timeouts. All bytes pass through the BFF and API.

**Recommendation:** **Option A (presigned S3 multipart)** — it is the only option that keeps 10GB transfers off both Node servers while supporting resume, and it follows the direction already recorded in the BFF decision. What is lost is simplicity: the client and the control endpoints carry more logic than with tus.

**Decision:** A (Presigned S3 multipart)

**Justificativa:** Os bytes do vídeo não passam pela API, que apenas autoriza e confere o envio, e uma falha de conexão exige reenviar só as partes que faltam, como o projeto pede. O custo é mais lógica de controle no cliente e na API, além de configurar o armazenamento para aceitar o envio pelo navegador.

**Revisions:**

- 2026-12-27 — Limite de tamanho definido em 10 GiB (10.737.418.240 bytes), conferido no início e no final do envio. Se exceder, o arquivo é apagado e o vídeo é marcado com erro. Rationale: AMB-2, limite e pontos de conferência não estavam definidos.

---

## TD-03: Video Worker Topology

**Scope:** Backend

**Capability:** Transversal — covers: "Serviço de processamento em segundo plano (filas)", "Processamento automático do vídeo após upload (extração de duração e metadados)", "Geração automática de thumbnail a partir de um frame do vídeo"

**Context:** FFmpeg is CPU-heavy, and the diagram shows a separate Video Worker container. The decision is how that worker is packaged, which affects the Docker image, Compose file, entry points, and code sharing.

**Options:**

### Option A: Separate container, same codebase
- A second entry point in `nestjs-project/` starts a NestJS application context without HTTP. Compose runs it as its own service, with FFmpeg installed in its image.
- **Pros:** Isolates CPU load and crashes from the API. Reuses entities, config, and storage code. Scales independently. Matches the diagram.
- **Cons:** One more service to run. Module boundaries need care so the worker does not load HTTP-only modules.

### Option B: Consumer inside the API process
- The API process consumes jobs and spawns FFmpeg as a child process.
- **Pros:** Least setup: one container and one entry point.
- **Cons:** FFmpeg competes with HTTP requests for CPU and memory. API restarts interrupt jobs. The API and worker cannot scale separately. Departs from the diagram.

### Option C: Separate subproject
- A new top-level project (Node or another language) with its own dependencies and image.
- **Pros:** Strongest isolation and a smaller worker image. Free choice of language.
- **Cons:** Entities, config, and the job contract must be duplicated or extracted into a shared package, which the monorepo does not have. Second toolchain to maintain.

**Recommendation:** **Option A (separate container, same codebase)** — it gives the isolation the "sem impacto na performance" requirement needs without duplicating entities and configuration.

_Informative constraint for any option:_ `fluent-ffmpeg` is archived and its README says it no longer works properly with recent FFmpeg versions. Calling the `ffmpeg`/`ffprobe` binaries directly is the expected path.

**Decision:** A (Separate container, same codebase)

**Justificativa:** O consumo de processador do FFmpeg e eventuais falhas não afetam a API, e entidades, configuração e acesso ao armazenamento não são duplicados. O custo é mais um serviço no Compose e cuidado para o worker não carregar partes exclusivas da API.

---

## TD-04: Worker Access to the Source Video

**Scope:** Backend

**Capability:** Transversal — covers: "Processamento automático do vídeo após upload (extração de duração e metadados)", "Geração automática de thumbnail a partir de um frame do vídeo"

**Context:** The worker needs only metadata and one frame, but sources can reach 10GB. This choice determines the worker's disk needs, job duration, and safe concurrency. **Depends on TD-05:** transcoding there favors Option B.

**Options:**

### Option A: Read over HTTP with a presigned URL
- FFmpeg reads the object from storage by URL and seeks to the parts it needs. Its HTTP protocol auto-detects whether the source is seekable.
- **Pros:** Usually transfers a small fraction of the file. No large temporary disk. Short jobs, so higher concurrency.
- **Cons:** Depends on network stability during the job. Files with unusual layouts may need many requests. Seeking against the chosen MinIO image should be proven with an early test.

### Option B: Download to temporary disk first
- The worker copies the whole object to local disk, runs FFmpeg on it, then deletes it.
- **Pros:** Predictable FFmpeg behavior with any layout. Storage errors are clearly separated from media errors. Efficient when the whole file is needed.
- **Cons:** Up to 10GB of disk and transfer per concurrent job. Slower for simple metadata. Crashed jobs leave files that need cleanup.

**Recommendation:** **Option A (read over HTTP)** if TD-05 stays without transcoding — downloading 10GB for a duration and one frame is wasteful. If TD-05 selects B or C, choose **Option B** here, because the full file is read anyway.

**Decision:** A (Read over HTTP with a presigned URL)

**Justificativa:** O worker precisa apenas da duração, dos metadados e de um quadro, então baixar até 10 GB seria desperdício de disco, tempo e rede. O custo é depender da rede durante o processamento. A leitura por trechos será testada cedo na implementação.

---

## TD-05: Playback Format

**Scope:** Cross-layer

**Capability:** Reprodução via streaming (sem necessidade de download completo)

**Context:** This decides what the worker produces and what the player consumes. The phase lists only metadata and thumbnail as processing, so producing new video files expands the worker's job. It affects storage cost, time to "ready", and the Phase 05 player.

**Options:**

### Option A: Serve the original file with HTTP Range
- **Backend:** stores the upload unchanged and restricts accepted formats to an allowlist (e.g., MP4 and WebM).
- **Frontend:** uses the native `<video>` element, which requests byte ranges.
- **Pros:** No transcoding, so videos are ready quickly. One file per video. Same file serves streaming and download.
- **Cons:** No quality adaptation on slow connections. An allowed container can still hold a codec some browsers cannot play (e.g., HEVC), so codecs should be checked during processing.

### Option B: Normalize to one MP4 (H.264/AAC, faststart)
- **Backend:** remuxes compatible sources and transcodes the rest, moving the MP4 index to the start of the file.
- **Frontend:** native `<video>`, always the same format.
- **Pros:** Broad browser compatibility and wider input support. Faster playback start.
- **Cons:** Transcoding a 10GB source can take hours of CPU. Extra storage if the original is kept. Longer jobs make failures and retries more expensive.

### Option C: HLS with multiple qualities
- **Backend:** generates segments and playlists at several resolutions.
- **Frontend:** needs a player library such as `hls.js` where HLS is not native.
- **Pros:** Adapts to connection quality; best viewing experience for long videos.
- **Cons:** Highest CPU and storage cost. Thousands of objects per video, which complicates private access in TD-06. Download still needs a separate file. Goes well beyond the phase bullets.

**Recommendation:** **Option A (original file with Range)** — it meets the streaming bullet within the processing scope the plan defines. The loss is real: no adaptive quality, and unsupported codecs are rejected rather than converted. Keeping the original leaves Options B and C open later.

**Decision:** A (Serve the original file with HTTP Range)

**Justificativa:** A fase pede streaming, metadados e miniatura, mas não conversão. O vídeo fica pronto rapidamente, com um único arquivo para assistir e baixar. O custo é aceitar apenas formatos e codecs que os navegadores tocam, sem ajuste de qualidade. Como o original é guardado, a conversão pode ser acrescentada depois.

**Revisions:**

- 2026-12-27 — Formatos aceitos: MP4 com vídeo H.264 e áudio AAC ou sem áudio; WebM com vídeo VP8 ou VP9 e áudio Vorbis ou Opus. Rationale: AMB-2, contêineres e codecs aceitos não estavam definidos.
- 2026-12-27 — MKV recusado: o worker lê o DocType no início do arquivo e classifica `matroska` como `UNSUPPORTED_FORMAT`, mesmo com codecs de WebM. Rationale: o `ffprobe` identifica MKV e WebM da mesma forma, e só o DocType os distingue.

---

## TD-06: Streaming and Download Delivery

**Scope:** Cross-layer

**Capability:** Transversal — covers: "Reprodução via streaming (sem necessidade de download completo)", "Download do vídeo pelo usuário"

**Context:** Anonymous users can watch, but unfinished videos must not be exposed, and Phase 04 adds unlisted videos. Delivery decides who carries the bytes and where access is checked. **Depends on TD-05:** HLS makes per-object signing impractical without cookies or playlist rewriting.

**Options:**

### Option A: Presigned GET URLs from a private bucket
- **Backend:** checks the video's state, then issues a time-limited URL; for downloads it also sets `response-content-disposition` with a filename.
- **Frontend:** the BFF passes the URL on or redirects to it; the browser then reads from storage with Range.
- **Pros:** No video traffic through Node. Bucket stays private and every URL starts with an access check. One mechanism for both streaming and download. Matches the diagram's "Frontend streams from storage".
- **Cons:** A URL can be shared until it expires. New range requests fail after expiry, so its lifetime must cover long viewing sessions or the player must renew it. Changing URLs reduce cache reuse.

### Option B: Proxy through the API
- **Backend:** receives Range requests, reads from storage, and returns `206` responses.
- **Frontend:** uses a stable same-origin URL, with the BFF forwarding the stream.
- **Pros:** Access checked on every request, with immediate revocation. Stable URLs. Storage needs no public address for reads.
- **Cons:** Every viewer's traffic crosses the API and Next.js, the main scaling risk for a video platform. Range and client-disconnect handling become our code.

### Option C: Public-read bucket
- **Backend:** returns a permanent object URL for ready videos.
- **Frontend:** uses it directly.
- **Pros:** Simplest delivery and best caching; easy to put behind a CDN.
- **Cons:** No access control or revocation once a URL is known. Originals would need separation from public objects. Forcing a download filename requires object metadata, since response overrides need signed requests.

**Recommendation:** **Option A (presigned GET URLs)** — it keeps video bytes off the Node servers while leaving the access check in the API, ready for Phase 04 visibility rules. The trade-off is managing URL expiry during long sessions.

**Decision:** A (Presigned GET URLs from a private bucket)

**Justificativa:** O bucket é privado e a API só entrega um endereço temporário depois de verificar o acesso. Os bytes não passam pela API, e o mesmo mecanismo serve para streaming e download. O custo é que o endereço pode ser compartilhado até expirar. O acesso por intermédio da API daria revogação imediata, mas concentraria nela todo o tráfego.

**Revisions:**

- 2026-12-27 — Nesta fase, só o dono do vídeo pode assistir e baixar. A URL pré-assinada de GET vale 6 horas. Rationale: AMB-1, acesso antes da Fase 04 e validade da URL não estavam definidos.

---

## TD-07: Unique Video URL Identifier

**Scope:** Cross-layer

**Capability:** URL única por vídeo, sem conflito com outros vídeos

**Context:** The plan asks for a short URL that never conflicts. The identifier appears in API paths, frontend routes, and shared links, so changing it later breaks links. It also matters for unlisted videos in Phase 04, whose links should not be guessable. Existing entities use UUID primary keys.

**Options:**

### Option A: Use the UUID primary key
- The URL carries the existing 36-character `id`.
- **Pros:** No extra column or generation code. Practically collision-free and not guessable.
- **Cons:** Long and hard to share, which misses the "curta" requirement. Exposes the internal key.

### Option B: Random short ID in a unique column
- A separate public ID of about 11 URL-safe characters (~64 bits), kept unique by a database constraint, with regeneration on conflict.
- **Pros:** Short, with the familiar YouTube-like form. Not guessable. The constraint guarantees no conflict; at one million videos the chance of any collision is about 3 in 100 million. Internal keys stay private.
- **Cons:** Extra column and index, plus conflict handling. `nanoid` 6 does not list Node 25 as supported, and 5.x is ESM-only; Node's built-in `crypto` avoids the dependency.

### Option C: Sqids over a numeric sequence
- Encodes a database sequence number into a short string.
- **Pros:** Shortest IDs. Unique by construction, without conflict handling.
- **Cons:** Decodable, so it reveals video counts and allows enumeration, which undermines unlisted videos. Adds a numeric sequence beside the UUID keys.

**Recommendation:** **Option B (random short ID)**, generated with Node's `crypto` — it satisfies both "curta" and "única" and stays unguessable for unlisted videos, at the cost of one extra indexed column.

**Decision:** B (Random short ID in a unique column)

**Justificativa:** O link fica curto, não se repete e é difícil de adivinhar, e o identificador interno não é exposto. É gerado com o módulo crypto do Node e protegido por restrição de unicidade. O custo é uma coluna com índice e o tratamento de um conflito muito raro.

---

## TD-08: Video Status Lifecycle

**Scope:** Cross-layer

**Capability:** Transversal — covers: "Pré-cadastro automático do vídeo como rascunho ao iniciar o upload", "Processamento automático do vídeo após upload (extração de duração e metadados)"

**Context:** The video record exists before its file does, and the API, worker, and frontend all read its status. Phase 04 adds draft → published on top. The question is whether "where is the file in the pipeline" and "has the owner published it" share one field.

**Options:**

### Option A: Single status field
- One enum covers everything: `draft → uploading → processing → ready → failed`, with `published` added in Phase 04.
- **Pros:** One column and one value for clients to check. Easy to understand.
- **Cons:** Mixes two independent facts. "Draft" stops being visible once processing starts, and cases such as "ready but still a draft" need extra values. Phase 04 must rework the enum.

### Option B: Separate processing and publication status
- `processing_status`: `uploading → processing → ready | failed`. `publication_status`: starts as `draft`; Phase 04 adds publishing.
- **Pros:** Each field has one meaning and one owner: the pipeline or the user. A video remains a draft throughout processing, as the bullet describes. Phase 04 extends without reworking.
- **Cons:** Two fields to check for playback. One field has only a single value during this phase.

### Option C: Status field plus event history
- Current status on the video, with every transition also recorded in a history table.
- **Pros:** Full audit trail of attempts, timings, and errors; useful for diagnosis.
- **Cons:** Extra table and writes with no Phase 03 consumer. Queue records and logs already cover much of this. Still needs the A-or-B choice for the main field.

**Recommendation:** **Option B (two fields)** — draft and processing state vary independently, and separating them now avoids an enum migration in Phase 04. The cost is one column that does little until then.

**Decision:** B (Separate processing and publication status)

**Justificativa:** Processamento e publicação mudam por motivos diferentes: um pelo sistema, outro pelo usuário. O vídeo permanece rascunho durante o processamento, e a Fase 04 acrescenta a publicação sem refazer o ciclo. O custo é consultar dois campos, um deles ainda com um único valor.

**Revisions:**

- 2026-12-27 — Estado `uploaded` incluído em `processing_status`: `uploading → uploaded → processing → ready | failed`. Rationale: distinguir vídeo à espera de vídeo em processamento, inclusive com a fila indisponível.

---

## TD-09: Reliable Job Publishing After Upload

**Scope:** Backend

**Capability:** Transversal — covers: "Serviço de processamento em segundo plano (filas)", "Processamento automático do vídeo após upload (extração de duração e metadados)"

**Context:** Completing an upload updates the database and publishes a job. If the process dies between the two, the video stays in "processing" forever with no job. **Depends on TD-01:** with pg-boss both can share one transaction, making Option C available.

**Options:**

### Option A: Publish after commit, with periodic reconciliation
- The API commits, then publishes. A scheduled task finds videos stuck in "processing" without an active job and publishes again, using the video ID to avoid duplicates.
- **Pros:** Little code and no extra table. Also recovers jobs lost by the queue itself.
- **Cons:** Recovery waits for the next run. The "stuck" threshold needs tuning. Jobs must be safe to run twice.

### Option B: Transactional outbox
- The status change and an outbox record are saved in one transaction; a relay publishes outbox records to the queue.
- **Pros:** No lost publish and quick recovery. Reusable for future events.
- **Cons:** Extra table, relay, and cleanup for a single event type. Delivery can still repeat, so jobs must be safe to run twice.

### Option C: Enqueue in the same transaction _(requires TD-01 = B)_
- pg-boss inserts the job through the same database transaction as the status change.
- **Pros:** Both happen or neither does. No reconciliation or relay needed for publishing.
- **Cons:** Only available with pg-boss. Needs a small TypeORM executor wrapper.

**Recommendation:** **Option A (reconciliation)** if TD-01 selects A, C, or D — it closes the gap with the least machinery for one event type. If TD-01 selects B, choose **Option C**.

**Decision:** A (Publish after commit, with periodic reconciliation)

**Justificativa:** Há um único tipo de evento, e uma tarefa periódica que republica vídeos parados resolve a falha com pouco código, sem tabela e processo extras de uma outbox. O custo é que a recuperação espera a próxima execução e o processamento precisa ser seguro para repetir.

---

## TD-10: Processing Failure Policy

**Scope:** Backend

**Capability:** Processamento automático do vídeo após upload (extração de duração e metadados)

**Context:** Some failures are temporary (storage unavailable, worker restarted) and others permanent (corrupt file, no video stream). The policy decides what is retried, when a video becomes `failed`, and what the owner can do. In every option, jobs must be safe to repeat and the video must end in `ready` or `failed`.

**Options:**

### Option A: Uniform automatic retries
- Every error is retried a fixed number of times with exponential backoff, then the video becomes `failed`.
- **Pros:** Simplest rule; no error classification to maintain.
- **Cons:** Corrupt files waste every attempt, and the owner waits longer for an inevitable failure. After a long outage, the only way forward is uploading again.

### Option B: Classified errors with automatic retries
- Temporary errors retry with backoff (e.g., 3 attempts); permanent ones fail immediately. A failure code is stored on the video.
- **Pros:** Quick, specific feedback for bad files. Retries spent only where they can help.
- **Cons:** FFmpeg errors must be classified, and mistakes are possible; unknown errors should default to temporary. After a long outage, the owner must upload again.

### Option C: Option B plus manual reprocessing
- Adds an owner endpoint that requeues a failed video, using the file already in storage.
- **Pros:** Avoids another 10GB upload after a long outage or a fixed worker bug.
- **Cons:** Extra endpoint, authorization, and rate limiting. Failed originals must be retained, which uses storage. No bullet explicitly requests it.

**Recommendation:** **Option B (classified errors)** — it gives fast feedback on bad files and recovers from short outages within the phase scope. Option C is worth its cost if re-uploading 10GB after an outage is unacceptable to you.

**Decision:** B (Classified errors with automatic retries)

**Justificativa:** Falhas passageiras são repetidas até 3 vezes, com intervalos crescentes, e falhas definitivas marcam o vídeo como failed na hora, com o código do motivo. O usuário recebe resposta rápida. O custo é classificar os erros do FFmpeg. O reprocessamento manual ficou fora por não ser pedido na fase.

**Revisions:**

- 2026-12-27 — Arquivo original apagado em falha definitiva (`INVALID_MEDIA`, `UNSUPPORTED_FORMAT`) e mantido quando as tentativas de uma falha passageira se esgotam (`PROCESSING_FAILED`). Rationale: o destino do original após a falha não estava definido.

---

## TD-11: Abandoned Upload Cleanup

**Scope:** Backend

**Capability:** Transversal — covers: "Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance", "Pré-cadastro automático do vídeo como rascunho ao iniciar o upload"

**Context:** The draft is created when the upload starts, so a closed browser leaves a record stuck in `uploading` and possibly gigabytes of stored parts. The cleanup deadline is also the maximum time a user has to resume. **Assumes TD-02 = A;** with B, tus expiration takes this role, and with C there is no resumable state.

**Options:**

### Option A: Storage-level expiry only
- Storage removes incomplete parts: a lifecycle rule on AWS S3, or MinIO's stale-upload setting (documented default: 24h).
- **Pros:** No application code. Works even if the application is down.
- **Cons:** Draft records remain in `uploading` forever. AWS and MinIO are configured differently; MinIO support for the S3 lifecycle rule was not confirmed.

### Option B: Scheduled application cleanup
- A recurring job finds expired uploads, aborts them in storage, and marks the videos `failed` or removes them.
- **Pros:** Database and storage stay consistent. One deadline, defined in the application, for every S3 provider.
- **Cons:** Code to write and test. Parts without a database record are missed.

### Option C: Scheduled cleanup plus storage expiry as a safety net
- Option B, with storage expiry set to a longer period.
- **Pros:** Covers both stale records and orphaned parts.
- **Cons:** Two deadlines to keep in order: if storage expires first, resume breaks unexpectedly. MinIO's 24h default must be raised if the application allows longer.

**Recommendation:** **Option C (both)** — 10GB leftovers are costly enough to justify a safety net, and it adds only configuration to Option B. A resume window must be chosen with it; 24h in the application and 48h or more in storage is a reasonable start.

**Decision:** C (Scheduled cleanup + storage expiry), 24h na aplicação e 48h no armazenamento

**Justificativa:** A aplicação cancela envios vencidos após 24 horas e atualiza o vídeo, mantendo banco e armazenamento coerentes. O armazenamento descarta após 48 horas as sobras sem registro. O prazo maior no armazenamento evita apagar um envio que ainda pode ser retomado. O custo é programar, testar e manter os dois prazos em ordem.

---

## TD-12: File Storage Service

**Scope:** Backend

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** TD-02, TD-04, TD-06 and TD-11 assume an S3-compatible private bucket, but none fixes the storage image or the bucket and key layout. The original `minio/minio` image is no longer available (see the findings at the top of this document).

**Options:**

### Option A: `pgsty/silo` image with a pinned version
- Community-maintained MinIO fork, published as a ready-made image and accessed only through the standard S3 API.

### Option B: MinIO built from source
- The upstream community edition, compiled by the project because it is now distributed as source only.

**Recommendation:** Decided directly by the user, without a comparative recommendation. Use the image `pgsty/silo:RELEASE.2026-12-16T00-00-00Z`. Keep one private bucket for videos and thumbnails, with keys `videos/{id}/original.<ext>` and `videos/{id}/thumbnail.jpg`. Access storage through the AWS SDK v3 S3 client and presigner. For the 48h storage expiry of TD-11, silo provides `MINIO_API_STALE_UPLOADS_EXPIRY` (default 24h), confirmed in the documentation of the pinned version.

**Decision:** A (`pgsty/silo` image with a pinned version)
**Libraries:** @aws-sdk/client-s3, @aws-sdk/s3-request-presigner

**Justificativa:** O MinIO original foi arquivado e suas imagens prontas deixaram de estar disponíveis. O `pgsty/silo` é uma continuação mantida pela comunidade e compatível com a API S3, com versão fixada para o ambiente ser reproduzível; a `RELEASE.2026-12-16T00-00-00Z` já tinha algum tempo de uso. Um único bucket privado basta, porque nesta fase tudo tem a mesma regra de acesso. O SDK oficial da AWS permite trocar para o S3 em produção por configuração. O custo é depender de um mantenedor que não é o original.

---

## TD-13: Storage Endpoints for Presigned URLs

**Scope:** Cross-layer

**Capability:** Transversal — covers: "Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance", "Reprodução via streaming (sem necessidade de download completo)", "Download do vídeo pelo usuário", "Processamento automático do vídeo após upload (extração de duração e metadados)"

**Context:** The host is part of a presigned URL's signature. The worker reads storage from inside the Docker network (TD-04), while clients upload and stream from outside it (TD-02, TD-06), so one address does not serve both.

**Options:**

### Option A: Separate internal and public endpoints
- Two endpoints in configuration; each URL is signed for the endpoint its consumer uses.

### Option B: One hostname resolvable from both networks
- A single endpoint, with name resolution arranged inside and outside Docker.

### Option C: Reverse proxy in front of storage
- A proxy exposes one address and forwards requests to storage.

**Recommendation:** Decided directly by the user, without a comparative recommendation. Configure an internal endpoint, using the Compose service name, for the API and worker, and a separate public endpoint for URLs handed to clients. Never rewrite the host after signing. Configure CORS on storage for browser uploads, exposing `ETag` as TD-02 requires.

**Decision:** A (Separate internal and public endpoints, with CORS configured)

**Justificativa:** A assinatura da URL inclui o host, e o worker e o cliente acessam o armazenamento por redes diferentes. Com um endereço interno e um público, a assinatura confere nos dois casos sem alterar o computador de quem roda o projeto. O custo é manter duas configurações coerentes.

---

## TD-14: FFmpeg Integration and Extraction Rules

**Scope:** Backend

**Capability:** Transversal — covers: "Processamento automático do vídeo após upload (extração de duração e metadados)", "Geração automática de thumbnail a partir de um frame do vídeo"

**Context:** TD-03 and TD-04 define where the worker runs and how it reads the file, but not how FFmpeg/ffprobe is provided and called, which metadata is stored, or which frame becomes the thumbnail.

**Options:**

### Option A: Binaries in the worker image, called through `child_process`
- FFmpeg and ffprobe are installed in the worker's image and run directly by Node.

### Option B: Node wrapper library
- A library builds and runs the FFmpeg commands.

### Option C: Binaries supplied by npm packages
- The binaries are installed as project dependencies instead of in the image.

**Recommendation:** Decided directly by the user, without a comparative recommendation. Install FFmpeg/ffprobe in the worker image and call them through Node's `child_process`. Store duration, width, height, codecs, size and bitrate. Take the thumbnail at 10% of the duration and save it as JPEG, 1280 px wide, keeping the aspect ratio and never upscaling.

**Decision:** A (Binaries in the worker image, called through `child_process`)

**Justificativa:** São poucos comandos, e ler diretamente a saída e o código de erro facilita separar falhas passageiras de definitivas (TD-10). A biblioteca `fluent-ffmpeg` está arquivada. A miniatura a 10% da duração evita telas pretas do início e funciona com vídeos curtos ou longos. O custo é montar os argumentos e interpretar a saída no próprio código.

**Revisions:**

- 2026-12-28 — Se não houver quadro aos 10% da duração, a miniatura usa o primeiro quadro do vídeo. Rationale: em arquivos cuja imagem termina antes desse ponto, como uma imagem única com áudio longo, um vídeo válido terminava como `PROCESSING_FAILED`.

---

## TD-15: Scheduler for Reconciliation and Cleanup

**Scope:** Backend

**Capability:** Transversal — covers: "Serviço de processamento em segundo plano (filas)", "Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance", "Processamento automático do vídeo após upload (extração de duração e metadados)"

**Context:** TD-09 requires periodic reconciliation and TD-11 requires scheduled cleanup, but neither defines what triggers them, or in which process they run.

**Options:**

### Option A: BullMQ repeatable jobs
- The queue from TD-01 schedules the jobs and a worker executes them.

### Option B: In-process scheduler
- A scheduler such as `@nestjs/schedule` runs inside an application process.

### Option C: External cron
- A scheduler outside the application triggers the tasks.

**Recommendation:** Decided directly by the user, without a comparative recommendation. Schedule both tasks as BullMQ repeatable jobs executed by the worker. In BullMQ 6 the API for this is Job Schedulers (`queue.upsertJobScheduler`); the old `repeat` option was removed. Upserting with a fixed scheduler ID replaces the existing schedule, so multiple instances do not duplicate it.

**Decision:** A (BullMQ repeatable jobs, executed by the worker)

**Justificativa:** Reaproveita a fila já escolhida, sem nova biblioteca nem peça de infraestrutura, e cada execução é processada por um único worker, mesmo com várias cópias. O custo é que as rondas dependem do Redis estar disponível.

---

## Decisions Summary

| ID | Scope | Decision | Recommendation | Choice |
|----|-------|----------|---------------|--------|
| TD-01 | Backend | Queue Technology | A (BullMQ + Redis) | A |
| TD-02 | Cross-layer | Upload Protocol for Files up to 10GB | A (Presigned S3 multipart) | A |
| TD-03 | Backend | Video Worker Topology | A (Separate container, same codebase) | A |
| TD-04 | Backend | Worker Access to the Source Video | A (Read over HTTP); B if TD-05 = B or C | A |
| TD-05 | Cross-layer | Playback Format | A (Original file with Range) | A |
| TD-06 | Cross-layer | Streaming and Download Delivery | A (Presigned GET URLs) | A |
| TD-07 | Cross-layer | Unique Video URL Identifier | B (Random short ID) | B |
| TD-08 | Cross-layer | Video Status Lifecycle | B (Separate processing and publication status) | B |
| TD-09 | Backend | Reliable Job Publishing After Upload | A (Reconciliation); C if TD-01 = B | A |
| TD-10 | Backend | Processing Failure Policy | B (Classified errors with retries) | B |
| TD-11 | Backend | Abandoned Upload Cleanup | C (Scheduled cleanup + storage expiry) | C |
| TD-12 | Backend | File Storage Service | — (decided by the user) | A |
| TD-13 | Cross-layer | Storage Endpoints for Presigned URLs | — (decided by the user) | A |
| TD-14 | Backend | FFmpeg Integration and Extraction Rules | — (decided by the user) | A |
| TD-15 | Backend | Scheduler for Reconciliation and Cleanup | — (decided by the user) | A |

## Research Notes

- **Documentation source:** the context7 MCP tool was not available in this session. Facts come from official documentation, project repositories, and the npm registry, checked on 2026-12-27. Re-check library APIs against context7 before implementation.
- **Queue:** [BullMQ worker options](https://docs.bullmq.io/api/interfaces/v6.WorkerOptions.html), [BullMQ on PostgreSQL](https://docs.bullmq.io/guide/postgresql), [BullMQ production guide](https://docs.bullmq.io/guide/going-to-production), [pg-boss jobs](https://pgboss.io/api/jobs), [pg-boss adapters](https://pgboss.io/api/adapters), [RabbitMQ limits](https://www.rabbitmq.com/docs/4.3/limits)
- **Upload and delivery:** [S3 multipart limits](https://docs.aws.amazon.com/AmazonS3/latest/userguide/qfacts.html), [S3 single PUT limit](https://docs.aws.amazon.com/AmazonS3/latest/userguide/upload-objects.html), [S3 presigned URLs](https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html), [S3 GetObject](https://docs.aws.amazon.com/AmazonS3/latest/API/API_GetObject.html), [S3 incomplete multipart cleanup](https://docs.aws.amazon.com/AmazonS3/latest/userguide/mpu-abort-incomplete-mpu-lifecycle-config.html), [tus S3 store](https://github.com/tus/tus-node-server/tree/main/packages/s3-store)
- **Storage and media:** [MinIO repository](https://github.com/minio/minio), [MinIO config](https://github.com/minio/minio/blob/master/docs/config/README.md), [MinIO community fork](https://github.com/pgsty/minio), [FFmpeg protocols](https://ffmpeg.org/ffmpeg-protocols.html), [FFmpeg formats](https://ffmpeg.org/ffmpeg-formats.html), [fluent-ffmpeg](https://github.com/fluent-ffmpeg/node-fluent-ffmpeg)
- **Identifiers:** [Nano ID](https://github.com/ai/nanoid), [Sqids](https://github.com/sqids/sqids-javascript)
