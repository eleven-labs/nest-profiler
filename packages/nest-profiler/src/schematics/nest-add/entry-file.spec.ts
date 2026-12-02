import {
  findClosingBracket,
  hasValidationPipe,
  importExtension,
  parseEntryFile,
  renderBootstrap,
  renderMain,
  renderMainDev,
} from './entry-file';
import type { EntryFile } from './entry-file';

const STARTER = `import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  await app.listen(process.env.PORT ?? 3000);
}
bootstrap();
`;

function parse(source: string): EntryFile {
  const result = parseEntryFile(source);
  if (!result.ok) throw new Error(result.reason);
  return result.entry;
}

describe('findClosingBracket', () => {
  it('skips brackets inside strings and comments', () => {
    const source = "f(')', /* ) */ `)`, // )\n g(1))";
    expect(findClosingBracket(source, 1)).toBe(source.length - 1);
  });

  it('returns -1 on unbalanced or mismatched brackets', () => {
    expect(findClosingBracket('f(a', 1)).toBe(-1);
    expect(findClosingBracket('f(a]', 1)).toBe(-1);
    expect(findClosingBracket("f('a", 1)).toBe(-1);
    expect(findClosingBracket('f(/* a', 1)).toBe(-1);
    expect(findClosingBracket('f(// a', 1)).toBe(-1);
  });
});

describe('parseEntryFile', () => {
  it('splits the nest new starter', () => {
    const entry = parse(STARTER);
    expect(entry.rootModule).toEqual({
      name: 'AppModule',
      importStatement: "import { AppModule } from './app.module';",
      specifier: './app.module',
    });
    expect(entry.imports).toEqual(["import { NestFactory } from '@nestjs/core';"]);
    expect(entry.invocation).toBe('{{call}};');
    expect(entry.body).toContain('NestFactory.create(rootModule)');
    expect(entry.body).toContain(
      'NestFactory.create(rootModule);\n  app.useLogger(wrapLogger(new ConsoleLogger()));',
    );
  });

  it('wraps the logger passed to useLogger()', () => {
    const entry = parse(`import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module.js';

async function main(): Promise<void> {
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  app.useLogger(app.get(Logger));
  await app.listen(3000);
}
void main();
`);
    expect(entry.body).toContain('app.useLogger(wrapLogger(app.get(Logger)));');
    expect(entry.body).toContain('NestFactory.create(rootModule, { bufferLogs: true })');
    expect(entry.invocation).toBe('void {{call}};');
    expect(importExtension(entry)).toBe('.js');
  });

  it('keeps side-effect imports apart and accepts a .catch() on the call', () => {
    const entry = parse(`import './instrument';
${STARTER.replace('bootstrap();', 'bootstrap().catch((error) => {\n  console.error(error);\n  process.exit(1);\n});')}`);
    expect(entry.sideEffectImports).toEqual(["import './instrument';"]);
    expect(entry.invocation).toMatch(/^\{\{call\}\}\.catch\(/);
  });

  it.each([
    ['no bootstrap function', "import { AppModule } from './app.module';\n", /no `async function`/],
    [
      'other top-level code',
      `${STARTER}export const handler = 1;\n`,
      /code besides `bootstrap\(\)`/,
    ],
    [
      'unbalanced braces',
      'async function bootstrap() {\n  const app = await NestFactory.create(AppModule);\n',
      /unbalanced braces/,
    ],
    [
      'two NestFactory calls',
      STARTER.replace(
        '  await app.listen',
        '  await NestFactory.createMicroservice(AppModule);\n  await app.listen',
      ),
      /not exactly one `NestFactory`/,
    ],
    [
      'a create call not assigned with await',
      STARTER.replace('await NestFactory.create(AppModule)', 'NestFactory.create(AppModule)'),
      /no `const app = await NestFactory.create/,
    ],
    [
      'a root module that is not an identifier',
      STARTER.replace('create(AppModule)', 'create(modules.App)'),
      /not an identifier/,
    ],
    [
      'a root module used twice',
      STARTER.replace('  await app.listen', '  app.select(AppModule);\n  await app.listen'),
      /used outside/,
    ],
    [
      'a root module imported with other names',
      STARTER.replace('{ AppModule }', '{ AppModule, other }'),
      /not the only name of its import/,
    ],
    [
      'two useLogger() calls',
      STARTER.replace(
        '  await app.listen',
        '  app.useLogger(a);\n  app.useLogger(b);\n  await app.listen',
      ),
      /more than one `useLogger\(\)`/,
    ],
    [
      'useLogger() on another object',
      STARTER.replace('  await app.listen', '  other.useLogger(a);\n  await app.listen'),
      /not called on `app`/,
    ],
    [
      'a logger option without useLogger()',
      STARTER.replace('create(AppModule)', "create(AppModule, { logger: ['error'] })"),
      /a `logger` option/,
    ],
    [
      'unbalanced parentheses in create()',
      'async function bootstrap() {\n  const app = await NestFactory.create(AppModule;\n}\nbootstrap();\n',
      /unbalanced (braces|parentheses)/,
    ],
  ])('rejects %s', (_, source, reason) => {
    const result = parseEntryFile(source);
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.reason).toMatch(reason);
  });
});

describe('hasValidationPipe', () => {
  it('finds a single new ValidationPipe()', () => {
    const withPipe = parse(
      STARTER.replace(
        '  await app.listen',
        '  app.useGlobalPipes(new ValidationPipe({ whitelist: true }));\n  await app.listen',
      ),
    );
    expect(hasValidationPipe(withPipe)).toBe(true);
    expect(hasValidationPipe(parse(STARTER))).toBe(false);
  });
});

describe('render', () => {
  it('renders the starter as a shared bootstrap and two entrypoints', () => {
    const entry = parse(STARTER);
    expect(renderBootstrap(entry, { validationPipe: false }))
      .toBe(`import { ConsoleLogger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { LoggerService, Type } from '@nestjs/common';

/** Hooks the dev entrypoint uses to plug the profiler into the application. */
export interface BootstrapOptions {
  wrapLogger?: (logger: LoggerService) => LoggerService;
}

export async function bootstrap(
  rootModule: Type<unknown>,
  {
    wrapLogger = (logger) => logger,
  }: BootstrapOptions = {},
): Promise<void> {
  const app = await NestFactory.create(rootModule);
  app.useLogger(wrapLogger(new ConsoleLogger()));
  await app.listen(process.env.PORT ?? 3000);
}
`);
    expect(renderMain(entry)).toBe(`import { AppModule } from './app.module';
import { bootstrap } from './bootstrap';

bootstrap(AppModule);
`);
    expect(renderMainDev(entry, { validationPipe: false }))
      .toBe(`import { createProfilerLogger } from '@eleven-labs/nest-profiler';
import { AppDevModule } from './app.dev.module';
import { bootstrap } from './bootstrap';

bootstrap(AppDevModule, {
  wrapLogger: (logger) => createProfilerLogger(logger),
});
`);
  });

  it('turns the validation pipe into a hook, merging the @nestjs/common imports', () => {
    const entry = parse(`import { ValidationPipe } from '@nestjs/common';
import type { Type } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.useGlobalPipes(new ValidationPipe({ transform: true }));
  await app.listen(3000);
}
await bootstrap()
`);
    const bootstrap = renderBootstrap(entry, { validationPipe: true });
    expect(bootstrap).toContain("import { ValidationPipe, ConsoleLogger } from '@nestjs/common';");
    expect(bootstrap).toContain(
      "import type { LoggerService, PipeTransform, ValidationPipeOptions } from '@nestjs/common';",
    );
    expect(bootstrap).toContain('app.useGlobalPipes(validationPipe({ transform: true }));');
    expect(bootstrap).toContain('validationPipe = (options) => new ValidationPipe(options),');

    const mainDev = renderMainDev(entry, { validationPipe: true });
    expect(mainDev).toContain("from '@eleven-labs/nest-profiler-validator';");
    expect(mainDev).toContain("import { bootstrap } from './bootstrap.js';");
    expect(mainDev).toContain(
      'validationPipe: (options) => createProfilerValidationPipe(createClassValidatorPipe(options)),',
    );
    expect(renderMain(entry)).toContain('await bootstrap(AppModule);\n');
  });
});
