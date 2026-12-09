import { Inject, Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import type { StorageInstrumentation } from './storage-instrumentation.interface.js';
import { StorageProfilerRecorder } from './storage-profiler-recorder.service.js';
import { STORAGE_INSTRUMENTATIONS } from './storage-collector.constants.js';

/**
 * Installs every registered {@link StorageInstrumentation} once the application
 * has booted, handing each the shared {@link StorageProfilerRecorder}.
 */
@Injectable()
export class StorageInstrumentationRunner implements OnApplicationBootstrap {
  private readonly logger = new Logger(StorageInstrumentationRunner.name);

  constructor(
    @Inject(STORAGE_INSTRUMENTATIONS) private readonly instrumentations: StorageInstrumentation[],
    private readonly recorder: StorageProfilerRecorder,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    for (const instrumentation of this.instrumentations) {
      // Isolate each install: a failing (e.g. custom) instrumentation must never take down the
      // host application's bootstrap — the profiler is meant to be inert on failure.
      try {
        await instrumentation.install(this.recorder);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.logger.warn(
          `Storage instrumentation "${instrumentation.constructor.name}" failed to install: ${message}`,
        );
      }
    }
  }
}
