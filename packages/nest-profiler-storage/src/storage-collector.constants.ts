import { ConfigurableModuleBuilder } from '@nestjs/common';
import type { ConfigurableModuleAsyncOptions, Type } from '@nestjs/common';
import type {
  CollectorModuleOptions,
  EntryErrorOptions,
  TagSeverityOptions,
} from '@eleven-labs/nest-profiler';
import type { StorageInstrumentation } from './storage-instrumentation.interface.js';

/** What the recorder keeps of a call, shared by every instrumentation. */
export interface StorageCaptureOptions {
  /**
   * Capture the object metadata a call sets or returns (cache control, content encoding, custom
   * metadata…). Default: `true`. Values under secret-looking keys are masked.
   */
  captureMetadata?: boolean;

  /**
   * Capture the bytes written or read, decoded as text. Default: `false`.
   *
   * Handy to check what a job actually wrote (a generated XML file, a JSON export), but objects
   * may hold personal data: enable it in development only.
   *
   * Any UTF-8 text is kept — XML, JSON, HTML, CSV, plain text, SVG — whatever the object's name.
   * The rest is listed with its size and the reason it is not shown:
   * - binary bytes (an image, a PDF, a gzip archive, text in another encoding than UTF-8), or a
   *   binary content type (`image/*` but SVG, `application/pdf`, `application/octet-stream`…);
   * - a stream, a `Blob` or an iterable the client consumes as it uploads or downloads — the
   *   profiler never reads it, as that would take it from the application.
   */
  captureContent?: boolean;

  /**
   * Maximum number of characters of content kept per call when `captureContent` is enabled.
   * Default: `4096`. Only the bytes needed are decoded, so a small cap keeps a large object cheap
   * to profile. Set to `0` to keep the whole content — mind the size of the profiles it writes.
   */
  maxContentLength?: number;
}

export interface StorageCollectorModuleOptions
  extends StorageCaptureOptions, CollectorModuleOptions, TagSeverityOptions {
  /** A call at or above this duration (ms) is tagged `slow`. Default: `300`. */
  slowThreshold?: number;

  /**
   * The same operation on the same object, repeated at least this many times in one profile, is
   * tagged `n-plus-one`. Default: `2` — reading or writing one object twice is rarely intended.
   */
  nPlusOneThreshold?: number;

  /** A profile making at least this many storage calls is tagged `chatty`. Default: `20`. */
  chattyThreshold?: number;

  /**
   * What counts as a **failed storage call** — what earns the `error` tag. Default: the call
   * threw. Take over with `classify` when an error is expected, such as a "not found" on an
   * object the code checks for.
   *
   * ```ts
   * StorageCollectorModule.forRoot({
   *   error: { classify: (entry) => (entry.error?.includes('No such object') ? false : undefined) },
   * });
   * ```
   */
  error?: EntryErrorOptions;

  /**
   * The storage clients to instrument. Nothing is instrumented unless a client is listed here —
   * select each by importing its class from the matching subpath:
   *
   * ```ts
   * import { GcsInstrumentation } from '@eleven-labs/nest-profiler-storage/gcs';
   * import { S3Instrumentation } from '@eleven-labs/nest-profiler-storage/s3';
   *
   * StorageCollectorModule.forRoot({ instrumentations: [GcsInstrumentation, S3Instrumentation] });
   * ```
   *
   * Bring your own client by implementing {@link StorageInstrumentation} and adding it to the list.
   */
  instrumentations?: Type<StorageInstrumentation>[];
}

/** Async configuration for `StorageCollectorModule.forRootAsync`. */
export type StorageCollectorModuleAsyncOptions =
  ConfigurableModuleAsyncOptions<StorageCollectorModuleOptions> & {
    /** Synchronous enable flag (decided at module-build time, not by the factory). */
    enabled?: boolean;
    /** The storage instrumentations to install (selected at module-build time). */
    instrumentations?: Type<StorageInstrumentation>[];
  };

/** DI token holding the resolved {@link StorageCollectorModuleOptions}. */
export const { ConfigurableModuleClass, MODULE_OPTIONS_TOKEN: STORAGE_COLLECTOR_OPTIONS } =
  new ConfigurableModuleBuilder<StorageCollectorModuleOptions>()
    .setClassMethodName('forRoot')
    .build();

/** DI token holding the array of registered {@link StorageInstrumentation} instances. */
export const STORAGE_INSTRUMENTATIONS = Symbol.for('nest_profiler_storage_instrumentations');
