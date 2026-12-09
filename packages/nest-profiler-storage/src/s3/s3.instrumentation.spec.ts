import {
  CopyObjectCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { recordingSetup } from '../storage.spec-helpers.js';
import { S3Instrumentation, describeS3Command, patchS3Send } from './s3.instrumentation.js';
import type { S3Command, S3PatchState, S3SendTarget } from './s3.instrumentation.js';

describe('describeS3Command', () => {
  it('describes an object write with its size, content type and metadata', () => {
    const { call } = describeS3Command(
      new PutObjectCommand({
        Bucket: 'sitemaps',
        Key: 'fr/index.xml',
        Body: '<urlset/>',
        ContentType: 'application/xml',
        CacheControl: 'public, max-age=60',
      }),
    );

    expect(call).toEqual({
      provider: 's3',
      operation: 'write',
      method: 'PutObjectCommand',
      bucket: 'sitemaps',
      key: 'fr/index.xml',
      content: '<urlset/>',
      size: 9,
      contentType: 'application/xml',
      metadata: { CacheControl: 'public, max-age=60' },
    });
  });

  it('falls back on ContentLength when the body is a stream', () => {
    const body = { pipe: () => undefined } as unknown as PutObjectCommand['input']['Body'];
    const { call } = describeS3Command(
      new PutObjectCommand({ Bucket: 'b', Key: 'k', Body: body, ContentLength: 2048 }),
    );
    expect(call.size).toBe(2048);
  });

  it('keeps the verb of a multipart part', () => {
    const { call } = describeS3Command(
      new UploadPartCommand({ Bucket: 'b', Key: 'k', UploadId: 'u', PartNumber: 1, Body: 'abc' }),
    );
    expect(call).toMatchObject({ operation: 'uploadPart', size: 3 });
  });

  it('reads the size and metadata of a read or a head from the output', () => {
    for (const command of [
      new GetObjectCommand({ Bucket: 'b', Key: 'k' }),
      new HeadObjectCommand({ Bucket: 'b', Key: 'k' }),
    ]) {
      const { call, result } = describeS3Command(command);
      expect(['read', 'metadata']).toContain(call.operation);
      expect(
        result?.({ ContentLength: 9, ContentType: 'text/xml', ETag: '"abc"', $metadata: {} }),
      ).toEqual({ size: 9, contentType: 'text/xml', metadata: { ETag: '"abc"' } });
      expect(result?.({})).toEqual({});
    }
  });

  it('hands the body of a read to the recorder as is, so it is noted as a stream', () => {
    const body = { pipe: jest.fn(), transformToString: jest.fn() };
    const { result } = describeS3Command(new GetObjectCommand({ Bucket: 'b', Key: 'k' }));

    expect(result?.({ Body: body, ContentLength: 9 })).toEqual({ size: 9, content: body });
    expect(body.transformToString).not.toHaveBeenCalled();
  });

  it('describes single and bulk deletes', () => {
    expect(
      describeS3Command(new DeleteObjectCommand({ Bucket: 'b', Key: 'k' })).call,
    ).toMatchObject({ operation: 'delete', key: 'k' });
    expect(
      describeS3Command(
        new DeleteObjectsCommand({
          Bucket: 'b',
          Delete: { Objects: [{ Key: 'a' }, { Key: 'b' }] },
        }),
      ).call,
    ).toMatchObject({ operation: 'delete', count: 2 });
    expect(
      describeS3Command(new DeleteObjectsCommand({ Bucket: 'b', Delete: undefined })).call,
    ).not.toHaveProperty('count');
  });

  it('describes a listing by its prefix and counts what it returned', () => {
    for (const command of [
      new ListObjectsV2Command({ Bucket: 'b', Prefix: 'fr/' }),
      new ListObjectsCommand({ Bucket: 'b', Prefix: 'fr/' }),
    ]) {
      const { call, result } = describeS3Command(command);
      expect(call).toMatchObject({ operation: 'list', key: 'fr/' });
      expect(result?.({ KeyCount: 3 })).toEqual({ count: 3 });
      expect(result?.({ Contents: [{}, {}] })).toEqual({ count: 2 });
      expect(result?.({})).toEqual({ count: 0 });
    }
  });

  it.each([
    ['source/a%20b.xml?versionId=1', { bucket: 'source', key: 'a b.xml' }],
    ['/source/a.xml', { bucket: 'source', key: 'a.xml' }],
    ['source', { bucket: 'source', key: undefined }],
  ])('describes a copy from %s', (copySource, source) => {
    const { call } = describeS3Command(
      new CopyObjectCommand({ Bucket: 'target', Key: 'b.xml', CopySource: copySource }),
    );
    expect(call).toMatchObject({ operation: 'copy', ...source, destination: 'target/b.xml' });
  });

  it('keeps the verb of any other command', () => {
    const { call } = describeS3Command(new CreateMultipartUploadCommand({ Bucket: 'b', Key: 'k' }));
    expect(call).toMatchObject({
      operation: 'createMultipartUpload',
      method: 'CreateMultipartUploadCommand',
    });
  });

  it('copes with a command without input or constructor name', () => {
    const command = Object.create(null) as S3Command;
    expect(describeS3Command(command).call).toMatchObject({
      operation: 'command',
      method: 'Command',
    });
  });
});

describe('patchS3Send', () => {
  type Outcome = { output: unknown } | { error: Error };

  function makeTarget(outcome: Outcome = { output: { ETag: '"abc"' } }): S3SendTarget {
    return {
      send(this: unknown, _command: S3Command, ...rest: unknown[]): unknown {
        const callback = rest.find((arg) => typeof arg === 'function') as
          ((error: unknown, output?: unknown) => void) | undefined;
        if (callback) {
          setImmediate(() =>
            'error' in outcome ? callback(outcome.error) : callback(null, outcome.output),
          );
          return undefined;
        }
        return 'error' in outcome ? Promise.reject(outcome.error) : Promise.resolve(outcome.output);
      },
    };
  }

  function setup(outcome?: Outcome) {
    const context = recordingSetup();
    const state: S3PatchState = { recorder: context.recorder };
    const target = makeTarget(outcome);
    patchS3Send(target, state);
    return { ...context, target, state };
  }

  it('records a command and returns its output', async () => {
    const { target, entries } = setup({ output: { KeyCount: 1 } });

    await expect(
      target.send(new ListObjectsV2Command({ Bucket: 'b', Prefix: 'fr/' })),
    ).resolves.toEqual({ KeyCount: 1 });

    expect(entries()).toEqual([
      expect.objectContaining({ provider: 's3', operation: 'list', key: 'fr/', count: 1 }),
    ]);
  });

  it('records a failed command and re-throws its error', async () => {
    const failure = new Error('NoSuchKey');
    const { target, entries } = setup({ error: failure });

    await expect(target.send(new GetObjectCommand({ Bucket: 'b', Key: 'k' }))).rejects.toBe(
      failure,
    );

    expect(entries()[0]).toMatchObject({ operation: 'read', error: 'NoSuchKey' });
  });

  it('ignores an output that is not an object', async () => {
    const { target, entries } = setup({ output: undefined });

    await target.send(new HeadObjectCommand({ Bucket: 'b', Key: 'k' }));

    expect(entries()[0]).not.toHaveProperty('size');
  });

  it('supports the callback convention, with or without options', async () => {
    const { target, entries } = setup();

    const first = await new Promise((resolve) => {
      target.send(
        new DeleteObjectCommand({ Bucket: 'b', Key: 'k' }),
        (error: unknown, output: unknown) => resolve(error ?? output),
      );
    });
    const second = await new Promise((resolve) => {
      target.send(
        new DeleteObjectCommand({ Bucket: 'b', Key: 'k' }),
        { abortSignal: undefined },
        (error: unknown, output: unknown) => resolve(error ?? output),
      );
    });

    expect(first).toEqual({ ETag: '"abc"' });
    expect(second).toEqual({ ETag: '"abc"' });
    expect(entries()).toHaveLength(2);
  });

  it('hands a failure to the callback', async () => {
    const failure = new Error('AccessDenied');
    const { target, entries } = setup({ error: failure });

    const error = await new Promise((resolve) => {
      target.send(new DeleteObjectCommand({ Bucket: 'b', Key: 'k' }), (err: unknown) =>
        resolve(err),
      );
    });

    expect(error).toBe(failure);
    expect(entries()[0]).toMatchObject({ error: 'AccessDenied' });
  });

  it('sends straight through when no profile is active or the command cannot be described', async () => {
    const { target, recorder, entries } = setup();

    jest.spyOn(recorder, 'isRecording').mockReturnValueOnce(false);
    await target.send(new DeleteObjectCommand({ Bucket: 'b', Key: 'k' }));
    await target.send(null as unknown as S3Command);

    expect(entries()).toEqual([]);
  });

  it('is idempotent', () => {
    const { target, state } = setup();
    const send = target.send;
    patchS3Send(target, state);
    expect(target.send).toBe(send);
  });
});

describe('S3Instrumentation', () => {
  it('records the commands a real client sends', async () => {
    const { recorder, entries } = recordingSetup({ captureContent: true });
    new S3Instrumentation().install(recorder);

    const client = new S3Client({
      region: 'eu-west-3',
      credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
    });
    // Answers before signing and sending: the command runs through the real `send`, offline.
    client.middlewareStack.add(
      () => () => Promise.resolve({ output: { $metadata: {} }, response: {} }),
      {
        step: 'initialize',
        priority: 'high',
      },
    );

    await client.send(
      new PutObjectCommand({ Bucket: 'sitemaps', Key: 'fr/index.xml', Body: '<urlset/>' }),
    );

    expect(entries()).toEqual([
      expect.objectContaining({
        provider: 's3',
        operation: 'write',
        method: 'PutObjectCommand',
        bucket: 'sitemaps',
        key: 'fr/index.xml',
        size: 9,
        content: '<urlset/>',
      }),
    ]);
    client.destroy();
  });
});
