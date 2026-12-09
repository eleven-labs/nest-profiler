import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { COLLECTORS, detectCollectors, selectCollectors } from './collectors';

const packagesDir = join(__dirname, '../../../..');

describe('collector catalog', () => {
  it.each(COLLECTORS.map((collector) => [collector.id, collector] as const))(
    '%s matches its workspace package',
    (_, collector) => {
      const dir = join(packagesDir, collector.packageName.replace('@eleven-labs/', ''));
      const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as {
        name: string;
        version: string;
      };
      expect(manifest.name).toBe(collector.packageName);
      // The range written to the application must accept the current major.
      expect(collector.versionRange).toBe(`^${manifest.version.split('.')[0]}.0.0`);

      // Every name the bundle imports is exported by the matching entry point.
      const everything = new Set(['@nestjs/axios', '@google-cloud/storage', '@aws-sdk/client-s3']);
      const { imports } = collector.wire(everything);
      for (const [from, names] of Object.entries(imports)) {
        const subpath = from.slice(collector.packageName.length).replace(/^\//, '');
        const index = join(dir, 'src', subpath, 'index.ts');
        expect(existsSync(index)).toBe(true);
        const source = readFileSync(index, 'utf8');
        for (const name of names) expect(source).toMatch(new RegExp(`\\b${name}\\b`));
      }
    },
  );
});

describe('detectCollectors', () => {
  it('needs every host package of a hard pair', () => {
    expect(detectCollectors(new Set(['typeorm'])).map((c) => c.id)).toEqual([]);
    expect(detectCollectors(new Set(['typeorm', '@nestjs/typeorm'])).map((c) => c.id)).toEqual([
      'typeorm',
    ]);
  });

  it('wires fetch only for a bare axios dependency', () => {
    const [http] = detectCollectors(new Set(['axios']));
    expect(http?.wire(new Set(['axios'])).modules).toEqual([
      'HttpCollectorModule.forRoot({ instrumentations: [FetchInstrumentation] })',
    ]);
  });

  it('wires one storage instrumentation per storage SDK', () => {
    const wiring = (deps: string[]) => {
      const [storage] = detectCollectors(new Set(deps));
      return storage?.wire(new Set(deps)).modules;
    };
    expect(wiring(['@google-cloud/storage'])).toEqual([
      'StorageCollectorModule.forRoot({ instrumentations: [GcsInstrumentation] })',
    ]);
    expect(wiring(['@aws-sdk/client-s3'])).toEqual([
      'StorageCollectorModule.forRoot({ instrumentations: [S3Instrumentation] })',
    ]);
    expect(wiring(['@google-cloud/storage', '@aws-sdk/client-s3'])).toEqual([
      'StorageCollectorModule.forRoot({ instrumentations: [GcsInstrumentation, S3Instrumentation] })',
    ]);
  });

  it('never detects the opt-in routes panel', () => {
    expect(selectCollectors(undefined, new Set(['class-validator'])).map((c) => c.id)).toEqual([
      'validator',
    ]);
    expect(selectCollectors('routes', new Set()).map((c) => c.id)).toEqual(['routes']);
  });
});
