import type { StorageProfilerRecorder } from './storage-profiler-recorder.service.js';

/**
 * Pluggable storage-client integration. Implement it to teach the profiler how to capture the
 * calls of a given client — Google Cloud Storage and Amazon S3 ship built in, Azure Blob, MinIO or
 * a local-disk adapter are added the same way — then register it via
 * `StorageCollectorModule.forRoot({ instrumentations: [MyInstrumentation] })`.
 *
 * Implementations are NestJS providers, so they may inject `ModuleRef`, config, etc. through their
 * constructor.
 */
export interface StorageInstrumentation {
  /**
   * Install hooks on the client. Called once at application bootstrap. Wrap each call in
   * {@link StorageProfilerRecorder.track} — it times the call, records its outcome and ignores
   * the calls a recorded call makes internally. May be async.
   */
  install(recorder: StorageProfilerRecorder): void | Promise<void>;
}
