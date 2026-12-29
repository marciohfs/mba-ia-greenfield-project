---
scope_type: phase
related_phases: [3]
status: decided
date: 2026-12-29
scope_description: "Backend for video upload and processing: message queue, large-file upload strategy, object storage layout, FFmpeg-based processing/thumbnail, unique video URL, streaming/download delivery, and the video status lifecycle."
---

# Technical Decisions — Phase 03: Upload e Processamento de Vídeos

_Subprojects in scope:_

- `nestjs-project/` — backend that delivers the video module (upload pre-registration, processing worker, storage integration, streaming/download endpoints, status lifecycle) plus the new infrastructure (object storage, queue, worker) in `compose.yaml`.
- `next-frontend/` — Frontend deferred: the video upload/player interface is explicitly out of scope for this phase. The upload protocol (TD-02) and streaming delivery (TD-06) are defined here as backend contracts that a future frontend phase will consume. No open decision in this document.

---

## TD-01: Message Queue Technology

**Scope:** Backend

**Capability:** Serviço de processamento em segundo plano (filas)

**Context:** The architecture diagram leaves the queue as "TBD" — this is the main open stack decision of the phase. The queue delivers video-processing jobs from the API to the FFmpeg worker, and its retry/backoff semantics directly shape TD-07 (failure handling). The project currently runs only PostgreSQL (no Redis, no broker) in `compose.yaml`, so a new service is likely required.

**Options:**

### Option A: BullMQ + Redis
- The de-facto NestJS queue library (`@nestjs/bullmq` / `@nestjs/bull`), backed by Redis (the mature, default BullMQ backend). `Queue`, `Worker`, `QueueEvents` API with retries, delayed jobs, priorities, rate limiting, deduplication, and job events out of the box.
- **Pros:** First-class NestJS integration; Redis backend is battle-tested and has full feature parity; trivial compose addition (`redis:7`); pub/sub makes job events efficient.
- **Cons:** Adds a Redis service to the stack (one more container to run/maintain).

### Option B: BullMQ + PostgreSQL
- BullMQ ships a PostgreSQL backend (13+) that runs the same `Queue`/`Worker`/`QueueEvents` API on the existing database via `createPostgresBackend`.
- **Pros:** Reuses the existing PostgreSQL — no new infrastructure service.
- **Cons:** Newer backend, less battle-tested than Redis; couples queue load (polling, job state churn) to the primary OLTP database (`max_connections` is the binding constraint); loses Redis's pub/sub efficiency for job events.

### Option C: RabbitMQ (AMQP)
- A dedicated broker with a built-in NestJS transport (`@nestjs/microservices`) or `@golevelup/nestjs-rabbitmq`. Exchange/routing-based semantics.
- **Pros:** Mature, robust broker; good for complex routing topologies.
- **Cons:** Adds and operates a full broker; AMQP semantics (exchanges/bindings/queues) are heavier than needed for a single produce/consume pipeline; less ergonomic than BullMQ's `addJob`/`process` model.

### Option D: Amazon SQS
- AWS-managed queue, no broker to run; consumed via `@aws-sdk/client-sqs`.
- **Pros:** Zero operational overhead in production; AWS-native.
- **Cons:** Local development requires ElasticMQ/LocalStack (an extra moving part against the project's local-first Docker model); AWS vendor lock-in; FIFO/visibility-timeout semantics differ from BullMQ's job model.

**Recommendation:** **Option A (BullMQ + Redis)** — BullMQ is the idiomatic NestJS queue, and its Redis backend is the mature, feature-complete default; Redis is a one-line compose addition and cleanly separates queue load from the OLTP database. Option B is a legitimate "no new service" alternative, trading a bit of maturity and DB isolation for zero new infrastructure — worth considering if minimizing the compose footprint is a priority.

**Decision:** A (BullMQ + Redis)
**Libraries:** bullmq, @nestjs/bullmq

---

## TD-02: Large File Upload Strategy (up to 10GB)

**Scope:** Backend

**Capability:** Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance

**Context:** A 10GB file must not pass through the NestJS API (it would block the event loop and exhaust memory/disk). Upload must bypass the API and go directly to object storage (S3/MinIO, already decided). S3's single-PUT limit is 5GB, so files above that require multipart. The resulting contract — the API issuing presigned URLs and a future frontend uploading directly — is the cross-layer handshake for upload (frontend consumption deferred).

**Options:**

### Option A: Single presigned PUT
- The API issues one short-lived presigned `PutObject` URL; the client uploads the whole file directly to storage in a single request.
- **Pros:** Simplest contract; zero bytes through the API.
- **Cons:** Capped at 5GB per object (below the 10GB requirement); no resumability — a dropped connection restarts the whole upload.

### Option B: Presigned multipart upload
- The API orchestrates the S3 multipart lifecycle (`CreateMultipartUpload` → presign each `UploadPart` → `CompleteMultipartUpload`); the client uploads parts in parallel directly to storage and tells the API to complete.
- **Pros:** Handles 10GB+ (up to 5TB); resumable per part; parallelizable; zero bytes through the API.
- **Cons:** More API surface (init/presign-parts/complete endpoints) and a more complex client handshake than a single PUT.

### Option C: tus resumable upload protocol
- A dedicated resumable-upload protocol (`tus-js-client` + a tus server) that streams to a backend which then stores the object.
- **Pros:** Best-in-class resume/retry UX for flaky connections; single well-defined protocol.
- **Cons:** Requires running a tus server (or backing it with S3 multipart anyway); an extra dependency and runtime component not natively supported by MinIO.

**Recommendation:** **Option B (presigned multipart upload)** — it is the S3-native way to meet the 10GB requirement while keeping all bytes off the API, and per-part presigning gives resumability for free. Option A is an acceptable simplification only if the 10GB ceiling is relaxed to 5GB.

**Decision:** B (Presigned multipart upload)
**Libraries:** @aws-sdk/client-s3, @aws-sdk/s3-request-presigner

---

## TD-03: Object Storage Layout (buckets and keys)

**Scope:** Backend

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** Storage is S3-compatible (MinIO locally, S3 in production). This decision fixes how objects are organized — bucket(s) and key naming — which drives the entity's storage-key fields, cleanup, and future lifecycle (phase 04 deletion/retention).

**Options:**

### Option A: Single bucket + key prefixes
- One bucket (e.g., `streamtube`) with prefixed keys: `videos/{videoId}/original.mp4` and `videos/{videoId}/thumbnail.jpg`.
- **Pros:** One bucket to configure and clean; prefixes provide logical separation; simplest policy surface.
- **Cons:** Coarser access-control granularity than separate buckets.

### Option B: Separate buckets per object class
- Distinct buckets for videos and thumbnails (e.g., `streamtube-videos`, `streamtube-thumbnails`).
- **Pros:** Independent retention/policies per class (e.g., thumbnails with different lifecycle rules).
- **Cons:** More buckets to create/configure; no practical benefit at this scale.

**Recommendation:** **Option A (single bucket + key prefixes)** — sufficient for this phase's scale and keeps configuration minimal; the `{videoId}` prefix gives clean per-video grouping for future deletion/cleanup.

**Decision:** A (Single bucket + key prefixes)

---

## TD-04: Video Processing & Thumbnail Generation (FFmpeg integration)

**Scope:** Backend

**Capability:** Transversal — covers: Processamento automático do vídeo após upload (extração de duração e metadados); Geração automática de thumbnail a partir de um frame do vídeo

**Context:** The worker must extract duration/metadata (ffprobe) and generate a thumbnail (ffmpeg) after upload. The architecture already pins FFmpeg; this decision is about how the worker invokes it and how the binary is provisioned in the worker container.

**Options:**

### Option A: fluent-ffmpeg wrapper
- A chainable Node.js API over the `ffmpeg`/`ffprobe` binaries: `ffprobe()` for metadata (duration, width, height), `screenshots()`/`thumbnail()` for frame extraction.
- **Pros:** Readable, declarative code; built-in ffprobe parsing and screenshot helpers; widely used.
- **Cons:** An abstraction over the CLI (slightly less control); project maintenance has slowed.

### Option B: Raw `child_process` (spawn ffmpeg/ffprobe)
- Invoke the binaries directly with hand-built argument arrays and parse stdout/stderr.
- **Pros:** Full control; no dependency; no abstraction drift.
- **Cons:** More boilerplate for argument construction and output parsing; reinvents what fluent-ffmpeg provides.

**Recommendation:** **Option A (fluent-ffmpeg)** — the metadata and screenshot helpers map exactly to the phase's needs (duration + thumbnail) and keep the worker readable. The FFmpeg binary is provisioned in the worker's Docker image (e.g., `apt install ffmpeg`), or pinned via `ffmpeg-static` if a fixed version is required.

**Decision:** A (fluent-ffmpeg wrapper)
**Libraries:** fluent-ffmpeg

---

## TD-05: Unique Video URL

**Scope:** Backend

**Capability:** URL única por vídeo, sem conflito com outros vídeos

**Context:** Each video needs a short, unique, collision-free public identifier (the YouTube-style short ID) that becomes the stable public URL. It must be unique in the database and never collide across videos.

**Options:**

### Option A: Short random slug (nanoid / base62)
- Generate a short (e.g., 11-character) URL-safe random ID, stored in a `slug` column with a unique constraint; regenerate on a (rare) collision.
- **Pros:** Short and URL-friendly; collision-resistant at this scale; matches user expectations for shareable links.
- **Cons:** Requires a unique constraint + collision-retry; reveals no ordering information.

### Option B: UUID v4
- Use the existing `uuid` default for the public identifier.
- **Pros:** Guaranteed unique; no collision handling; already the PK type.
- **Cons:** Long and ugly (36 chars) for a public URL; poor UX for shareable links.

### Option C: Content hash
- Derive the identifier from the file content (e.g., SHA-256 truncated).
- **Pros:** Deterministic; deduplicates identical uploads.
- **Cons:** Changes if the file changes; long unless truncated (which reintroduces collision risk); exposes hashing semantics.

**Recommendation:** **Option A (short random slug)** — short, shareable, and collision-resistant; the unique constraint plus regeneration-on-collision is a trivial, well-understood pattern.

**Decision:** A (Short random slug)
**Libraries:** nanoid

---

## TD-06: Streaming & Download Delivery

**Scope:** Backend

**Capability:** Transversal — covers: Reprodução via streaming (sem necessidade de download completo); Download do vídeo pelo usuário

**Context:** Videos must stream progressively (HTTP Range requests → `206 Partial Content`) and be downloadable. The stable unique URL (TD-05) must resolve to the video bytes. The decision is whether the API proxies the stream or hands the client directly to storage.

**Options:**

### Option A: API proxy with Range support
- The API exposes `GET /videos/:id/stream` (and a download variant) that forwards `Range` requests to storage and relays `206 Partial Content` (with `Content-Range`); the unique URL stays stable and under API control.
- **Pros:** Unified, stable URL; enables access control (unlisted/private in phase 04) and view counting without exposing storage; consistent download semantics.
- **Cons:** Streams bytes through the API (adds proxy load; must forward Range headers correctly).

### Option B: Presigned GET redirect
- The API resolves the video and issues a short-lived presigned `GetObject` URL; the client streams directly from storage.
- **Pros:** Offloads all bandwidth to storage/CDN; simplest proxy-free path.
- **Cons:** The public URL becomes a redirect that must be re-signed on every view; harder to add access control and view counting; exposes the storage endpoint.

**Recommendation:** **Option A (API proxy with Range support)** — a stable API-owned URL is the foundation the platform needs for the access-control and view-counting features already scoped to later phases, and Range forwarding is a standard, well-supported pattern. Option B is simpler to operate but forecloses those future features.

**Decision:** A (API proxy with Range support)

---

## TD-07: Video Status Lifecycle & Failure Handling

**Scope:** Backend

**Capability:** Pré-cadastro automático do vídeo como rascunho ao iniciar o upload

**Context:** A video is pre-registered as a draft when the upload starts, then advances through processing to a terminal state. The status is persisted in the `videos` table and drives what the worker and API expose. The failure path (a crashed/retried processing job) must be defined explicitly.

**Options:**

### Option A: Status enum + queue retry with backoff, terminal error state
- Status enum: `draft → processing → ready | error`. The worker updates status on each transition. Processing failures retry via the queue (TD-01) with exponential backoff and a bounded attempt count; after the final failure the video lands in `error` and partial artifacts are cleaned up.
- **Pros:** Transient failures (network glitch, DB blip) self-heal via retry; the terminal `error` state is observable and recoverable; no lost uploads.
- **Cons:** Requires configuring retry/backoff and an error-recovery path.

### Option B: Status enum + fail-fast (no retry)
- `draft → processing → ready | error` with a single processing attempt.
- **Pros:** Simplest semantics.
- **Cons:** Any transient failure during processing permanently fails the upload — poor for a 10GB pipeline where processing is long-running and prone to intermittent errors.

**Recommendation:** **Option A (retry with backoff + terminal error state)** — the processing step is long-running and network/DB-dependent, so bounded retries are the minimum for a robust pipeline; the `error` terminal state keeps failures observable instead of silently dropping uploads.

**Decision:** A (Retry + backoff + terminal error)

---

## Decisions Summary

| ID | Scope | Decision | Recommendation | Choice |
|----|-------|----------|---------------|--------|
| TD-01 | Backend | Message Queue Technology | BullMQ + Redis | A |
| TD-02 | Backend | Large File Upload Strategy (10GB) | Presigned multipart upload | B |
| TD-03 | Backend | Object Storage Layout | Single bucket + key prefixes | A |
| TD-04 | Backend | Video Processing & Thumbnail (FFmpeg) | fluent-ffmpeg wrapper | A |
| TD-05 | Backend | Unique Video URL | Short random slug (nanoid) | A |
| TD-06 | Backend | Streaming & Download Delivery | API proxy with Range support | A |
| TD-07 | Backend | Status Lifecycle & Failure Handling | Retry + backoff + terminal error | A |
