---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.7
target_file: test/videos-upload-complete.e2e-spec.ts
---

# POST /videos/{publicId}/upload/complete Test Plan

## Application Overview

`POST /videos/{publicId}/upload/complete` ends an upload. It assembles the parts in storage, checks the size of the stored object, changes the video to `uploaded` and queues it for processing. It returns 202 without waiting for the worker, and also when the queue is unavailable. Only the owner can use it.

## Test Scenarios

### 1. POST /videos/{publicId}/upload/complete

**Setup:** boot `AppModule` with the global pipes and filters from `main.ts`. Before the module compiles, set `STORAGE_PUBLIC_ENDPOINT` to the internal storage endpoint, so the tests can send parts from inside the container. The `video-worker` process must be stopped, or it consumes the queued jobs. In `beforeEach`, clean all tables, empty the `video-processing` queue and clear the throttler storage; in `afterEach`, restore all spies. Get an access token through the auth endpoints. Create videos with POST /videos and send parts through the URLs from `upload/part-urls`. For a 1-part video, a few bytes are enough. For a 2-part video, declare 67108865 bytes and send 5 MiB as part 1 (the minimum storage accepts for a part that is not the last) and a few bytes as part 2.

#### 1.1. completes-upload-and-queues-job

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-28T22:16:47Z

**Steps:**
  1. Send both parts of a 2-part video, then POST /videos/{publicId}/upload/complete with the two part numbers and ETags
    - expect: status 202
    - expect: the body has the video's `public_id` and `processing_status: "uploaded"`
  2. Read the video from the database, including `upload_id`
    - expect: `processing_status` is `uploaded` and `upload_id` is null
    - expect: `size_bytes` is the number of bytes sent, not the declared size
  3. Read the jobs in the `video-processing` queue
    - expect: exactly one job, named `process-video`, with data `{ videoId }` holding the video's internal `id`

#### 1.2. keeps-upload-open-after-invalid-parts

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-28T22:16:47Z

**Steps:**
  1. Send both parts of a 2-part video, then POST /videos/{publicId}/upload/complete with part 1 only
    - expect: status 422 with `error` `INVALID_UPLOAD_PARTS`
  2. POST /videos/{publicId}/upload/complete with both parts, but a wrong ETag for part 2
    - expect: status 422 with `error` `INVALID_UPLOAD_PARTS`
    - expect: the video is still `uploading` in the database, and the queue is empty
  3. POST /videos/{publicId}/upload/complete with both parts and the right ETags
    - expect: status 202 with `processing_status: "uploaded"`

#### 1.3. rejects-stored-object-above-limit

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-28T22:16:47Z

A real object above 10 GiB is not practical in a test, so only the size that storage reports is replaced. The object, its deletion and the database are real.

**Steps:**
  1. Send the part of a 1-part video. Spy on the head operation of `StorageService` so that it reports 10737418241 bytes
  2. POST /videos/{publicId}/upload/complete with the part
    - expect: status 413 with `error` `VIDEO_TOO_LARGE`
  3. Restore the spy, then look up the video's `source_key` in storage
    - expect: the object does not exist
  4. Read the video from the database
    - expect: `processing_status` is `failed` and `failure_code` is `VIDEO_TOO_LARGE`
    - expect: the queue is empty

#### 1.4. refuses-second-completion

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-28T22:16:47Z

**Steps:**
  1. Send the part of a 1-part video and POST /videos/{publicId}/upload/complete
    - expect: status 202
  2. Remove the queued job. Otherwise its fixed job ID would hide a second publish
  3. POST /videos/{publicId}/upload/complete again with the same body
    - expect: status 409 with `error` `UPLOAD_NOT_IN_PROGRESS`
    - expect: the queue is still empty

#### 1.5. succeeds-while-queue-is-unavailable

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-28T22:16:47Z

A test cannot stop the Redis container from inside `nestjs-api`. While Redis is down, `add` on the queue never settles, so the scenario reproduces that and lets the real 2s limit in `VideoJobsService` run.

**Steps:**
  1. Send the part of a 1-part video. Spy on `add` of the `video-processing` queue so that it returns a promise that never settles
  2. POST /videos/{publicId}/upload/complete with the part
    - expect: status 202 with `processing_status: "uploaded"`, in less than 5s
    - expect: `add` was called once
  3. Read the video from the database
    - expect: `processing_status` is `uploaded` and `failure_code` is null

#### 1.6. rejects-malformed-part-lists

**Covers AC:** #6
**Source:** auto
**Last sync:** 2026-12-28T22:16:47Z

**Steps:**
  1. Create a video, then POST /videos/{publicId}/upload/complete with `parts: []`
    - expect: status 400 with `error` `VALIDATION_ERROR`
  2. Repeat with two items that both have `part_number: 1` and a non-empty `etag`
    - expect: status 400 with `error` `VALIDATION_ERROR`
  3. Repeat with one item with `part_number: 1` and `etag: ""`
    - expect: status 400 with `error` `VALIDATION_ERROR`
  4. Read the video from the database
    - expect: `processing_status` is `uploading`
    - expect: the queue is empty

### 2. Access rules

**Setup:** same as group 1, plus a second confirmed user with their own access token.

#### 2.1. hides-videos-of-other-users

**Covers AC:** #7
**Source:** auto
**Last sync:** 2026-12-28T22:16:47Z

**Steps:**
  1. As the first user, send the part of a 1-part video. As the second user, POST /videos/{publicId}/upload/complete for it with the right part number and ETag
    - expect: status 404 with `error` `VIDEO_NOT_FOUND`
  2. As the second user, send the same body for an 11-character ID that does not exist
    - expect: status and body are equal to those of step 1
  3. Read the first user's video from the database
    - expect: `processing_status` is `uploading`
    - expect: the queue is empty

#### 2.2. requires-access-token

**Covers AC:** #8
**Source:** auto
**Last sync:** 2026-12-28T22:16:47Z

**Steps:**
  1. Send the part of a 1-part video, then POST /videos/{publicId}/upload/complete with the right part number and ETag and no `Authorization` header
    - expect: status 401
  2. Read the video from the database
    - expect: `processing_status` is `uploading`
    - expect: the queue is empty
