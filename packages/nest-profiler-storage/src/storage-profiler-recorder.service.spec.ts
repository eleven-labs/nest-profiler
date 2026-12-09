import { makeCls, makeProfile, makeRecorder, recordingSetup } from './storage.spec-helpers.js';
import { STORAGE_OPERATIONS_KEY } from './storage-operation.interface.js';
import type { StorageCallInput } from './storage-operation.interface.js';

const CALL: StorageCallInput = {
  provider: 'gcs',
  operation: 'write',
  method: 'File.save',
  bucket: 'sitemaps',
  key: 'fr/index.xml',
};

describe('StorageProfilerRecorder', () => {
  describe('track', () => {
    it('records a settled call with its timing and returns its result', async () => {
      const { recorder, entries } = recordingSetup();

      await expect(recorder.track(CALL, () => Promise.resolve('done'))).resolves.toBe('done');

      expect(entries()).toEqual([
        expect.objectContaining({
          provider: 'gcs',
          operation: 'write',
          method: 'File.save',
          bucket: 'sitemaps',
          key: 'fr/index.xml',
          startedAt: expect.any(Number) as number,
          duration: expect.any(Number) as number,
        }),
      ]);
      expect(entries()[0]).not.toHaveProperty('error');
    });

    it('records the details the describe callback reads from the result', async () => {
      const { recorder, entries } = recordingSetup();

      await recorder.track(
        { ...CALL, operation: 'list' },
        () => Promise.resolve(['a', 'b']),
        (r) => ({
          count: r.length,
        }),
      );

      expect(entries()[0]).toMatchObject({ operation: 'list', count: 2 });
    });

    it('records a failed call and re-throws its error untouched', async () => {
      const { recorder, entries } = recordingSetup();
      const failure = new Error('No such object: sitemaps/missing.xml');

      await expect(recorder.track(CALL, () => Promise.reject(failure))).rejects.toBe(failure);

      expect(entries()[0]).toMatchObject({ error: 'No such object: sitemaps/missing.xml' });
    });

    it('records a call whose result could not be described, without its details', async () => {
      const { recorder, entries } = recordingSetup();

      await recorder.track(
        CALL,
        () => Promise.resolve(undefined),
        () => {
          throw new TypeError('unexpected result');
        },
      );

      expect(entries()).toHaveLength(1);
    });

    it('ignores the calls a tracked call makes internally', async () => {
      const { recorder, entries } = recordingSetup();

      await recorder.track({ ...CALL, operation: 'exists' }, async () => {
        expect(recorder.isRecording()).toBe(false);
        await recorder.track({ ...CALL, operation: 'metadata' }, () => Promise.resolve());
        return true;
      });

      expect(entries().map((entry) => entry.operation)).toEqual(['exists']);
    });

    it('records the calls made one after the other, once the previous one settled', async () => {
      const { recorder, entries } = recordingSetup();

      await recorder.track({ ...CALL, operation: 'exists' }, () => Promise.resolve(false));
      expect(recorder.isRecording()).toBe(true);
      await recorder.track(CALL, () => Promise.resolve());

      expect(entries().map((entry) => entry.operation)).toEqual(['exists', 'write']);
    });

    it('stamps the span open when the call was issued', async () => {
      const { recorder, entries } = recordingSetup({}, 'span-7');

      await recorder.track(CALL, () => Promise.resolve());

      expect(entries()[0]?.parentSpanId).toBe('span-7');
    });

    it('runs the call without recording it outside a profiled context', async () => {
      for (const cls of [makeCls(undefined), makeCls('throws'), undefined]) {
        const recorder = makeRecorder(cls);
        const run = jest.fn(() => Promise.resolve('ok'));

        await expect(recorder.track(CALL, run)).resolves.toBe('ok');
        expect(run).toHaveBeenCalledTimes(1);
        expect(recorder.isRecording()).toBe(false);
      }
    });
  });

  describe('capture options', () => {
    it('keeps redacted metadata by default and drops an empty one', async () => {
      const { recorder, entries } = recordingSetup();

      await recorder.track(
        { ...CALL, metadata: { cacheControl: 'public, max-age=60', apiKey: 'secret' } },
        () => Promise.resolve(),
      );
      await recorder.track({ ...CALL, metadata: {} }, () => Promise.resolve());

      expect(entries()[0]?.metadata).toEqual({
        cacheControl: 'public, max-age=60',
        apiKey: '[REDACTED]',
      });
      expect(entries()[1]).not.toHaveProperty('metadata');
    });

    it('leaves the metadata out when captureMetadata is disabled', async () => {
      const { recorder, entries } = recordingSetup({ captureMetadata: false });

      await recorder.track({ ...CALL, metadata: { cacheControl: 'no-cache' } }, () =>
        Promise.resolve(),
      );

      expect(entries()[0]).not.toHaveProperty('metadata');
    });

    it('measures the content size but keeps the content out by default', async () => {
      const { recorder, entries } = recordingSetup();

      await recorder.track({ ...CALL, content: '<urlset/>' }, () => Promise.resolve());

      expect(entries()[0]).toMatchObject({ size: 9 });
      expect(entries()[0]).not.toHaveProperty('content');
    });

    it('keeps the text content, capped at maxContentLength, when captureContent is enabled', async () => {
      const { recorder, entries } = recordingSetup({ captureContent: true, maxContentLength: 4 });

      await recorder.track({ ...CALL, content: Buffer.from('<urlset/>') }, () => Promise.resolve());

      expect(entries()[0]).toMatchObject({ size: 9, content: '<url', contentTruncated: true });
    });

    it('keeps the whole content when maxContentLength is 0, and the size the caller measured', async () => {
      const { recorder, entries } = recordingSetup({ captureContent: true, maxContentLength: 0 });

      await recorder.track({ ...CALL, content: 'x'.repeat(5000), size: 10 }, () =>
        Promise.resolve(),
      );

      expect(entries()[0]?.content).toHaveLength(5000);
      expect(entries()[0]).toMatchObject({ size: 10 });
      expect(entries()[0]).not.toHaveProperty('contentTruncated');
    });

    it('says why a binary or streamed body is not kept, using the call content type', async () => {
      const { recorder, entries } = recordingSetup({ captureContent: true });

      await recorder.track(
        { ...CALL, content: Buffer.from('%PDF'), contentType: 'application/pdf' },
        () => Promise.resolve(),
      );
      await recorder.track({ ...CALL, content: { pipe: () => undefined } }, () =>
        Promise.resolve(),
      );

      expect(entries()[0]).toMatchObject({ size: 4, contentOmitted: 'binary' });
      expect(entries()[1]).toMatchObject({ contentOmitted: 'stream' });
      expect(entries()[1]).not.toHaveProperty('size');
    });

    it('drops a non-finite size', async () => {
      const { recorder, entries } = recordingSetup();

      await recorder.track({ ...CALL, size: Number.NaN }, () => Promise.resolve());

      expect(entries()[0]).not.toHaveProperty('size');
    });

    it('never breaks the call when the metadata cannot be recorded', async () => {
      const { recorder, entries } = recordingSetup();
      const metadata = {
        get boom(): never {
          throw new Error('getter');
        },
      };

      await expect(recorder.track({ ...CALL, metadata }, () => Promise.resolve(1))).resolves.toBe(
        1,
      );
      expect(entries().length).toBeLessThanOrEqual(1);
    });
  });

  describe('capture', () => {
    it('records a call that already happened, with every field it was given', () => {
      const { recorder, entries } = recordingSetup();

      recorder.capture({
        provider: 'azure',
        operation: 'copy',
        bucket: 'container',
        key: 'a.xml',
        destination: 'container/b.xml',
        count: 1,
        found: true,
        contentType: 'application/xml',
        startedAt: 1_000,
        duration: 12,
        error: 'boom',
      });

      expect(entries()).toEqual([
        {
          provider: 'azure',
          operation: 'copy',
          bucket: 'container',
          key: 'a.xml',
          destination: 'container/b.xml',
          count: 1,
          found: true,
          contentType: 'application/xml',
          startedAt: 1_000,
          duration: 12,
          error: 'boom',
        },
      ]);
    });

    it('defaults the timing to now and a zero duration', () => {
      const { recorder, entries } = recordingSetup();

      recorder.capture({ provider: 'fs', operation: 'read' });

      expect(entries()[0]).toMatchObject({ duration: 0, startedAt: expect.any(Number) as number });
    });

    it('is a no-op outside a profiled context', () => {
      const profile = makeProfile();
      makeRecorder(makeCls(undefined)).capture({ provider: 'fs', operation: 'read' });
      expect(profile.collectors[STORAGE_OPERATIONS_KEY]).toBeUndefined();
    });
  });

  it('resolves the CLS service at module init', () => {
    const recorder = makeRecorder(makeCls(makeProfile()));
    expect(() => recorder.onModuleInit()).not.toThrow();
    expect(recorder.isRecording()).toBe(true);
  });
});
