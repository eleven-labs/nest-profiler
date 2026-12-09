export { StorageCollectorModule } from './storage-collector.module.js';
export type {
  StorageCollectorModuleOptions,
  StorageCollectorModuleAsyncOptions,
} from './storage-collector.module.js';
export type { StorageCaptureOptions } from './storage-collector.constants.js';
export {
  STORAGE_COLLECTOR_OPTIONS,
  STORAGE_INSTRUMENTATIONS,
} from './storage-collector.constants.js';
export { StorageProfilerRecorder } from './storage-profiler-recorder.service.js';
export { StorageCollector } from './storage.collector.js';
export type { StorageInstrumentation } from './storage-instrumentation.interface.js';
export { STORAGE_OPERATIONS_KEY } from './storage-operation.interface.js';
export type {
  StorageOperation,
  StorageOperationEntry,
  StorageCaptureInput,
  StorageCallInput,
  StorageCallResult,
} from './storage-operation.interface.js';

// Client instrumentations are NOT re-exported here — importing this barrel must never pull in a
// storage SDK. Select one from its subpath instead:
//   import { GcsInstrumentation } from '@eleven-labs/nest-profiler-storage/gcs';
//   import { S3Instrumentation } from '@eleven-labs/nest-profiler-storage/s3';
