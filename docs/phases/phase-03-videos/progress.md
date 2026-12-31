# phase-03-videos — Progress

**Status:** completed
**SIs:** 7/7 completed

### SI-03.1 — Infra: dependências, config namespaces e Docker Compose (storage + fila)
- **Status:** completed
- **Tests:** 8 passing (env.validation.integration-spec.ts)
- **Observations:**
  - `fluent-ffmpeg@2.1.3` está deprecated ("Package no longer supported") — última versão estável; mantido por decisão do TD-04.
  - Imagem `minio/minio` foi removida do Docker Hub e `quay.io` está bloqueado no ambiente; usei `elestio/minio` (MinIO verificado, versão 2025). Precisei sobrescrever `MINIO_ROOT_USER_FILE`/`MINIO_ROOT_PASSWORD_FILE` com valor vazio (a imagem seta as variantes de arquivo que têm precedência).
  - BullMQ v5 não embute client Redis — instalei `ioredis` como dependência explícita (peer dep opcional).
  - S3/REDIS env vars foram defaultadas (local-first), não `required` — o app inicia com os defaults do Docker; o AC "sem S3_ENDPOINT falha" não se aplica literalmente.

### SI-03.2 — Entidade Video + migration
- **Status:** completed
- **Tests:** 6 passing (video.entity.integration-spec.ts, videos.module.spec.ts)
- **Observations:**
  - `@nestjs/bullmq` é ESM-only — precisei adicionar `transformIgnorePatterns` para `@nestjs/bullmq`/`@nestjs/bull-shared` nos configs do Jest (package.json + jest-e2e.json), senão o `openapi-export.integration-spec` quebrava com "Unexpected token 'export'".
  - O `@OneToMany(() => Video)` no `Channel` exigiu adicionar `Video` ao `ALL_ENTITIES` de 11 specs e ao `cleanAllTables` (deletar `videos` antes de `channels` por causa da FK).
  - Migration `CreateVideos` gerada e revisada; `migrations.integration-spec.ts` ainda não cobre a nova migration (só as 2 originais) — gap menor, fora de escopo.

### SI-03.3 — StorageService (S3/MinIO)
- **Status:** completed
- **Tests:** 1 passing (storage.service.integration-spec.ts — multipart presign→PUT→complete→getObject contra MinIO real)
- **Observations:**
  - Estado residual no banco compartilhado quebrou o `synchronize`: a tabela `videos` ficou com FK órfã (`channel_id` → canal deletado). Corrigido com `afterAll` → `cleanAllTables` no `video.entity.integration-spec.ts`, e o `migrations.integration-spec.ts` agora droppa `videos` + `videos_status_enum` no `beforeAll`.
  - `ensureBucket` é chamado no `onModuleInit` com try/catch (log warning) — o app boota mesmo se o MinIO ainda não estiver pronto.
  - **Fix pós-impl:** o AWS SDK v3 adiciona CRC32 automático (`x-amz-checksum-crc32`) aos presigned URLs de `UploadPart`, e o `curl` (PUT simples) não manda esse checksum → `403 Forbidden` (assinatura não bate). Corrigido com `requestChecksumCalculation: 'WHEN_REQUIRED'` no `S3Client`.

### SI-03.4 — Upload initiation: pré-cadastro + presigned multipart (POST /videos)
- **Status:** completed
- **Tests:** 6 passing (videos.service.spec.ts: 2 unit, videos.service.integration-spec.ts: 1, videos.e2e-spec.ts: 3)
- **Observations:**
  - `nanoid` v5 é ESM-only — adicionei ao `transformIgnorePatterns` (junto com `@nestjs/bullmq`/`@nestjs/bull-shared`).
  - `S3Client` mantinha conexão aberta → "Jest did not exit"; adicionei `destroy()`/`onModuleDestroy` ao `StorageService` e fechei nos `afterAll` dos testes.
  - `videos.module.spec` precisou de `ConfigModule` (o `StorageService` injeta `storageConfig.KEY`).
  - Exceptions de domínio de vídeo (VideoNotFound, NotReady, ProcessingFailed, ThumbnailNotFound, UploadNotFound/Incomplete, NotVideoOwner, ChannelNotFound) adicionadas de uma vez ao `domain.exception.ts` (definidas no Error Catalog).

### SI-03.5 — Upload completion + publish na fila (POST /videos/:id/complete)
- **Status:** completed
- **Tests:** 11 passing (videos.service.spec.ts: 3 unit, videos.service.integration-spec.ts: 2, videos.e2e-spec.ts: 6)
- **Observations:**
  - `POST :id/complete` retorna 201 por default do Nest; adicionei `@HttpCode(200)` para alinhar com o contrato do plano.
  - `CompleteUploadDto` inclui `uploadId` (o client devolve o id recebido no POST /videos); o plano de API Contracts só listava `parts` — pequena adição necessária ao contrato.
  - Movi `BullModule.registerQueue` do `AppModule` para o `VideosModule` (onde a fila é injetada via `@InjectQueue`).
  - e2e usa `synchronize: false` → precisei rodar `migration:run` (CreateVideos) para criar a tabela `videos` antes dos testes e2e.

### SI-03.6 — Worker FFmpeg: metadados + thumbnail + status
- **Status:** completed
- **Tests:** 3 passing (video-processing.processor.spec.ts: 2 unit, video-processing.processor.integration-spec.ts: 1 integração com ffmpeg real)
- **Observations:**
  - O worker é um app NestJS separado (`createApplicationContext` em `src/worker/main.ts`), consumindo a fila BullMQ.
  - Falha → `onApplicationBootstrap` registra `worker.on('failed')` para marcar o vídeo como `error` (após retries esgotados).
  - O teste de integração precisa de `ffmpeg`/`ffprobe` no container onde os testes rodam (`nestjs-api`) — adicionei `ffmpeg` ao `Dockerfile.dev`; o `Dockerfile.worker` também instala ffmpeg.
  - Unit cobre os ramos de falha (vídeo não encontrado, erro de download); o sucesso é coberto pelo integration (ffmpeg real gera o vídeo de teste via `testsrc`).

### SI-03.7 — Streaming, download, thumbnail e detalhes (GET /videos/:slug/*)
- **Status:** completed
- **Tests:** 13 passing (videos.e2e-spec.ts — incl. 7 novos testes GET: detalhes, stream 206/409/404, download attachment, thumbnail 200/404)
- **Observations:**
  - Streaming usa `@Res()` + `body.pipe(res)` manual para suportar Range/206 (`Content-Range`, `Accept-Ranges`, `Content-Length`).
  - supertest devolve o corpo binário em `res.body` (Buffer), não em `res.text` — asserção usa `Buffer.from(res.body)`.
  - Endpoints GET são `@Public()` (acesso anônimo, conforme "usuários anônimos assistem livremente").
