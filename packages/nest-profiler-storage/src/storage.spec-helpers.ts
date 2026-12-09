import type { ModuleRef } from '@nestjs/core';
import type { ClsService } from 'nestjs-cls';
import { PROFILER_CLS_KEYS } from '@eleven-labs/nest-profiler';
import type { Profile } from '@eleven-labs/nest-profiler';
import { StorageProfilerRecorder } from './storage-profiler-recorder.service.js';
import type { StorageCaptureOptions } from './storage-collector.constants.js';
import { STORAGE_OPERATIONS_KEY } from './storage-operation.interface.js';
import type { StorageOperationEntry } from './storage-operation.interface.js';

/** Shared fixtures of the specs — not shipped (excluded from the build like the specs). */

export function makeProfile(): Profile {
  return {
    token: 'test',
    traceId: 'trace-test',
    createdAt: Date.now(),
    entrypoint: { type: 'http', data: { method: 'GET', url: '/', headers: {}, query: {} } },
    performance: { startTime: Date.now(), heapUsed: 0 },
    logs: [],
    exceptions: [],
    collectors: {},
  };
}

/** A CLS service resolving the given profile and span — or throwing, as it does outside a context. */
export function makeCls(
  profile: Profile | undefined | 'throws',
  activeSpanId?: string,
): ClsService {
  return {
    get: (key: string): unknown => {
      if (profile === 'throws') throw new Error('outside CLS context');
      if (key === PROFILER_CLS_KEYS.activeSpanId) return activeSpanId;
      return profile;
    },
  } as unknown as ClsService;
}

export function makeRecorder(
  cls: ClsService | undefined,
  options: StorageCaptureOptions = {},
): StorageProfilerRecorder {
  const moduleRef = {
    get: () => {
      if (!cls) throw new Error('ClsService not found');
      return cls;
    },
  } as unknown as ModuleRef;
  return new StorageProfilerRecorder(moduleRef, options);
}

/** A recorder bound to a fresh profile, and the entries it recorded there. */
export function recordingSetup(options: StorageCaptureOptions = {}, activeSpanId?: string) {
  const profile = makeProfile();
  const recorder = makeRecorder(makeCls(profile, activeSpanId), options);
  return {
    profile,
    recorder,
    entries: (): StorageOperationEntry[] =>
      (profile.collectors[STORAGE_OPERATIONS_KEY] as StorageOperationEntry[] | undefined) ?? [],
  };
}
