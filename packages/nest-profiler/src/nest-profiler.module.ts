import {
  DynamicModule,
  Inject,
  MiddlewareConsumer,
  Module,
  NestModule,
  RequestMethod,
} from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR, ApplicationConfig, DiscoveryModule } from '@nestjs/core';
import { ClsModule } from 'nestjs-cls';
import {
  ConfigurableModuleClass,
  NEST_PROFILER_MODULE_OPTIONS,
  PROFILER_ENABLED,
} from './nest-profiler.builder.js';
import type { ProfilerModuleAsyncOptions, ProfilerModuleOptions } from './nest-profiler.builder.js';
import { ProfilerStorageService } from './services/profiler-storage.service.js';
import { TracerService } from './services/tracer.service.js';
import { ProfilerMiddleware } from './middleware/profiler.middleware.js';
import { ProfilerInterceptor } from './interceptors/profiler.interceptor.js';
import { ProfilerExceptionFilter } from './exception-filters/profiler-exception.filter.js';
import { ProfilerController } from './controllers/profiler.controller.js';
import { ProfilerGuard } from './guards/profiler.guard.js';
import { CollectorRegistry } from './collectors/collector-registry.service.js';
import { ExplainRunnerRegistry } from './collectors/sql/explain/explain-runner-registry.service.js';
import { RouteCollector } from './collectors/route.collector.js';
import { TemplateRendererService } from './services/template-renderer.service.js';
import { ClientAssetRegistry } from './services/client-asset-registry.service.js';
import { ProfilerCoreService } from './services/profiler-core.service.js';
import { RuntimeMetricsService } from './runtime/runtime-metrics.service.js';
import { RuntimeCollector } from './runtime/runtime.collector.js';
import { PROFILER_STORAGE_ADAPTER, FileStorageAdapter } from './storage/index.js';
import { PROFILER_BASE_PATH } from './constants.js';
import { markInternal } from './instrument/internal-marker.js';

/**
 * Brands a provider as a profiler internal on its way into the module, so the optional automatic
 * instrumentation never records the profiler observing itself. Applied over the whole list rather
 * than class by class: a provider added later is marked without anyone having to remember.
 */
function markInternalProvider<T>(provider: T): T {
  markInternal([provider]);
  return provider;
}

/** The entry shape `setGlobalPrefix()` stores, read off Nest's own signature. */
type ExcludedRoute = NonNullable<
  ReturnType<ApplicationConfig['getGlobalPrefixOptions']>['exclude']
>[number];

/**
 * The profiler's routes, in the shape `setGlobalPrefix()` stores its exclusions. The `pathRegex`
 * is spelled out by hand — the path is a fixed literal, so we avoid pulling in Nest's internal
 * `path-to-regexp` conversion — covering `/_profiler` and everything nested under it.
 */
const PROFILER_GLOBAL_PREFIX_EXCLUSIONS: ExcludedRoute[] = [
  {
    path: PROFILER_BASE_PATH,
    requestMethod: RequestMethod.ALL,
    pathRegex: new RegExp(`^${PROFILER_BASE_PATH}$`),
  },
  {
    path: `${PROFILER_BASE_PATH}/*path`,
    requestMethod: RequestMethod.ALL,
    pathRegex: new RegExp(`^${PROFILER_BASE_PATH}/.*$`),
  },
];

@Module({})
export class ProfilerModule extends ConfigurableModuleClass implements NestModule {
  constructor(
    @Inject(PROFILER_ENABLED) private readonly enabled: boolean,
    private readonly appConfig: ApplicationConfig,
  ) {
    super();
  }

  static forRoot(options: ProfilerModuleOptions = {}): DynamicModule {
    return ProfilerModule.build(super.forRoot(options), options);
  }

  static forRootAsync(options: ProfilerModuleAsyncOptions): DynamicModule {
    return ProfilerModule.build(super.forRootAsync(options), options);
  }

  /**
   * Registers the active layer, or an inert no-op layer when `enabled` is false.
   * Either way {@link TracerService} stays injectable.
   */
  private static build(
    base: DynamicModule,
    options: { enabled?: boolean; isGlobal?: boolean },
  ): DynamicModule {
    const enabled = options.enabled !== false;
    const global = options.isGlobal ?? false;

    if (!enabled) {
      // Inert layer: `TracerService` with none of its optional dependencies provided. Both are
      // `@Optional()`, so it resolves on its own — no `ClsModule`, no core, no storage — and every
      // method is already the documented no-op. The async options factory never runs either, so
      // the disabled path costs one object allocation.
      return {
        module: ProfilerModule,
        global,
        providers: [{ provide: PROFILER_ENABLED, useValue: false }, TracerService].map(
          markInternalProvider,
        ),
        exports: [TracerService],
      };
    }

    // Active layer. Declared here, not on the @Module() decorator: NestJS merges
    // decorator metadata into every DynamicModule the class returns, so it would
    // otherwise leak into the inert layer above and defeat the zero-cost path.
    return {
      ...base,
      module: ProfilerModule,
      global,
      imports: [
        ...(base.imports ?? []),
        // The profiler manages its own lifecycle, so disable nestjs-cls auto-mounting.
        ClsModule.forRoot({
          global: true,
          middleware: { mount: false },
          guard: { mount: false },
          interceptor: { mount: false },
        }),
        DiscoveryModule,
      ],
      controllers: [ProfilerController],
      providers: [
        { provide: PROFILER_ENABLED, useValue: true },
        ...(base.providers ?? []),
        {
          provide: PROFILER_STORAGE_ADAPTER,
          inject: [NEST_PROFILER_MODULE_OPTIONS],
          useFactory: (opts: ProfilerModuleOptions) => {
            // A custom adapter wins; otherwise `storageType: 'file'` builds a file adapter.
            if (opts.storage) return opts.storage;
            if (opts.storageType === 'file') {
              return new FileStorageAdapter({
                storagePath: opts.storagePath,
                maxProfiles: opts.maxProfiles,
                ttl: opts.ttl,
              });
            }
            // undefined → ProfilerStorageService falls back to the in-memory adapter.
            return undefined;
          },
        },
        ProfilerStorageService,
        TracerService,
        ProfilerMiddleware,
        ProfilerGuard,
        CollectorRegistry,
        ExplainRunnerRegistry,
        RouteCollector,
        RuntimeMetricsService,
        RuntimeCollector,
        TemplateRendererService,
        ClientAssetRegistry,
        ProfilerCoreService,
        ProfilerInterceptor,
        { provide: APP_INTERCEPTOR, useExisting: ProfilerInterceptor },
        ProfilerExceptionFilter,
        { provide: APP_FILTER, useExisting: ProfilerExceptionFilter },
      ].map(markInternalProvider),
      exports: [
        TracerService,
        ProfilerStorageService,
        CollectorRegistry,
        ExplainRunnerRegistry,
        TemplateRendererService,
        ClientAssetRegistry,
        ProfilerCoreService,
        RuntimeMetricsService,
      ],
    };
  }

  configure(consumer: MiddlewareConsumer): void {
    if (!this.enabled) return;
    this.excludeFromGlobalPrefix();
    // Keeps the profiler from profiling its own UI.
    consumer
      .apply(ProfilerMiddleware)
      .exclude(
        { path: PROFILER_BASE_PATH, method: RequestMethod.ALL },
        { path: `${PROFILER_BASE_PATH}/*path`, method: RequestMethod.ALL },
      )
      // `{*path}` rather than `*path`: Express 5 matches with path-to-regexp 8, where `*path`
      // needs at least one character after the slash and so skips the root route `/`.
      .forRoutes({ path: '{*path}', method: RequestMethod.ALL });
  }

  /**
   * Opts the profiler out of the host's `setGlobalPrefix()` so the UI stays at `/_profiler`, with
   * nothing for the app to declare. Everything pointing at {@link PROFILER_BASE_PATH} (asset links,
   * the toolbar, the `X-Debug-Token-Link` header) then stays valid.
   *
   * Relies on ordering: `configure()` runs before `registerRouter()` builds the routes, and
   * `RoutePathFactory` re-reads the exclusion list per route — so an entry added here is honoured.
   * We merge into the host's options (already carrying its own `setGlobalPrefix()` call) rather
   * than replacing them.
   */
  private excludeFromGlobalPrefix(): void {
    const options = this.appConfig.getGlobalPrefixOptions();
    const exclude = options.exclude ?? [];
    // The app may already have excluded the profiler by hand — don't duplicate its entry.
    if (exclude.some((route) => route.pathRegex?.test(PROFILER_BASE_PATH))) return;

    this.appConfig.setGlobalPrefixOptions({
      ...options,
      exclude: [...exclude, ...PROFILER_GLOBAL_PREFIX_EXCLUSIONS],
    });
  }
}
