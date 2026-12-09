import type { ProfilerTag } from '@eleven-labs/nest-profiler';
import type { ContentOmission } from './storage-content.util.js';

export type { ContentOmission };

/**
 * What a storage call did, normalised across providers so the panel, the N+1 grouping and the
 * trace read the same way whether the bytes went to Google Cloud Storage, Amazon S3 or elsewhere.
 *
 * An open union: an instrumentation that meets a call outside this vocabulary (a multipart upload
 * part, a bucket-level command) records its own verb rather than forcing it into one of these.
 */
export type StorageOperation =
  'read' | 'write' | 'delete' | 'exists' | 'metadata' | 'list' | 'copy' | 'move' | (string & {});

/**
 * One object-storage call made while a profile was active, surfaced in the shared **Storage**
 * panel.
 *
 * Provider-agnostic by design: the bundled instrumentations (`/gcs`, `/s3`) produce these, and any
 * other client (Azure Blob, MinIO, a local disk adapter…) records the same shape through
 * {@link StorageProfilerRecorder}.
 */
export interface StorageOperationEntry {
  /** Who served the call — `gcs`, `s3`, or the name a custom instrumentation gives itself. */
  provider: string;
  /** The normalised verb — see {@link StorageOperation}. */
  operation: StorageOperation;
  /** The client call that was made, as the provider names it (`File.save`, `PutObjectCommand`). */
  method?: string;
  /** Bucket (or container) the call targeted. */
  bucket?: string;
  /** Object key — or, for a `list` or a bulk `delete`, the prefix it was scoped to. */
  key?: string;
  /** Where a `copy` or a `move` wrote the object, as `bucket/key`. */
  destination?: string;
  /** Bytes written or read, when the instrumentation could measure them. */
  size?: number;
  /** Objects a `list` returned, or a bulk `delete` targeted. */
  count?: number;
  /** Answer of an `exists` call. */
  found?: boolean;
  /** MIME type of the object, when the call set or returned it. */
  contentType?: string;
  /**
   * Object metadata the call set or returned (cache control, encoding, custom metadata…), when
   * `captureMetadata` is enabled. Redacted before being persisted.
   */
  metadata?: Record<string, unknown>;
  /**
   * The bytes written or read, decoded as text, when `captureContent` is enabled and the content
   * is UTF-8 text — XML, JSON, HTML, CSV, plain text, SVG… whatever its extension. Capped at
   * `maxContentLength` characters — see {@link contentTruncated}.
   */
  content?: string;
  /** Whether {@link content} was cut at `maxContentLength`. */
  contentTruncated?: boolean;
  /**
   * Why the content was not kept although `captureContent` is enabled: `binary` (not UTF-8 text,
   * or a binary content type) or `stream` (consumed by the client, never read by the profiler).
   */
  contentOmitted?: ContentOmission;
  /** Epoch ms at which the call was issued. */
  startedAt: number;
  /** Time until the call settled, in ms — retries made by the client included. */
  duration: number;
  /** Message of the error the call failed with, when it failed. */
  error?: string;
  /**
   * The trace span open when this call was issued (see the core's `TaggableEntry`); it nests the
   * call under the `tracer.span()` that made it.
   */
  parentSpanId?: string;
  /**
   * Value-free key (provider, operation, bucket and key) used by the performance-rule engine to
   * group repeated calls on the same object — the N+1 signal. Filled by the collector.
   */
  fingerprint?: string;
  /** Performance tags applied by the rule engine (slow, N+1, chatty, error). */
  tags?: ProfilerTag[];
}

/**
 * Raw material handed to {@link StorageProfilerRecorder.capture} or `track`, which applies the
 * configured capture options (content, metadata, redaction) and builds the final
 * {@link StorageOperationEntry}.
 */
export interface StorageCaptureInput {
  provider: string;
  operation: StorageOperation;
  method?: string;
  bucket?: string;
  key?: string;
  destination?: string;
  size?: number;
  count?: number;
  found?: boolean;
  contentType?: string;
  /** Any JSON-like value; made safe and redacted at capture. */
  metadata?: unknown;
  /** A `string`, `Buffer` or `Uint8Array`; kept only when `captureContent` is enabled. */
  content?: unknown;
  /** Epoch ms the call started. Defaults to now when recorded through `capture`. */
  startedAt?: number;
  /** Duration in ms. Defaults to `0` when recorded through `capture`. */
  duration?: number;
  error?: string;
}

/** The details of a call known before it runs, handed to `track`. */
export type StorageCallInput = Omit<StorageCaptureInput, 'startedAt' | 'duration' | 'error'>;

/** The details a call only reveals once it settled (bytes read, objects listed…). */
export type StorageCallResult = Partial<
  Pick<StorageCaptureInput, 'size' | 'count' | 'found' | 'contentType' | 'metadata' | 'content'>
>;

/**
 * Private `profile.collectors` key where instrumentations accumulate raw
 * {@link StorageOperationEntry} items before the collector migrates them to its public `storage`
 * key.
 */
export const STORAGE_OPERATIONS_KEY = '__storage_operations';
