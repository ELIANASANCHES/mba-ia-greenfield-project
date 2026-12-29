---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.6
target_file: test/videos-upload-parts.e2e-spec.ts
---

# Upload Parts Endpoints Test Plan

## Application Overview

`POST /videos/{publicId}/upload/part-urls` issues presigned URLs, and the client sends each part straight to storage with them. `GET /videos/{publicId}/upload/parts` lists the parts already stored, so an interrupted upload can resume. Only the owner can use them, and only while the video is `uploading` and inside its 24h window.

## Test Scenarios

### 1. POST /videos/{publicId}/upload/part-urls

**Setup:** boot `AppModule` with the global pipes and filters from `main.ts`. Before the module compiles, set `STORAGE_PUBLIC_ENDPOINT` to the internal storage endpoint: the tests run inside the container, where the default public host `localhost:9000` is not reachable. In `beforeEach`, clean all tables and clear the throttler storage. Get an access token through the auth endpoints and create videos with POST /videos. Declare 67108865 bytes for a 2-part video and 134217729 bytes for a 3-part video; the parts actually sent can be a few bytes, because storage checks the minimum part size only on completion.

#### 1.1. issues-urls-that-accept-parts

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-28T22:16:47Z

**Steps:**
  1. POST /videos/{publicId}/upload/part-urls for a 2-part video with `part_numbers: [1, 2]`
    - expect: status 200
    - expect: `urls` has two items, with `part_number` 1 and 2
    - expect: the host of each `url` is the host of the configured `STORAGE_PUBLIC_ENDPOINT`
    - expect: `expires_at` is 1h after the request, within a few seconds
  2. PUT a few bytes to each `url`, without an `Authorization` header
    - expect: status 200 for both
    - expect: both responses have a non-empty `ETag` header

#### 1.2. rejects-part-number-above-part-count

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-28T22:16:47Z

**Steps:**
  1. POST /videos/{publicId}/upload/part-urls for a 2-part video with `part_numbers: [1, 3]`
    - expect: status 422
    - expect: `error` is `INVALID_UPLOAD_PARTS`

#### 1.3. rejects-invalid-part-lists

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-28T22:16:47Z

**Steps:**
  1. POST /videos/{publicId}/upload/part-urls with `part_numbers: []`
    - expect: status 400 with `error` `VALIDATION_ERROR`
  2. Repeat with `part_numbers: [1, 1]`
    - expect: status 400 with `error` `VALIDATION_ERROR`
  3. Repeat with the 101 unique numbers from 1 to 101
    - expect: status 400 with `error` `VALIDATION_ERROR`

### 2. GET /videos/{publicId}/upload/parts

**Setup:** same as group 1.

#### 2.1. lists-only-stored-parts

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-28T22:16:47Z

**Steps:**
  1. For a 3-part video, get URLs for parts 1 and 3 and PUT a body of a different size to each, keeping the `ETag` headers. Leave part 2 unsent
    - expect: status 200 for both
  2. GET /videos/{publicId}/upload/parts
    - expect: status 200
    - expect: `parts` has exactly two items, numbers 1 and 3
    - expect: each item has the `etag` returned by its PUT and the `size_bytes` that was sent
    - expect: `part_count` is 3 and `part_size_bytes` is 67108864

### 3. Access rules for both endpoints

**Setup:** same as group 1, plus a second confirmed user with their own access token.

#### 3.1. hides-videos-of-other-users

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-28T22:16:47Z

**Steps:**
  1. As the second user, POST /videos/{publicId}/upload/part-urls with `part_numbers: [1]` for the first user's video
    - expect: status 404 with `error` `VIDEO_NOT_FOUND`
  2. As the second user, send the same request for an 11-character ID that does not exist
    - expect: status and body are equal to those of step 1
  3. As the second user, GET /videos/{publicId}/upload/parts for the first user's video
    - expect: status 404 with `error` `VIDEO_NOT_FOUND`
  4. As the second user, send the same request for the ID that does not exist
    - expect: status and body are equal to those of step 3

#### 3.2. refuses-both-after-24h

**Covers AC:** #6
**Source:** auto
**Last sync:** 2026-12-28T22:16:47Z

**Steps:**
  1. Create a video, then set its `created_at` in the database to 24h and 1 minute ago
  2. POST /videos/{publicId}/upload/part-urls with `part_numbers: [1]`
    - expect: status 409 with `error` `UPLOAD_NOT_IN_PROGRESS`
  3. GET /videos/{publicId}/upload/parts
    - expect: status 409 with `error` `UPLOAD_NOT_IN_PROGRESS`

#### 3.3. requires-access-token

**Covers AC:** #7
**Source:** auto
**Last sync:** 2026-12-28T22:16:47Z

**Steps:**
  1. Create a video, then POST /videos/{publicId}/upload/part-urls with `part_numbers: [1]` and no `Authorization` header
    - expect: status 401
  2. GET /videos/{publicId}/upload/parts for the same video, with no `Authorization` header
    - expect: status 401
