import { Injectable } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { TestingModule } from '@nestjs/testing';
import { CollectorRegistry, ProfilerModule, ProfilerNoopModule } from '@eleven-labs/nest-profiler';
import { StorageCollectorModule } from './storage-collector.module.js';
import { StorageProfilerRecorder } from './storage-profiler-recorder.service.js';
import type { StorageInstrumentation } from './storage-instrumentation.interface.js';

const installed: StorageProfilerRecorder[] = [];

@Injectable()
class RecordingInstrumentation implements StorageInstrumentation {
  install(recorder: StorageProfilerRecorder): void {
    installed.push(recorder);
  }
}

@Injectable()
class FailingInstrumentation implements StorageInstrumentation {
  install(): void {
    throw new Error('client not found');
  }
}

async function boot(imports: Parameters<typeof Test.createTestingModule>[0]['imports']) {
  const moduleRef = await Test.createTestingModule({ imports }).compile();
  const app = moduleRef.createNestApplication();
  await app.init();
  return { moduleRef, app };
}

function collectorNames(moduleRef: TestingModule) {
  const registry = moduleRef.get(CollectorRegistry, { strict: false });
  return registry.getCollectors().map((collector) => collector.name);
}

/**
 * Bootstrap matrix: the module must initialise against an enabled core and the no-op core (which
 * provides no ClsModule), and keep its recorder injectable either way.
 */
describe.each([
  ['enabled core', () => ProfilerModule.forRoot({ isGlobal: true })],
  ['noop core', () => ProfilerNoopModule.forRoot({ isGlobal: true })],
])('StorageCollectorModule bootstrap — %s', (_label, core) => {
  it('initialises the app and exposes the recorder', async () => {
    const { moduleRef, app } = await boot([core(), StorageCollectorModule.forRoot()]);
    expect(moduleRef.get(StorageProfilerRecorder, { strict: false })).toBeInstanceOf(
      StorageProfilerRecorder,
    );
    await app.close();
  });
});

describe('StorageCollectorModule', () => {
  beforeEach(() => {
    installed.length = 0;
  });

  it('registers the Storage panel and installs the listed instrumentations', async () => {
    const { moduleRef, app } = await boot([
      ProfilerModule.forRoot({ isGlobal: true }),
      StorageCollectorModule.forRoot({ instrumentations: [RecordingInstrumentation] }),
    ]);

    expect(collectorNames(moduleRef)).toContain('storage');
    expect(installed).toEqual([moduleRef.get(StorageProfilerRecorder, { strict: false })]);
    await app.close();
  });

  it('survives an instrumentation that fails to install', async () => {
    const { app } = await boot([
      ProfilerModule.forRoot({ isGlobal: true }),
      StorageCollectorModule.forRoot({
        instrumentations: [FailingInstrumentation, RecordingInstrumentation],
      }),
    ]);

    expect(installed).toHaveLength(1);
    await app.close();
  });

  it('resolves its options asynchronously', async () => {
    const { moduleRef, app } = await boot([
      ProfilerModule.forRoot({ isGlobal: true }),
      StorageCollectorModule.forRootAsync({
        useFactory: () => ({ captureContent: true }),
        instrumentations: [RecordingInstrumentation],
      }),
    ]);

    expect(moduleRef.get(StorageProfilerRecorder, { strict: false }).options).toMatchObject({
      captureContent: true,
    });
    expect(installed).toHaveLength(1);
    await app.close();
  });

  it('installs nothing and registers no panel when disabled, keeping the recorder injectable', async () => {
    const { moduleRef, app } = await boot([
      ProfilerModule.forRoot({ isGlobal: true }),
      StorageCollectorModule.forRoot({
        enabled: false,
        instrumentations: [RecordingInstrumentation],
      }),
    ]);

    expect(collectorNames(moduleRef)).not.toContain('storage');
    expect(installed).toEqual([]);
    expect(moduleRef.get(StorageProfilerRecorder, { strict: false })).toBeInstanceOf(
      StorageProfilerRecorder,
    );
    await app.close();
  });
});
