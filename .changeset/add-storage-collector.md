---
'@eleven-labs/nest-profiler-storage': minor
'@eleven-labs/nest-profiler': patch
---

Add `@eleven-labs/nest-profiler-storage`: `StorageCollectorModule` lists the object-storage calls a profiled request makes in a **Storage** panel, whatever the provider — operation, bucket, key, size, content type, metadata (redacted), duration and outcome, and optionally the text content written or read, capped, with binary content and streams listed by size only. Adapters for Google Cloud Storage (`/gcs`) and Amazon S3 or any S3-compatible API (`/s3`) patch the SDKs at bootstrap; any other client records through `StorageProfilerRecorder`. Calls carry the slow / N+1 / chatty / error tags and appear as `storage` spans in the trace. The core gives storage calls their chatty default and names a repeated storage call a repeated "operation" in the N+1 detail, and `nest add` wires the collector when it finds `@google-cloud/storage` or `@aws-sdk/client-s3`.
