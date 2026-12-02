import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  SchematicContext,
  TaskConfigurationGenerator,
  Tree,
} from '@angular-devkit/schematics';
import { NodePackageInstallTask } from '@angular-devkit/schematics/tasks';
import { nestAdd } from './index';
import type { NestAddOptions } from './index';

const MAIN = `import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  await app.listen(process.env.PORT ?? 3000);
}
bootstrap();
`;

/**
 * The part of the schematics `Tree` the factory uses. The real `HostTree` pulls an ESM-only
 * dependency Jest cannot load here.
 */
class HostTree {
  private readonly files = new Map<string, string>();
  exists(path: string): boolean {
    return this.files.has(path);
  }
  read(path: string): Buffer | null {
    const content = this.files.get(path);
    return content === undefined ? null : Buffer.from(content);
  }
  create(path: string, content: string): void {
    if (this.files.has(path)) throw new Error(`${path} already exists`);
    this.files.set(path, content);
  }
  overwrite(path: string, content: string): void {
    if (!this.files.has(path)) throw new Error(`${path} does not exist`);
    this.files.set(path, content);
  }
}

const own = JSON.parse(readFileSync(join(__dirname, '../../../package.json'), 'utf8')) as {
  version: string;
};

interface PackageJson {
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

function createApp(
  overrides: { dependencies?: Record<string, string>; scripts?: Record<string, string> } = {},
): HostTree {
  const tree = new HostTree();
  tree.create(
    'package.json',
    JSON.stringify({
      name: 'app',
      scripts: { build: 'nest build', 'start:dev': 'nest start --watch', ...overrides.scripts },
      dependencies: {
        '@eleven-labs/nest-profiler': '^1.7.0',
        '@nestjs/common': '^12.0.0',
        '@nestjs/core': '^12.0.0',
        ...overrides.dependencies,
      },
      devDependencies: { '@nestjs/cli': '^12.0.0' },
    }),
  );
  tree.create('nest-cli.json', JSON.stringify({ sourceRoot: 'src' }));
  tree.create(
    'tsconfig.build.json',
    JSON.stringify({
      extends: './tsconfig.json',
      exclude: ['node_modules', 'test', 'dist', '**/*spec.ts'],
    }),
  );
  tree.create('src/main.ts', MAIN);
  return tree;
}

function run(tree: HostTree, options: NestAddOptions = {}) {
  const logs: { level: string; message: string }[] = [];
  const tasks: TaskConfigurationGenerator[] = [];
  const context = {
    logger: {
      info: (message: string) => logs.push({ level: 'info', message }),
      warn: (message: string) => logs.push({ level: 'warn', message }),
    },
    addTask: (task: TaskConfigurationGenerator) => tasks.push(task),
  } as unknown as SchematicContext;
  void nestAdd(options)(tree as unknown as Tree, context);
  const read = (path: string): string => tree.read(path)?.toString('utf8') ?? '';
  return {
    logs,
    tasks,
    read,
    packageJson: JSON.parse(read('package.json')) as PackageJson,
    warnings: logs.filter((log) => log.level === 'warn').map((log) => log.message),
  };
}

describe('nest-add schematic', () => {
  it('sets up the dev entrypoint of a nest new application', () => {
    const tree = createApp();
    const { read, packageJson, tasks, warnings } = run(tree);

    expect(read('src/profiling/profiling.module.ts')).toContain(
      'ProfilerModule.forRoot({ isGlobal: true }),',
    );
    expect(read('src/app.dev.module.ts')).toContain(
      '@Module({ imports: [AppModule, ProfilingModule] })',
    );
    expect(read('src/main.ts')).toBe(`import { AppModule } from './app.module';
import { bootstrap } from './bootstrap';

bootstrap(AppModule);
`);
    expect(read('src/main-dev.ts')).toContain('bootstrap(AppDevModule, {');
    expect(read('src/bootstrap.ts')).toContain('export async function bootstrap(');

    expect(JSON.parse(read('tsconfig.build.json'))).toEqual({
      extends: './tsconfig.json',
      exclude: [
        'node_modules',
        'test',
        'dist',
        '**/*spec.ts',
        'src/main-dev.ts',
        'src/app.dev.module.ts',
        'src/profiling/**',
      ],
    });
    expect(JSON.parse(read('tsconfig.dev.json'))).toEqual({
      extends: './tsconfig.json',
      exclude: ['node_modules', 'test', 'dist', '**/*spec.ts'],
    });

    expect(packageJson.dependencies).not.toHaveProperty('@eleven-labs/nest-profiler');
    expect(packageJson.devDependencies).toEqual({
      '@eleven-labs/nest-profiler': '^1.7.0',
      '@nestjs/cli': '^12.0.0',
      'nestjs-cls': '^7.0.0',
    });
    expect(packageJson.scripts?.['start:dev']).toBe(
      'nest start --watch --entryFile main-dev -p tsconfig.dev.json',
    );
    expect(tasks).toHaveLength(1);
    expect(warnings).toEqual([]);
  });

  it('runs the same install task as NodePackageInstallTask', () => {
    const { tasks } = run(createApp());
    const expected = new NodePackageInstallTask().toConfiguration();
    const actual = tasks[0]?.toConfiguration();
    expect(actual?.name).toBe(expected.name);
    expect(actual?.options).toMatchObject({ command: 'install' });
  });

  it('wires the collectors detected in package.json', () => {
    const tree = createApp({
      dependencies: {
        '@nestjs/typeorm': '^11.0.0',
        typeorm: '^0.3.0',
        '@nestjs/axios': '^4.0.0',
        'class-validator': '^0.14.0',
        '@nestjs/config': '^4.0.0',
        'nest-commander': '^3.0.0',
      },
    });
    tree.overwrite(
      'src/main.ts',
      MAIN.replace(
        "import { NestFactory } from '@nestjs/core';",
        "import { ValidationPipe } from '@nestjs/common';\nimport { NestFactory } from '@nestjs/core';",
      ).replace(
        '  await app.listen',
        '  app.useGlobalPipes(new ValidationPipe());\n  await app.listen',
      ),
    );
    const { read, packageJson, warnings } = run(tree);

    const bundle = read('src/profiling/profiling.module.ts');
    expect(bundle).toContain(
      "import { AxiosInstrumentation } from '@eleven-labs/nest-profiler-http/axios';",
    );
    expect(bundle).toContain('TypeOrmCollectorModule.forRoot(),');
    expect(bundle).toContain(
      'HttpCollectorModule.forRoot({ instrumentations: [AxiosInstrumentation, FetchInstrumentation] }),',
    );
    expect(bundle).toContain('ValidatorCollectorModule.forRoot(),');
    expect(bundle).toContain('ConfigCollectorModule.forRoot(),');
    expect(read('src/main-dev.ts')).toContain('createProfilerValidationPipe');
    expect(Object.keys(packageJson.devDependencies ?? {})).toEqual(
      expect.arrayContaining([
        '@eleven-labs/nest-profiler-typeorm',
        '@eleven-labs/nest-profiler-http',
        '@eleven-labs/nest-profiler-validator',
        '@eleven-labs/nest-profiler-config',
      ]),
    );
    expect(warnings).toEqual([expect.stringContaining('nest-commander detected')]);
  });

  it('leaves the validator out when main.ts installs no ValidationPipe', () => {
    const { read, packageJson, warnings } = run(
      createApp({ dependencies: { 'class-validator': '^0.14.0' } }),
    );
    expect(read('src/profiling/profiling.module.ts')).not.toContain('Validator');
    expect(packageJson.devDependencies).not.toHaveProperty('@eleven-labs/nest-profiler-validator');
    expect(warnings).toEqual([expect.stringContaining('no `new ValidationPipe()`')]);
  });

  it('takes the collectors from the option, and none with none', () => {
    const deps = { dependencies: { '@nestjs/config': '^4.0.0' } };
    expect(
      run(createApp(deps), { collectors: 'routes, http' }).read(
        'src/profiling/profiling.module.ts',
      ),
    ).toContain('RoutesCollectorModule.forRoot(),');
    const none = run(createApp(deps), { collectors: 'none' }).read(
      'src/profiling/profiling.module.ts',
    );
    expect(none).not.toContain('CollectorModule');
    expect(() => run(createApp(), { collectors: 'typeorm,nope' })).toThrow(
      'Unknown collector(s): nope.',
    );
  });

  it('leaves an unsupported main.ts untouched and says what is left to do', () => {
    const tree = createApp();
    const main = `${MAIN}export const handler = () => undefined;\n`;
    tree.overwrite('src/main.ts', main);
    const { read, packageJson, warnings } = run(tree, { skipInstall: true });

    expect(read('src/main.ts')).toBe(main);
    expect(tree.exists('src/main-dev.ts')).toBe(false);
    expect(read('src/app.dev.module.ts')).toContain("import { AppModule } from './app.module';");
    expect(packageJson.scripts?.['start:dev']).toBe('nest start --watch');
    expect(warnings).toEqual([expect.stringContaining('src/main.ts was left untouched')]);
  });

  it('adds the core when the package was not installed by nest add, and skips the install', () => {
    const tree = new HostTree();
    tree.create(
      'package.json',
      JSON.stringify({ type: 'module', dependencies: { '@nestjs/core': '^12.0.0' } }),
    );
    const { read, packageJson, tasks, warnings } = run(tree, {
      skipInstall: true,
      sourceRoot: 'app/',
    });

    expect(packageJson.devDependencies).toEqual({
      '@eleven-labs/nest-profiler': `^${own.version}`,
      'nestjs-cls': '^7.0.0',
    });
    expect(packageJson.scripts).toBeUndefined();
    expect(read('app/app.dev.module.ts')).toContain("from './app.module.js';");
    expect(tasks).toEqual([]);
    expect(warnings).toEqual([
      expect.stringContaining('No readable tsconfig.build.json'),
      expect.stringContaining('app/main.ts was left untouched (file not found)'),
    ]);
  });

  it('warns about a custom start:dev script', () => {
    const { packageJson, warnings } = run(
      createApp({ scripts: { 'start:dev': 'tsx watch src/main.ts' } }),
    );
    expect(packageJson.scripts?.['start:dev']).toBe('tsx watch src/main.ts');
    expect(warnings).toEqual([expect.stringContaining('Unexpected start:dev script')]);
  });

  it('refuses a project that is not a NestJS application or already set up', () => {
    expect(() => run(new HostTree())).toThrow('No readable package.json');
    const plain = new HostTree();
    plain.create('package.json', '{}');
    expect(() => run(plain)).toThrow('@nestjs/core is not a dependency');
    const done = createApp();
    done.create('src/main-dev.ts', '');
    expect(() => run(done)).toThrow('the profiler looks set up');
  });
});
