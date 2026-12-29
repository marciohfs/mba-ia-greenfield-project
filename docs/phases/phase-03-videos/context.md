---
kind: phase
name: phase-03-videos
sources_mtime:
  docs/project-plan.md: "2026-12-28T15:05:53-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-29T11:39:53-03:00"
  docs/decisions/technical-decisions-openapi-docs-nestjs.md: "2026-12-28T15:05:53-03:00"
  docs/phases/phase-01-configuracao-base/context.md: "2026-12-28T15:05:53-03:00"
  docs/phases/phase-02-auth/context.md: "2026-12-28T15:05:53-03:00"
  docs/phases/phase-02-auth-frontend/context.md: "2026-12-28T15:05:53-03:00"
  .claude/skills/testing-guide-nestjs-project/SKILL.md: "2026-12-28T15:05:53-03:00"
  docs/phases/phase-03-videos/library-refs.md: "2026-12-29T11:54:45-03:00"
---

# phase-03-videos — Context

## Scope

**Phase name:** Fase 03 — Upload e Processamento de Vídeos

**Capabilities** (literal, `docs/project-plan.md`):

- Serviço de armazenamento de arquivos (vídeos e thumbnails)
- Serviço de processamento em segundo plano (filas)
- Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance
- Pré-cadastro automático do vídeo como rascunho ao iniciar o upload
- Processamento automático do vídeo após upload (extração de duração e metadados)
- Geração automática de thumbnail a partir de um frame do vídeo
- URL única por vídeo, sem conflito com outros vídeos
- Reprodução via streaming (sem necessidade de download completo)
- Download do vídeo pelo usuário

**Out of scope:** Interface de frontend (upload/player de vídeo) — esta fase é backend-only.

**Deliverables:** upload de até 10GB funcional, processamento automático do vídeo, streaming funcionando, URLs únicas geradas.

**Affected subprojects:** `nestjs-project/`

**Deferred subprojects:** `next-frontend/` — a UI de upload/reprodução de vídeo fica para uma fase futura; os contratos (TD-02 upload, TD-06 streaming) são definidos aqui como backend.

**Sequencing notes:** Depende de: Fase 01, Fase 02

**Neighbors (for boundary detection only):**

- **Phase 02:** Fluxo completo de criação de conta, confirmação por e-mail, login, logout e recuperação de senha.
- **Phase 04:** Edição das informações do vídeo, fluxo de rascunho e publicação, painel de administração do canal e página pública.

## Decisions Index

| Ref | Source | Scope | Topic | Status | Decision | Libraries |
|-----|--------|-------|-------|--------|----------|-----------|
| phase-03-videos/TD-01 | phase | Backend | Message Queue Technology | decided | A | — |
| phase-03-videos/TD-02 | phase | Backend | Large File Upload Strategy (up to 10GB) | decided | B | — |
| phase-03-videos/TD-03 | phase | Backend | Object Storage Layout (buckets and keys) | decided | A | — |
| phase-03-videos/TD-04 | phase | Backend | Video Processing & Thumbnail Generation (FFmpeg integration) | decided | A | — |
| phase-03-videos/TD-05 | phase | Backend | Unique Video URL | decided | A | — |
| phase-03-videos/TD-06 | phase | Backend | Streaming & Download Delivery | decided | A | — |
| phase-03-videos/TD-07 | phase | Backend | Video Status Lifecycle & Failure Handling | decided | A | — |

_Source files:_

- phase-03-videos — `docs/decisions/technical-decisions-phase-03-videos.md` (scope_type: phase, related_phases: [3])

## Capability Coverage

| Capability (from project-plan.md) | Covered by |
|-----------------------------------|------------|
| Serviço de armazenamento de arquivos (vídeos e thumbnails) | phase-03-videos/TD-03 |
| Serviço de processamento em segundo plano (filas) | phase-03-videos/TD-01 |
| Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance | phase-03-videos/TD-02 |
| Pré-cadastro automático do vídeo como rascunho ao iniciar o upload | phase-03-videos/TD-07 |
| Processamento automático do vídeo após upload (extração de duração e metadados) | phase-03-videos/TD-04 |
| Geração automática de thumbnail a partir de um frame do vídeo | phase-03-videos/TD-04 |
| URL única por vídeo, sem conflito com outros vídeos | phase-03-videos/TD-05 |
| Reprodução via streaming (sem necessidade de download completo) | phase-03-videos/TD-06 |
| Download do vídeo pelo usuário | phase-03-videos/TD-06 |

## Decisions Detail

### phase-03-videos/TD-01

**Recommendation:** BullMQ is the idiomatic NestJS queue, and its Redis backend is the mature, feature-complete default; Redis is a one-line compose addition and cleanly separates queue load from the OLTP database. Option B is a legitimate "no new service" alternative, trading a bit of maturity and DB isolation for zero new infrastructure.
**Libraries:** —

### phase-03-videos/TD-02

**Recommendation:** presigned multipart upload is the S3-native way to meet the 10GB requirement while keeping all bytes off the API, and per-part presigning gives resumability for free. Option A is an acceptable simplification only if the 10GB ceiling is relaxed to 5GB.
**Libraries:** —

### phase-03-videos/TD-03

**Recommendation:** a single bucket with key prefixes is sufficient for this phase's scale and keeps configuration minimal; the `{videoId}` prefix gives clean per-video grouping for future deletion/cleanup.
**Libraries:** —

### phase-03-videos/TD-04

**Recommendation:** fluent-ffmpeg's metadata and screenshot helpers map exactly to the phase's needs (duration + thumbnail) and keep the worker readable. The FFmpeg binary is provisioned in the worker's Docker image, or pinned via `ffmpeg-static`.
**Libraries:** —

### phase-03-videos/TD-05

**Recommendation:** a short random slug is shareable and collision-resistant; the unique constraint plus regeneration-on-collision is a trivial, well-understood pattern.
**Libraries:** —

### phase-03-videos/TD-06

**Recommendation:** a stable API-owned URL is the foundation the platform needs for the access-control and view-counting features already scoped to later phases, and Range forwarding is a standard, well-supported pattern.
**Libraries:** —

### phase-03-videos/TD-07

**Recommendation:** the processing step is long-running and network/DB-dependent, so bounded retries are the minimum for a robust pipeline; the `error` terminal state keeps failures observable instead of silently dropping uploads.
**Libraries:** —

## Inherited Decisions Detail

### phase-01-configuracao-base/TD-01

**Recommendation:** `@nestjs/config` — official, core-team-maintained, guaranteed NestJS 11 compatibility. The `registerAs()` factory solves the TypeORM CLI sharing problem (importable as a plain function and usable as a DI token).
**Libraries:** `@nestjs/config@^4.x`

### phase-01-configuracao-base/TD-02

**Recommendation:** Joi — first-class integration with `@nestjs/config` via `validationSchema`, handles string-to-number coercion natively; a different tool for env vs request validation is reasonable.
**Libraries:** `joi@^18.x`

### phase-01-configuracao-base/TD-03

**Recommendation:** namespaced `registerAs` configs — one file per domain in `src/config/`, typed injection via `ConfigType<typeof xxxConfig>`, and natural scalability as phases add auth/email/storage.
**Libraries:** —

### phase-01-configuracao-base/TD-04

**Recommendation:** shared `registerAs` factory — `data-source.ts` imports it, calls `dotenv.config()`, then calls the factory; zero duplication.
**Libraries:** `dotenv` (transitive via `@nestjs/config`)

### phase-02-auth/TD-01

**Recommendation:** Argon2id — OWASP-recommended for greenfield 2026; memory-hard against GPU/ASIC; native build is a one-time Docker cost.
**Libraries:** `argon2@^0.41.x`

### phase-02-auth/TD-02

**Recommendation:** custom guards with `@nestjs/jwt` only (no Passport) — fewer dependencies, full control; social login not on the roadmap.
**Libraries:** `@nestjs/jwt@^11.0.0`

### phase-02-auth/TD-03

**Recommendation:** refresh token rotation — strongest security with automatic theft detection; DB write overhead acceptable; no new infra (PostgreSQL already in stack).
**Libraries:** —

### phase-02-auth/TD-04

**Recommendation:** random opaque tokens in DB — revocable; the tokens table serves email confirmation and password reset, decoupled from JWT.
**Libraries:** —

### phase-02-auth/TD-05

**Recommendation:** `@nestjs-modules/mailer` — best NestJS integration; SMTP (matches architecture); Handlebars templates; works with Mailpit locally.
**Libraries:** `@nestjs-modules/mailer@^2.x`, `handlebars@^4.x`

### phase-02-auth/TD-06

**Recommendation:** `class-validator` + `class-transformer` — the documented NestJS approach; backend-only (no shared FE schemas), so Zod's single-source benefit is less impactful.
**Libraries:** `class-validator@^0.14.x`, `class-transformer@^0.5.x`

### phase-02-auth/TD-07

**Recommendation:** custom domain exception filter — machine-readable `{ statusCode, error, message }` with domain error codes; single-consumer, no RFC 9457 overhead.
**Libraries:** —

### phase-02-auth/TD-08

**Recommendation:** `@nestjs/throttler` — native NestJS integration, module-level `APP_GUARD` scoping; single-instance, in-memory storage sufficient.
**Libraries:** `@nestjs/throttler@^6.x`

### phase-02-auth/TD-09

**Recommendation:** JWT refresh token format — reuses access-token signing infra (`@nestjs/jwt`) for a single token format across the codebase.
**Libraries:** `@nestjs/jwt@^11.0.0`

### phase-02-auth/TD-10

**Recommendation:** strict `[a-z0-9_]` nickname allowlist with a `user_<random>` fallback — no extra deps, no hyphen edge cases.
**Libraries:** —

### openapi-docs-nestjs/TD-01

**Recommendation:** `@nestjs/swagger` with the CLI plugin (`classValidatorShim: true`) — preserves the `class-validator` stack; explicit `@ApiOperation`/`@ApiResponse`/`@ApiBody`/`@ApiParam` decorators for operation docs, typed responses and error contracts.
**Libraries:** `@nestjs/swagger`

### openapi-docs-nestjs/TD-02

**Recommendation:** both runtime Swagger UI and a static `openapi.json` export — UI for dev/QA, committed artifact for future FE codegen; drift detectable via PR diff.
**Libraries:** —

### openapi-docs-nestjs/TD-03

**Recommendation:** Swagger UI only in dev/staging (disabled in production via env flag); the committed `openapi.json` remains the consultable contract outside the UI.
**Libraries:** —

## Inherited Conventions

- Backend config uses `@nestjs/config` with namespaced `registerAs(name, () => ({...}))` factories — one file per domain in `src/config/`. _(from phase 01)_
- Env variables are validated by a Joi schema in `src/config/env.validation.ts`, passed to `ConfigModule.forRoot({ validationSchema })`. _(from phase 01)_
- Config is injected via `ConfigType<typeof xxxConfig>` + `@Inject(xxxConfig.KEY)`; the factory is importable as a plain function for `data-source.ts`. _(from phase 01)_
- `data-source.ts` loads `.env` via `import 'dotenv/config'`, then imports and calls `databaseConfig` as a plain function. _(from phase 01)_
- DB connection params come from a single `databaseConfig` factory — never duplicated between `AppModule` and `data-source.ts`. _(from phase 01)_
- `TypeOrmModule.forRootAsync` (not `forRoot`) with `imports: [ConfigModule]`, `inject: [databaseConfig.KEY]`, `useFactory`. _(from phase 01)_

## Inherited Deferred Capabilities

| Capability | Status | Origin phase | Rationale |
|-----------|--------|--------------|-----------|
| "Telas de frontend" | deferred | phase-01-configuracao-base | `next-frontend/` não inicializado nesta fase; UI começa em fase posterior. |
| "Telas de cadastro, login, confirmação de conta e recuperação de senha" | deferred | phase-02-auth | `next-frontend/` não inicializado nesta fase. |
| "Confirmação de conta via e-mail (tela)" | deferred | phase-02-auth-frontend | tela de confirmação adiada; fluxo BE já coberto em phase-02-auth. |
| "Logout (UI)" | deferred | phase-02-auth-frontend | botão de logout vive no chrome autenticado (fase 04); POST `/api/auth/logout` já implementado. |
| "Recuperação de senha (tela de destino)" | deferred | phase-02-auth-frontend | tela de destino ausente do Figma; link permanece 404 até fase posterior. |

## Non-UI / Deferred Capabilities

| Capability | Status | Rationale | TD refs |
|-----------|--------|-----------|---------|

_None._

## Testing Requirements

### nestjs-project

| Artifact type | Required layers |
|---------------|-----------------|
| Entity (`*.entity.ts`) | Integration: constraints, defaults, `select: false` |
| Service (branching + DB) | Unit (mock repo) + Integration (DB contract) |
| Service (DB only, no branching) | Integration (DB contract) |
| Service (configured lib: JWT, BullMQ, S3) | Unit with real lib + test config |
| Service (side-effect dep: storage, queue) | Integration with real capture service / local adapter |
| Module (configured imports) | Unit (compilation) |
| Controller | E2E only (no unit tests) |
| DTO | E2E: one validation wiring test per endpoint |
| Guard | E2E (+ Unit if complex internal logic) |
| Exception Filter | Unit + E2E |

_Deferred subproject `next-frontend/` — testing requirements serão definidas quando o guia de teste do frontend for aplicado a uma fase com UI._
