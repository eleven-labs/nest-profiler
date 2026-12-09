import { Inject, Injectable, Optional } from '@nestjs/common';
import * as path from 'path';
import { ProfilerCollector } from '@eleven-labs/nest-profiler';
import type {
  IProfilerCollector,
  Profile,
  RawSpan,
  TagConfig,
  TaggableCollector,
  TaggableEntry,
  TagSeverity,
  TraceContributor,
} from '@eleven-labs/nest-profiler';
import {
  entriesToSpans,
  getCollectorEntries,
  maxTagSeverity,
  resolveEntryErrorClassifier,
  resolveErrorSeverity,
} from '@eleven-labs/nest-profiler';
import { STORAGE_COLLECTOR_OPTIONS } from './storage-collector.constants.js';
import type { StorageCollectorModuleOptions } from './storage-collector.constants.js';
import { STORAGE_OPERATIONS_KEY } from './storage-operation.interface.js';
import type { StorageOperationEntry } from './storage-operation.interface.js';

const STORAGE_ICON = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><ellipse cx="8" cy="3.5" rx="5.5" ry="2"/><path d="M2.5 3.5v9c0 1.1 2.5 2 5.5 2s5.5-.9 5.5-2v-9"/><path d="M2.5 8c0 1.1 2.5 2 5.5 2s5.5-.9 5.5-2"/></svg>`;

/**
 * Renders the provider-agnostic **Storage** panel from the {@link StorageOperationEntry} items the
 * instrumentations accumulate under {@link STORAGE_OPERATIONS_KEY}, whichever client recorded
 * them. Registered by `StorageCollectorModule`.
 *
 * Implements {@link TaggableCollector} in the `storage` domain so the core performance-rule engine
 * flags slow, repeated (N+1), excessive (chatty) and failed calls, and {@link TraceContributor} so
 * each call is drawn on the request's waterfall.
 */
@Injectable()
@ProfilerCollector({ name: 'storage', label: 'Storage', icon: STORAGE_ICON, priority: 25 })
export class StorageCollector implements IProfilerCollector, TaggableCollector, TraceContributor {
  readonly name = 'storage';
  readonly label = 'Storage';
  readonly icon = STORAGE_ICON;
  readonly priority = 25;
  readonly tagDomain = 'storage';

  /** Resolved once: `getTagConfig()` runs on every profile, the options never change. */
  private readonly isErrorEntry: (entry: TaggableEntry) => boolean;

  constructor(
    @Optional()
    @Inject(STORAGE_COLLECTOR_OPTIONS)
    private readonly options: StorageCollectorModuleOptions = {},
  ) {
    this.isErrorEntry = resolveEntryErrorClassifier(options.error);
  }

  getBadgeValue(profile: Profile): string | null {
    const operations = this.entriesOf(profile);
    return operations.length ? String(operations.length) : null;
  }

  /** Worst tag severity across the calls — colours the panel's nav tab. */
  getBadgeSeverity(profile: Profile): TagSeverity | null {
    return maxTagSeverity(this.entriesOf(profile));
  }

  private entriesOf(profile: Profile): StorageOperationEntry[] {
    return (
      (profile.collectors[this.name] as StorageOperationEntry[] | undefined) ??
      getCollectorEntries<StorageOperationEntry>(profile, STORAGE_OPERATIONS_KEY)
    );
  }

  getTemplatePath(): string {
    return path.join(__dirname, 'templates', 'storage-panel.ejs');
  }

  collect(profile: Profile): StorageOperationEntry[] {
    const operations = getCollectorEntries<StorageOperationEntry>(profile, STORAGE_OPERATIONS_KEY);
    delete profile.collectors[STORAGE_OPERATIONS_KEY];
    return operations.map((operation) => ({
      ...operation,
      fingerprint: storageFingerprint(operation),
    }));
  }

  /** The collected calls, for the performance-rule engine (post-`collect`). */
  getTaggableEntries(profile: Profile): StorageOperationEntry[] | undefined {
    return profile.collectors[this.name] as StorageOperationEntry[] | undefined;
  }

  /**
   * Projects each call onto the unified trace, so an upload appears under the code that issued it
   * — next to the query that fetched what it writes, on one time axis.
   */
  getTraceSpans(profile: Profile): RawSpan[] {
    return entriesToSpans(this.getTaggableEntries(profile), {
      kind: 'storage',
      collector: this.name,
      label: (entry) => `${entry.operation} ${objectPath(entry)}`,
      isError: this.isErrorEntry,
      meta: spanMeta,
    });
  }

  /** Feeds the core performance-rule engine the thresholds configured on this module. */
  getTagConfig(): TagConfig {
    return {
      slowThreshold: this.options.slowThreshold ?? 300,
      nPlusOneThreshold: this.options.nPlusOneThreshold ?? 2,
      chattyThreshold: this.options.chattyThreshold ?? 20,
      isErrorEntry: this.isErrorEntry,
      errorSeverity: resolveErrorSeverity(this.options.error),
      slowSeverity: this.options.slowSeverity,
      nPlusOneSeverity: this.options.nPlusOneSeverity,
      chattySeverity: this.options.chattySeverity,
    };
  }
}

/** `bucket/key`, or whichever of the two the call named. */
function objectPath(entry: StorageOperationEntry): string {
  if (entry.bucket && entry.key) return `${entry.bucket}/${entry.key}`;
  return entry.bucket ?? entry.key ?? '';
}

/**
 * Groups calls on the same object: the same operation on the same key is what a cache or a batch
 * would have saved. Two different keys in one bucket are not a repeat — writing a hundred files is
 * a job, not an N+1.
 */
function storageFingerprint(entry: StorageOperationEntry): string {
  return `${entry.provider} ${entry.operation} ${objectPath(entry)}`;
}

/** The extras shown when a storage bar is expanded in the waterfall. */
function spanMeta(entry: StorageOperationEntry): Record<string, string | number> | undefined {
  const meta: Record<string, string | number> = { provider: entry.provider };
  if (entry.method) meta.method = entry.method;
  if (entry.size !== undefined) meta.bytes = entry.size;
  if (entry.count !== undefined) meta.count = entry.count;
  return meta;
}
