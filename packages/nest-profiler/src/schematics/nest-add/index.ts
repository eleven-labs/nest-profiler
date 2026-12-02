import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  Rule,
  SchematicContext,
  TaskConfigurationGenerator,
  Tree,
} from '@angular-devkit/schematics';
import { MANUAL_COLLECTORS, selectCollectors } from './collectors';
import type { CollectorDefinition } from './collectors';
import {
  hasValidationPipe,
  importExtension,
  parseEntryFile,
  renderBootstrap,
  renderMain,
  renderMainDev,
} from './entry-file';
import type { EntryFile } from './entry-file';

/** Options of the `nest-add` schematic, see `schematics/nest-add/schema.json`. */
export interface NestAddOptions {
  /** Source root of the application, passed by `nest add`. */
  sourceRoot?: string;
  /** Comma-separated collector ids, or `none`. Detected from `package.json` when omitted. */
  collectors?: string;
  /** Skip the package install that follows the changes. */
  skipInstall?: boolean;
}

interface PackageJson {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  scripts?: Record<string, string>;
  version?: string;
  type?: string;
}

const CORE = '@eleven-labs/nest-profiler';
const DOCS = 'https://nest-profiler.eleven-labs.com/docs/getting-started#add-a-dev-entrypoint';
const DEV_FILES = ['main-dev.ts', 'app.dev.module.ts', 'profiling/**'];

/** The core's own manifest, two levels above `dist/schematics/nest-add` and `src/schematics/nest-add`. */
const ownManifest = (): PackageJson =>
  JSON.parse(
    readFileSync(join(__dirname, '..', '..', '..', 'package.json'), 'utf8'),
  ) as PackageJson;

/** Runs the package manager detected by the schematics workflow, like `NodePackageInstallTask`. */
const installTask: TaskConfigurationGenerator = {
  toConfiguration: () => ({ name: 'node-package', options: { command: 'install', quiet: true } }),
};

function readJson<T>(tree: Tree, path: string): T | undefined {
  const content = tree.read(path)?.toString('utf8');
  if (content === undefined) return undefined;
  try {
    return JSON.parse(content) as T;
  } catch {
    return undefined;
  }
}

function writeJson(tree: Tree, path: string, value: unknown): void {
  const content = `${JSON.stringify(value, null, 2)}\n`;
  if (tree.exists(path)) tree.overwrite(path, content);
  else tree.create(path, content);
}

const sortKeys = (record: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries(record).sort(([a], [b]) => a.localeCompare(b)));

/** Sets up `@eleven-labs/nest-profiler` as a dev dependency, loaded by a dev-only entrypoint. */
export function nestAdd(options: NestAddOptions): Rule {
  return (tree: Tree, context: SchematicContext) => {
    const { logger } = context;
    const pkg = readJson<PackageJson>(tree, 'package.json');
    if (!pkg) throw new Error('No readable package.json at the project root.');
    const dependencies = new Set([
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.devDependencies ?? {}),
    ]);
    if (!dependencies.has('@nestjs/core')) {
      throw new Error(
        '@nestjs/core is not a dependency: nest-profiler needs a NestJS 11 or 12 application.',
      );
    }

    const nestCli =
      readJson<{ sourceRoot?: string; entryFile?: string }>(tree, 'nest-cli.json') ?? {};
    const sourceRoot = (options.sourceRoot ?? nestCli.sourceRoot ?? 'src').replace(/\/+$/, '');
    const entryName = nestCli.entryFile ?? 'main';
    const profilingModulePath = `${sourceRoot}/profiling/profiling.module.ts`;
    if (tree.exists(profilingModulePath) || tree.exists(`${sourceRoot}/main-dev.ts`)) {
      throw new Error(
        `${profilingModulePath} or ${sourceRoot}/main-dev.ts already exists: the profiler looks set up. Add a collector by hand, see https://nest-profiler.eleven-labs.com/docs/packages.`,
      );
    }

    const collectors = selectCollectors(options.collectors, dependencies);
    for (const manual of MANUAL_COLLECTORS) {
      if (options.collectors === undefined && manual.detect(dependencies))
        logger.warn(manual.reason);
    }

    // The entrypoint split: main.ts stays profiler-free, main-dev.ts adds the profiler.
    const entryPath = `${sourceRoot}/${entryName}.ts`;
    const entrySource = tree.read(entryPath)?.toString('utf8');
    const parsed = entrySource === undefined ? undefined : parseEntryFile(entrySource);
    const entry = parsed?.ok ? parsed.entry : undefined;
    const wired = entry
      ? collectors.filter((c) => c.id !== 'validator' || hasValidationPipe(entry))
      : collectors;
    if (entry && wired.length < collectors.length) {
      logger.warn(
        `${entryPath} installs no \`new ValidationPipe()\`: the validator collector is left out, see https://nest-profiler.eleven-labs.com/docs/tutorials/validator-collector`,
      );
    }
    const hooks = { validationPipe: wired.some((c) => c.id === 'validator') };
    const ext = entry ? importExtension(entry) : pkg.type === 'module' ? '.js' : '';

    tree.create(profilingModulePath, renderProfilingModule(wired, pkg));
    tree.create(`${sourceRoot}/app.dev.module.ts`, renderAppDevModule(entry, ext));
    if (entry) {
      tree.create(`${sourceRoot}/bootstrap.ts`, renderBootstrap(entry, hooks));
      tree.overwrite(entryPath, renderMain(entry));
      tree.create(`${sourceRoot}/main-dev.ts`, renderMainDev(entry, hooks));
    }

    updateTsConfigs(tree, sourceRoot, logger);
    updatePackageJson(tree, pkg, wired, Boolean(entry), logger);

    if (!options.skipInstall) context.addTask(installTask);

    logger.info(
      `Profiler bundle: ${profilingModulePath} (${['core', ...wired.map((c) => c.id)].join(', ')}).`,
    );
    for (const collector of wired)
      if (collector.note) logger.info(`${collector.id}: ${collector.note}`);
    if (entry) {
      logger.info(
        'Run the dev entrypoint with `start:dev`, then open http://localhost:3000/_profiler.',
      );
      logger.info(
        'Production keeps main.ts: install it without dev dependencies (npm ci --omit=dev, pnpm install --prod).',
      );
    } else {
      const reason = parsed && !parsed.ok ? parsed.reason : 'file not found';
      logger.warn(
        `${entryPath} was left untouched (${reason}). Add the bootstrap.ts and main-dev.ts files, and the start:dev script, by hand: ${DOCS}`,
      );
    }
  };
}

export function renderProfilingModule(
  collectors: readonly CollectorDefinition[],
  pkg: PackageJson,
): string {
  const dependencies = new Set([
    ...Object.keys(pkg.dependencies ?? {}),
    ...Object.keys(pkg.devDependencies ?? {}),
  ]);
  const imports = new Map<string, Set<string>>([
    ['@nestjs/common', new Set(['Module'])],
    [CORE, new Set(['ProfilerModule'])],
  ]);
  const modules = ['ProfilerModule.forRoot({ isGlobal: true })'];
  for (const collector of collectors) {
    const wiring = collector.wire(dependencies);
    for (const [from, names] of Object.entries(wiring.imports)) {
      const set = imports.get(from) ?? new Set<string>();
      names.forEach((name) => set.add(name));
      imports.set(from, set);
    }
    modules.push(...wiring.modules);
  }
  return [
    ...[...imports].map(([from, names]) => `import { ${[...names].join(', ')} } from '${from}';`),
    '',
    '/**',
    ' * The profiler and its collectors. Only the dev entrypoint (main-dev.ts) loads this module:',
    ' * production never installs nor imports the profiler.',
    ' */',
    '@Module({',
    '  imports: [',
    ...modules.map((module) => `    ${module},`),
    '  ],',
    '})',
    'export class ProfilingModule {}',
    '',
  ].join('\n');
}

export function renderAppDevModule(entry: EntryFile | undefined, ext: string): string {
  const root = entry?.rootModule ?? {
    name: 'AppModule',
    importStatement: `import { AppModule } from './app.module${ext}';`,
  };
  return [
    "import { Module } from '@nestjs/common';",
    root.importStatement,
    `import { ProfilingModule } from './profiling/profiling.module${ext}';`,
    '',
    '/** The application with the profiler on top, booted by main-dev.ts. */',
    `@Module({ imports: [${root.name}, ProfilingModule] })`,
    'export class AppDevModule {}',
    '',
  ].join('\n');
}

/**
 * Keeps the dev files out of the production build (`tsconfig.build.json`) and adds
 * `tsconfig.dev.json`, which compiles them with the same exclusions otherwise.
 */
function updateTsConfigs(tree: Tree, sourceRoot: string, logger: SchematicContext['logger']): void {
  const buildConfig = readJson<{ exclude?: string[] }>(tree, 'tsconfig.build.json');
  if (!buildConfig) {
    logger.warn(
      `No readable tsconfig.build.json: exclude ${DEV_FILES.join(', ')} from the production build by hand.`,
    );
    return;
  }
  const exclude = buildConfig.exclude ?? ['node_modules', 'test', 'dist', '**/*spec.ts'];
  const devFiles = DEV_FILES.map((file) => `${sourceRoot}/${file}`);
  writeJson(tree, 'tsconfig.build.json', {
    ...buildConfig,
    exclude: [...exclude, ...devFiles.filter((file) => !exclude.includes(file))],
  });
  if (!tree.exists('tsconfig.dev.json')) {
    writeJson(tree, 'tsconfig.dev.json', { extends: './tsconfig.json', exclude });
  }
}

function updatePackageJson(
  tree: Tree,
  pkg: PackageJson,
  collectors: readonly CollectorDefinition[],
  hasDevEntry: boolean,
  logger: SchematicContext['logger'],
): void {
  const core = ownManifest();
  const dependencies = { ...pkg.dependencies };
  const devDependencies = { ...pkg.devDependencies };
  const addDev = (name: string, range: string): void => {
    // `nest add` installs the package as a production dependency: move it.
    const current = dependencies[name] ?? devDependencies[name];
    delete dependencies[name];
    devDependencies[name] = current ?? range;
  };

  addDev(CORE, `^${core.version}`);
  if (!dependencies['nestjs-cls']) {
    const peer = core.peerDependencies?.['nestjs-cls'] ?? '^7.0.0';
    addDev('nestjs-cls', peer.split('||').at(-1)!.trim());
  }
  for (const collector of collectors) addDev(collector.packageName, collector.versionRange);

  const scripts = { ...pkg.scripts };
  if (hasDevEntry) {
    const startDev = scripts['start:dev'] ?? 'nest start --watch';
    if (/^nest start\b/.test(startDev) && !/--entryFile|\s-p\s|--path/.test(startDev)) {
      scripts['start:dev'] = `${startDev} --entryFile main-dev -p tsconfig.dev.json`;
    } else {
      logger.warn(
        `Unexpected start:dev script ("${startDev}"): run nest start with --entryFile main-dev -p tsconfig.dev.json.`,
      );
    }
  }

  writeJson(tree, 'package.json', {
    ...pkg,
    ...(pkg.scripts || hasDevEntry ? { scripts } : {}),
    ...(pkg.dependencies ? { dependencies: sortKeys(dependencies) } : {}),
    devDependencies: sortKeys(devDependencies),
  });
}
