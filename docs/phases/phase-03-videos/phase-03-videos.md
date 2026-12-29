---
kind: phase
name: phase-03-videos
test_specs_aware: true
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-29T11:50:08-03:00"
  docs/phases/phase-03-videos/library-refs.md: "2026-12-29T11:54:45-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-29T11:53:41-03:00"
---

# Phase 03 — Upload e Processamento de Vídeos

## Objective

Entregar o upload de vídeos de até 10GB sem impactar a API (upload direto ao object storage via multipart pré-assinado), o processamento assíncrono (fila BullMQ + worker FFmpeg que extrai duração/metadados e gera thumbnail), o pré-cadastro como rascunho, a URL única por vídeo, o streaming via Range e o download.

---

## Step Implementations

### SI-03.1 — Infra: dependências, config namespaces e Docker Compose (storage + fila)

**Description:** Instala as libs novas, cria os namespaces `storage` e `queue`, valida as novas env vars e sobe os serviços MinIO e Redis no compose — fundação de infraestrutura para o módulo de vídeos.

**Technical actions:**

1. Instalar deps de produção `bullmq`, `@nestjs/bullmq`, `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`, `fluent-ffmpeg`, `nanoid` (e dev `@types/fluent-ffmpeg`).
2. Criar `src/config/storage.config.ts` — `registerAs('storage', ...)` lendo `S3_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_BUCKET`, `S3_FORCE_PATH_STYLE` (per `phase-03-videos/TD-03`).
3. Criar `src/config/queue.config.ts` — `registerAs('queue', ...)` lendo `REDIS_HOST`, `REDIS_PORT` (per `phase-03-videos/TD-01`).
4. Atualizar `src/config/env.validation.ts` (Joi) com as novas vars; registrar `storageConfig`/`queueConfig` no `load` do `AppModule`.
5. Adicionar ao `compose.yaml` os serviços `minio` (`minio/minio`, bucket `streamtube` via entrypoint) e `redis` (`redis:7`); registrar `BullModule.forRoot({ connection: { host, port } })` + `BullModule.registerQueue({ name: 'video-processing' })` no `AppModule`.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `env.validation` | Integration: novas vars obrigatórias/opcionais/defaults | `src/config/env.validation.integration-spec.ts` |

**Dependencies:** none

**Acceptance criteria:**

- `docker compose up -d` sobe `minio` e `redis` saudáveis, junto de `db`, `mailpit` e `nestjs-api`.
- App inicia sem erro com as novas env vars presentes; sem `S3_ENDPOINT`/`REDIS_HOST` a validação Joi falha no bootstrap.

---

### SI-03.2 — Entidade Video + migration

**Description:** Cria a entidade `Video` ligada ao `Channel`, com o enum de status e os campos de storage/metadados/URL única, e gera a migration da tabela `videos`.

**Technical actions:**

1. Criar `src/videos/entities/video.entity.ts` — colunas conforme `### Data Model` (id uuid PK, `slug` unique, `title`, `status` enum, `channel_id` FK, `original_file_key`, `thumbnail_key`, `duration_seconds`, `width`, `height`, `file_size_bytes`, `mime_type`, `metadata` jsonb, `error_message`, `created_at`/`updated_at`) com `@ManyToOne(() => Channel)`.
2. Criar `src/videos/videos.module.ts` com `TypeOrmModule.forFeature([Video])` e export do `TypeOrmModule`.
3. Registrar `VideosModule` no `AppModule`.
4. Gerar migration `CreateVideos` via `npm run migration:generate` e revisar o SQL (enum `video_status_enum`, FK `channel_id`, unique `slug`).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `Video` | Integration: unique `slug`, FK channel, default `status = draft`, timestamps | `src/videos/entities/video.entity.integration-spec.ts` |
| `VideosModule` | Unit: compilação com `forFeature` | `src/videos/videos.module.spec.ts` |

**Dependencies:** SI-03.1

**Acceptance criteria:**

- `npm run migration:run` cria a tabela `videos` com o enum `video_status_enum`, a FK para `channels` e o índice único em `slug`.
- Inserir dois vídeos com o mesmo `slug` falha com violação de unique.
- Um vídeo recém-criado tem `status = draft` por padrão.

---

### SI-03.3 — StorageService (S3/MinIO)

**Description:** Cria o módulo de object storage com o `S3Client` apontando para MinIO (compatível com S3 em produção) e os métodos de multipart/leitura/exclusão usados pela API e pelo worker.

**Technical actions:**

1. Criar `src/storage/storage.module.ts` (provê `StorageService`, injeta `storageConfig.KEY`).
2. Criar `src/storage/storage.service.ts` — `S3Client` com `endpoint`, `region`, `forcePathStyle: true`, credenciais; métodos `createMultipartUpload`, `presignUploadPart`, `completeMultipartUpload`, `getObjectStream`, `deleteObject`, `ensureBucket` (per `phase-03-videos/TD-02`, `TD-03`).
3. Exportar `StorageModule` para uso por `VideosModule` e pelo worker.
4. Garantir o bucket `streamtube` criado (no bootstrap do serviço ou no entrypoint do MinIO).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `StorageService` | Integration: multipart create/presign/complete + getObjectStream contra MinIO real | `src/storage/storage.service.integration-spec.ts` |

**Dependencies:** SI-03.1

**Acceptance criteria:**

- `createMultipartUpload` retorna um `uploadId` válido e `presignUploadPart` gera URLs assinadas que aceitam `PUT` sem credenciais.
- Após `completeMultipartUpload` com os `Parts`, o objeto é legível via `getObjectStream`.

---

### SI-03.4 — Upload initiation: pré-cadastro + presigned multipart (POST /videos)

**Description:** Implementa o endpoint que pré-cadastra o vídeo como rascunho e devolve as URLs pré-assinadas do multipart — o arquivo nunca passa pela API.

**Technical actions:**

1. Criar `src/videos/dto/create-video.dto.ts` (`title` required, `fileName`, `mimeType`, `fileSize` int, `description` opcional) com `class-validator`.
2. Criar `src/videos/videos.service.ts` — `createDraft(user, dto)`: gera `slug` único via `nanoid(11)` com retry em colisão (per `phase-03-videos/TD-05`), salva `Video` com `status = draft` e `original_file_key = videos/{id}/original.<ext>`, chama `createMultipartUpload` + `presignUploadPart` para cada parte.
3. Criar `src/videos/videos.controller.ts` com `POST /videos` (guard JWT global; injeta usuário via `@CurrentUser()`).
4. Adicionar decorators OpenAPI (`@ApiOperation`, `@ApiResponse`, `@ApiBody`) conforme `openapi-docs-nestjs/TD-01`.
5. Registrar `VideosController`/`VideosService` no `VideosModule`.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService` | Unit: draft + slug collision (mock repo/storage) | `src/videos/videos.service.spec.ts` |
| `VideosService` | Integration: draft persistido + presign real | `src/videos/videos.service.integration-spec.ts` |
| `POST /videos` | E2E: 201 com upload info; 401 sem token; 400 body inválido | `test/videos.e2e-spec.ts` |

**Dependencies:** SI-03.2, SI-03.3

**Acceptance criteria:**

- `POST /videos` com payload válido retorna `201` com `{ id, slug, uploadId, parts: [{ partNumber, uploadUrl }] }`.
- O `Video` é persistido com `status = draft` e `original_file_key` preenchido.
- `POST /videos` sem token retorna `401`; com `title` ausente retorna `400` com `error: "VALIDATION_ERROR"`.

---

### SI-03.5 — Upload completion + publish na fila (POST /videos/:id/complete)

**Description:** Implementa o fechamento do multipart, a transição `draft → processing` e o enfileiramento do job de processamento.

**Technical actions:**

1. Adicionar `completeUpload(userId, videoId, parts)` ao `VideosService` — valida ownership, chama `completeMultipartUpload`, atualiza `status = processing`, publica o job `video.process`.
2. Criar `src/videos/dto/complete-upload.dto.ts` (`parts: [{ ETag, PartNumber }]`).
3. Adicionar `POST /videos/:id/complete` ao controller com check de ownership (canal dono).
4. Injetar `@InjectQueue('video-processing')` e publicar via `queue.add('process', { videoId }, { attempts: 5, backoff: { type: 'exponential', delay: 2000 } })` (per `phase-03-videos/TD-07`).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService` | Integration: complete multipart + status processing + job enfileirado | `src/videos/videos.service.integration-spec.ts` |
| `POST /videos/:id/complete` | E2E: 200 status processing; 403 não-dono; 404 upload inexistente | `test/videos.e2e-spec.ts` |

**Dependencies:** SI-03.4

**Acceptance criteria:**

- `POST /videos/:id/complete` com `parts` válidas retorna `200` com `status: "processing"` e o job `video.process` é enfileirado no Redis.
- Completar vídeo de outro canal retorna `403 NOT_VIDEO_OWNER`.
- `complete` sem todas as partes retorna `400 UPLOAD_INCOMPLETE`.

---

### SI-03.6 — Worker FFmpeg: metadados + thumbnail + status

**Description:** Cria o worker como app NestJS separado, com o `@Processor` que baixa o original, extrai duração/metadados via ffprobe, gera a thumbnail e atualiza o status `ready`/`error`.

**Technical actions:**

1. Criar entry point do worker (`src/worker/main.ts` + `src/worker/worker.module.ts`) que importa `ConfigModule`, `TypeOrmModule`, `BullModule`, `VideosModule` e `StorageModule`.
2. Criar `src/videos/video-processing.processor.ts` — `@Processor('video-processing')` estendendo `WorkerHost`: baixa o original para disco temporário, `ffprobe` (duração, width, height), `screenshots({ timemarks: ['00:00:01'] })` para thumbnail, faz upload do thumbnail, atualiza `Video` para `ready` com metadados (per `phase-03-videos/TD-04`).
3. Criar `Dockerfile.worker` com `ffmpeg` instalado (base `node:25-slim` + `apt install ffmpeg`) e serviço `video-worker` no `compose.yaml`.
4. Tratamento de falha: lançar no `process()` marca o job como falho → retry com backoff; após `attempts` esgotados, atualizar `status = error` + `error_message` e limpar artefatos parciais (per `phase-03-videos/TD-07`).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoProcessingProcessor` | Unit: branch de sucesso/falha (mock storage + fluent-ffmpeg) | `src/videos/video-processing.processor.spec.ts` |
| `VideoProcessingProcessor` | Integration: processa vídeo real no MinIO → metadados + thumbnail + status ready | `src/videos/video-processing.processor.integration-spec.ts` |

**Dependencies:** SI-03.2, SI-03.3

**Acceptance criteria:**

- Processar um job `video.process` gera a thumbnail no storage e atualiza o `Video` para `status = ready` com `duration_seconds`/`width`/`height`/`thumbnail_key` preenchidos.
- Uma falha no processamento (ex.: arquivo ausente) deixa o job em retry com backoff; após esgotar as tentativas, o `Video` vai para `status = error` com `error_message`.

---

### SI-03.7 — Streaming, download, thumbnail e detalhes (GET /videos/:slug/*)

**Description:** Implementa os endpoints públicos de leitura: detalhes do vídeo, streaming com suporte a Range (206), download com `Content-Disposition`, e thumbnail.

**Technical actions:**

1. Adicionar `getBySlug` ao `VideosService` (resolve o `slug` único).
2. Adicionar `GET /videos/:slug` — retorna detalhes públicos (id, slug, title, description, status, durationSeconds, width, height, createdAt).
3. Adicionar `GET /videos/:slug/stream` — faz proxy do `GetObject` com forward do header `Range` e resposta `206 Partial Content` (`Accept-Ranges: bytes`, `Content-Range`); guard de status `ready` (per `phase-03-videos/TD-06`).
4. Adicionar `GET /videos/:slug/download` — mesmo proxy com `Content-Disposition: attachment`; e `GET /videos/:slug/thumbnail` — proxy do `thumbnail_key`.
5. Adicionar decorators OpenAPI aos endpoints.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `GET /videos/:slug/stream` | E2E: 206 com Range; 200 sem Range; 409 não-ready; 404 inexistente | `test/videos.e2e-spec.ts` |
| `GET /videos/:slug/download` | E2E: 200 com Content-Disposition attachment | `test/videos.e2e-spec.ts` |
| `GET /videos/:slug/thumbnail` | E2E: 200 image/jpeg; 404 sem thumbnail | `test/videos.e2e-spec.ts` |

**Dependencies:** SI-03.2, SI-03.3

**Acceptance criteria:**

- `GET /videos/:slug/stream` com header `Range: bytes=0-1023` retorna `206` com `Content-Range` e apenas os bytes solicitados; sem `Range` retorna `200`.
- `GET /videos/:slug/stream` de um vídeo `processing`/`draft` retorna `409 VIDEO_NOT_READY`; de um `error` retorna `422 VIDEO_PROCESSING_FAILED`.
- `GET /videos/:slug/download` retorna `200` com `Content-Disposition: attachment`.
- `GET /videos/:slug` retorna os detalhes; `slug` inexistente retorna `404 VIDEO_NOT_FOUND`.

---

## Technical Specifications

### Data Model

#### Video

| Field | Type | Constraints |
|-------|------|-------------|
| id | uuid | PK, generated |
| slug | varchar(20) | unique, not null |
| title | varchar(255) | not null |
| description | text | nullable |
| status | enum `video_status_enum` (`draft`, `processing`, `ready`, `error`) | not null, default `draft` |
| channel_id | uuid | FK → channels, not null |
| original_file_key | varchar(512) | not null |
| thumbnail_key | varchar(512) | nullable |
| mime_type | varchar(128) | nullable |
| file_size_bytes | bigint | nullable |
| duration_seconds | integer | nullable |
| width | integer | nullable |
| height | integer | nullable |
| metadata | jsonb | nullable |
| error_message | text | nullable |
| created_at | timestamptz | default now() |
| updated_at | timestamptz | default now() |

**Relations:** `Video` belongs to `Channel` (many-to-one); `Channel` has many `Video`.
**Indexes:** unique on `slug`; index on `channel_id`; index on `status`.

### API Contracts

#### POST /videos (SI-03.4)

**Request headers:**
- Authorization: Bearer \<access token\>

**Request body:**
- title: string, required — non-empty
- fileName: string, required — nome original do arquivo
- mimeType: string, required — ex. `video/mp4`
- fileSize: integer, required — tamanho em bytes (até 10GB)
- description: string, optional

**Response 201:**
- id: string (uuid)
- slug: string
- uploadId: string
- parts: [{ partNumber: integer, uploadUrl: string }]

**Error responses:**
- 400 validation error: body inválido
- 401 unauthorized: sem token

---

#### POST /videos/:id/complete (SI-03.5)

**Request headers:**
- Authorization: Bearer \<access token\>

**Request body:**
- parts: [{ ETag: string, PartNumber: integer }], required

**Response 200:**
- id: string (uuid)
- status: "processing"

**Error responses:**
- 400 UPLOAD_INCOMPLETE: `parts` ausente ou incompleto
- 403 NOT_VIDEO_OWNER: usuário não é dono do canal do vídeo
- 404 UPLOAD_NOT_FOUND: vídeo/upload inexistente

---

#### GET /videos/:slug (SI-03.7)

**Response 200:**
- id: string (uuid)
- slug: string
- title: string
- description: string | null
- status: string
- durationSeconds: integer | null
- width: integer | null
- height: integer | null
- createdAt: string (ISO-8601)

**Error responses:**
- 404 VIDEO_NOT_FOUND: slug inexistente

---

#### GET /videos/:slug/stream (SI-03.7)

**Request headers:**
- Range: bytes=start-end, optional

**Response 200:** body binário, `Accept-Ranges: bytes`, `Content-Type` do vídeo.
**Response 206:** body parcial, `Content-Range: bytes start-end/total`.

**Error responses:**
- 404 VIDEO_NOT_FOUND: slug inexistente
- 409 VIDEO_NOT_READY: status não é `ready`
- 422 VIDEO_PROCESSING_FAILED: status `error`

---

#### GET /videos/:slug/download (SI-03.7)

**Response 200:** body binário, `Content-Disposition: attachment`.

**Error responses:**
- 404 VIDEO_NOT_FOUND, 409 VIDEO_NOT_READY, 422 VIDEO_PROCESSING_FAILED

---

#### GET /videos/:slug/thumbnail (SI-03.7)

**Response 200:** `image/jpeg`.
**Error responses:**
- 404 VIDEO_NOT_FOUND: slug inexistente
- 404 THUMBNAIL_NOT_FOUND: thumbnail ainda não gerada

---

### Authorization Matrix

| Endpoint | Anonymous | Authenticated | Owner |
|----------|-----------|---------------|-------|
| POST /videos | ✗ | ✓ | ✓ |
| POST /videos/:id/complete | ✗ | ✗ | ✓ |
| GET /videos/:slug | ✓ | ✓ | ✓ |
| GET /videos/:slug/stream | ✓ | ✓ | ✓ |
| GET /videos/:slug/download | ✓ | ✓ | ✓ |
| GET /videos/:slug/thumbnail | ✓ | ✓ | ✓ |

### Error Catalog

| errorCode | HTTP | Trigger |
|-----------|------|---------|
| VIDEO_NOT_FOUND | 404 | `slug`/`id` não localizado |
| VIDEO_NOT_READY | 409 | stream/download de vídeo com status ≠ `ready` |
| VIDEO_PROCESSING_FAILED | 422 | stream/download de vídeo em status `error` |
| THUMBNAIL_NOT_FOUND | 404 | thumbnail ainda não gerada |
| UPLOAD_NOT_FOUND | 404 | upload multipart inexistente |
| UPLOAD_INCOMPLETE | 400 | complete sem todas as partes |
| NOT_VIDEO_OWNER | 403 | usuário não é dono do canal do vídeo |

### Events/Messages

#### video.process

**Payload:**

```json
{ "videoId": "uuid" }
```

**Producer:** `VideosService` (per `phase-03-videos/TD-01`)
**Consumer:** `VideoProcessingProcessor` — worker (per `phase-03-videos/TD-01`)
**Trigger:** após `POST /videos/:id/complete` fechar o multipart e transicionar o vídeo para `processing`
**Delivery semantics:** at-least-once — BullMQ com `attempts: 5` + backoff exponencial; após esgotar, o worker marca `status = error` (per `phase-03-videos/TD-07`)

---

## Dependency Map

```
SI-03.1 (root — deps, config, compose, BullModule)
├── SI-03.2 — Video entity + migration (padrão de registro de módulo)
├── SI-03.3 — Storage service (depende do namespace storage de SI-03.1)
│   ├── SI-03.4 — Upload initiation (depende da entity + storage)
│   │   └── SI-03.5 — Upload completion + enqueue (depende do VideosService)
│   └── SI-03.7 — Streaming/download/thumbnail (depende da entity + storage)
└── SI-03.6 — Worker FFmpeg (depende da entity + storage + BullMQ)
```

---

## Deliverables

- [ ] SI-03.1 — Infra: dependências, config namespaces e Docker Compose (storage + fila)
- [ ] SI-03.2 — Entidade Video + migration
- [ ] SI-03.3 — StorageService (S3/MinIO)
- [ ] SI-03.4 — Upload initiation: pré-cadastro + presigned multipart (POST /videos)
- [ ] SI-03.5 — Upload completion + publish na fila (POST /videos/:id/complete)
- [ ] SI-03.6 — Worker FFmpeg: metadados + thumbnail + status
- [ ] SI-03.7 — Streaming, download, thumbnail e detalhes (GET /videos/:slug/*)

**Full test suites:**

- [ ] Backend tests pass (`docker compose exec nestjs-api npm test -- --runInBand`)
- [ ] E2E tests pass (`docker compose exec nestjs-api npm run test:e2e`)
- [ ] Type/compilation checks pass (`docker compose exec nestjs-api npx tsc --noEmit`)
- [ ] Lint passes (`docker compose exec nestjs-api npm run lint`)
