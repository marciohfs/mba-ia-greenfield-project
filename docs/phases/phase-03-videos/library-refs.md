---
libs:
  bullmq:
    version: "^5.x"
    context7_id: "/taskforcesh/bullmq"
    fetched_at: "2026-12-29T11:53:41-03:00"
  "@nestjs/bullmq":
    version: "^11.x"
    context7_id: "/nestjs/bull"
    fetched_at: "2026-12-29T11:53:41-03:00"
  "@aws-sdk/client-s3":
    version: "^3.x"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-12-29T11:53:41-03:00"
  "@aws-sdk/s3-request-presigner":
    version: "^3.x"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-12-29T11:53:41-03:00"
  fluent-ffmpeg:
    version: "^2.1.x"
    context7_id: "/fluent-ffmpeg/node-fluent-ffmpeg"
    fetched_at: "2026-12-29T11:53:41-03:00"
  nanoid:
    version: "^5.x"
    context7_id: "/ai/nanoid"
    fetched_at: "2026-12-29T11:53:41-03:00"
sources_mtime:
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-29T11:53:41-03:00"
---

# phase-03-videos — Library References

Docs destiladas das libs novas da fase, confirmadas via Context7. Versões marcadas com `^major` devem ser confirmadas no `npm install` real (nada está instalado ainda).

---

### bullmq

Fila de jobs em **Redis** (backend padrão; há também backend PostgreSQL, não usado aqui). Classe `Queue` (produz), `Worker` (consome), `QueueEvents` (eventos de conclusão/falha via pub/sub), `FlowProducer` (orquestração).

- **Adicionar job:** `queue.add(name, data, { attempts, backoff })` — `attempts` (retentativas), `backoff: { type: 'exponential', delay }`, `removeOnComplete`, `removeOnFail`.
- **Worker:** `new Worker(queueName, async (job) => {...}, { connection, concurrency })` — um handler por job; retornar resolve o job, lançar marca como falha (retentativa conforme `attempts`/`backoff`).
- **QueueEvents:** `queueEvents.on('completed' | 'failed', ({ jobId, returnvalue }) => ...)` — usado para a API atualizar o status do vídeo reativamente (TD-07).
- Conexão Redis via `connection: { host, port }` (host = serviço `redis` do compose).
- Para os dados do job do vídeo: payload tipado `{ videoId: string }`.

### @nestjs/bullmq

Integração NestJS do BullMQ (pacote `@nestjs/bullmq`). Registro do módulo e processadores via decorators.

- **Config:** `BullModule.forRoot({ connection: { host, port } })` (global) + `BullModule.registerQueue({ name: 'video-processing' })` no módulo que produz/consome.
- **Produzir (API):** injetar `@InjectQueue('video-processing') private readonly queue: Queue` e chamar `this.queue.add('process', { videoId }, { attempts, backoff })`.
- **Consumir (worker):** classe anotada `@Processor('video-processing')` estendendo `WorkerHost`, implementando `async process(job: Job): Promise<void>`.

```ts
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';

@Processor('video-processing')
export class VideoProcessingProcessor extends WorkerHost {
  async process(job: Job<{ videoId: string }>): Promise<void> {
    // baixar do storage, ffprobe, thumbnail, atualizar DB
  }
}
```

### @aws-sdk/client-s3

Cliente S3 compatível (S3 em prod, **MinIO local**). `S3Client` com endpoint customizado para MinIO:

```ts
new S3Client({
  endpoint: process.env.S3_ENDPOINT,      // http://minio:9000 no container
  region: process.env.S3_REGION,
  forcePathStyle: true,                    // necessário para MinIO
  credentials: { accessKeyId, secretAccessKey },
});
```

Operações relevantes (TD-02 multipart, TD-06 streaming):
- `PutObjectCommand` / `GetObjectCommand` / `DeleteObjectCommand`.
- Multipart: `CreateMultipartUploadCommand` → `UploadPartCommand` (por parte) → `CompleteMultipartUploadCommand` (com `Parts: [{ ETag, PartNumber }]`).
- `GetObjectCommand` retorna um `Body` (ReadableStream) — usado no proxy de streaming com `Range`.

### @aws-sdk/s3-request-presigner

Gera **URLs pré-assinadas** para operações S3 sem expor credenciais ao cliente (TD-02 — upload direto).

```ts
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { S3Client, GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';

const url = await getSignedUrl(client, new GetObjectCommand({ Bucket, Key }), { expiresIn: 3600 });
```

`expiresIn` default é 900s (15 min). Aplicável a `PutObjectCommand` (upload) e `UploadPartCommand` (multipart presignado).

### fluent-ffmpeg

Wrapper fluente sobre os binários `ffmpeg`/`ffprobe` (TD-04). O binário deve existir no container do worker (imagem com `ffmpeg` instalado, ou `ffmpeg-static`).

- **Metadados (duração, dimensões):** `ffmpeg.ffprobe(input, (err, metadata) => ...)` — `metadata.format.duration`, `metadata.streams` (video stream com `width`, `height`, `codec_name`).
- **Thumbnail:** `.screenshots({ timemarks: ['50%'] | ['00:00:01'], filename: 'thumbnail.jpg', folder })` (alias `thumbnail()`).

```ts
import ffmpeg from 'fluent-ffmpeg';

ffmpeg.ffprobe(path, (err, metadata) => {
  const duration = metadata.format.duration;      // segundos
  const video = metadata.streams.find(s => s.codec_type === 'video');
  // video.width, video.height
});

ffmpeg(path)
  .screenshots({ timemarks: ['00:00:01'], filename: 'thumbnail.jpg', folder: outDir })
  .on('end', () => { /* upload da thumbnail */ });
```

### nanoid

Gerador de IDs curtos, seguros e URL-friendly (TD-05 — slug único do vídeo). Alternativa menor ao UUID.

```ts
import { nanoid } from 'nanoid';
const slug = nanoid(11); // ex.: "dQw4w9WgXcQ"
```

Comprimento 11 (base62) dá espaço de colisão adequado nesta escala; combinar com `UNIQUE` na coluna `slug` e regenerar em colisão.
