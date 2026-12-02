/**
 * Splits an application entry file (`main.ts`) into a shared `bootstrap()` function and two
 * thin entrypoints: `main.ts` for production and `main-dev.ts` with the profiler.
 *
 * The rewrite is textual, so it only accepts the shape `nest new` generates and its usual
 * variations: imports, one `async function` that calls `NestFactory.create(RootModule, …)`,
 * and the call to that function. Anything else is reported as unsupported and left untouched.
 */
export interface EntryFile {
  /** `import 'x';` statements, kept first in both entrypoints. */
  readonly sideEffectImports: readonly string[];
  /** The other imports, moved to `bootstrap.ts`. */
  readonly imports: readonly string[];
  readonly rootModule: {
    readonly name: string;
    readonly importStatement: string;
    readonly specifier: string;
  };
  /** Function body, with `NestFactory.create()` taking `rootModule`. */
  readonly body: string;
  /** Name of the variable holding the application. */
  readonly appVariable: string;
  /** The statement that starts the application, as a template on `{{call}}`. */
  readonly invocation: string;
}

export type EntryParseResult = { ok: true; entry: EntryFile } | { ok: false; reason: string };

export interface BootstrapHooks {
  /** Replace the `new ValidationPipe(...)` of the bootstrap with a hook. */
  readonly validationPipe: boolean;
}

const IMPORT_STATEMENT = /^import\s(?:[^;'"]*?\sfrom\s*)?(['"])[^'"\n]+\1;?[ \t]*$/gm;
const SIDE_EFFECT_IMPORT = /^import\s*(['"])[^'"\n]+\1;?$/;
const FUNCTION_DECLARATION =
  /(?:^|\n)[ \t]*async\s+function\s+(\w+)\s*\(\s*\)\s*(?::\s*Promise\s*<\s*\w+\s*>\s*)?\{/;
const NEST_FACTORY_CREATE =
  /\b(?:const|let)\s+(\w+)\s*=\s*await\s+NestFactory\.create\s*(?:<[^>]*>)?\s*\(/;

/** Index of the bracket closing the one at `open`, skipping strings and comments. */
export function findClosingBracket(source: string, open: number): number {
  const pairs: Record<string, string> = { '(': ')', '{': '}', '[': ']' };
  const stack: string[] = [];
  for (let i = open; i < source.length; i++) {
    const char = source.charAt(i);
    if (char === '/' && source[i + 1] === '/') {
      i = source.indexOf('\n', i);
      if (i === -1) return -1;
    } else if (char === '/' && source[i + 1] === '*') {
      i = source.indexOf('*/', i + 2) + 1;
      if (i === 0) return -1;
    } else if (char === "'" || char === '"' || char === '`') {
      i = skipString(source, i);
      if (i === -1) return -1;
    } else if (pairs[char] !== undefined) {
      stack.push(pairs[char]);
    } else if (char === ')' || char === '}' || char === ']') {
      if (stack.pop() !== char) return -1;
      if (stack.length === 0) return i;
    }
  }
  return -1;
}

function skipString(source: string, start: number): number {
  const quote = source[start];
  for (let i = start + 1; i < source.length; i++) {
    if (source[i] === '\\') i++;
    else if (source[i] === quote) return i;
  }
  return -1;
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
}

const countMatches = (source: string, pattern: RegExp): number =>
  (source.match(new RegExp(pattern.source, 'g')) ?? []).length;

const unsupported = (reason: string): EntryParseResult => ({ ok: false, reason });

export function parseEntryFile(source: string): EntryParseResult {
  const importStatements = source.match(IMPORT_STATEMENT) ?? [];
  let rest = source.replace(IMPORT_STATEMENT, '');

  const declaration = FUNCTION_DECLARATION.exec(rest);
  if (!declaration) return unsupported('no `async function` bootstrapping the application');
  const functionName = declaration[1];
  const open = declaration.index + declaration[0].length - 1;
  const close = findClosingBracket(rest, open);
  if (close === -1) return unsupported(`unbalanced braces in \`${functionName}()\``);
  let body = rest.slice(open + 1, close);
  rest = rest.slice(0, declaration.index) + rest.slice(close + 1);

  // What remains must be the call that starts the application, and nothing else.
  const call = `${functionName}()`;
  const invocation = stripComments(rest).trim();
  if (
    !new RegExp(
      `^(?:void\\s+|await\\s+)?${functionName}\\(\\)(?:\\.catch\\([\\s\\S]*\\))?;?$`,
    ).test(invocation)
  ) {
    return unsupported(`code besides \`${functionName}()\` and its call`);
  }

  if (countMatches(body, /\bNestFactory\./) !== 1) {
    return unsupported('not exactly one `NestFactory` call');
  }
  const create = NEST_FACTORY_CREATE.exec(body);
  if (!create) return unsupported('no `const app = await NestFactory.create(...)`');
  const appVariable = create[1] ?? 'app';
  const argsOpen = create.index + create[0].length - 1;
  const argsClose = findClosingBracket(body, argsOpen);
  if (argsClose === -1) return unsupported('unbalanced parentheses in `NestFactory.create()`');
  const args = body.slice(argsOpen + 1, argsClose);
  const rootName = /^\s*(\w+)\s*(?:,|$)/.exec(args)?.[1];
  if (!rootName)
    return unsupported('the root module of `NestFactory.create()` is not an identifier');
  if (countMatches(body, new RegExp(`\\b${rootName}\\b`)) !== 1) {
    return unsupported(`\`${rootName}\` is used outside \`NestFactory.create()\``);
  }
  const rootImport = importStatements.find((statement) =>
    new RegExp(`^import\\s*\\{\\s*${rootName}\\s*\\}\\s*from`).test(statement),
  );
  if (!rootImport) return unsupported(`\`${rootName}\` is not the only name of its import`);
  const specifier =
    /(['"])([^'"]+)\1/.exec(rootImport.slice(rootImport.lastIndexOf('from')))?.[2] ?? '';

  // Logs are captured through the logger the application uses: wrap it.
  const useLoggerCount = countMatches(body, /\.useLogger\s*\(/);
  if (useLoggerCount > 1) return unsupported('more than one `useLogger()` call');
  if (useLoggerCount === 1) {
    const useLogger = new RegExp(`\\b${appVariable}\\.useLogger\\s*\\(`).exec(body);
    if (!useLogger) return unsupported(`\`useLogger()\` is not called on \`${appVariable}\``);
    const loggerOpen = useLogger.index + useLogger[0].length - 1;
    const loggerClose = findClosingBracket(body, loggerOpen);
    const logger = body.slice(loggerOpen + 1, loggerClose).trim();
    body = `${body.slice(0, loggerOpen + 1)}wrapLogger(${logger})${body.slice(loggerClose)}`;
  } else {
    if (/\blogger\s*:/.test(args)) {
      return unsupported('a `logger` option without `useLogger()`');
    }
    // The application runs on Nest's default logger: make it explicit, so it can be wrapped.
    const statementEnd = body.indexOf('\n', argsClose);
    const indent = /^[ \t]*/.exec(body.slice(body.lastIndexOf('\n', create.index) + 1))![0];
    body = `${body.slice(0, statementEnd)}\n${indent}${appVariable}.useLogger(wrapLogger(new ConsoleLogger()));${body.slice(statementEnd)}`;
  }

  // Last, as it shifts the offsets computed above.
  body = body.replace(
    new RegExp(`(NestFactory\\.create\\s*(?:<[^>]*>)?\\s*\\(\\s*)${rootName}\\b`),
    '$1rootModule',
  );

  return {
    ok: true,
    entry: {
      sideEffectImports: importStatements
        .filter((s) => SIDE_EFFECT_IMPORT.test(s.trim()))
        .map((s) => s.trim()),
      imports: importStatements
        .filter((s) => s !== rootImport && !SIDE_EFFECT_IMPORT.test(s.trim()))
        .map((s) => s.trim()),
      rootModule: { name: rootName, importStatement: rootImport.trim(), specifier },
      body,
      appVariable,
      invocation: invocation.replace(call, '{{call}}'),
    },
  };
}

/** Whether the bootstrap installs a `new ValidationPipe(...)` the dev entry can swap. */
export function hasValidationPipe(entry: EntryFile): boolean {
  return countMatches(entry.body, /\bnew\s+ValidationPipe\s*\(/) === 1;
}

/** `.js` when the application writes relative imports with their extension (ESM). */
export function importExtension(entry: EntryFile): string {
  return /\.js$/.test(entry.rootModule.specifier) ? '.js' : '';
}

const importedNames = (imports: readonly string[]): Set<string> =>
  new Set(
    imports.flatMap((statement) =>
      [...(/\{([^}]*)\}/.exec(statement)?.[1] ?? '').matchAll(/(\w+)\s*(?:,|$)/g)].map(
        (match) => match[1] ?? '',
      ),
    ),
  );

/** Adds `names` to the value import of `@nestjs/common`, or a new one. */
function withCommonImport(imports: readonly string[], names: readonly string[]): string[] {
  const missing = names.filter((name) => !importedNames(imports).has(name));
  if (missing.length === 0) return [...imports];
  const index = imports.findIndex((s) =>
    /^import\s*\{[^}]*\}\s*from\s*['"]@nestjs\/common['"]/.test(s),
  );
  if (index === -1) return [`import { ${missing.join(', ')} } from '@nestjs/common';`, ...imports];
  const updated = (imports[index] ?? '').replace(/\{([^}]*)\}/, (_, inner: string) => {
    const existing = inner
      .split(',')
      .map((name) => name.trim())
      .filter(Boolean);
    return `{ ${[...existing, ...missing].join(', ')} }`;
  });
  return imports.map((statement, i) => (i === index ? updated : statement));
}

export function renderBootstrap(entry: EntryFile, hooks: BootstrapHooks): string {
  let body = entry.body;
  const valueNames = body.includes('new ConsoleLogger()') ? ['ConsoleLogger'] : [];
  const typeNames = ['LoggerService', 'Type'];
  const options = ['  wrapLogger?: (logger: LoggerService) => LoggerService;'];
  const defaults = ['    wrapLogger = (logger) => logger,'];
  if (hooks.validationPipe) {
    body = body.replace(/\bnew\s+ValidationPipe\s*\(/, 'validationPipe(');
    valueNames.push('ValidationPipe');
    typeNames.push('PipeTransform', 'ValidationPipeOptions');
    options.push('  validationPipe?: (options?: ValidationPipeOptions) => PipeTransform;');
    defaults.push('    validationPipe = (options) => new ValidationPipe(options),');
  }
  const imports = withCommonImport(entry.imports, valueNames);
  const alreadyImported = importedNames(imports);
  const types = typeNames.filter((name) => !alreadyImported.has(name)).sort();

  return [
    ...imports,
    ...(types.length > 0 ? [`import type { ${types.join(', ')} } from '@nestjs/common';`] : []),
    '',
    '/** Hooks the dev entrypoint uses to plug the profiler into the application. */',
    'export interface BootstrapOptions {',
    ...options,
    '}',
    '',
    'export async function bootstrap(',
    '  rootModule: Type<unknown>,',
    '  {',
    ...defaults,
    '  }: BootstrapOptions = {},',
    `): Promise<void> {${body}}`,
    '',
  ].join('\n');
}

const call = (entry: EntryFile, args: string): string =>
  entry.invocation.replace('{{call}}', `bootstrap(${args})`);

const withSemicolon = (statement: string): string =>
  statement.endsWith(';') ? statement : `${statement};`;

export function renderMain(entry: EntryFile): string {
  const ext = importExtension(entry);
  return [
    ...entry.sideEffectImports,
    entry.rootModule.importStatement,
    `import { bootstrap } from './bootstrap${ext}';`,
    '',
    withSemicolon(call(entry, entry.rootModule.name)),
    '',
  ].join('\n');
}

export function renderMainDev(entry: EntryFile, hooks: BootstrapHooks): string {
  const ext = importExtension(entry);
  const imports = [
    ...entry.sideEffectImports,
    "import { createProfilerLogger } from '@eleven-labs/nest-profiler';",
  ];
  const options = ['  wrapLogger: (logger) => createProfilerLogger(logger),'];
  if (hooks.validationPipe) {
    imports.push(
      "import { createClassValidatorPipe, createProfilerValidationPipe } from '@eleven-labs/nest-profiler-validator';",
    );
    options.push(
      '  validationPipe: (options) => createProfilerValidationPipe(createClassValidatorPipe(options)),',
    );
  }
  return [
    ...imports,
    `import { AppDevModule } from './app.dev.module${ext}';`,
    `import { bootstrap } from './bootstrap${ext}';`,
    '',
    withSemicolon(call(entry, `AppDevModule, {\n${options.join('\n')}\n}`)),
    '',
  ].join('\n');
}
