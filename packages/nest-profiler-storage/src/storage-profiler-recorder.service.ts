import { AsyncLocalStorage } from 'node:async_hooks';
import { Inject, Injectable, Optional } from '@nestjs/common';
import type { OnModuleInit } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { ClsService } from 'nestjs-cls';
import {
  PROFILER_CLS_KEYS,
  appendCollectorEntry,
  redact,
  toSafeData,
  tryResolve,
} from '@eleven-labs/nest-profiler';
import type { Profile } from '@eleven-labs/nest-profiler';
import { STORAGE_COLLECTOR_OPTIONS } from './storage-collector.constants.js';
import type { StorageCaptureOptions } from './storage-collector.constants.js';
import { STORAGE_OPERATIONS_KEY } from './storage-operation.interface.js';
import type {
  StorageCallInput,
  StorageCallResult,
  StorageCaptureInput,
  StorageOperationEntry,
} from './storage-operation.interface.js';
import { captureContent, contentSize, errorMessage } from './storage-content.util.js';

/** Where a call is filed: the profile active when it was issued, and the span open then. */
interface CallContext {
  profile: Profile;
  parentSpanId?: string;
}

const DEFAULT_MAX_CONTENT_LENGTH = 4096;

/**
 * Set while a tracked call runs. A storage client implements its high-level calls with its own
 * public ones — `File.exists` calls `File.getMetadata`, `File.move` a `copy` then a `delete` — and
 * only the call the application made belongs in the panel.
 *
 * Module-level on purpose: every recorder and every instrumentation in the process must agree on
 * what is nested, including a GCS call that would run inside an S3 one.
 */
const insideTrackedCall = new AsyncLocalStorage<true>();

/**
 * Injectable façade for recording object-storage calls into the active profile — the API to reach
 * for from a custom instrumentation or from application code. The bundled `/gcs` and `/s3`
 * instrumentations use it too, so every provider produces the same entries.
 */
@Injectable()
export class StorageProfilerRecorder implements OnModuleInit {
  /** Resolved lazily so a disabled core (no ClsModule) degrades to a no-op recorder. */
  private cls: ClsService | undefined;

  constructor(
    private readonly moduleRef: ModuleRef,
    @Optional()
    @Inject(STORAGE_COLLECTOR_OPTIONS)
    readonly options: StorageCaptureOptions = {},
  ) {}

  onModuleInit(): void {
    this.resolveCls();
  }

  /**
   * Runs a storage call and records it: timing, outcome, and the details `describe` reads from its
   * result (bytes read, objects listed…). The call's own result is returned and its error re-thrown
   * untouched; a failure while recording is swallowed.
   *
   * The profile is resolved **when the call is issued**, so a client that settles calls from
   * another async context cannot file one under a concurrent request. Calls made while another
   * tracked call runs are not recorded — they are that call's implementation.
   */
  async track<T>(
    call: StorageCallInput,
    run: () => Promise<T>,
    describe?: (result: T) => StorageCallResult | undefined,
  ): Promise<T> {
    if (insideTrackedCall.getStore()) return run();
    const context = this.activeContext();
    if (!context) return run();

    const startedAt = Date.now();
    let result: T;
    try {
      result = await insideTrackedCall.run(true, run);
    } catch (error) {
      this.record(context, { ...call, startedAt, error: errorMessage(error) });
      throw error;
    }

    let details: StorageCallResult | undefined;
    try {
      details = describe?.(result);
    } catch {
      // A result the instrumentation did not expect — record the call without its details.
    }
    this.record(context, { ...call, ...details, startedAt });
    return result;
  }

  /**
   * Records a call that already happened, honouring the capture options. Prefer {@link track},
   * which also times the call; use this when the call cannot be wrapped (an event a client emits
   * once an upload finished, say). No-op outside a profiled context.
   */
  capture(input: StorageCaptureInput): void {
    const context = this.activeContext();
    if (context) this.record(context, input);
  }

  /**
   * Whether a call issued now would be recorded: a profile is active and no tracked call is
   * running. An instrumentation checks it first to leave every other call exactly as the
   * application made it.
   */
  isRecording(): boolean {
    return insideTrackedCall.getStore() !== true && this.activeContext() !== undefined;
  }

  private record(context: CallContext, input: StorageCaptureInput): void {
    try {
      const entry = this.toEntry(input);
      // Stamped from the call-time context: `appendCollectorEntry` would read the settle-time one.
      if (context.parentSpanId !== undefined) entry.parentSpanId = context.parentSpanId;
      appendCollectorEntry<StorageOperationEntry>(context.profile, STORAGE_OPERATIONS_KEY, entry);
    } catch {
      // Unserializable metadata — never break the application's storage call.
    }
  }

  private toEntry(input: StorageCaptureInput): StorageOperationEntry {
    const startedAt = input.startedAt ?? Date.now();
    const entry: StorageOperationEntry = {
      provider: input.provider,
      operation: input.operation,
      startedAt,
      duration: input.duration ?? Math.max(0, Date.now() - startedAt),
    };
    if (input.method !== undefined) entry.method = input.method;
    if (input.bucket !== undefined) entry.bucket = input.bucket;
    if (input.key !== undefined) entry.key = input.key;
    if (input.destination !== undefined) entry.destination = input.destination;
    if (input.count !== undefined) entry.count = input.count;
    if (input.found !== undefined) entry.found = input.found;
    if (input.contentType !== undefined) entry.contentType = input.contentType;
    if (input.error !== undefined) entry.error = input.error;

    const size = input.size ?? contentSize(input.content);
    if (size !== undefined && Number.isFinite(size)) entry.size = size;

    if (this.options.captureMetadata !== false && input.metadata != null) {
      const metadata = redact(toSafeData(input.metadata, {}));
      if (isNonEmptyRecord(metadata)) entry.metadata = metadata;
    }
    if (this.options.captureContent === true) {
      const captured = captureContent(
        input.content,
        this.options.maxContentLength ?? DEFAULT_MAX_CONTENT_LENGTH,
        input.contentType,
      );
      if (captured) Object.assign(entry, captured);
    }
    return entry;
  }

  /** The active profile and the span open now, or `undefined` outside a profiled context. */
  private activeContext(): CallContext | undefined {
    const cls = this.resolveCls();
    if (!cls) return undefined;
    try {
      // Throws outside a CLS context (a call at bootstrap, from a timer…), and returns undefined
      // when the request was not profiled — both mean "nothing to record".
      const profile = cls.get<Profile | undefined>(PROFILER_CLS_KEYS.profile);
      if (!profile) return undefined;
      const parentSpanId = cls.get<string | undefined>(PROFILER_CLS_KEYS.activeSpanId);
      return parentSpanId === undefined ? { profile } : { profile, parentSpanId };
    } catch {
      return undefined;
    }
  }

  /** Lazily resolves ClsService via ModuleRef (undefined when the core is disabled). */
  private resolveCls(): ClsService | undefined {
    return (this.cls ??= tryResolve<ClsService>(this.moduleRef, ClsService));
  }
}

function isNonEmptyRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length > 0
  );
}
