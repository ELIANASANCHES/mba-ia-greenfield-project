---
kind: phase
name: phase-03-videos
status: clean
issue_count: 0
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-27T21:51:48-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-27T21:43:38-03:00"
issues:
  - id: IC-1
    status: resolved
    summary: "TD-01 and TD-02 imply new libraries but record none"
    resolved_by: phase-03-videos/TD-01
  - id: AMB-1
    status: resolved
    summary: "Who can stream and download a video before Phase 04 is undefined"
    resolved_by: phase-03-videos/TD-06
  - id: AMB-2
    status: resolved
    summary: "Accepted formats and enforcement of the 10GB limit are undefined"
    resolved_by: phase-03-videos/TD-05
  - id: AMB-3
    status: resolved
    summary: "Extracted metadata fields and thumbnail frame rule are undefined"
    resolved_by: phase-03-videos/TD-14
  - id: AMB-4
    status: resolved
    summary: "Unclear whether frontend work belongs to this phase"
    resolved_by: deferred_capability
  - id: MD-1
    status: resolved
    summary: "No TD covers the file storage service capability"
    resolved_by: phase-03-videos/TD-12
  - id: MD-2
    status: resolved
    summary: "No TD defines which storage host presigned URLs are signed for"
    resolved_by: phase-03-videos/TD-13
  - id: MD-3
    status: resolved
    summary: "No TD defines how the worker installs and invokes FFmpeg/ffprobe"
    resolved_by: phase-03-videos/TD-14
  - id: MD-4
    status: resolved
    summary: "No TD defines the scheduler for reconciliation and cleanup jobs"
    resolved_by: phase-03-videos/TD-15
advisories: []
---

# phase-03-videos — Validation

## Findings

### Inconsistencies

_None._

### Ambiguities

_None._

### Missing Decisions

_None._

### Dependency Gaps

_None._

### Inherited Constraint Conflicts

_None._

### Unresolved Open Questions

_None._

### UI Coverage Gaps

_None._

## Resolved Issues

- **IC-1** _(resolved_by phase-03-videos/TD-01)_ — TD-01 and TD-02 imply new libraries but record none. TD-01 registra `bullmq`, `@nestjs/bullmq` e `ioredis`; TD-12 registra `@aws-sdk/client-s3` e `@aws-sdk/s3-request-presigner`. O `ioredis` foi incluído por escolha do usuário, porque o BullMQ 6 não o instala.
- **AMB-1** _(resolved_by phase-03-videos/TD-06)_ — Who can stream and download a video before Phase 04 is undefined. Nesta fase, só o dono assiste e baixa; a URL pré-assinada de GET vale 6 horas. Revisão registrada na TD-06.
- **AMB-2** _(resolved_by phase-03-videos/TD-05)_ — Accepted formats and enforcement of the 10GB limit are undefined. MP4 (H.264 + AAC ou sem áudio) e WebM (VP8/VP9 + Vorbis/Opus). Limite de 10 GiB, conferido no início e no final; se exceder, o arquivo é apagado e o vídeo é marcado com erro. Revisões registradas na TD-05 (formatos) e na TD-02 (limite).
- **AMB-3** _(resolved_by phase-03-videos/TD-14)_ — Extracted metadata fields and thumbnail frame rule are undefined. Guardar duração, largura, altura, codecs, tamanho e bitrate. Miniatura aos 10% da duração, JPEG com 1280 px de largura, mantendo a proporção, sem ampliar. Registrado na TD-14.
- **AMB-4** _(resolved_by deferred_capability)_ — Unclear whether frontend work belongs to this phase. Fase só de backend; telas registradas como adiadas em `## Non-UI / Deferred Capabilities` do context.md.
- **MD-1** _(resolved_by phase-03-videos/TD-12)_ — No TD covers the file storage service capability. Imagem `pgsty/silo:RELEASE.2026-12-16T00-00-00Z` (tag escolhida pelo usuário), um bucket privado, chaves `videos/{id}/original.<ext>` e `videos/{id}/thumbnail.jpg`. TD criada a partir da decisão direta do usuário, sem `/research`.
- **MD-2** _(resolved_by phase-03-videos/TD-13)_ — No TD defines which storage host presigned URLs are signed for. Endpoint interno e endpoint público separados, com CORS configurado. TD criada a partir da decisão direta do usuário, sem `/research`.
- **MD-3** _(resolved_by phase-03-videos/TD-14)_ — No TD defines how the worker installs and invokes FFmpeg/ffprobe. FFmpeg/ffprobe instalados na imagem do worker e chamados por `child_process`. TD criada a partir da decisão direta do usuário, sem `/research`.
- **MD-4** _(resolved_by phase-03-videos/TD-15)_ — No TD defines the scheduler for reconciliation and cleanup jobs. Tarefas repetidas do BullMQ, executadas pelo worker. TD criada a partir da decisão direta do usuário, sem `/research`.
