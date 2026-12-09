# @eleven-labs/nest-profiler-storage

<p align="center">
  <a href="https://eleven-labs.com">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/eleven-labs/nest-profiler/main/assets/eleven-labs-white.svg">
      <img alt="Powered &amp; maintained by Eleven Labs" src="https://raw.githubusercontent.com/eleven-labs/nest-profiler/main/assets/eleven-labs-dark.svg" width="180">
    </picture>
  </a>
</p>

<p align="center"><em>Powered &amp; maintained by <a href="https://eleven-labs.com">Eleven Labs</a></em></p>

<p align="center">
  <a href="https://github.com/eleven-labs/nest-profiler/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/eleven-labs/nest-profiler/actions/workflows/ci.yml/badge.svg" /></a>
  <a href="https://github.com/eleven-labs/nest-profiler/actions/workflows/quality.yml"><img alt="Quality" src="https://github.com/eleven-labs/nest-profiler/actions/workflows/quality.yml/badge.svg" /></a>
  <a href="https://codecov.io/gh/eleven-labs/nest-profiler/flags"><img alt="Coverage" src="https://codecov.io/gh/eleven-labs/nest-profiler/branch/main/graph/badge.svg?flag=nest-profiler-storage" /></a>
  <a href="https://nest-profiler.eleven-labs.com/docs/packages/nest-profiler-storage"><img alt="Documentation" src="https://img.shields.io/badge/docs-nest--profiler.eleven--labs.com-e5225a" /></a>
  <img alt="Node &gt;= 22" src="https://img.shields.io/badge/node-%3E%3D22-3c873a" />
  <img alt="Built with NestJS" src="https://img.shields.io/badge/built%20with-NestJS-ea2845" />
  <img alt="TypeScript strict" src="https://img.shields.io/badge/TypeScript-strict-3178c6?logo=typescript&logoColor=white" />
  <img alt="Code style: Prettier" src="https://img.shields.io/badge/code_style-prettier-ff69b4?logo=prettier&logoColor=white" />
</p>

`@eleven-labs/nest-profiler-storage` brings object storage into the profiler, whatever the provider: `StorageCollectorModule` lists every call a profiled request makes to Google Cloud Storage, Amazon S3 (or any S3-compatible API) or a storage client of your own in a **Storage** panel — operation, bucket, key, size, content type, metadata, duration and outcome, and optionally the content written or read.

## Installation

```bash
pnpm add -D @eleven-labs/nest-profiler-storage
```

**Peer dependencies:** `nestjs-cls`, already installed with the core, and the storage SDK you already use — `@google-cloud/storage` 7 for the GCS adapter, `@aws-sdk/client-s3` 3 for the S3 adapter. Both SDKs are optional peers: install only the one your application talks to.

## Profiling storage calls — `StorageCollectorModule`

Register it in the dev-only profiling bundle with the instrumentation of each SDK your application uses. Every adapter lives on its own subpath, so importing one never loads the other SDK:

```ts title="profiling/profiling.module.ts"
import { Module } from '@nestjs/common';
import { ProfilerModule } from '@eleven-labs/nest-profiler';
import { StorageCollectorModule } from '@eleven-labs/nest-profiler-storage';
import { GcsInstrumentation } from '@eleven-labs/nest-profiler-storage/gcs';
import { S3Instrumentation } from '@eleven-labs/nest-profiler-storage/s3';

@Module({
  imports: [
    ProfilerModule.forRoot({ isGlobal: true }),
    StorageCollectorModule.forRoot({ instrumentations: [GcsInstrumentation, S3Instrumentation] }),
  ],
})
export class ProfilingModule {}
```

> `ProfilingModule` is the dev-only bundle loaded by `main-dev.ts` — see [Enabling and disabling the profiler](https://nest-profiler.eleven-labs.com/docs/packages/nest-profiler/configuration#recommended-install-it-as-a-dev-dependency). If the profiler is installed as a production dependency behind the [runtime gate](https://nest-profiler.eleven-labs.com/docs/packages/nest-profiler/configuration#when-production-code-calls-the-profiler-conditionalmodule), wrap the same call in `ConditionalModule.registerWhen(..., isProfilerEnabled)`.

Your code needs no changes: the adapters patch the SDK's prototypes, so every `Storage`, `Bucket`, `File` and `S3Client` the application creates is covered, with a promise or a callback.

### Configuration

```ts
StorageCollectorModule.forRoot({
  instrumentations: [GcsInstrumentation], // the adapters to install — none by default
  captureMetadata: true, // default — object metadata (secret-looking keys masked)
  captureContent: false, // default — keep the text content written or read
  maxContentLength: 4096, // default — characters of content kept, 0 keeps it all
  slowThreshold: 300, // default — a call at or above this duration is tagged `slow`
  nPlusOneThreshold: 2, // default — the same operation on the same object repeated this many times is tagged N+1
  chattyThreshold: 20, // default — a request making this many storage calls is tagged `chatty`
  // What counts as a failed call. The default is "the call threw".
  error: { classify: (entry) => (entry.operation === 'exists' ? false : undefined) },
});
```

Use `forRootAsync` to resolve any of these from `ConfigService`. Behind the runtime gate, wrap it in the same `ConditionalModule.registerWhen(..., isProfilerEnabled)` to keep the panel out of production.

#### Content

`captureContent` is off by default: objects can be large and carry personal data. Turned on, it keeps the content of a write and of a download, under these rules:

- **Text** — a string, or bytes that decode as strict UTF-8 (JSON, XML, CSV, HTML, SVG…), capped at `maxContentLength` characters. Only the bytes needed for the cap are decoded, so a 50 MB download costs the same as a 4 KB one. The panel says when the content was cut.
- **Binary** — a content type such as `image/*`, `audio/*`, `video/*`, `font/*`, `application/pdf`, `application/zip`, `application/gzip`, `application/octet-stream` or `application/vnd.*`, or bytes that are not valid UTF-8: listed with their size, never stored.
- **Streams** — a `Readable` uploaded, or the body of an S3 `GetObject` (which the application reads, not the profiler): listed as streamed, never read.

`maxContentLength: 0` keeps the whole content in the profile: mind its size.

### What it collects

One entry per call, listed in the **Storage** panel:

| Field         | Description                                                                                          |
| ------------- | ---------------------------------------------------------------------------------------------------- |
| `provider`    | The client: `gcs`, `s3`, or whatever a custom instrumentation names                                  |
| `operation`   | `read`, `write`, `delete`, `exists`, `metadata`, `list`, `copy`, `move` — or a provider-specific one |
| `method`      | The client method called (`File.save`, `GetObjectCommand`…)                                          |
| `bucket`      | Bucket (or container) of the object                                                                  |
| `key`         | Object key — or the prefix of a `list` / bulk `delete`                                               |
| `destination` | Target of a `copy` / `move`                                                                          |
| `size`        | Bytes written or read                                                                                |
| `count`       | Objects listed or deleted                                                                            |
| `found`       | Answer of an `exists` call                                                                           |
| `contentType` | Content type of the object                                                                           |
| `metadata`    | Object metadata, redacted (when `captureMetadata`)                                                   |
| `content`     | Text content, capped — or why it was omitted (`binary`, `stream`) (when `captureContent`)            |
| `duration`    | Time until the call settled                                                                          |
| `error`       | The message the call failed with, when it failed                                                     |

Entries are tagged by the core rule engine: `slow`, `n-plus-one`, `chatty` and `error`, and each call is drawn as a `storage` span in the request trace.

### Supported calls

| Adapter              | Calls                                                                                                                                                                            |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GcsInstrumentation` | `File.save`, `download`, `delete`, `exists`, `getMetadata`, `copy`, `move`, `rename`; `Bucket.upload`, `getFiles`, `deleteFiles`                                                 |
| `S3Instrumentation`  | `S3Client.send` with `PutObject`, `GetObject`, `HeadObject`, `DeleteObject(s)`, `ListObjects(V2)`, `CopyObject`, `UploadPart` — any other command is recorded under its own name |

`createReadStream` / `createWriteStream` are not recorded: a stream has no single moment where the call is over.

### How it works

Each adapter patches its SDK once, at application bootstrap, and records a call only while a profile is active — reading the profile from the profiler's CLS context when the call is **issued**, so a call outside a profiled request (at bootstrap, from a cron job) is left exactly as the application made it. Only the call the application made is recorded: the client's own calls behind it (`exists` reading metadata, `move` copying then deleting) are its implementation, not extra calls.

### Another provider

Any other storage client records through `StorageProfilerRecorder`, exported by the module: wrap a call in `track()` to time it and record its outcome, or call `capture()` for a call that already happened. Wrap it in a `StorageInstrumentation` to install it with the others:

```ts
import { Injectable } from '@nestjs/common';
import { BlockBlobClient } from '@azure/storage-blob';
import type {
  StorageInstrumentation,
  StorageProfilerRecorder,
} from '@eleven-labs/nest-profiler-storage';

@Injectable()
export class AzureBlobInstrumentation implements StorageInstrumentation {
  install(recorder: StorageProfilerRecorder): void {
    const upload = BlockBlobClient.prototype.upload;
    BlockBlobClient.prototype.upload = function (this: BlockBlobClient, body, length, options) {
      return recorder.track(
        {
          provider: 'azure',
          operation: 'write',
          method: 'upload',
          bucket: this.containerName,
          key: this.name,
          size: length,
        },
        () => upload.call(this, body, length, options),
      );
    };
  }
}
```
