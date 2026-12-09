/**
 * The collectors `nest add` knows how to wire, mirroring the detection matrix of the
 * `setup-nest-profiler` agent skill. Each one is detected from the application's own
 * dependencies and registered with its bare `forRoot()` in the `ProfilingModule` bundle.
 */
export interface CollectorDefinition {
  /** Value accepted by the `--collectors` option. */
  readonly id: string;
  readonly packageName: string;
  /** Range written to the application's `devDependencies`. */
  readonly versionRange: string;
  /** Whether the application's dependencies point to this collector. */
  readonly detect: (dependencies: ReadonlySet<string>) => boolean;
  /** Imports and `forRoot()` registrations added to the bundle. */
  readonly wire: (dependencies: ReadonlySet<string>) => CollectorWiring;
  /** App-side requirement printed once the collector is wired. */
  readonly note?: string;
}

export interface CollectorWiring {
  /** Named imports, keyed by module specifier. */
  readonly imports: Readonly<Record<string, readonly string[]>>;
  /** Expressions added to the bundle's `imports` array. */
  readonly modules: readonly string[];
}

const VERSION_RANGE = '^1.0.0';

const hasAll =
  (...names: string[]) =>
  (dependencies: ReadonlySet<string>): boolean =>
    names.every((name) => dependencies.has(name));

const hasAny =
  (...names: string[]) =>
  (dependencies: ReadonlySet<string>): boolean =>
    names.some((name) => dependencies.has(name));

const simple = (
  id: string,
  detect: CollectorDefinition['detect'],
  moduleNames: readonly string[],
  note?: string,
): CollectorDefinition => {
  const packageName = `@eleven-labs/nest-profiler-${id}`;
  return {
    id,
    packageName,
    versionRange: VERSION_RANGE,
    detect,
    wire: () => ({
      imports: { [packageName]: moduleNames },
      modules: moduleNames.map((name) => `${name}.forRoot()`),
    }),
    note,
  };
};

export const COLLECTORS: readonly CollectorDefinition[] = [
  simple('typeorm', hasAll('typeorm', '@nestjs/typeorm'), ['TypeOrmCollectorModule']),
  simple('mikro-orm', hasAll('@mikro-orm/core', '@mikro-orm/nestjs'), ['MikroOrmCollectorModule']),
  simple('mongoose', hasAll('mongoose', '@nestjs/mongoose'), ['MongooseCollectorModule']),
  {
    id: 'http',
    packageName: '@eleven-labs/nest-profiler-http',
    versionRange: VERSION_RANGE,
    detect: hasAny('@nestjs/axios', 'axios'),
    wire: (dependencies) => {
      // AxiosInstrumentation discovers the `HttpService` instances of `@nestjs/axios`: a bare
      // axios client is not seen by it, while the global `fetch` is always available.
      const instrumentations = dependencies.has('@nestjs/axios')
        ? ['AxiosInstrumentation', 'FetchInstrumentation']
        : ['FetchInstrumentation'];
      const imports: Record<string, readonly string[]> = {
        '@eleven-labs/nest-profiler-http': ['HttpCollectorModule'],
      };
      if (dependencies.has('@nestjs/axios')) {
        imports['@eleven-labs/nest-profiler-http/axios'] = ['AxiosInstrumentation'];
      }
      imports['@eleven-labs/nest-profiler-http/fetch'] = ['FetchInstrumentation'];
      return {
        imports,
        modules: [
          `HttpCollectorModule.forRoot({ instrumentations: [${instrumentations.join(', ')}] })`,
        ],
      };
    },
  },
  simple(
    'validator',
    hasAny('class-validator'),
    ['ValidatorCollectorModule'],
    'The validation pipe of main-dev.ts reports every validation to the Validation panel.',
  ),
  simple('config', hasAll('@nestjs/config'), ['ConfigCollectorModule']),
  simple('auth', hasAny('@nestjs/passport', '@nestjs/jwt'), ['AuthCollectorModule']),
  simple(
    'cache',
    hasAll('@nestjs/cache-manager'),
    ['CacheCollectorModule'],
    'The cache collector reads the global cache manager: register CacheModule.register({ isGlobal: true }).',
  ),
  simple(
    'graphql',
    hasAll('@nestjs/graphql', 'graphql'),
    ['GraphQLCollectorModule'],
    'The GraphQLModule context must expose the request: context: ({ req }) => ({ req }).',
  ),
  simple('rabbitmq', hasAll('@golevelup/nestjs-rabbitmq'), [
    'RabbitMqCollectorModule',
    'RabbitMqPublishCollectorModule',
  ]),
  simple('pubsub', hasAll('@google-cloud/pubsub'), ['PubSubPublishCollectorModule']),
  {
    id: 'storage',
    packageName: '@eleven-labs/nest-profiler-storage',
    versionRange: VERSION_RANGE,
    detect: hasAny('@google-cloud/storage', '@aws-sdk/client-s3'),
    wire: (dependencies) => {
      // One instrumentation per storage SDK the application depends on: each subpath imports
      // its SDK, so wiring one the application lacks would not compile.
      const imports: Record<string, readonly string[]> = {
        '@eleven-labs/nest-profiler-storage': ['StorageCollectorModule'],
      };
      const instrumentations: string[] = [];
      if (dependencies.has('@google-cloud/storage')) {
        imports['@eleven-labs/nest-profiler-storage/gcs'] = ['GcsInstrumentation'];
        instrumentations.push('GcsInstrumentation');
      }
      if (dependencies.has('@aws-sdk/client-s3')) {
        imports['@eleven-labs/nest-profiler-storage/s3'] = ['S3Instrumentation'];
        instrumentations.push('S3Instrumentation');
      }
      return {
        imports,
        modules: [
          `StorageCollectorModule.forRoot({ instrumentations: [${instrumentations.join(', ')}] })`,
        ],
      };
    },
  },
  simple('event-emitter', hasAll('@nestjs/event-emitter'), ['EventEmitterCollectorModule']),
  // Opt-in panel listing the application's routes: never detected, only added on request.
  simple('routes', () => false, ['RoutesCollectorModule']),
];

/**
 * Collectors that need more than a registration in the bundle. `nest add` leaves them out
 * and says where their setup is documented.
 */
export const MANUAL_COLLECTORS: readonly {
  id: string;
  detect: CollectorDefinition['detect'];
  reason: string;
}[] = [
  {
    id: 'commander',
    detect: hasAll('nest-commander'),
    reason:
      'nest-commander detected: profiling commands needs a dev CLI entrypoint and file storage, see https://nest-profiler.eleven-labs.com/docs/tutorials/commander-collector',
  },
];

/** Collectors whose host library is among the application's dependencies. */
export function detectCollectors(dependencies: ReadonlySet<string>): CollectorDefinition[] {
  return COLLECTORS.filter((collector) => collector.detect(dependencies));
}

/**
 * Resolves the `--collectors` option: a comma-separated list of collector ids, `none` for
 * the core alone, or nothing to detect them from the dependencies.
 */
export function selectCollectors(
  requested: string | undefined,
  dependencies: ReadonlySet<string>,
): CollectorDefinition[] {
  if (requested === undefined) return detectCollectors(dependencies);
  const ids = requested
    .split(',')
    .map((id) => id.trim())
    .filter((id) => id !== '' && id !== 'none');
  const unknown = ids.filter((id) => !COLLECTORS.some((collector) => collector.id === id));
  if (unknown.length > 0) {
    throw new Error(
      `Unknown collector(s): ${unknown.join(', ')}. Available: ${COLLECTORS.map((c) => c.id).join(', ')}.`,
    );
  }
  return COLLECTORS.filter((collector) => ids.includes(collector.id));
}
