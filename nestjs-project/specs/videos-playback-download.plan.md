---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.12
target_file: test/videos-playback-download.e2e-spec.ts
---

# Status, Playback and Download Endpoints Test Plan

## Application Overview

`GET /videos/{publicId}` returns the state and metadata of a video, and clients poll it to follow processing. `GET /videos/{publicId}/playback-url` and `GET /videos/{publicId}/download-url` return presigned URLs, valid for 6h, for the original file of a `ready` video. File bytes come straight from storage. Only the owner can use these endpoints.

## Test Scenarios

### 1. GET /videos/{publicId}

**Setup:** boot `AppModule` with the global pipes and filters from `main.ts`. Before the module compiles, set `STORAGE_PUBLIC_ENDPOINT` to the internal storage endpoint, so the tests can open the URLs from inside the container. In `beforeEach`, clean all tables and clear the throttler storage. Get an access token through the auth endpoints. The worker does not run in these tests: insert videos in the state each scenario needs directly in the database, in the user's channel. For a `ready` video, fill in all metadata and store a source file of at least 1000 known bytes at `source_key` and a small JPEG at `thumbnail_key` with `StorageService`.

#### 1.1. returns-metadata-and-thumbnail-when-ready

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-28T22:16:47Z

**Steps:**
  1. GET /videos/{publicId} for a `ready` video
    - expect: status 200 with `processing_status: "ready"` and `failure_code: null`
    - expect: `original_filename`, `content_type`, `size_bytes`, `duration_seconds`, `width`, `height`, `video_codec`, `audio_codec` and `bitrate` have the stored values, with `size_bytes` as a number
    - expect: the body has none of `id`, `upload_id`, `source_key` and `thumbnail_key`
  2. GET the `thumbnail_url`, without an `Authorization` header
    - expect: status 200
    - expect: the content equals the stored JPEG and starts with the bytes `FF D8 FF`

#### 1.2. returns-failure-code-when-rejected

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-28T22:16:47Z

**Steps:**
  1. GET /videos/{publicId} for a `failed` video with `failure_code` `UNSUPPORTED_FORMAT`
    - expect: status 200 with `processing_status: "failed"` and `failure_code: "UNSUPPORTED_FORMAT"`
    - expect: `thumbnail_url` is null

### 2. Playback and download URLs

**Setup:** same as group 1.

#### 2.1. playback-url-answers-range-requests

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-28T22:16:47Z

**Steps:**
  1. GET /videos/{publicId}/playback-url for a `ready` video
    - expect: status 200
    - expect: `expires_at` is 6h after the request, within a few seconds
    - expect: the `X-Amz-Expires` parameter of `url` is 21600
  2. GET the `url` with the header `Range: bytes=0-99` and no `Authorization` header
    - expect: status 206
    - expect: the body is the first 100 bytes of the source file

#### 2.2. download-url-keeps-original-name

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-28T22:16:47Z

**Steps:**
  1. GET /videos/{publicId}/download-url for a `ready` video whose `original_filename` is `Introdução à programação.mp4`
    - expect: status 200
    - expect: `expires_at` is 6h after the request, within a few seconds
  2. GET the `url`, without an `Authorization` header
    - expect: status 200, and the body equals the source file
    - expect: the `Content-Disposition` header starts with `attachment`
    - expect: its `filename*` parameter, decoded as UTF-8, is `Introdução à programação.mp4`

#### 2.3. refuses-urls-while-processing

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-28T22:16:47Z

**Steps:**
  1. GET /videos/{publicId}/playback-url for a `processing` video
    - expect: status 409 with `error` `VIDEO_NOT_READY`
  2. GET /videos/{publicId}/download-url for the same video
    - expect: status 409 with `error` `VIDEO_NOT_READY`

### 3. Access rules for the three endpoints

**Setup:** same as group 1, plus a second confirmed user with their own access token.

#### 3.1. hides-videos-and-requires-token

**Covers AC:** #6
**Source:** auto
**Last sync:** 2026-12-28T22:16:47Z

**Steps:**
  1. As the second user, GET /videos/{publicId}, /playback-url and /download-url for a `ready` video of the first user
    - expect: status 404 with `error` `VIDEO_NOT_FOUND` for all three
  2. Send the same three requests without an `Authorization` header
    - expect: status 401 for all three

### 4. Rate limit

**Setup:** same as group 1. The access token is required: `JwtAuthGuard` runs before the throttler, so requests without a token are never counted.

#### 4.1. refuses-101st-status-request-in-a-minute

**Covers AC:** #7
**Source:** auto
**Last sync:** 2026-12-28T22:16:47Z

**Steps:**
  1. GET /videos/{publicId} 100 times in sequence for one of the user's videos
    - expect: every response has status 200
  2. GET /videos/{publicId} once more, within the same minute
    - expect: status 429

### 5. Published API contract

**Setup:** none. Read the committed `nestjs-project/openapi.json`. Do not generate the document in the test: under `ts-jest` the Swagger plugin does not run, and request DTOs come out with no fields.

#### 5.1. openapi-file-describes-video-endpoints

**Covers AC:** #8
**Source:** auto
**Last sync:** 2026-12-28T22:16:47Z

**Steps:**
  1. Read the operations under `/videos` in `openapi.json`
    - expect: exactly these seven: POST /videos, POST /videos/{publicId}/upload/part-urls, GET /videos/{publicId}/upload/parts, POST /videos/{publicId}/upload/complete, GET /videos/{publicId}, GET /videos/{publicId}/playback-url, GET /videos/{publicId}/download-url
  2. Resolve the request body schema of each POST operation
    - expect: POST /videos has `filename`, `content_type` and `size_bytes`
    - expect: `upload/part-urls` has `part_numbers`
    - expect: `upload/complete` has `parts`, whose items have `part_number` and `etag`
