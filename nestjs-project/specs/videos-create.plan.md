---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.5
target_file: test/videos-create.e2e-spec.ts
---

# POST /videos Test Plan

## Application Overview

`POST /videos` starts an upload. It checks the declared file, opens a multipart upload in storage and pre-registers the video as a draft in the caller's channel. The response tells the client how to split the file. It requires an access token and accepts files of up to 10 GiB, a limit checked here against the declared size only.

## Test Scenarios

### 1. POST /videos

**Setup:** boot `AppModule` with the global pipes and filters from `main.ts`. In `beforeEach`, clean all tables and clear the throttler storage. Register, confirm and log in a user through the auth endpoints to get an access token. Uses the real `db`, `redis` and `storage` services. No file is sent, so large sizes are only declared.

#### 1.1. creates-draft-in-callers-channel

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-28T22:16:47Z

**Steps:**
  1. Register a second user, so more than one channel exists
  2. As the first user, POST /videos with `filename: "aula.mp4"`, `content_type: "video/mp4"` and `size_bytes: 1048576`
    - expect: status 201
    - expect: `public_id` matches `^[A-Za-z0-9_-]{11}$`
    - expect: `processing_status` is `uploading` and `publication_status` is `draft`
    - expect: `part_size_bytes` is 67108864 and `part_count` is 1
    - expect: `upload_expires_at` is 24h after creation, within a few seconds
    - expect: the body has neither the internal `id` nor `upload_id`
  3. Read the video from the database by `public_id`
    - expect: `channel_id` is the first user's channel

#### 1.2. accepts-exactly-10-gib

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-28T22:16:47Z

**Steps:**
  1. POST /videos with a valid MP4 declaration and `size_bytes: 10737418240`
    - expect: status 201
    - expect: `part_count` is 160

#### 1.3. rejects-one-byte-above-10-gib

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-28T22:16:47Z

**Steps:**
  1. POST /videos with a valid MP4 declaration and `size_bytes: 10737418241`
    - expect: status 413
    - expect: `error` is `VIDEO_TOO_LARGE`
    - expect: the `videos` table is empty

#### 1.4. rejects-unsupported-content-type

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-28T22:16:47Z

**Steps:**
  1. POST /videos with `content_type: "video/x-msvideo"` and the other fields valid
    - expect: status 400
    - expect: `error` is `VALIDATION_ERROR`

#### 1.5. requires-access-token

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-28T22:16:47Z

**Steps:**
  1. POST /videos with a valid body and no `Authorization` header
    - expect: status 401
    - expect: the `videos` table is empty

### 2. Rate limit

**Setup:** same as group 1. The access token is required: `JwtAuthGuard` runs before the throttler, so requests without a token are never counted. Send invalid bodies: guards run before validation, so these requests count without opening 100 multipart uploads.

#### 2.1. refuses-101st-request-in-a-minute

**Covers AC:** #6
**Source:** auto
**Last sync:** 2026-12-28T22:16:47Z

**Steps:**
  1. POST /videos 100 times in sequence, with the access token and an empty body
    - expect: every response has status 400, none has 429
  2. POST /videos once more, within the same minute
    - expect: status 429
