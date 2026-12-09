import { DynamicModule, Module, Type } from '@nestjs/common';
import { buildCollectorModule } from '@eleven-labs/nest-profiler';
import type { CollectorModuleShape } from '@eleven-labs/nest-profiler';
import type { StorageInstrumentation } from './storage-instrumentation.interface.js';
import { StorageCollector } from './storage.collector.js';
import { StorageProfilerRecorder } from './storage-profiler-recorder.service.js';
import { StorageInstrumentationRunner } from './storage-instrumentation.runner.js';
import {
  ConfigurableModuleClass,
  STORAGE_INSTRUMENTATIONS,
  type StorageCollectorModuleOptions,
  type StorageCollectorModuleAsyncOptions,
} from './storage-collector.constants.js';

export type { StorageCollectorModuleOptions, StorageCollectorModuleAsyncOptions };

/** Collector-specific wiring for the active path, derived from the selected `instrumentations`. */
function storageShape(
  opts: Pick<StorageCollectorModuleOptions, 'instrumentations'>,
): CollectorModuleShape {
  const instrumentations: Type<StorageInstrumentation>[] = opts.instrumentations ?? [];

  return {
    providers: [
      StorageProfilerRecorder,
      StorageCollector,
      ...instrumentations,
      {
        provide: STORAGE_INSTRUMENTATIONS,
        useFactory: (...instances: StorageInstrumentation[]) => instances,
        inject: instrumentations,
      },
      StorageInstrumentationRunner,
    ],
    exports: [StorageProfilerRecorder],
    // Keep the (no-op) recorder injectable so consumers who inject it never fail DI.
    disabled: (base) => ({
      module: base.module,
      imports: base.imports,
      providers: [...(base.providers ?? []), StorageProfilerRecorder],
      exports: [StorageProfilerRecorder],
    }),
  };
}

/**
 * Registers the provider-agnostic **Storage** panel and the {@link StorageProfilerRecorder}.
 * Select which storage client(s) to instrument via `instrumentations`, importing each from its
 * subpath (`/gcs`, `/s3`) — nothing is instrumented unless listed. Any other client records the
 * same entries through the exported recorder.
 *
 * ```ts
 * import { GcsInstrumentation } from '@eleven-labs/nest-profiler-storage/gcs';
 *
 * StorageCollectorModule.forRoot({ instrumentations: [GcsInstrumentation] });
 * ```
 */
@Module({})
export class StorageCollectorModule extends ConfigurableModuleClass {
  static forRoot(options: StorageCollectorModuleOptions = {}): DynamicModule {
    return buildCollectorModule(super.forRoot(options), options, storageShape(options));
  }

  /** Async variant — resolve the capture options (e.g. `captureContent`) from DI. */
  static forRootAsync(options: StorageCollectorModuleAsyncOptions): DynamicModule {
    return buildCollectorModule(super.forRootAsync(options), options, storageShape(options));
  }
}
