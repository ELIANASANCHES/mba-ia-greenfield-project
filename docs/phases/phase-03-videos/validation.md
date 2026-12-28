---
kind: phase
name: phase-03-videos
status: dirty
issue_count: 9
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-27T21:05:51-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-27T20:56:56-03:00"
issues:
  - id: IC-1
    status: open
    summary: "TD-01 and TD-02 imply new libraries but record none"
  - id: AMB-1
    status: open
    summary: "Who can stream and download a video before Phase 04 is undefined"
  - id: AMB-2
    status: open
    summary: "Accepted formats and enforcement of the 10GB limit are undefined"
  - id: AMB-3
    status: open
    summary: "Extracted metadata fields and thumbnail frame rule are undefined"
  - id: AMB-4
    status: open
    summary: "Unclear whether frontend work belongs to this phase"
  - id: MD-1
    status: open
    summary: "No TD covers the file storage service capability"
  - id: MD-2
    status: open
    summary: "No TD defines which storage host presigned URLs are signed for"
  - id: MD-3
    status: open
    summary: "No TD defines how the worker installs and invokes FFmpeg/ffprobe"
  - id: MD-4
    status: open
    summary: "No TD defines the scheduler for reconciliation and cleanup jobs"
advisories: []
---

# phase-03-videos — Validation

## Findings

### Inconsistencies

- **IC-1** — `phase-03-videos/TD-01` is decided as "A (BullMQ + Redis)" and its Recommendation relies on "the official NestJS module", while `phase-03-videos/TD-02` is decided as "A (Presigned S3 multipart)", which needs an S3 client; yet both record `Libraries: —`, as does every other TD in this phase. With no library recorded, the library documentation cache would be skipped and `/plan-build` would draft without version-checked references. Explicit choice: add a `**Libraries:**` line to TD-01 (BullMQ and its NestJS module) and to TD-02 or the storage TD from MD-1 (S3 client and presigner), or state that a TD deliberately introduces none.

### Ambiguities

- **AMB-1** — "Reprodução via streaming" and "Download do vídeo pelo usuário" do not say who is allowed to do either in this phase. TD-06 leaves "the access check in the API, ready for Phase 04 visibility rules", and TD-08 separates publication status from processing status, but video management belongs to Phase 04, so nothing here says how a processed draft becomes watchable. Explicit choice: decide whether, in Phase 03, playback and download of a processed video are (a) owner-only, (b) open to anyone holding the URL, or (c) different for playback and download; also set the presigned GET lifetime, which TD-06 leaves open.
- **AMB-2** — "Upload de vídeos com suporte a arquivos de até 10GB" does not list accepted inputs. TD-05 says "unsupported codecs are rejected rather than converted" without naming the supported containers and codecs. It is also undefined where the 10GB limit is enforced: with TD-02 the bytes never pass through the API, so a size declared by the client is not proof of the real size. Explicit choice: define the accepted containers/codecs, the exact limit (10 GB or 10 GiB), and whether size is checked on initiation, on completion, or both.
- **AMB-3** — "extração de duração e metadados" does not say which metadata is stored besides duration, and "um frame do vídeo" does not say which frame. Explicit choice: define the persisted fields (e.g., width, height, codecs, size, bitrate) and the thumbnail rule (timestamp, behavior for very short videos, output format and dimensions).
- **AMB-4** — The scope does not say whether the frontend is part of this phase. `Affected subprojects` is "None explicitly mentioned", there is no `## UI Inventory`, and `## Non-UI / Deferred Capabilities` is "None"; however, five TDs are `Scope: Cross-layer`, and TD-02 states that "the client and the control endpoints carry more logic", which implies a multipart upload client. Explicit choice: (a) backend-only phase, with the upload and playback screens recorded as deferred; or (b) include the frontend, which requires a screen inventory and a regenerated context.md.

### Missing Decisions

- **MD-1** — Capability "Serviço de armazenamento de arquivos (vídeos e thumbnails)" is uncovered: its row in `## Capability Coverage` is "—". TD-02, TD-04, TD-06 and TD-11 all assume an S3-compatible private bucket, but none chooses the provider for local and production environments, the bucket and object-key layout for videos and thumbnails, or how the storage client is abstracted. The provider also determines how TD-11's 48h storage expiry is configured: support for expiring incomplete multipart uploads through lifecycle rules varies between S3-compatible servers and should be checked in the documentation. Explicit choice: run `/research` to add a TD covering the storage service, or decide it inline via `/plan-resolve 03`.
- **MD-2** — Presigned URLs are consumed from two networks: the worker reads the source inside the Docker network (TD-04), while clients upload and stream from outside it (TD-02, TD-06). The host is part of the signature, so a URL signed for an internal service name is not usable by a browser, and rewriting the host afterwards invalidates it. No TD addresses this, nor the CORS configuration browser uploads need. Explicit choice: decide between (a) separate internal and public endpoints in configuration, with URLs signed for their consumer; (b) one hostname resolvable from both networks; or (c) a reverse proxy in front of storage.
- **MD-3** — Capabilities "Processamento automático do vídeo após upload (extração de duração e metadados)" and "Geração automática de thumbnail a partir de um frame do vídeo" need a media tool integration. TD-03 and TD-04 decide where the worker runs and how it reads the file, but not how FFmpeg/ffprobe is provided and called. Explicit choice: decide between (a) binaries installed in the worker image and called through `child_process`; (b) a Node wrapper library; or (c) binaries supplied by npm packages.
- **MD-4** — TD-09 requires "periodic reconciliation" and TD-11 requires "Scheduled cleanup", but no TD defines what triggers them or in which process (API or worker) they run, including how duplicate runs are avoided with multiple instances. Explicit choice: decide between (a) BullMQ repeatable jobs, reusing TD-01's infrastructure; (b) an in-process scheduler such as `@nestjs/schedule`; or (c) an external cron.

### Dependency Gaps

_None._

### Inherited Constraint Conflicts

_None._

### Unresolved Open Questions

_None._

### UI Coverage Gaps

_None._

## Resolved Issues

_No issues resolved yet._
