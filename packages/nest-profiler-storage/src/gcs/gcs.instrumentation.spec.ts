import { Bucket, File, Storage } from '@google-cloud/storage';
import { recordingSetup } from '../storage.spec-helpers.js';
import { GcsInstrumentation, patchGcs } from './gcs.instrumentation.js';
import type { GcsPatchState } from './gcs.instrumentation.js';

type Callback = (error: unknown, ...results: unknown[]) => void;

/**
 * Stand-ins for the client's prototypes, with its calling conventions: a trailing callback, else a
 * promise of the callback's arguments — and `exists` implemented with `getMetadata`, as the client
 * does.
 */
class FakeFile {
  static failure: Error | undefined;

  constructor(
    readonly name: string,
    readonly bucket: { name: string } = { name: 'sitemaps' },
  ) {}

  private settle(results: unknown[], args: unknown[]): unknown {
    const callback = args.findLast((arg) => typeof arg === 'function') as Callback | undefined;
    const failure = FakeFile.failure;
    if (callback) {
      setImmediate(() => (failure ? callback(failure) : callback(null, ...results)));
      return undefined;
    }
    return failure ? Promise.reject(failure) : Promise.resolve(results);
  }

  save(...args: unknown[]): unknown {
    // Like the client, which infers the type from the extension while it uploads.
    const options = args[1] as { metadata?: Record<string, unknown> } | undefined;
    if (options?.metadata && this.name.endsWith('.xml'))
      options.metadata.contentType ??= 'application/xml';
    const callback = args.findLast((arg, index) => index > 0 && typeof arg === 'function');
    if (callback) return this.settle([], args);
    return FakeFile.failure ? Promise.reject(FakeFile.failure) : Promise.resolve();
  }

  download(...args: unknown[]): unknown {
    return this.settle([Buffer.from('<urlset/>')], args);
  }

  delete(...args: unknown[]): unknown {
    return this.settle([{}], args);
  }

  getMetadata(...args: unknown[]): unknown {
    return this.settle(
      [{ size: '9', contentType: 'application/xml', cacheControl: 'no-cache', etag: 'x' }],
      args,
    );
  }

  async exists(): Promise<[boolean]> {
    await this.getMetadata();
    return [true];
  }

  async move(destination: unknown): Promise<unknown[]> {
    await this.copy(destination);
    await this.delete();
    return [];
  }

  copy(...args: unknown[]): unknown {
    return this.settle([], args);
  }

  rename(...args: unknown[]): unknown {
    return this.settle([], args);
  }
}

class FakeBucket {
  constructor(readonly name = 'sitemaps') {}

  upload(...args: unknown[]): unknown {
    void args;
    return Promise.resolve([{ metadata: { size: '42' } }, {}]);
  }

  getFiles(...args: unknown[]): unknown {
    void args;
    return Promise.resolve([[new FakeFile('a'), new FakeFile('b')]]);
  }

  deleteFiles(...args: unknown[]): unknown {
    void args;
    return Promise.resolve([]);
  }
}

// Aliased as plain property bags: these specs compare and call the methods detached from instances.
const fakeFileMethods = FakeFile.prototype as unknown as Record<string, unknown>;
const fakeBucketMethods = FakeBucket.prototype as unknown as Record<string, unknown>;
const fileMethods = File.prototype as unknown as Record<string, unknown>;
const bucketMethods = Bucket.prototype as unknown as Record<string, unknown>;

// Patched once for the whole file, like the client's prototypes are patched once per process.
const state: GcsPatchState = {};
patchGcs({ file: FakeFile.prototype, bucket: FakeBucket.prototype }, state);

function setup(options: Parameters<typeof recordingSetup>[0] = {}) {
  const context = recordingSetup(options);
  state.recorder = context.recorder;
  return context;
}

describe('patchGcs', () => {
  afterEach(() => {
    FakeFile.failure = undefined;
    state.recorder = undefined;
  });

  it('records a save with its size, content type and metadata', async () => {
    const { entries } = setup({ captureContent: true });

    await new FakeFile('fr/index.xml').save('<urlset/>', {
      resumable: false,
      metadata: { cacheControl: 'public, max-age=60' },
    });

    expect(entries()).toEqual([
      expect.objectContaining({
        provider: 'gcs',
        operation: 'write',
        method: 'File.save',
        bucket: 'sitemaps',
        key: 'fr/index.xml',
        size: 9,
        content: '<urlset/>',
        contentType: 'application/xml',
        metadata: { cacheControl: 'public, max-age=60', contentType: 'application/xml' },
      }),
    ]);
  });

  it('records a download with the bytes it read', async () => {
    const { entries } = setup({ captureContent: true });

    await new FakeFile('fr/index.xml').download();

    expect(entries()[0]).toMatchObject({ operation: 'read', size: 9, content: '<urlset/>' });
  });

  it('does not read the first chunk of a download to disk as the object', async () => {
    const { entries } = setup({ captureContent: true });

    await new FakeFile('fr/index.xml').download({ destination: '/tmp/index.xml' });

    expect(entries()[0]).toMatchObject({ operation: 'read', destination: '/tmp/index.xml' });
    expect(entries()[0]).not.toHaveProperty('size');
  });

  it('records an exists check once, not the metadata lookup it is made of', async () => {
    const { entries } = setup();

    await expect(new FakeFile('fr/index.xml').exists()).resolves.toEqual([true]);

    expect(entries()).toEqual([
      expect.objectContaining({ operation: 'exists', method: 'File.exists', found: true }),
    ]);
  });

  it('records a metadata lookup with the size and the metadata worth showing', async () => {
    const { entries } = setup();

    await new FakeFile('fr/index.xml').getMetadata();

    expect(entries()[0]).toMatchObject({
      operation: 'metadata',
      size: 9,
      contentType: 'application/xml',
      metadata: { cacheControl: 'no-cache' },
    });
  });

  it('records a move once, with where it went', async () => {
    const { entries } = setup();

    await new FakeFile('a.xml').move('archive/a.xml');

    expect(entries()).toEqual([
      expect.objectContaining({ operation: 'move', destination: 'sitemaps/archive/a.xml' }),
    ]);
  });

  it.each([
    ['a gs:// URL', 'gs://other/b.xml', 'other/b.xml'],
    ['a File', new FakeFile('b.xml', { name: 'other' }), 'other/b.xml'],
    ['a Bucket', new FakeBucket('other'), 'other/a.xml'],
    ['something else', 42, undefined],
  ])('names a copy destination given as %s', async (_label, destination, expected) => {
    const { entries } = setup();

    await new FakeFile('a.xml').copy(destination);

    expect(entries()[0]?.destination).toBe(expected);
  });

  it('records a rename as a move and a delete', async () => {
    const { entries } = setup();

    await new FakeFile('a.xml').rename('b.xml');
    await new FakeFile('b.xml').delete();

    expect(entries().map((entry) => [entry.operation, entry.method])).toEqual([
      ['move', 'File.rename'],
      ['delete', 'File.delete'],
    ]);
  });

  it('records the bucket calls: uploads, listings and bulk deletes', async () => {
    const { entries } = setup();
    const bucket = new FakeBucket();

    await bucket.upload('/tmp/build/index.xml', { metadata: { contentType: 'text/xml' } });
    await bucket.upload('/tmp/build/index.xml', { destination: 'fr/index.xml' });
    await bucket.upload('/tmp/build/index.xml', { destination: new FakeFile('en/index.xml') });
    await bucket.getFiles({ prefix: 'fr/' });
    await bucket.deleteFiles({ prefix: 'tmp/' });

    expect(entries()).toEqual([
      expect.objectContaining({
        operation: 'write',
        method: 'Bucket.upload',
        key: 'index.xml',
        size: 42,
        contentType: 'text/xml',
      }),
      expect.objectContaining({ key: 'fr/index.xml' }),
      expect.objectContaining({ key: 'en/index.xml' }),
      expect.objectContaining({ operation: 'list', key: 'fr/', count: 2 }),
      expect.objectContaining({ operation: 'delete', method: 'Bucket.deleteFiles', key: 'tmp/' }),
    ]);
  });

  it('records a failed call and re-throws its error', async () => {
    const { entries } = setup();
    FakeFile.failure = new Error('No such object');

    await expect(new FakeFile('missing.xml').download()).rejects.toThrow('No such object');

    expect(entries()[0]).toMatchObject({ operation: 'read', error: 'No such object' });
  });

  it('supports the callback convention, success and failure alike', async () => {
    const { entries } = setup();
    const file = new FakeFile('fr/index.xml');

    const metadata = await new Promise((resolve) => {
      file.getMetadata((error: unknown, value: unknown) => resolve(error ?? value));
    });
    FakeFile.failure = new Error('denied');
    const failure = await new Promise((resolve) => {
      file.save('<urlset/>', {}, (error: unknown) => resolve(error));
    });

    expect(metadata).toMatchObject({ size: '9' });
    expect(failure).toBe(FakeFile.failure);
    expect(entries().map((entry) => [entry.operation, entry.error])).toEqual([
      ['metadata', undefined],
      ['write', 'denied'],
    ]);
  });

  it('treats a function given as the data of a save as the data, not as a callback', async () => {
    const { entries } = setup({ captureContent: true });
    const source = function* () {
      yield 'chunk';
    };

    await new FakeFile('stream.xml').save(source);

    expect(entries()[0]).toMatchObject({ operation: 'write', contentOmitted: 'stream' });
    expect(entries()[0]).not.toHaveProperty('size');
  });

  it('calls straight through when no profile is active or no recorder is installed', async () => {
    await expect(new FakeFile('a.xml').download()).resolves.toEqual([Buffer.from('<urlset/>')]);

    const { recorder, entries } = setup();
    jest.spyOn(recorder, 'isRecording').mockReturnValue(false);
    await new FakeFile('a.xml').download();

    expect(entries()).toEqual([]);
  });

  it('calls straight through when the call cannot be described', async () => {
    const { entries } = setup();
    const upload = fakeBucketMethods.upload as (...args: unknown[]) => Promise<unknown>;

    await upload.call(null, '/tmp/index.xml');

    expect(entries()).toEqual([]);
  });

  it('is idempotent', () => {
    const save = fakeFileMethods.save;
    patchGcs({ file: FakeFile.prototype, bucket: FakeBucket.prototype }, state);
    expect(fakeFileMethods.save).toBe(save);
  });
});

describe('GcsInstrumentation', () => {
  it('patches the client prototypes and reports to the latest recorder', async () => {
    const save = fileMethods.save;
    const getFiles = bucketMethods.getFiles;

    const first = recordingSetup();
    new GcsInstrumentation().install(first.recorder);
    expect(fileMethods.save).not.toBe(save);
    expect(bucketMethods.getFiles).not.toBe(getFiles);

    // A second application installing does not wrap twice: it takes the calls over.
    const patchedSave = fileMethods.save;
    const second = recordingSetup();
    new GcsInstrumentation().install(second.recorder);
    expect(fileMethods.save).toBe(patchedSave);

    // A real `File`, whose object contexts the client validates before any request: the call
    // fails without reaching the network, and is recorded against the second recorder.
    const file = new Storage({ projectId: 'test' }).bucket('sitemaps').file('fr/index.xml');
    const invalid = {
      metadata: { contexts: { custom: { 'bad"key': { value: 'x' } } } },
    } as unknown as Parameters<File['save']>[1];
    await expect(file.save('<urlset/>', invalid)).rejects.toThrow('Invalid context key');

    expect(first.entries()).toEqual([]);
    expect(second.entries()).toEqual([
      expect.objectContaining({ operation: 'write', bucket: 'sitemaps', key: 'fr/index.xml' }),
    ]);
  });
});
